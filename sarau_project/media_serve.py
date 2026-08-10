"""
Servidor de mídia em desenvolvimento, com suporte a `Range`.

Por que isso existe
-------------------
O `django.views.static.serve` **ignora o cabeçalho `Range`**: pediram
`bytes=160000-` e ele devolve `200` com o arquivo inteiro, sem
`Accept-Ranges` nem `Content-Range`.

Pra um `<img>` tanto faz. Pra um `<audio>` é fatal: sem range, o navegador
marca a mídia como não-buscável, e mexer no `currentTime` faz o elemento
recomeçar o download do byte 0 — ou seja, **a faixa reinicia toda vez que
você clica num ponto da waveform**. Pior: o monitor de deriva do player vê
a sala em 1:27 e o áudio em 0:02, corrige, o seek falha de novo, e isso
vira um loop a cada 4 segundos.

Em produção quem serve mídia é o nginx/S3 (que suportam range desde
sempre). Este módulo cobre o `DEBUG=1`, que é onde a sala é desenvolvida e
testada.
"""
import mimetypes
import os
import re
import stat as stat_module

from asgiref.sync import sync_to_async

from django.http import (
    FileResponse,
    Http404,
    HttpResponse,
    HttpResponseNotModified,
    StreamingHttpResponse,
)
from django.utils._os import safe_join
from django.utils.http import http_date
from django.views.static import was_modified_since

# "bytes=0-1023", "bytes=1024-", "bytes=-500" (últimos 500)
RANGE_RE = re.compile(r'^bytes=(\d*)-(\d*)$')

CHUNK_SIZE = 64 * 1024


# resultados possíveis de _parse_range
IGNORE = 'ignore'                # cabeçalho que não entendemos: serve inteiro (200)
UNSATISFIABLE = 'unsatisfiable'  # sintaxe ok, mas fora do arquivo: 416


def _parse_range(header, size):
    """Interpreta o `Range`. Devolve (start, end) inclusivos, IGNORE ou
    UNSATISFIABLE.

    A distinção importa: a RFC 9110 manda **ignorar** um Range que não dá
    pra entender (respondendo o arquivo inteiro) e só devolver 416 quando o
    pedido faz sentido mas cai fora do arquivo. Tratar os dois como 416
    quebraria clientes que mandam um cabeçalho exótico.

    Só o primeiro intervalo é atendido: nenhum navegador pede multipart pra
    mídia, e responder um range só é sempre válido.
    """
    match = RANGE_RE.match((header or '').strip())
    if not match:
        return IGNORE

    first, last = match.group(1), match.group(2)
    if not first and not last:
        return IGNORE

    if not first:                      # "bytes=-500": os últimos N bytes
        length = int(last)
        if length <= 0:
            return UNSATISFIABLE
        start = max(0, size - length)
        end = size - 1
    else:
        start = int(first)
        if start >= size:
            return UNSATISFIABLE       # começa depois do fim do arquivo
        # "bytes=100-50" está invertido: é pedido malformado, não um
        # intervalo impossível — a diferença decide entre 200 e 416
        if last and int(last) < start:
            return IGNORE
        end = int(last) if last else size - 1

    if start >= size:
        return UNSATISFIABLE

    return start, min(end, size - 1)


def _file_chunks(handle, start, length):
    """Lê exatamente `length` bytes a partir de `start` e fecha o arquivo."""
    try:
        handle.seek(start)
        remaining = length
        while remaining > 0:
            data = handle.read(min(CHUNK_SIZE, remaining))
            if not data:
                break
            remaining -= len(data)
            yield data
    finally:
        handle.close()


class _AsyncFileChunks:
    """ASGI: entregar o primeiro bloco sem materializar o arquivo inteiro.

    Django converte um iterador síncrono para ``list`` antes de transmiti-lo
    em ASGI. Isso vale também para FileResponse e adia o primeiro byte da
    mídia, além de ocupar RAM proporcional ao arquivo para cada ouvinte.
    ``close`` é registrado por StreamingHttpResponse para cobrir HEAD e
    desconexão antes mesmo da primeira iteração.
    """

    def __init__(self, handle, start, length):
        self.handle = handle
        self.start = start
        self.length = length

    def close(self):
        self.handle.close()

    async def __aiter__(self):
        try:
            await sync_to_async(self.handle.seek, thread_sensitive=False)(self.start)
            remaining = self.length
            read = sync_to_async(self.handle.read, thread_sensitive=False)
            while remaining > 0:
                data = await read(min(CHUNK_SIZE, remaining))
                if not data:
                    break
                remaining -= len(data)
                yield data
        finally:
            self.close()


def serve_with_ranges(request, path, document_root=None, show_indexes=False):
    """Igual ao `django.views.static.serve`, mas honrando `Range`."""
    fullpath = safe_join(document_root, path)

    try:
        statobj = os.stat(fullpath)
    except (OSError, ValueError):
        raise Http404(f'"{path}" não existe')

    if stat_module.S_ISDIR(statobj.st_mode):
        raise Http404('não listamos diretórios aqui.')

    if not was_modified_since(request.META.get('HTTP_IF_MODIFIED_SINCE'), statobj.st_mtime):
        return HttpResponseNotModified()

    content_type, encoding = mimetypes.guess_type(fullpath)
    content_type = content_type or 'application/octet-stream'
    size = statobj.st_size

    range_header = request.META.get('HTTP_RANGE')
    parsed = _parse_range(range_header, size) if range_header else IGNORE

    if parsed == UNSATISFIABLE:
        response = HttpResponse(status=416)
        response.headers['Content-Range'] = f'bytes */{size}'
        response.headers['Accept-Ranges'] = 'bytes'
        return response

    if hasattr(request, 'scope'):
        # Daphne/runserver usa ASGI. Manter o iterador síncrono em WSGI,
        # onde o caminho inverso também causaria buffering integral.
        start, end = (0, size - 1) if parsed == IGNORE else parsed
        length = end - start + 1
        response = StreamingHttpResponse(
            _AsyncFileChunks(open(fullpath, 'rb'), start, length),
            content_type=content_type,
            status=200 if parsed == IGNORE else 206,
        )
        response.headers['Content-Length'] = str(length)
        if parsed != IGNORE:
            response.headers['Content-Range'] = f'bytes {start}-{end}/{size}'
    elif parsed == IGNORE:
        response = FileResponse(open(fullpath, 'rb'), content_type=content_type)
        response.headers['Content-Length'] = str(size)
    else:
        start, end = parsed
        length = end - start + 1
        response = StreamingHttpResponse(
            _file_chunks(open(fullpath, 'rb'), start, length),
            content_type=content_type,
            status=206,
        )
        response.headers['Content-Length'] = str(length)
        response.headers['Content-Range'] = f'bytes {start}-{end}/{size}'

    # é este cabeçalho que diz ao <audio> "pode buscar à vontade"
    response.headers['Accept-Ranges'] = 'bytes'
    response.headers['Last-Modified'] = http_date(statobj.st_mtime)
    if encoding:
        response.headers['Content-Encoding'] = encoding
    return response


def media_urlpatterns(media_url, document_root):
    """`static()` do Django, mas apontando pra view acima."""
    import re as _re

    from django.urls import re_path

    if not media_url:
        return []
    if media_url.startswith(('http://', 'https://')):
        return []   # mídia em outro host: não é conosco

    prefix = _re.escape(media_url.lstrip('/'))
    return [
        re_path(
            r'^%s(?P<path>.*)$' % prefix,
            serve_with_ranges,
            {'document_root': document_root},
        )
    ]

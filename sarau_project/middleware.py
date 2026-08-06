"""Middlewares do projeto."""
from django.middleware.gzip import GZipMiddleware

# Formatos que já nascem comprimidos. Passar gzip por cima gasta CPU e não
# encolhe nada — no caso de áudio, ainda quebra a busca (ver abaixo).
UNCOMPRESSIBLE_PREFIXES = ('audio/', 'video/', 'image/')
UNCOMPRESSIBLE_TYPES = {
    'application/zip', 'application/gzip', 'application/x-gzip',
    'application/octet-stream', 'application/pdf',
    'application/x-7z-compressed', 'application/x-rar-compressed',
}


class SmartGZipMiddleware(GZipMiddleware):
    """GZip, menos em mídia.

    O `GZipMiddleware` do Django comprime **qualquer** resposta, inclusive
    um `.wav` de 30 MB. Ao fazer isso ele troca o `Content-Length` por
    `Transfer-Encoding: chunked` e adiciona `Content-Encoding: gzip` — e aí
    o `<audio>` perde o tamanho do arquivo e a noção de onde cada byte
    está, o que inutiliza `Range` e, por tabela, a busca na faixa.

    Era metade do bug de "clico na waveform e a música reinicia": mesmo
    depois de ensinar o servidor de mídia a responder `206`, o gzip
    desmanchava o range logo em seguida.
    """

    def process_response(self, request, response):
        # resposta parcial (206) ou que anuncia range: comprimir aqui
        # invalidaria os offsets que o cliente acabou de pedir
        if response.status_code == 206 or response.has_header('Content-Range'):
            return response
        if response.get('Accept-Ranges', '') == 'bytes':
            return response

        content_type = (response.headers.get('Content-Type') or '').split(';')[0].strip().lower()
        if content_type.startswith(UNCOMPRESSIBLE_PREFIXES) or content_type in UNCOMPRESSIBLE_TYPES:
            return response

        return super().process_response(request, response)

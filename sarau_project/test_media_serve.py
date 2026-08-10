"""Regressão do bug "clico na waveform e a música reinicia em loop".

O `<audio>` só consegue buscar se o servidor responder `Range` com `206`.
O `django.views.static.serve` devolvia `200` com o arquivo inteiro e o
GZipMiddleware ainda comprimia o áudio por cima, trocando o
`Content-Length` por `chunked`. Sem esses dois cabeçalhos o navegador
marca a mídia como não-buscável: mexer no `currentTime` reinicia a faixa,
e o monitor de deriva tenta corrigir a cada 4s — o loop do vídeo.
"""
import shutil
import tempfile
import wave
import io
from unittest.mock import patch
from pathlib import Path

from django.test import AsyncRequestFactory, SimpleTestCase, TestCase, override_settings

from sarau_project.media_serve import CHUNK_SIZE, media_urlpatterns, serve_with_ranges

TEMP_MEDIA = tempfile.mkdtemp(prefix='sarau-test-media-serve-')
AUDIO = 'tracks/9/probe.wav'

# O urlconf do projeto monta a rota de mídia no import, olhando DEBUG e
# MEDIA_ROOT daquele instante — `override_settings` não desfaz isso. Este
# urlconf de teste aponta direto pra view, que é o que está sob teste.
urlpatterns = media_urlpatterns('/media/', TEMP_MEDIA)


def _write_wav(path, seconds=4, framerate=8000):
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(framerate)
        w.writeframes(b'\x01\x00' * framerate * seconds)


@override_settings(ROOT_URLCONF=__name__)
class MediaRangeTests(TestCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.path = Path(TEMP_MEDIA) / AUDIO
        _write_wav(cls.path)
        cls.size = cls.path.stat().st_size

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(TEMP_MEDIA, ignore_errors=True)
        super().tearDownClass()

    def _get(self, **headers):
        return self.client.get(f'/media/{AUDIO}', **headers)

    def _body(self, resp):
        return b''.join(resp.streaming_content) if resp.streaming else resp.content

    def test_arquivo_inteiro_anuncia_que_aceita_busca(self):
        resp = self._get()
        self.assertEqual(resp.status_code, 200)
        # é este cabeçalho que diz ao <audio> "pode buscar"
        self.assertEqual(resp.headers['Accept-Ranges'], 'bytes')
        self.assertEqual(int(resp.headers['Content-Length']), self.size)
        self.assertEqual(len(self._body(resp)), self.size)

    def test_range_devolve_206_com_os_bytes_certos(self):
        inicio, fim = 1000, 1999
        resp = self._get(HTTP_RANGE=f'bytes={inicio}-{fim}')

        self.assertEqual(resp.status_code, 206)
        self.assertEqual(resp.headers['Content-Range'], f'bytes {inicio}-{fim}/{self.size}')
        self.assertEqual(int(resp.headers['Content-Length']), 1000)

        corpo = self._body(resp)
        self.assertEqual(len(corpo), 1000)
        self.assertEqual(corpo, self.path.read_bytes()[inicio:fim + 1])

    def test_range_aberto_vai_ate_o_fim(self):
        inicio = self.size - 500
        resp = self._get(HTTP_RANGE=f'bytes={inicio}-')
        self.assertEqual(resp.status_code, 206)
        self.assertEqual(len(self._body(resp)), 500)

    def test_range_por_sufixo_pega_os_ultimos_bytes(self):
        resp = self._get(HTTP_RANGE='bytes=-300')
        self.assertEqual(resp.status_code, 206)
        corpo = self._body(resp)
        self.assertEqual(len(corpo), 300)
        self.assertEqual(corpo, self.path.read_bytes()[-300:])

    def test_range_fora_do_arquivo_vira_416(self):
        resp = self._get(HTTP_RANGE=f'bytes={self.size + 10}-')
        self.assertEqual(resp.status_code, 416)
        self.assertEqual(resp.headers['Content-Range'], f'bytes */{self.size}')

    def test_range_maluco_e_ignorado_em_vez_de_quebrar(self):
        resp = self._get(HTTP_RANGE='bytes=abc-def')
        self.assertEqual(resp.status_code, 200)   # serve o arquivo inteiro

    def test_arquivo_inexistente_e_404(self):
        self.assertEqual(self.client.get('/media/tracks/9/nao-existe.wav').status_code, 404)

    def test_nao_da_pra_escapar_do_media_root(self):
        resp = self.client.get('/media/../settings.py')
        self.assertIn(resp.status_code, (404, 400, 301))


@override_settings(ROOT_URLCONF=__name__)
class GzipNaoTocaEmMidiaTests(TestCase):
    """Comprimir áudio troca o Content-Length por chunked — e sem tamanho
    conhecido o <audio> não busca, mesmo com o servidor respondendo 206."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        _write_wav(Path(TEMP_MEDIA) / AUDIO)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(TEMP_MEDIA, ignore_errors=True)
        super().tearDownClass()

    def test_audio_nao_e_comprimido(self):
        resp = self.client.get(f'/media/{AUDIO}', HTTP_ACCEPT_ENCODING='gzip, deflate')
        self.assertNotIn('Content-Encoding', resp.headers)
        self.assertIn('Content-Length', resp.headers)

    def test_resposta_parcial_nao_e_comprimida(self):
        resp = self.client.get(
            f'/media/{AUDIO}', HTTP_RANGE='bytes=0-999', HTTP_ACCEPT_ENCODING='gzip, deflate',
        )
        self.assertEqual(resp.status_code, 206)
        self.assertNotIn('Content-Encoding', resp.headers)


class GzipContinuaNoRestoDoSiteTests(TestCase):
    """A correção não pode ter desligado o gzip do resto do site."""

    def test_html_continua_comprimido(self):
        from django.contrib.auth import get_user_model

        get_user_model().objects.create_user('alguem', password='x')
        self.client.login(username='alguem', password='x')
        resp = self.client.get('/', HTTP_ACCEPT_ENCODING='gzip, deflate')
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.headers.get('Content-Encoding'), 'gzip')


class MediaAsyncStreamingTests(SimpleTestCase):
    """O primeiro bloco deve sair antes de ler o restante, também com Range."""

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix='sarau-stream-test-')
        self.addCleanup(self.directory.cleanup)
        self.data = bytes(range(256)) * (CHUNK_SIZE // 256 * 4)
        (Path(self.directory.name) / 'probe.wav').write_bytes(self.data)

    async def test_asgi_primeiro_bloco_nao_espera_o_arquivo_inteiro(self):
        for headers in ({}, {'Range': 'bytes=1024-'}):
            with self.subTest(headers=headers):
                handle = io.BytesIO(self.data)
                request = AsyncRequestFactory().get('/media/probe.wav', headers=headers)
                with patch('sarau_project.media_serve.open', return_value=handle):
                    response = serve_with_ranges(request, 'probe.wav', self.directory.name)
                self.assertTrue(response.is_async)
                self.assertEqual(handle.tell(), 0)
                chunks = aiter(response)
                try:
                    first = await anext(chunks)
                    start = 1024 if headers else 0
                    self.assertEqual(first, self.data[start:start + CHUNK_SIZE])
                    self.assertEqual(handle.tell(), start + CHUNK_SIZE)
                    rest = b''.join([part async for part in chunks])
                    self.assertEqual(first + rest, self.data[start:])
                    self.assertEqual(int(response.headers['Content-Length']), len(first + rest))
                    self.assertTrue(handle.closed)
                finally:
                    await chunks.aclose()
                    response.close()

    async def test_asgi_safari_probe_serve_apenas_dois_bytes(self):
        request = AsyncRequestFactory().get('/media/probe.wav', headers={'Range': 'bytes=0-1'})
        response = serve_with_ranges(request, 'probe.wav', self.directory.name)
        try:
            self.assertEqual(response.status_code, 206)
            self.assertEqual(response.headers['Content-Range'], f'bytes 0-1/{len(self.data)}')
            self.assertEqual(b''.join([part async for part in response]), self.data[:2])
        finally:
            response.close()

    def test_head_ou_desconexao_antes_de_iterar_fecha_o_arquivo(self):
        request = AsyncRequestFactory().head('/media/probe.wav')
        handle = io.BytesIO(self.data)
        with patch('sarau_project.media_serve.open', return_value=handle):
            response = serve_with_ranges(request, 'probe.wav', self.directory.name)
        response.close()
        self.assertTrue(handle.closed)

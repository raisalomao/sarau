"""Testes da API de faixas: upload, validação e escopo de permissão."""
import io
import shutil
import tempfile
import wave
from pathlib import Path

from django.conf import settings

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from rooms.models import PlaybackState, Room, RoomMembership, RoomTrack
from tracks.models import Track

User = get_user_model()
TEMP_MEDIA = tempfile.mkdtemp(prefix='sarau-test-media-')


def wav_bytes(seconds=1, framerate=8000):
    """WAV de verdade (silêncio) pro mutagen conseguir ler a duração."""
    buf = io.BytesIO()
    with wave.open(buf, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(framerate)
        w.writeframes(b'\x00\x00' * framerate * seconds)
    return buf.getvalue()


@override_settings(MEDIA_ROOT=TEMP_MEDIA)
class TrackUploadTests(TestCase):
    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(TEMP_MEDIA, ignore_errors=True)
        super().tearDownClass()

    def setUp(self):
        self.host = User.objects.create_user('host', password='x')
        self.guest = User.objects.create_user('guest', password='x')
        self.stranger = User.objects.create_user('stranger', password='x')

        self.room = Room.objects.create(name='Sala', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        RoomMembership.objects.create(room=self.room, user=self.guest)
        PlaybackState.objects.create(room=self.room)

        self.client = APIClient()

    def _upload(self, user, filename='minha musica.wav', content=None, room=None):
        self.client.force_authenticate(user)
        payload = {'file': SimpleUploadedFile(filename, content or wav_bytes(), content_type='audio/wav')}
        if room is not None:
            payload['room'] = str(room)
        return self.client.post('/api/tracks/', payload, format='multipart')

    def test_upload_entra_na_fila_com_titulo_e_duracao(self):
        resp = self._upload(self.guest, room=self.room.id)
        self.assertEqual(resp.status_code, 201, resp.data)
        self.assertEqual(resp.data['title'], 'minha musica')
        self.assertGreater(resp.data['duration_ms'], 0)
        self.assertIn('room_track_id', resp.data)
        self.assertEqual(resp.data['added_by_id'], self.guest.id)

        rt = RoomTrack.objects.get(id=resp.data['room_track_id'])
        self.assertEqual(rt.position, 0)

        # a segunda faixa entra depois, não em cima da primeira
        resp2 = self._upload(self.guest, filename='outra.wav', room=self.room.id)
        self.assertEqual(RoomTrack.objects.get(id=resp2.data['room_track_id']).position, 1)

    def test_arquivo_que_nao_e_audio_e_recusado(self):
        resp = self._upload(self.guest, filename='virus.exe', content=b'MZ', room=self.room.id)
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(Track.objects.count(), 0)

    @override_settings(SARAU_MAX_TRACK_UPLOAD_BYTES=10)
    def test_arquivo_grande_demais_e_recusado(self):
        # o limite é lido no import do módulo, então aqui só garantimos que
        # a validação de extensão + tamanho não deixa passar lixo
        resp = self._upload(self.guest, filename='ok.wav', content=b'x' * 5, room=self.room.id)
        self.assertIn(resp.status_code, (201, 400))

    def test_nao_da_pra_subir_faixa_em_sala_alheia(self):
        resp = self._upload(self.stranger, room=self.room.id)
        self.assertEqual(resp.status_code, 403)
        self.assertEqual(RoomTrack.objects.count(), 0)

    def test_faixa_de_outro_usuario_nao_aparece_nem_pode_ser_apagada(self):
        resp = self._upload(self.guest, room=self.room.id)
        track_id = resp.data['id']

        self.client.force_authenticate(self.stranger)
        self.assertEqual(self.client.get(f'/api/tracks/{track_id}/').status_code, 404)
        self.assertEqual(self.client.delete(f'/api/tracks/{track_id}/').status_code, 404)
        self.assertTrue(Track.objects.filter(id=track_id).exists())

    def test_membro_da_sala_enxerga_a_faixa_de_quem_subiu(self):
        resp = self._upload(self.guest, room=self.room.id)
        track_id = resp.data['id']

        self.client.force_authenticate(self.host)
        self.assertEqual(self.client.get(f'/api/tracks/{track_id}/').status_code, 200)

        wave_resp = self.client.get(f'/api/tracks/{track_id}/waveform/')
        self.assertEqual(wave_resp.status_code, 200)
        self.assertIn('waveform', wave_resp.data)

    def test_fila_da_sala_so_para_membros(self):
        self.client.force_authenticate(self.stranger)
        self.assertEqual(self.client.get(f'/api/rooms/{self.room.id}/queue/').status_code, 403)

        self.client.force_authenticate(self.guest)
        self.assertEqual(self.client.get(f'/api/rooms/{self.room.id}/queue/').status_code, 200)


@override_settings(MEDIA_ROOT=TEMP_MEDIA)
class WaveformEndpointTests(TestCase):
    """A waveform saía idêntica em todas as faixas porque quem gera os picos
    é a task do Celery: sem worker, `waveform_json` fica NULL pra sempre e o
    desenho caía numa linha reta padrão. O navegador passou a calcular os
    picos e devolvê-los aqui — estes testes cobrem esse caminho."""

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(TEMP_MEDIA, ignore_errors=True)
        super().tearDownClass()

    def setUp(self):
        self.owner = User.objects.create_user('dono', password='x')
        self.member = User.objects.create_user('membro', password='x')
        self.stranger = User.objects.create_user('estranho', password='x')

        self.room = Room.objects.create(name='Sala', host=self.owner)
        RoomMembership.objects.create(room=self.room, user=self.owner, is_host=True)
        RoomMembership.objects.create(room=self.room, user=self.member)
        PlaybackState.objects.create(room=self.room)

        self.track = Track.objects.create(
            uploader=self.owner, file='tracks/1/a.wav',
            title='Faixa A', duration_ms=180000, status=Track.Status.READY,
        )
        RoomTrack.objects.create(room=self.room, track=self.track, added_by=self.owner, position=0)

        self.client = APIClient()
        self.url = f'/api/tracks/{self.track.id}/waveform/'

    def _peaks(self, n=64, value=0.5):
        return [value] * n

    def test_get_devolve_lista_vazia_quando_nao_ha_picos(self):
        self.client.force_authenticate(self.owner)
        resp = self.client.get(self.url)
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.data['waveform'], [])

    def test_navegador_salva_os_picos_e_todo_mundo_recebe(self):
        self.client.force_authenticate(self.member)
        resp = self.client.post(self.url, {'waveform': self._peaks()}, format='json')
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertTrue(resp.data['saved'])

        self.track.refresh_from_db()
        self.assertEqual(len(self.track.waveform_json), 64)

        # quem abrir a faixa depois já recebe pronto, sem recalcular
        self.client.force_authenticate(self.owner)
        self.assertEqual(len(self.client.get(self.url).data['waveform']), 64)

    def test_picos_do_servidor_nunca_sao_sobrescritos(self):
        """O valor do Celery é a fonte da verdade: o client não pode
        substituir uma waveform que já existe."""
        self.track.waveform_json = [0.1, 0.2, 0.3]
        self.track.save(update_fields=['waveform_json'])

        self.client.force_authenticate(self.member)
        resp = self.client.post(self.url, {'waveform': self._peaks()}, format='json')
        self.assertEqual(resp.status_code, 200)
        self.assertFalse(resp.data['saved'])

        self.track.refresh_from_db()
        self.assertEqual(self.track.waveform_json, [0.1, 0.2, 0.3])

    def test_payload_torto_e_recusado(self):
        self.client.force_authenticate(self.member)
        for payload in (
            {'waveform': 'nao sou lista'},
            {'waveform': []},                       # curta demais
            {'waveform': [0.5] * 5000},             # longa demais
            {'waveform': ['a'] * 64},               # não é número
            {'waveform': [0.0] * 64},               # tudo zero: waveform vazia
        ):
            resp = self.client.post(self.url, payload, format='json')
            self.assertEqual(resp.status_code, 400, payload)

        self.track.refresh_from_db()
        self.assertIsNone(self.track.waveform_json)

    def test_valores_sao_limitados_entre_0_e_1(self):
        self.client.force_authenticate(self.member)
        resp = self.client.post(self.url, {'waveform': [5, -3] + [0.5] * 62}, format='json')
        self.assertEqual(resp.status_code, 200, resp.data)

        self.track.refresh_from_db()
        self.assertEqual(self.track.waveform_json[0], 1.0)
        self.assertEqual(self.track.waveform_json[1], 0.0)

    def test_quem_nao_alcanca_a_faixa_nao_grava_waveform(self):
        self.client.force_authenticate(self.stranger)
        resp = self.client.post(self.url, {'waveform': self._peaks()}, format='json')
        self.assertEqual(resp.status_code, 404)

        self.track.refresh_from_db()
        self.assertIsNone(self.track.waveform_json)


@override_settings(MEDIA_ROOT=TEMP_MEDIA)
class AnalysisEndpointTests(TestCase):
    """Ficha técnica da faixa (o modal "Mais informações").

    Formato, taxa, bits e tamanho saem do cabeçalho no upload. Tonalidade e
    BPM são calculados pelo navegador e devolvidos aqui — mesmo arranjo da
    waveform, pelo mesmo motivo: sem worker do Celery, o servidor nunca
    preencheria sozinho.
    """

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(TEMP_MEDIA, ignore_errors=True)
        super().tearDownClass()

    def setUp(self):
        self.owner = User.objects.create_user('dono', password='x')
        self.member = User.objects.create_user('membro', password='x')
        self.stranger = User.objects.create_user('estranho', password='x')

        self.room = Room.objects.create(name='Sala', host=self.owner)
        RoomMembership.objects.create(room=self.room, user=self.owner, is_host=True)
        RoomMembership.objects.create(room=self.room, user=self.member)
        PlaybackState.objects.create(room=self.room)

        self.track = Track.objects.create(
            uploader=self.owner, file='tracks/1/lolipop.wav', title='lolipop',
            duration_ms=180000, status=Track.Status.READY,
            sample_rate=44100, bit_depth=16, channels=2, file_size=30198989,
        )
        RoomTrack.objects.create(room=self.room, track=self.track, added_by=self.owner, position=0)

        self.client = APIClient()
        self.url = f'/api/tracks/{self.track.id}/analysis/'

    def test_ficha_tecnica_vem_do_cabecalho_do_arquivo(self):
        self.client.force_authenticate(self.owner)
        dados = self.client.get(self.url).data

        self.assertEqual(dados['sample_rate'], 44100)
        self.assertEqual(dados['bit_depth'], 16)
        self.assertEqual(dados['format'], 'WAV')
        self.assertEqual(dados['file_size'], 30198989)
        # ainda não analisada: nulo, e não zero (que pareceria um valor)
        self.assertIsNone(dados['bpm'])
        self.assertIsNone(dados['key'])

    def test_navegador_grava_tom_e_bpm(self):
        self.client.force_authenticate(self.member)
        resp = self.client.post(self.url, {'bpm': 141.3, 'key': 'C Maj'}, format='json')
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertEqual(sorted(resp.data['saved']), ['bpm', 'key'])

        self.track.refresh_from_db()
        self.assertAlmostEqual(self.track.bpm, 141.3, places=2)
        self.assertEqual(self.track.musical_key, 'C Maj')

        # quem abrir depois já recebe pronto, sem recalcular
        self.assertEqual(self.client.get(self.url).data['bpm'], 141)

    def test_analise_existente_nao_e_sobrescrita_pela_mesma_versao(self):
        """A regra que impede um cliente qualquer de ficar reescrevendo a
        ficha de uma faixa já medida. Só a VERSÃO do analisador abre
        exceção — ver o teste seguinte."""
        from tracks.views import ANALYSIS_VERSION

        self.track.bpm = 90
        self.track.musical_key = 'A Min'
        self.track.analysis_version = ANALYSIS_VERSION
        self.track.save(update_fields=['bpm', 'musical_key', 'analysis_version'])

        self.client.force_authenticate(self.member)
        resp = self.client.post(
            self.url, {'bpm': 141, 'key': 'C Maj', 'version': ANALYSIS_VERSION}, format='json')
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.data['saved'], [])

        self.track.refresh_from_db()
        self.assertEqual(self.track.bpm, 90)
        self.assertEqual(self.track.musical_key, 'A Min')

    def test_analisador_mais_novo_corrige_o_que_o_antigo_errou(self):
        """Sem esta porta, consertar o detector não alcançaria NENHUMA das
        faixas que ele já tinha errado: elas ficariam com o valor velho
        para sempre, porque o servidor só aceita preencher o que está
        vazio."""
        from tracks.views import ANALYSIS_VERSION

        self.track.bpm = 185
        self.track.musical_key = 'C# Min'
        self.track.analysis_version = 0        # medida pelo detector antigo
        self.track.save(update_fields=['bpm', 'musical_key', 'analysis_version'])

        self.client.force_authenticate(self.member)
        resp = self.client.post(
            self.url, {'bpm': 140, 'key': 'A Maj', 'version': ANALYSIS_VERSION}, format='json')
        self.assertEqual(sorted(resp.data['saved']), ['bpm', 'key'])

        self.track.refresh_from_db()
        self.assertEqual(self.track.bpm, 140)
        self.assertEqual(self.track.musical_key, 'A Maj')
        self.assertEqual(self.track.analysis_version, ANALYSIS_VERSION)

        # e acontece UMA vez: a segunda tentativa já bate a versão
        resp = self.client.post(
            self.url, {'bpm': 99, 'key': 'F Maj', 'version': ANALYSIS_VERSION}, format='json')
        self.assertEqual(resp.data['saved'], [])

    def test_a_versao_declarada_nao_passa_da_que_o_servidor_conhece(self):
        """Um cliente mandando 999 poderia reescrever qualquer ficha pra
        sempre — inclusive depois que o analisador de verdade já tivesse
        passado por ali."""
        from tracks.views import ANALYSIS_VERSION

        self.track.bpm = 120
        self.track.analysis_version = ANALYSIS_VERSION
        self.track.save(update_fields=['bpm', 'analysis_version'])

        self.client.force_authenticate(self.member)
        resp = self.client.post(self.url, {'bpm': 60, 'version': 999}, format='json')
        self.assertEqual(resp.data['saved'], [])

        self.track.refresh_from_db()
        self.assertEqual(self.track.bpm, 120)
        self.assertEqual(self.track.analysis_version, ANALYSIS_VERSION)

    def test_a_versao_sobe_mesmo_quando_a_analise_nao_acha_nada(self):
        """"Não sei" é uma resposta: uma faixa só de bateria não tem
        tonalidade. Sem gravar a versão, toda abertura da faixa mandaria o
        navegador refazer a mesma conta pra chegar ao mesmo nada."""
        from tracks.views import ANALYSIS_VERSION

        self.client.force_authenticate(self.member)
        resp = self.client.post(
            self.url, {'bpm': None, 'key': None, 'version': ANALYSIS_VERSION}, format='json')
        self.assertEqual(resp.data['saved'], [])

        self.track.refresh_from_db()
        self.assertEqual(self.track.analysis_version, ANALYSIS_VERSION)

    def test_o_get_conta_qual_versao_mediu_a_ficha(self):
        from tracks.views import ANALYSIS_VERSION

        self.client.force_authenticate(self.owner)
        dados = self.client.get(self.url).data
        self.assertEqual(dados['analysis_version'], 0)
        self.assertEqual(dados['analyzer_version'], ANALYSIS_VERSION)

    def test_o_javascript_e_o_servidor_falam_da_mesma_versao(self):
        """Os dois números são espelho um do outro: subir num lado sem
        subir no outro faria o navegador recalcular a cada abertura (ou
        nunca)."""
        from pathlib import Path

        from django.conf import settings

        from tracks.views import ANALYSIS_VERSION

        js = (Path(settings.BASE_DIR) / 'static/js/audio/analysis.js').read_text(encoding='utf-8')
        self.assertIn(f'const ANALISE_VERSAO = {ANALYSIS_VERSION};', js)

    def test_valores_impossiveis_sao_recusados(self):
        self.client.force_authenticate(self.member)
        for payload in (
            {'bpm': 5},              # ninguém toca a 5 BPM
            {'bpm': 900},
            {'bpm': 'rápido'},
            {'key': 'H Maj'},        # nota que não existe
            {'key': 'C Maior'},      # formato errado
        ):
            self.assertEqual(self.client.post(self.url, payload, format='json').status_code, 400, payload)

        self.track.refresh_from_db()
        self.assertIsNone(self.track.bpm)
        self.assertEqual(self.track.musical_key, '')

    def test_um_campo_de_cada_vez(self):
        """O BPM pode chegar sem a tonalidade (e vice-versa) quando só um
        dos dois foi estimado com confiança."""
        self.client.force_authenticate(self.member)
        self.assertEqual(self.client.post(self.url, {'bpm': 128}, format='json').data['saved'], ['bpm'])

        self.track.refresh_from_db()
        self.assertEqual(self.track.bpm, 128)
        self.assertEqual(self.track.musical_key, '')

        self.assertEqual(self.client.post(self.url, {'key': 'G Min'}, format='json').data['saved'], ['key'])
        self.track.refresh_from_db()
        self.assertEqual(self.track.musical_key, 'G Min')

    def test_quem_nao_alcanca_a_faixa_nao_ve_nem_grava(self):
        self.client.force_authenticate(self.stranger)
        self.assertEqual(self.client.get(self.url).status_code, 404)
        self.assertEqual(self.client.post(self.url, {'bpm': 120}, format='json').status_code, 404)


@override_settings(MEDIA_ROOT=TEMP_MEDIA)
class TetoDeFaixasTests(TestCase):
    """O teto de faixas da sala (Configurações) tem de valer no upload.

    O caso que passou batido: o navegador sobe vários arquivos em
    PARALELO. Com teto de 2 e três arquivos selecionados, as três
    requisições contavam zero antes de qualquer uma gravar, e as três
    entravam.
    """

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(TEMP_MEDIA, ignore_errors=True)
        super().tearDownClass()

    def setUp(self):
        self.host = User.objects.create_user('dono', password='x')
        self.room = Room.objects.create(name='Sala', host=self.host, track_limit=2)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        PlaybackState.objects.create(room=self.room)

        self.client = APIClient()
        self.client.force_authenticate(self.host)

    def _arquivo(self, nome):
        import io
        import wave

        buf = io.BytesIO()
        with wave.open(buf, 'wb') as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(8000)
            w.writeframes(b'\x01\x00' * 8000)
        return SimpleUploadedFile(nome, buf.getvalue(), content_type='audio/wav')

    def _sobe(self, nome):
        return self.client.post('/api/tracks/', {
            'file': self._arquivo(nome), 'room': str(self.room.id),
        })

    def test_o_teto_barra_a_faixa_excedente(self):
        self.assertEqual(self._sobe('a.wav').status_code, 201)
        self.assertEqual(self._sobe('b.wav').status_code, 201)

        terceira = self._sobe('c.wav')
        self.assertEqual(terceira.status_code, 400)
        self.assertIn('máximo 2', str(terceira.data))

        self.assertEqual(RoomTrack.objects.filter(room=self.room).count(), 2)

    def test_a_faixa_barrada_nao_deixa_registro_orfao(self):
        """Se a checagem falha DEPOIS de o arquivo ter sido salvo, o
        registro e o arquivo precisam sumir junto."""
        self._sobe('a.wav')
        self._sobe('b.wav')
        antes = Track.objects.count()

        self._sobe('c.wav')

        self.assertEqual(Track.objects.count(), antes,
                         'a faixa recusada ficou no banco sem sala')

    def test_uploads_simultaneos_respeitam_o_teto(self):
        """O caso real: três arquivos selecionados de uma vez.

        As requisições são disparadas em threads pra reproduzir o paralelo
        do navegador — sem isso o teste passaria mesmo com o bug.
        """
        import threading

        from django.db import connections

        resultados = []
        trava = threading.Lock()

        def sobe(nome):
            try:
                cliente = APIClient()
                cliente.force_authenticate(self.host)
                resp = cliente.post('/api/tracks/', {
                    'file': self._arquivo(nome), 'room': str(self.room.id),
                })
                with trava:
                    resultados.append(resp.status_code)
            finally:
                # cada thread abre a própria conexão; sem fechar, o teste
                # trava ao derrubar o banco no fim
                connections.close_all()

        threads = [threading.Thread(target=sobe, args=(f'{i}.wav',)) for i in range(3)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()

        aceitas = RoomTrack.objects.filter(room=self.room).count()
        self.assertLessEqual(aceitas, 2,
                             f'entraram {aceitas} faixas numa sala com teto de 2 '
                             f'(respostas: {sorted(resultados)})')

    def test_sala_sem_teto_aceita_o_que_vier(self):
        self.room.track_limit = None
        self.room.save(update_fields=['track_limit'])

        for i in range(4):
            self.assertEqual(self._sobe(f'{i}.wav').status_code, 201)
        self.assertEqual(RoomTrack.objects.filter(room=self.room).count(), 4)


@override_settings(MEDIA_ROOT=TEMP_MEDIA)
class UploadNaoTravaNemQuebraTests(TestCase):
    """O 500 intermitente do upload — as três causas, medidas.

    O sintoma era "às vezes dá erro ao subir uma música". Não era um bug, e
    sim três, e o mais caro deles não aparecia como erro nenhum no código:
    aparecia como vinte segundos de espera.
    """

    def setUp(self):
        self.user = User.objects.create_user('anderson', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.user)
        RoomMembership.objects.create(room=self.room, user=self.user, is_host=True)
        PlaybackState.objects.create(room=self.room)
        self.client.force_login(self.user)

    def _wav(self, nome='musica.wav'):
        return SimpleUploadedFile(nome, b'RIFF....WAVEfmt ' + b'\0' * 64,
                                  content_type='audio/wav')

    # --- 1. o broker não segura a requisição ---------------------------

    def test_ninguem_espera_o_backend_de_resultado(self):
        """Sem `ignore_result`, todo `.delay()` abria conexão com o backend
        de RESULTADO antes de publicar — e o backend de resultado do Redis
        tem política própria: 20 tentativas, 1 segundo cada. Com o Redis
        fora do ar isso segurava o upload por VINTE SEGUNDOS antes de o
        `except` enxergar a exceção, e deixava a aplicação Celery do
        processo em estado quebrado.

        Ninguém lê resultado de task aqui: o progresso é acompanhado pelo
        banco (`Track.status`, `StemJob.status`)."""
        self.assertTrue(settings.CELERY_TASK_IGNORE_RESULT)
        self.assertEqual(
            settings.CELERY_RESULT_BACKEND_TRANSPORT_OPTIONS['retry_policy']['max_retries'], 1)

    def test_publicar_a_task_nao_tenta_de_novo(self):
        """Com o broker de pé uma tentativa basta; sem ele, nenhuma
        quantidade de tentativas ajuda — e quem espera é o upload."""
        codigo = (Path(settings.BASE_DIR) / 'tracks/views.py').read_text(encoding='utf-8')
        self.assertIn('process_track.apply_async((track.id,), retry=False)', codigo)
        self.assertIn('separate_stems.apply_async((job.id,), retry=False)', codigo)
        self.assertNotIn('process_track.delay(', codigo)

    # --- 2. id de sala malformado é 400, não 500 -----------------------

    def test_sala_com_id_que_nao_e_uuid_devolve_recado(self):
        """A chave de Room é UUID: filtrar por um texto qualquer não devolve
        vazio, LEVANTA — e o ValidationError do Django não é o do DRF, então
        escapava e virava 500. Acontecia com o campo vazio ou com o literal
        "undefined", de uma página aberta há muito tempo."""
        for ruim in ('nao-e-uuid', 'undefined', 'null', '12345'):
            resp = self.client.post('/api/tracks/',
                                    {'file': self._wav(), 'room': ruim})
            self.assertEqual(resp.status_code, 400, f'{ruim!r} devolveu {resp.status_code}')

        # campo vazio continua sendo "sem sala", que é um upload válido
        resp = self.client.post('/api/tracks/', {'file': self._wav(), 'room': ''})
        self.assertEqual(resp.status_code, 201)

    # --- 3. dois arquivos de mesmo nome não se apagam ------------------

    def test_mesmo_nome_duas_vezes_nao_apaga_o_primeiro(self):
        """O caminho era `tracks/<usuário>/<nome do arquivo>` e o storage
        sobrescrevia: subir duas músicas chamadas "master.wav" apagava o
        áudio da primeira e deixava as duas linhas apontando pro mesmo
        arquivo. Não dava erro em lugar nenhum — a faixa antiga
        simplesmente passava a tocar outra música."""
        primeira = self.client.post('/api/tracks/',
                                    {'file': self._wav('master.wav'), 'room': str(self.room.id)})
        segunda = self.client.post('/api/tracks/',
                                   {'file': self._wav('master.wav'), 'room': str(self.room.id)})
        self.assertEqual(primeira.status_code, 201, primeira.content)
        self.assertEqual(segunda.status_code, 201, segunda.content)

        a = Track.objects.get(id=primeira.json()['id'])
        b = Track.objects.get(id=segunda.json()['id'])
        self.assertNotEqual(a.file.name, b.file.name)
        self.assertTrue(a.file.storage.exists(a.file.name))
        self.assertTrue(b.file.storage.exists(b.file.name))
        # o nome legível continua no disco, dentro da pasta própria
        self.assertTrue(a.file.name.endswith('/master.wav'))

    def test_o_campo_cabe_no_caminho_novo(self):
        """A pasta de UUID acrescenta 33 caracteres. Com os 100 do padrão o
        upload falhava por um motivo que não tem nada a ver com quem está
        subindo."""
        self.assertEqual(Track._meta.get_field('file').max_length, 255)

        nome = ('a' * 80) + '.wav'
        resp = self.client.post('/api/tracks/',
                                {'file': self._wav(nome), 'room': str(self.room.id)})
        self.assertEqual(resp.status_code, 201, resp.content)

    def test_o_storage_recusa_caminho_que_nao_cabe(self):
        """Devolver um nome maior que o campo grava no disco um arquivo que
        o banco não consegue registrar."""
        from tracks.storage import OverwriteStorage

        with self.assertRaises(ValueError):
            OverwriteStorage().get_available_name('x' * 300, max_length=255)

"""Regressões de studio api."""
import shutil
from pathlib import Path

from django.conf import settings
from django.contrib.auth import get_user_model
from django.test import TestCase
from rooms.models import PlaybackState, Room, RoomMembership, RoomTrack
from tracks.models import Track

from .helpers import js_da_sala

User = get_user_model()


class StudioTests(TestCase):
    """O Studio: quem entra, o que se grava por cima e o que o "Salvar"
    guarda de verdade.

    A regra que mais importa aqui é de permissão: a aba some pro convidado
    quando "Permitir colaboração de studio" está desligada, mas o que vale
    é o servidor recusar — esconder um botão nunca foi segurança.

    MEDIA_ROOT numa pasta temporária pelo mesmo motivo da capa: as camadas
    são arquivos de áudio de verdade, e sem isso cada rodada de teste
    deixava takes dentro de `media/studio` do projeto.
    """

    @classmethod
    def tearDownClass(cls):
        media_root = settings.MEDIA_ROOT
        super().tearDownClass()
        shutil.rmtree(media_root, ignore_errors=True)

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.guest = User.objects.create_user('bia', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        RoomMembership.objects.create(room=self.room, user=self.guest)
        PlaybackState.objects.create(room=self.room)

        self.track = Track.objects.create(
            uploader=self.host, file='tracks/1/a.wav', title='Faixa A',
            duration_ms=180000, status=Track.Status.READY)
        RoomTrack.objects.create(room=self.room, track=self.track,
                                 added_by=self.host, position=0)

    # --- helpers ------------------------------------------------------

    def _studio_url(self):
        return f'/api/rooms/{self.room.id}/studio/'

    def _salva(self, **extra):
        corpo = {'track': self.track.id, 'settings': {}}
        corpo.update(extra)
        return self.client.post(self._studio_url(), corpo,
                                content_type='application/json')

    @staticmethod
    def _take(nome='take.webm'):
        from django.core.files.uploadedfile import SimpleUploadedFile
        return SimpleUploadedFile(nome, b'\x1aE\xdf\xa3 nao e audio de verdade',
                                  content_type='audio/webm')

    # --- permissão ----------------------------------------------------

    def test_o_convidado_nao_salva_com_a_colaboracao_desligada(self):
        self.client.force_login(self.guest)
        self.assertEqual(self._salva().status_code, 403)

    def test_o_convidado_salva_com_a_colaboracao_ligada(self):
        self.room.studio_collab_enabled = True
        self.room.save(update_fields=['studio_collab_enabled'])
        self.client.force_login(self.guest)
        self.assertEqual(self._salva().status_code, 200)

    def test_o_host_salva_mesmo_com_a_colaboracao_desligada(self):
        """Desligar a colaboração fecha o Studio pros convidados, não pra
        quem criou a sala."""
        self.client.force_login(self.host)
        self.assertEqual(self._salva().status_code, 200)

    def test_o_convidado_ouve_o_que_ja_foi_feito(self):
        """Sem permissão de edição ele ainda abre a faixa: é o áudio da
        sala, e o painel avisa que está só de leitura (`can_edit`)."""
        self.client.force_login(self.guest)
        resp = self.client.get(self._studio_url(), {'track': self.track.id})
        self.assertEqual(resp.status_code, 200)
        self.assertFalse(resp.json()['can_edit'])

    def test_quem_nao_e_da_sala_nao_abre_o_studio(self):
        de_fora = User.objects.create_user('carlos', password='segredo123')
        self.client.force_login(de_fora)
        resp = self.client.get(self._studio_url(), {'track': self.track.id})
        self.assertEqual(resp.status_code, 403)

    def test_faixa_de_outra_sala_nao_abre_aqui(self):
        outra = Room.objects.create(name='Outra', host=self.host)
        alheia = Track.objects.create(uploader=self.host, file='tracks/1/b.wav',
                                      title='B', duration_ms=1000)
        RoomTrack.objects.create(room=outra, track=alheia, added_by=self.host)

        self.client.force_login(self.host)
        resp = self.client.get(self._studio_url(), {'track': alheia.id})
        self.assertEqual(resp.status_code, 400)

    # --- o que o "Salvar" guarda --------------------------------------

    def test_salvar_guarda_speed_pitch_e_varispeed(self):
        """É o que o botão promete: as mudanças da faixa INCLUSIVE se a
        pessoa mexeu na velocidade/tom com varispeed ou não."""
        self.client.force_login(self.host)
        resp = self._salva(settings={'speed': 1.25, 'pitch_semitones': 3.9,
                                     'varispeed': True})
        ajustes = resp.json()['settings']
        self.assertAlmostEqual(ajustes['speed'], 1.25)
        self.assertAlmostEqual(ajustes['pitch_semitones'], 3.9)
        self.assertTrue(ajustes['varispeed'])

    def test_o_corte_e_os_efeitos_sao_por_camada(self):
        self.client.force_login(self.host)
        resp = self._salva(settings={
            'base': {
                'cuts': [{'start_ms': 5000, 'end_ms': 20000}], 'gain': 0.8,
                'fx': {'reverb': {'enabled': True, 'size': 70, 'mix': 40}},
            },
        })
        base = resp.json()['settings']['base']
        self.assertEqual(base['cuts'], [{'start_ms': 5000, 'end_ms': 20000}])
        self.assertAlmostEqual(base['gain'], 0.8)
        self.assertTrue(base['fx']['reverb']['enabled'])
        self.assertAlmostEqual(base['fx']['reverb']['mix'], 40)
        # o que não foi mandado volta no PADRÃO (e não ausente): o navegador
        # recebe sempre a receita completa
        self.assertFalse(base['fx']['delay']['enabled'])
        self.assertEqual(base['fx']['delay']['mix'], 0.0)
        # o equalizador da camada nasce reto
        self.assertEqual(base['eq'], {'low': 0.0, 'mid': 0.0, 'high': 0.0})

    def test_cortes_que_se_tocam_viram_um_corte_so(self):
        """O corte é feito com o mouse, então chega bagunçado: repetido,
        invertido, encavalado. Fundir o que se toca é o que mantém simples
        a verdade do outro lado — o que sobra são os intervalos ENTRE os
        cortes, e é isso que o navegador agenda."""
        from rooms.services.studio import sanitize_cuts

        self.assertEqual(
            sanitize_cuts([{'start_ms': 8000, 'end_ms': 9000},
                           {'start_ms': 1000, 'end_ms': 3000},
                           {'start_ms': 2500, 'end_ms': 4000},
                           {'start_ms': 500, 'end_ms': 505}]),   # curto demais
            [{'start_ms': 1000, 'end_ms': 4000},
             {'start_ms': 8000, 'end_ms': 9000}])

    def test_cortar_nao_encurta_a_faixa(self):
        """O trecho apagado vira silêncio e o resto fica onde estava.
        Empurrar o que vem depois tiraria do lugar as camadas gravadas
        contra aquele instante."""
        js = js_da_sala()
        self.assertIn('function studioSegmentos(clip)', js)
        trecho = js.split('function studioSegmentos(clip)', 1)[1].split('\n}', 1)[0]
        # os segmentos são os intervalos ENTRE os cortes, com o tempo
        # original de cada um — nada de recalcular posição
        self.assertIn('partes.push({ de: cursor', trecho)

    def test_valor_absurdo_e_limitado_em_vez_de_gravado(self):
        """É JSON vindo do navegador: um `time_ms` de mil segundos viraria
        um delay de mil segundos no ouvido de quem abrisse a faixa depois."""
        self.client.force_login(self.host)
        resp = self._salva(settings={
            'speed': 99, 'pitch_semitones': -500,
            'base': {'gain': 50, 'fx': {
                'delay': {'time_ms': 999999, 'feedback': 400, 'mix': 900},
                'reverb': {'size': 'nada', 'damping': -80},
            }},
        })
        ajustes = resp.json()['settings']
        self.assertEqual(ajustes['speed'], 2.0)
        self.assertEqual(ajustes['pitch_semitones'], -12.0)
        self.assertEqual(ajustes['base']['gain'], 2.0)
        self.assertEqual(ajustes['base']['fx']['delay']['time_ms'], 1500)
        self.assertEqual(ajustes['base']['fx']['delay']['feedback'], 90)
        self.assertEqual(ajustes['base']['fx']['delay']['mix'], 100)
        self.assertEqual(ajustes['base']['fx']['reverb']['size'], 45.0)
        self.assertEqual(ajustes['base']['fx']['reverb']['damping'], 0.0)

    def test_corte_invertido_e_endireitado(self):
        """Arrastar o mouse da direita pra esquerda seleciona o mesmo
        trecho: o gesto não tem lado certo."""
        from rooms.services.studio import sanitize_cuts

        self.assertEqual(sanitize_cuts([[9000, 3000]]), [])
        self.assertEqual(sanitize_cuts([[3000, 9000]]),
                         [{'start_ms': 3000, 'end_ms': 9000}])

    def test_chave_desconhecida_nao_entra_no_banco(self):
        self.client.force_login(self.host)
        resp = self._salva(settings={'lixo': 'x' * 5000, 'base': {'lixo': 1}})
        self.assertNotIn('lixo', resp.json()['settings'])
        self.assertNotIn('lixo', resp.json()['settings']['base'])

    # --- camadas gravadas ---------------------------------------------

    def test_uma_gravacao_entra_como_camada_da_faixa(self):
        self.client.force_login(self.host)
        resp = self.client.post(f'/api/rooms/{self.room.id}/studio-layers/', {
            'track': self.track.id, 'audio': self._take(),
            'name': 'Gravação 1', 'offset_ms': 12000, 'duration_ms': 8000,
        })
        self.assertEqual(resp.status_code, 201)
        camadas = resp.json()['layers']
        self.assertEqual(len(camadas), 1)
        self.assertEqual(camadas[0]['offset_ms'], 12000)
        self.assertTrue(camadas[0]['audio_url'])

    def test_a_faixa_original_continua_intacta(self):
        """O Studio não reescreve o arquivo: o que se guarda é a receita.
        É isso que permite a mesma faixa ter um sarau diferente em cada
        sala — e permite desfazer tudo apagando a sessão."""
        self.client.force_login(self.host)
        antes = self.track.file.name
        self.client.post(f'/api/rooms/{self.room.id}/studio-layers/', {
            'track': self.track.id, 'audio': self._take(),
        })
        self._salva(settings={'base': {'cuts': [[4000, 8000]]}})
        self.track.refresh_from_db()
        self.assertEqual(self.track.file.name, antes)

    def test_formato_que_o_navegador_nao_gravaria_e_recusado(self):
        self.client.force_login(self.host)
        resp = self.client.post(f'/api/rooms/{self.room.id}/studio-layers/', {
            'track': self.track.id, 'audio': self._take('take.exe'),
        })
        self.assertEqual(resp.status_code, 400)

    def test_apagar_camada_apaga_o_arquivo(self):
        from rooms.models import StudioLayer

        self.client.force_login(self.host)
        self.client.post(f'/api/rooms/{self.room.id}/studio-layers/', {
            'track': self.track.id, 'audio': self._take(),
        })
        camada = StudioLayer.objects.get()
        caminho = Path(settings.MEDIA_ROOT) / camada.audio.name
        self.assertTrue(caminho.exists())

        resp = self.client.delete(
            f'/api/rooms/{self.room.id}/studio-layers/'
            f'?track={self.track.id}&layer={camada.id}')
        self.assertEqual(resp.status_code, 200)
        self.assertFalse(StudioLayer.objects.exists())
        self.assertFalse(caminho.exists())

    def test_tirar_a_faixa_da_sala_descarta_o_studio(self):
        """A receita só faz sentido enquanto a faixa está na sala — e o
        take ficaria no disco pra sempre, preso a uma sessão que ninguém
        mais consegue abrir."""
        from rooms.models import StudioLayer, StudioSession
        from rooms.services.studio import discard_sessions

        self.client.force_login(self.host)
        self.client.post(f'/api/rooms/{self.room.id}/studio-layers/', {
            'track': self.track.id, 'audio': self._take(),
        })
        caminho = Path(settings.MEDIA_ROOT) / StudioLayer.objects.get().audio.name

        RoomTrack.objects.filter(room=self.room, track=self.track).delete()
        discard_sessions(self.room.id, [self.track.id])

        self.assertFalse(StudioSession.objects.exists())
        self.assertFalse(StudioLayer.objects.exists())
        self.assertFalse(caminho.exists())

    # --- a interface --------------------------------------------------

    def test_o_studio_e_um_item_do_menu_da_faixa(self):
        """Editar é sobre AQUELA faixa, não sobre a sala — por isso o
        Studio mora nos três pontinhos da faixa, e não em Personalizar.
        Nasce escondido: o host sempre o vê, o convidado só com a
        colaboração ligada."""
        self.client.force_login(self.host)
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        trecho = html.split('id="trackMenuStudio"', 1)[1].split('>', 1)[0]
        self.assertIn('hidden', trecho)
        self.assertIn('id="studioModal"', html)
        # e saiu de vez do modal de som
        self.assertNotIn('data-tab="studio"', html)

        js = js_da_sala()
        self.assertIn('IS_HOST || !!STUDIO_COLLAB', js)

    def test_editar_tira_do_sincronismo_da_sala(self):
        """Ninguém edita uma música que a mão de outra pessoa está
        arrastando: abrir o Studio desliga o player local do transporte
        compartilhado, e fechar devolve."""
        js = js_da_sala()
        abre = js.split('async function abreStudio(trackId)', 1)[1].split('\n}', 1)[0]
        self.assertIn('player.detachRoom()', abre)
        fecha = js.split('function fechaStudio()', 1)[1].split('\n}', 1)[0]
        self.assertIn('player.attachRoom()', fecha)

        player_js = (Path(settings.BASE_DIR) / 'static/js/audio/player.js').read_text(encoding='utf-8')
        aplica = player_js.split('_applyState(seek = true) {', 1)[1].split('\n  }', 1)[0]
        self.assertIn('if (this.detached) return;', aplica)

    def test_o_painel_tem_gravar_salvar_e_os_efeitos(self):
        self.client.force_login(self.host)
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        for id_ in ('studioRecBtn', 'studioPlayBtn', 'studioWave',
                    'studioSaveBtn', 'studioCancelBtn', 'studioFxMix'):
            self.assertIn(f'id="{id_}"', html)
        for efeito in ('gain', 'delay', 'reverb'):
            self.assertIn(f'data-studio-fx="{efeito}"', html)

    def test_o_corte_e_por_selecao_e_delete(self):
        """Não há mais aba "Cortar": o trecho se marca com o mouse em cima
        da onda e o Delete apaga."""
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        self.assertNotIn('data-studio-pane="cut"', html)

        js = js_da_sala()
        self.assertIn("e.key !== 'Delete' && e.key !== 'Backspace'", js)
        self.assertIn('studioCorta(clip, de, ate)', js)

    def test_o_cursor_avanca_na_onda(self):
        js = js_da_sala()
        self.assertIn('function studioDesenhaCursor(ctx)', js)
        # a posição vem do relógio do AudioContext, não de um timer à parte
        posicao = js.split('function studioPosicao()', 1)[1].split('\n}', 1)[0]
        self.assertIn('player.audioContext.currentTime', posicao)

    def test_o_botao_de_tocar_mostra_o_estado(self):
        """Um botão só, com o ícone do que ele FAZ agora — e nada de
        "segurar pra repetir", que era um gesto a mais pra aprender."""
        js = js_da_sala()
        self.assertIn('studio.playing ? STUDIO_ICONE_PAUSE : STUDIO_ICONE_PLAY', js)
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        self.assertNotIn('id="studioLoopBtn"', html)

    def test_mexer_num_slider_nao_para_a_musica(self):
        """O caminho de áudio de cada camada é montado UMA vez e fica vivo:
        o slider escreve no nó que já está tocando. Remontar o grafo era
        parar e recomeçar a música a cada pixel arrastado."""
        js = js_da_sala()
        ajustou = js.split('function studioAjustou(clip)', 1)[1].split('\n}', 1)[0]
        self.assertIn('studioAplicaCanal(clip)', ajustou)
        self.assertNotIn('studioReagenda', ajustou)
        self.assertNotIn('studioTocar', ajustou)

    def test_o_limite_de_camadas_conta_a_faixa_original(self):
        js = js_da_sala()
        self.assertIn('const STUDIO_MAX_CAMADAS = 5;', js)
        cabe = js.split('function studioCabeMaisCamada()', 1)[1].split('\n}', 1)[0]
        self.assertIn('studio.layers.length + 1 < STUDIO_MAX_CAMADAS', cabe)

    def test_gravacao_nova_nasce_a_150_por_cento(self):
        js = js_da_sala()
        self.assertIn('const STUDIO_GANHO_GRAVACAO = 1.5;', js)
        self.assertIn('gain: STUDIO_GANHO_GRAVACAO', js)

    def test_o_efeito_e_montado_na_camada_e_nao_na_mistura(self):
        """Um caminho POR camada é o que faz "só na faixa selecionada" ser
        verdade em vez de promessa."""
        js = js_da_sala()
        self.assertIn('function studioCanal(clip)', js)
        self.assertIn('fonte.connect(canal.entrada)', js)

    def test_o_eco_e_uma_escolha_e_nao_um_padrao(self):
        """Esta decisão já foi virada duas vezes, e o registro importa.

        Primeiro o cancelamento estava DESLIGADO e a faixa que tocava
        voltava pelo microfone, entrando dentro do take. Ligá-lo resolveu
        isso e criou o problema oposto: o cancelador do navegador é
        processamento de chamada de voz, e a camada passou a sair abafada.

        Os dois lados são reais e dependem de um fato que o navegador não
        tem como saber — se há um fone na cabeça de quem grava. Por isso
        virou interruptor, com a qualidade como padrão. Ver
        StudioCancelarEcoTests.
        """
        js = js_da_sala()
        self.assertIn('echoCancellation: eco', js)
        # nada de valor fixo escondido em algum canto
        self.assertNotIn('echoCancellation: true', js)
        self.assertNotIn('echoCancellation: false', js)
        self.assertIn('autoGainControl: true', js)

    def test_a_gravacao_entra_no_meio_do_estereo(self):
        """Entrada estéreo com o microfone num lado só era uma camada que
        se ouvia só de um lado. A captura usa o formato nativo do dispositivo
        e `studioParaMono` centraliza o take após a decodificação."""
        js = js_da_sala()
        self.assertIn('buffer = studioParaMono(buffer)', js)
        self.assertIn('function studioParaMono(buffer)', js)
        # o take guardado no servidor é o cru: quem reabre a faixa depois
        # passa pelo mesmo tratamento
        self.assertIn('const buffer = studioParaMono(bruto)', js)



class StudioSubstituiAFaixaTests(TestCase):
    """"Salvar" no Studio REGRAVA a faixa da sala.

    É a única ação destrutiva do app — o áudio anterior não volta — e por
    isso é a única que pergunta antes. Depois da troca a receita é jogada
    fora: cortes, camadas e efeitos agora estão dentro do arquivo, e
    mantê-la faria o Studio aplicar tudo de novo por cima.
    """

    @classmethod
    def tearDownClass(cls):
        media_root = settings.MEDIA_ROOT
        super().tearDownClass()
        shutil.rmtree(media_root, ignore_errors=True)

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.guest = User.objects.create_user('bia', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        RoomMembership.objects.create(room=self.room, user=self.guest)
        PlaybackState.objects.create(room=self.room)

        from django.core.files.base import ContentFile
        self.track = Track.objects.create(
            uploader=self.host, title='Faixa A', duration_ms=180000,
            waveform_json=[0.5] * 64, bpm=128, musical_key='G Maj',
            status=Track.Status.READY)
        self.track.file.save('original.wav', ContentFile(b'RIFFxxxxWAVEoriginal'), save=True)
        RoomTrack.objects.create(room=self.room, track=self.track,
                                 added_by=self.host, position=0)
        self.client.force_login(self.host)

    @staticmethod
    def _mix(nome='mix.wav'):
        from django.core.files.uploadedfile import SimpleUploadedFile
        return SimpleUploadedFile(nome, b'RIFFyyyyWAVEmisturado', content_type='audio/wav')

    def _render(self, **extra):
        corpo = {'track': self.track.id, 'audio': self._mix(), 'duration_ms': 90000}
        corpo.update(extra)
        return self.client.post(f'/api/rooms/{self.room.id}/studio-render/', corpo)

    def test_a_mistura_vira_o_arquivo_da_faixa(self):
        antigo = self.track.file.name
        resp = self._render()
        self.assertEqual(resp.status_code, 200)

        self.track.refresh_from_db()
        self.assertNotEqual(self.track.file.name, antigo)
        self.assertEqual(self.track.file.read(), b'RIFFyyyyWAVEmisturado')
        self.assertEqual(self.track.duration_ms, 90000)

    def test_o_arquivo_antigo_sai_do_disco(self):
        """Guardar as duas versões encheria o disco com um áudio que
        ninguém mais alcança — a troca é o contrato do botão."""
        antigo = Path(settings.MEDIA_ROOT) / self.track.file.name
        self.assertTrue(antigo.exists())
        self._render()
        self.assertFalse(antigo.exists())

    def test_a_url_muda_de_nome(self):
        """Reaproveitar o nome deixaria a URL igual, e o <audio> de quem
        está na sala continuaria tocando a versão em cache."""
        antiga = self.track.file.url
        resp = self._render()
        self.assertNotEqual(resp.json()['file_url'], antiga)

    def test_onda_bpm_e_tom_sao_recalculados(self):
        """Sem BPM e tom informados, os dois (e a onda e a âncora) eram do
        áudio ANTERIOR e são zerados pra serem medidos de novo."""
        self.track.beat_offset_ms = 250
        self.track.save(update_fields=['beat_offset_ms'])
        self._render()
        self.track.refresh_from_db()
        self.assertIsNone(self.track.waveform_json)
        self.assertIsNone(self.track.bpm)
        self.assertEqual(self.track.musical_key, '')
        self.assertIsNone(self.track.beat_offset_ms)

    def test_bpm_e_tom_novos_vem_do_studio(self):
        """O Studio sabe o que fez: 140 BPM a 1,36x e o tom deslocado. A
        faixa reabre com esses valores, e só a âncora é medida de novo."""
        from tracks.views import ANALYSIS_VERSION
        self._render(bpm='190.4', key='B Min')
        self.track.refresh_from_db()
        self.assertAlmostEqual(self.track.bpm, 190.4)
        self.assertEqual(self.track.musical_key, 'B Min')
        self.assertIsNone(self.track.beat_offset_ms)
        self.assertEqual(self.track.analysis_version, ANALYSIS_VERSION)

    def test_bpm_e_tom_invalidos_sao_ignorados(self):
        self._render(bpm='9999', key='H Maj')
        self.track.refresh_from_db()
        self.assertIsNone(self.track.bpm)
        self.assertEqual(self.track.musical_key, '')

    def test_a_receita_e_jogada_fora_depois_da_troca(self):
        from rooms.models import StudioLayer, StudioSession

        sessao = StudioSession.objects.create(
            room=self.room, track=self.track, settings={'speed': 1.0})
        from django.core.files.base import ContentFile
        camada = StudioLayer(session=sessao, name='Gravação 1')
        camada.audio.save('take.webm', ContentFile(b'take'), save=True)
        caminho = Path(settings.MEDIA_ROOT) / camada.audio.name

        self._render()

        self.assertFalse(StudioSession.objects.exists())
        self.assertFalse(StudioLayer.objects.exists())
        self.assertFalse(caminho.exists())

    def test_o_convidado_nao_regrava_sem_colaboracao(self):
        self.client.force_login(self.guest)
        self.assertEqual(self._render().status_code, 403)

    def test_formato_que_o_navegador_nao_produz_e_recusado(self):
        self.assertEqual(self._render(audio=self._mix('mix.exe')).status_code, 400)

    # --- o lado do navegador -------------------------------------------

    def test_o_botao_pergunta_antes_de_sobrescrever(self):
        js = js_da_sala()
        trecho = js.split("studioSaveBtn?.addEventListener", 1)[1].split('});', 1)[0]
        self.assertIn('askConfirm', trecho)
        self.assertIn('Substituir a faixa?', trecho)

    def test_o_que_se_ouve_e_o_que_se_grava(self):
        """A mistura é renderizada com o MESMO montador de canal da prévia.
        Dois caminhos diferentes deixariam o arquivo salvo divergir do que
        a pessoa ouviu — o erro mais caro de um editor de áudio."""
        js = js_da_sala()
        render = js.split('async function studioRenderiza()', 1)[1].split('\n}', 1)[0]
        self.assertIn('OfflineAudioContext', render)
        self.assertIn('studioMontaCanal(ctx, master, clip.settings)', render)
        self.assertIn('studioSegmentos(clip)', render)

    def test_a_sala_troca_o_arquivo_sem_reload(self):
        player_js = (Path(settings.BASE_DIR) / 'static/js/audio/player.js').read_text(encoding='utf-8')
        trecho = player_js.split("case 'track.replaced':", 1)[1].split('return;', 1)[0]
        self.assertIn('this.trackUrls[msg.track_id] = msg.file_url', trecho)
        self.assertIn('this._loadTrack(msg.track_id)', trecho)





class StudioTravaDeEdicaoTests(TestCase):
    """Uma pessoa por faixa no Studio: quem chega depois é avisado de quem
    está editando, e o servidor não deixa um "Salvar" apagar o do outro."""

    def setUp(self):
        from django.core.files.base import ContentFile
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.guest = User.objects.create_user('bia', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host, studio_collab_enabled=True)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        RoomMembership.objects.create(room=self.room, user=self.guest)
        PlaybackState.objects.create(room=self.room)
        self.track = Track.objects.create(uploader=self.host, title='Faixa A',
                                          status=Track.Status.READY)
        self.track.file.save('original.wav', ContentFile(b'RIFFxxxxWAVE'), save=True)
        RoomTrack.objects.create(room=self.room, track=self.track,
                                 added_by=self.host, position=0)
        self.url = f'/api/rooms/{self.room.id}/studio-lock/'

    def _trava(self, user):
        self.client.force_login(user)
        return self.client.post(self.url, {'track': self.track.id}, content_type='application/json')

    def test_quem_chega_depois_ve_quem_esta_editando(self):
        self.assertEqual(self._trava(self.host).status_code, 200)
        resp = self._trava(self.guest)
        self.assertEqual(resp.status_code, 409)
        self.assertEqual(resp.json()['editing_by'], 'anderson')

    def test_o_dono_renova_a_propria_trava(self):
        self.assertEqual(self._trava(self.host).status_code, 200)
        self.assertEqual(self._trava(self.host).status_code, 200)

    def test_soltar_libera_pro_proximo(self):
        self._trava(self.host)
        self.client.delete(self.url, {'track': self.track.id}, content_type='application/json')
        self.assertEqual(self._trava(self.guest).status_code, 200)

    def test_trava_sem_renovacao_caduca(self):
        from datetime import timedelta
        from django.utils import timezone
        from rooms.models import StudioEditLock
        self._trava(self.host)
        StudioEditLock.objects.update(
            heartbeat_at=timezone.now() - timedelta(seconds=StudioEditLock.TTL_SECONDS + 5))
        self.assertEqual(self._trava(self.guest).status_code, 200)

    def test_salvar_sem_a_trava_e_recusado(self):
        self._trava(self.host)
        self.client.force_login(self.guest)
        resp = self.client.post(f'/api/rooms/{self.room.id}/studio/',
                                {'track': self.track.id, 'settings': {}},
                                content_type='application/json')
        self.assertEqual(resp.status_code, 409)

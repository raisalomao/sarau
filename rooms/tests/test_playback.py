"""Regressões de playback."""
from pathlib import Path

from django.conf import settings
from django.contrib.auth import get_user_model
from django.test import TestCase, TransactionTestCase
from rooms.models import PlaybackState, Room, RoomMembership, RoomTrack
from tracks.models import Track

from .helpers import css_bundle, js_da_sala

User = get_user_model()


class PitchTests(TestCase):
    """O Pitch era um valor sincronizado que não mexia no áudio. Agora tem
    um phase vocoder de verdade rodando em AudioWorklet."""

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        PlaybackState.objects.create(room=self.room)
        self.client.force_login(self.host)

    def test_o_worklet_e_entregue_ao_navegador(self):
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        self.assertIn('pitchWorkletUrl', html)
        self.assertIn('js/audio/worklets/pitch_shifter.js', html)

    def test_o_arquivo_do_worklet_existe_e_registra_o_processor(self):
        corpo = (Path(settings.BASE_DIR) / 'static/js/audio/worklets/pitch_shifter.js').read_text(encoding='utf-8')
        self.assertIn("registerProcessor('sarau-pitch-shifter'", corpo)
        self.assertIn('pitchRatio', corpo)

    def test_o_player_liga_o_pitch_no_grafo(self):
        js = (Path(settings.BASE_DIR) / 'static/js/audio/player.js').read_text(encoding='utf-8')
        self.assertIn('_loadPitchEngine', js)
        # 12 semitons = uma oitava = o dobro da frequência
        self.assertIn('Math.pow(2, valor / 12)', js)
        # em 0 semitom o áudio não passa pelo processador (nem atraso, nem artefato)
        self.assertIn('_routePitch', js)
        self.assertNotIn('Ainda um stub', js)

    def test_o_aviso_de_pitch_sem_efeito_saiu_do_modal(self):
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        self.assertNotIn('ainda não é', html)
        # a legenda embaixo do Varispeed saiu inteira: repetia o que a
        # própria linha do interruptor já explica
        self.assertNotIn('id="pitchNote"', html)



class VarispeedEDiscoTests(TestCase):
    """Varispeed, o rótulo do pitch, o disco girando e o modal de perfil."""

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        PlaybackState.objects.create(room=self.room)
        self.client.force_login(self.host)

    def _html(self):
        return self.client.get(f'/rooms/{self.room.id}/').content.decode()

    def _asset(self, caminho):
        return (Path(settings.BASE_DIR) / 'static' / caminho).read_text(encoding='utf-8')

    # --- varispeed -----------------------------------------------------

    def test_o_botao_de_varispeed_existe(self):
        html = self._html()
        self.assertIn('id="varispeedSwitch"', html)
        self.assertIn('Varispeed', html)

    def test_varispeed_usa_o_navegador_e_nao_o_vocoder(self):
        """Reamostrar é o que uma fita faz: nenhum time-stretch chega perto
        de simplesmente tocar mais rápido."""
        js = self._asset('js/audio/player.js')
        trecho = js.split('_setSpeed(value)', 1)[1].split('\n  }', 1)[0]
        self.assertIn('const preserva = !this.varispeed;', trecho)

        # e o vocoder sai do caminho, pra não processar duas vezes
        pitch = js.split('_setPitch(semitones)', 1)[1].split('\n  }', 1)[0]
        self.assertIn('if (this.varispeed)', pitch)

    def test_o_pitch_e_medido_em_st(self):
        self.assertIn('>0 st<', self._html())
        js_sala = js_da_sala()
        self.assertNotIn('sem.', js_sala)
        self.assertIn('st`', js_sala)

    def test_a_trava_de_fase_esta_ligada(self):
        """Medido: 38% a 76% menos ondulação no envelope de um som
        sustentado (ver jstest/pitch.test.js)."""
        worklet = self._asset('js/audio/worklets/pitch_shifter.js')
        self.assertIn('const TRAVA_DE_FASE = true;', worklet)

    # --- disco ---------------------------------------------------------

    def test_a_capa_do_player_gira_e_congela_no_lugar(self):
        css = css_bundle('base')
        regra = css.split('.floating-player-art {', 1)[1].split('}', 1)[0]
        self.assertIn('animation: sarau-disco-gira', regra)
        # pausar a animação congela o ângulo; zerar o transform daria um pulo
        self.assertIn('animation-play-state: paused', regra)
        self.assertIn('.floating-player-art.is-spinning', css)

        js = js_da_sala()
        self.assertIn("classList.toggle('is-spinning', isPlaying)", js)

    # --- presença ------------------------------------------------------

    def test_o_contador_de_presenca_nasce_escondido(self):
        """Numa sala em que você está sozinho, "1 ouvindo" não conta nada."""
        html = self._html()
        self.assertIn('id="roomPresence"', html)
        trecho = html.split('id="roomPresence"', 1)[1].split('>', 1)[0]
        self.assertIn('hidden', trecho)

        js = js_da_sala()
        self.assertIn('presenca.guests', js)

    # --- perfil --------------------------------------------------------

    def test_o_modal_de_perfil_esta_nas_duas_paginas(self):
        for html in (self._html(), self.client.get('/').content.decode()):
            self.assertIn('id="profileModal"', html)
            self.assertIn('id="profileBtn"', html)
            self.assertIn('js/modals/profile.js', html)



class VarispeedLigaOsDoisSlidersTests(TestCase):
    """Com varispeed ligado, Pitch e Speed são o MESMO ajuste.

    É o que uma fita faz: não há como subir o tom sem acelerar. Antes o
    Pitch era desativado, o que respondia à pergunta errada — ele não é
    inútil em varispeed, ele é o outro lado do mesmo botão.
    """

    def test_mexer_no_pitch_manda_velocidade_pra_sala(self):
        js = js_da_sala()
        trecho = js.split("pitchEl.addEventListener('input'", 1)[1].split('});', 1)[0]
        self.assertIn('if (player.varispeed)', trecho)
        self.assertIn('semitonsParaVelocidade(value)', trecho)
        # o que vai pro servidor é o speed: o tom não viaja sozinho
        self.assertIn('sendSpeed(velocidade)', trecho)
        self.assertIn('pintaSpeed(velocidade)', trecho)

    def test_mexer_na_velocidade_move_o_slider_de_pitch(self):
        js = js_da_sala()
        pinta = js.split('function pintaPitch()', 1)[1].split('\n}', 1)[0]
        # não só o número: a posição do slider também
        self.assertIn('pitchEl.value = st', pinta)
        # o valor sai do SLIDER de velocidade, não do estado da sala, que
        # durante o arraste ainda é o de antes
        self.assertIn('velocidadeParaSemitons(velocidadeDoSlider(speedEl.value))', pinta)

    def test_as_duas_contas_sao_a_mesma_de_ida_e_volta(self):
        """12 semitons = uma oitava = o dobro da velocidade. As duas
        escalas dos sliders cobrem exatamente a mesma faixa."""
        js = js_da_sala()
        self.assertIn('Math.pow(2, st / 12)', js)
        self.assertIn('12 * Math.log2(velocidade || 1)', js)

    def test_o_pitch_deixou_de_ser_desativado_em_varispeed(self):
        js = js_da_sala()
        self.assertNotIn('pitchEl.disabled = ligado', js)
        # e volta a andar de semitom em semitom quando o varispeed sai
        self.assertIn("pitchEl.step = ligado ? 'any' : '1'", js)



class AuraMusicSyncTests(TestCase):
    """"Aura Music Sync": o interruptor da auréola de cor atrás da capa.

    É regra da SALA, como "Mostrar capa" — vale pra todo mundo que está
    com a página aberta, e não só pra quem virou o interruptor. E nasce
    LIGADA: é como a sala foi desenhada; o botão existe pra quem prefere o
    fundo parado.
    """

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        PlaybackState.objects.create(room=self.room)
        self.client.login(username='anderson', password='segredo123')

    def _html(self):
        return self.client.get(f'/rooms/{self.room.id}/').content.decode()

    def test_nasce_ligada(self):
        self.assertTrue(Room.objects.create(name='Nova', host=self.host).aura_music_sync)

    def test_o_interruptor_fica_na_aba_sala(self):
        html = self._html()
        sala = html.split('id="settings-pane-sala"', 1)[1] \
                   .split('id="settings-pane-permissoes"', 1)[0]
        self.assertIn('id="settingsAuraSync"', sala)
        self.assertIn('Aura Music Sync', sala)

    def test_o_host_desliga_pela_api(self):
        resp = self.client.patch(f'/api/rooms/{self.room.id}/',
                                 {'aura_music_sync': False},
                                 content_type='application/json')
        self.assertEqual(resp.status_code, 200)
        self.room.refresh_from_db()
        self.assertFalse(self.room.aura_music_sync)

    def test_desligada_a_aureola_nem_entra_na_pagina(self):
        """Ligada no HTML e apagada pelo JavaScript, ela piscava uma vez a
        cada carregamento numa sala que pediu pra não tê-la."""
        self.assertNotIn('id="roomCoverAmbient" aria-hidden="true"\n           hidden',
                         self._html())

        self.room.aura_music_sync = False
        self.room.save(update_fields=['aura_music_sync'])
        self.assertIn('hidden', self._html().split('id="roomCoverAmbient"', 1)[1][:120])

    def test_chega_ao_vivo_pra_quem_ja_esta_na_sala(self):
        from rooms.services.queue import serialize_room

        self.assertIn('aura_music_sync', serialize_room(self.room))
        js = js_da_sala()
        self.assertIn('aplicaAuraSync(room.aura_music_sync)', js)

    def test_desligada_para_o_laco_de_energia(self):
        """Esconder o elemento e deixar o laço rodando manteria exatamente
        o custo que quem desligou quis evitar: uma leitura do analisador a
        cada 120 ms por um efeito invisível."""
        js = js_da_sala()
        trecho = js.split('function aplicaAuraSync(ligado)', 1)[1].split('\n}', 1)[0]
        self.assertIn('window.SarauAmbient.parar()', trecho)
        self.assertIn('ambienteEl.hidden = !rodando', trecho)

    def test_a_aureola_depende_da_capa(self):
        """A auréola é a luz que escapa por TRÁS da capa: com "Mostrar
        capa" desligada não há onde ela aparecer, então ela para junto — e
        o interruptor dela apaga, sem que o valor guardado se perca."""
        js = js_da_sala()

        # a regra num lugar só: as duas condições, e não uma
        trecho = js.split('function auraLigada()', 1)[1].split('\n}', 1)[0]
        self.assertIn('AURA_SYNC && SHOW_COVER', trecho)

        # virar "Mostrar capa" reavalia a auréola na hora
        capa = js.split('function aplicaMostrarCapa(mostrar)', 1)[1].split('\n}', 1)[0]
        self.assertIn('aplicaAuraSync(ROOM_SETTINGS.aura_music_sync)', capa)

        # e o que o "Salvar" grava é o desejo, não o interruptor apagado
        salvar = js.split("settingsSaveBtn.addEventListener('click'", 1)[1].split('});', 1)[0]
        self.assertIn('aura_music_sync: auraDesejada', salvar)

    def test_sem_capa_a_aureola_nem_entra_na_pagina(self):
        self.room.show_cover = False
        self.room.save(update_fields=['show_cover'])
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        trecho = html.split('id="roomCoverAmbient"', 1)[1].split('>', 1)[0]
        self.assertIn('hidden', trecho)

    def test_o_salvar_leva_o_campo_novo(self):
        js = js_da_sala()
        trecho = js.split("settingsSaveBtn.addEventListener('click'", 1)[1].split('});', 1)[0]
        self.assertIn('aura_music_sync', trecho)



class SliderDeSpeedCentralizadoTests(TestCase):
    """1,00x é o padrão, então é o meio do curso.

    Numa régua linear de 0,5 a 2, o padrão caía a um terço do caminho: o
    controle parecia estar "quase no mínimo" e metade dele servia só pra
    acelerar. O slider guarda o EXPOENTE da velocidade (-1 = 0,5x, 0 =
    1,0x, +1 = 2,0x), que centraliza o padrão e ainda é a régua certa pra
    ouvido — e faz o tom, em varispeed, ficar linear no curso.
    """

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        PlaybackState.objects.create(room=self.room)
        self.client.force_login(self.host)

    def test_os_dois_sliders_nascem_no_meio(self):
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        for id_ in ('speed', 'studioSpeed'):
            trecho = html.split(f'id="{id_}"', 1)[1].split('>', 1)[0]
            self.assertIn('min="-1"', trecho, id_)
            self.assertIn('max="1"', trecho, id_)
            self.assertIn('value="0"', trecho, id_)
        # e o número ao lado continua em "vezes"
        self.assertIn('1.00x', html)

    def test_a_conversao_e_de_ida_e_volta(self):
        js = js_da_sala()
        ida = js.split('function velocidadeDoSlider(posicao)', 1)[1].split('\n}', 1)[0]
        self.assertIn('Math.pow(2, Number(posicao) || 0)', ida)
        volta = js.split('function sliderDaVelocidade(velocidade)', 1)[1].split('\n}', 1)[0]
        self.assertIn('Math.log2(v)', volta)

    def test_quem_escreve_no_slider_converte(self):
        """Escrever a velocidade crua no slider o deixaria fora de escala —
        1,5x iria pro fim do curso."""
        js = js_da_sala()
        pinta = js.split('function pintaSpeed(valor)', 1)[1].split('\n}', 1)[0]
        self.assertIn('speedEl.value = sliderDaVelocidade(valor)', pinta)
        self.assertIn("studioValor('studioSpeed', sliderDaVelocidade(velocidade)", js)



class MudarOSomTests(TestCase):
    """"Deixar as pessoas mudarem o som": desligada, convidado continua
    subindo música, mas não troca a faixa que está tocando."""

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.convidado = User.objects.create_user('bia', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        RoomMembership.objects.create(room=self.room, user=self.convidado)
        PlaybackState.objects.create(room=self.room)

    def test_nasce_ligada_como_a_sala_sempre_foi(self):
        self.assertTrue(Room.objects.create(name='Nova', host=self.host).guests_can_change_tracks)

    def test_fica_na_aba_de_permissoes(self):
        self.client.force_login(self.host)
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        permissoes = html.split('id="settings-pane-permissoes"', 1)[1].split('id="settingsError"', 1)[0]
        self.assertIn('id="settingsGuestChange"', permissoes)
        self.assertIn('Deixar as pessoas mudarem o som', permissoes)
        self.assertIn('guestsCanChangeTracks: true', html)

    def test_so_o_host_muda_e_a_regra_viaja_ao_vivo(self):
        from rooms.services.queue import serialize_room

        self.client.force_login(self.host)
        resp = self.client.patch(f'/api/rooms/{self.room.id}/',
                                 {'guests_can_change_tracks': False},
                                 content_type='application/json')
        self.assertEqual(resp.status_code, 200)
        self.room.refresh_from_db()
        self.assertFalse(self.room.guests_can_change_tracks)
        self.assertIn('guests_can_change_tracks', serialize_room(self.room))

        self.client.force_login(self.convidado)
        resp = self.client.patch(f'/api/rooms/{self.room.id}/',
                                 {'guests_can_change_tracks': True},
                                 content_type='application/json')
        self.assertIn(resp.status_code, (403, 404))

    def test_o_servidor_confere_a_regra_ao_trocar_de_faixa(self):
        consumer = (Path(settings.BASE_DIR) / 'rooms/consumers.py').read_text(encoding='utf-8')
        trecho = consumer.split("if action == 'change_track':", 1)[1].split('track_id = ', 1)[0]
        self.assertIn('guests_can_change_tracks=True', trecho)
        self.assertIn('controller_id == user.id', trecho)

    def test_a_interface_bloqueia_os_quatro_caminhos(self):
        js = js_da_sala()
        self.assertIn('return GUESTS_CAN_CHANGE || canControl(player.state);', js)
        for funcao in ('function goPrevTrack() {', 'function goNextTrack() {'):
            corpo = js.split(funcao, 1)[1].split('\n}', 1)[0]
            self.assertIn('canSkipTracks()', corpo, funcao)
        self.assertIn('GUESTS_CAN_CHANGE = !!room.guests_can_change_tracks', js)
        self.assertIn("guests_can_change_tracks: settingsGuestChange.classList.contains('is-on')", js)

    def test_enfileirar_continua_liberado(self):
        consumer = (Path(settings.BASE_DIR) / 'rooms/consumers.py').read_text(encoding='utf-8')
        trecho = consumer.split('async def _handle_up_next', 1)[1].split('async def ', 1)[0]
        self.assertNotIn('guests_can_change_tracks', trecho)



class MudarOSomNoSocketTests(TransactionTestCase):
    """O que vale é o servidor: esconder o clique na interface não fecha o
    caminho de quem manda a mensagem na mão."""

    def setUp(self):
        from tracks.models import Track

        self.host = User.objects.create_user('anderson', password='segredo123')
        self.convidado = User.objects.create_user('bia', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host,
                                        guests_can_change_tracks=False)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        RoomMembership.objects.create(room=self.room, user=self.convidado)
        PlaybackState.objects.create(room=self.room)
        self.track = Track.objects.create(title='Faixa', uploader=self.host, file='tracks/x.mp3')
        RoomTrack.objects.create(room=self.room, track=self.track, added_by=self.host)

    def _consumer(self, user, is_host):
        from rooms.consumers import RoomConsumer

        c = RoomConsumer()
        c.room_id = self.room.id
        c.is_host = is_host
        return c

    def _troca(self, user, is_host):
        from asgiref.sync import async_to_sync

        c = self._consumer(user, is_host)
        return async_to_sync(c.apply_transport_action)(
            user, 'change_track', {'track_id': self.track.id})

    def test_convidado_nao_troca_com_a_regra_desligada(self):
        state, erro = self._troca(self.convidado, False)
        self.assertIsNone(state)
        self.assertIn('não deixa trocar', erro)

    def test_host_troca_sempre(self):
        state, erro = self._troca(self.host, True)
        self.assertIsNone(erro)
        self.assertEqual(state['track_id'], self.track.id)

    def test_convidado_troca_com_a_regra_ligada(self):
        self.room.guests_can_change_tracks = True
        self.room.save(update_fields=['guests_can_change_tracks'])
        state, erro = self._troca(self.convidado, False)
        self.assertIsNone(erro)




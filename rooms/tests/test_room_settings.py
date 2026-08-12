"""Regressões de room settings."""
from pathlib import Path
from unittest.mock import patch

from django.conf import settings
from django.contrib.auth import get_user_model
from django.test import TestCase
from rooms.models import PlaybackState, Room, RoomMembership, RoomTrack
from tracks.models import Track

from .helpers import css_bundle, js_da_sala

User = get_user_model()


class ConfiguracoesDaSalaTests(TestCase):
    """Limite de convidados, teto de faixas e quem pode apagar faixa."""

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='x')
        self.convidado = User.objects.create_user('convidado', password='x')
        self.outro = User.objects.create_user('outro', password='x')

        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        PlaybackState.objects.create(room=self.room)

    # --- valores padrão ------------------------------------------------

    def test_uma_sala_nova_nao_limita_nada(self):
        from rooms.models import MAX_GUEST_LIMIT

        self.assertEqual(self.room.guest_limit, MAX_GUEST_LIMIT)
        self.assertIsNone(self.room.track_limit)
        self.assertFalse(self.room.guests_can_delete_tracks)
        self.assertFalse(self.room.guests_can_adjust_sync)

    def test_host_salva_permissao_de_sincronia_e_avisa_a_sala(self):
        from rooms.services.queue import serialize_room

        self.client.force_login(self.host)
        for allowed in (True, False):
            with self.subTest(allowed=allowed), patch('rooms.views.rooms.broadcast_room_update') as broadcast:
                response = self.client.patch(f'/api/rooms/{self.room.id}/',
                    {'guests_can_adjust_sync': allowed}, content_type='application/json')
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json()['guests_can_adjust_sync'], allowed)
                self.room.refresh_from_db()
                self.assertEqual(self.room.guests_can_adjust_sync, allowed)
                broadcast.assert_called_once()
                self.assertEqual(serialize_room(broadcast.call_args.args[0])['guests_can_adjust_sync'], allowed)

    def test_convidado_nao_libera_a_propria_permissao_de_sincronia(self):
        RoomMembership.objects.create(room=self.room, user=self.convidado)
        self.client.force_login(self.convidado)
        response = self.client.patch(f'/api/rooms/{self.room.id}/',
            {'guests_can_adjust_sync': True}, content_type='application/json')
        self.assertEqual(response.status_code, 403)
        self.room.refresh_from_db()
        self.assertFalse(self.room.guests_can_adjust_sync)

    def test_ajuste_de_sincronia_so_aparece_ao_convidado_com_permissao(self):
        from html.parser import HTMLParser

        class Controls(HTMLParser):
            def __init__(self, html):
                super().__init__()
                self.elements = {}
                self.feed(html)

            def handle_starttag(self, tag, attrs):
                attrs = dict(attrs)
                if 'id' in attrs:
                    self.elements[attrs['id']] = attrs

        RoomMembership.objects.create(room=self.room, user=self.convidado)
        for allowed in (False, True):
            self.room.guests_can_adjust_sync = allowed
            self.room.save(update_fields=['guests_can_adjust_sync'])
            for user in (self.host, self.convidado):
                with self.subTest(allowed=allowed, user=user.username):
                    self.client.force_login(user)
                    html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
                    elements = Controls(html).elements
                    hidden = not allowed or user == self.host
                    self.assertEqual('hidden' in elements['outputOffsetGroup'], hidden)
                    self.assertEqual('hidden' in elements['outputOffsetNote'], hidden)
                    self.assertEqual('disabled' in elements['outputOffset'], hidden)

    # --- limite de convidados ------------------------------------------

    def test_o_host_nunca_ocupa_vaga_nem_e_barrado(self):
        """Trancar o dono pra fora da própria sala seria absurdo — e o
        limite é sobre CONVIDADOS, que é como a pessoa pensa nele."""
        from rooms.services.membership import sala_esta_cheia

        self.room.guest_limit = 1
        self.room.save(update_fields=['guest_limit'])

        self.assertFalse(sala_esta_cheia(self.room, self.host))

        RoomMembership.objects.create(room=self.room, user=self.convidado)
        self.assertFalse(sala_esta_cheia(self.room, self.host))
        self.assertTrue(sala_esta_cheia(self.room, self.outro))

    def test_quem_ja_e_membro_sempre_volta(self):
        """O limite vale pra ENTRAR. Recarregar a página não pode expulsar
        quem já estava dentro."""
        from rooms.services.membership import sala_esta_cheia

        RoomMembership.objects.create(room=self.room, user=self.convidado)
        self.room.guest_limit = 1
        self.room.save(update_fields=['guest_limit'])

        self.assertFalse(sala_esta_cheia(self.room, self.convidado))
        self.assertTrue(sala_esta_cheia(self.room, self.outro))

    def test_sala_cheia_recusa_pela_pagina_e_pelo_codigo(self):
        self.room.guest_limit = 1
        self.room.save(update_fields=['guest_limit'])
        RoomMembership.objects.create(room=self.room, user=self.convidado)

        self.client.force_login(self.outro)
        self.assertEqual(self.client.get(f'/rooms/{self.room.id}/').status_code, 403)

        resp = self.client.post('/api/rooms/join-by-code/', {'code': self.room.code})
        self.assertEqual(resp.status_code, 403)
        self.assertFalse(RoomMembership.objects.filter(room=self.room, user=self.outro).exists())

    def test_nao_da_pra_baixar_o_limite_abaixo_de_quem_ja_esta_na_sala(self):
        """Deixaria a sala num estado impossível: ninguém é expulso, mas o
        número na tela fica maior que o teto."""
        for i in range(3):
            RoomMembership.objects.create(
                room=self.room, user=User.objects.create_user(f'g{i}', password='x'))

        self.client.force_login(self.host)
        resp = self.client.patch(f'/api/rooms/{self.room.id}/',
                                 {'guest_limit': 2}, content_type='application/json')
        self.assertEqual(resp.status_code, 400)
        self.assertIn('guest_limit', resp.json())

        self.room.refresh_from_db()
        self.assertNotEqual(self.room.guest_limit, 2)

    def test_limite_de_convidados_respeita_o_teto(self):
        self.client.force_login(self.host)
        for valor in (0, 101, -5):
            resp = self.client.patch(f'/api/rooms/{self.room.id}/',
                                     {'guest_limit': valor}, content_type='application/json')
            self.assertEqual(resp.status_code, 400, valor)

    # --- teto de faixas -------------------------------------------------

    def test_teto_de_faixas_barra_o_upload(self):
        from django.core.files.uploadedfile import SimpleUploadedFile

        track = Track.objects.create(uploader=self.host, file='tracks/1/a.wav', title='A',
                                     duration_ms=1000, status=Track.Status.READY)
        RoomTrack.objects.create(room=self.room, track=track, added_by=self.host, position=0)

        self.room.track_limit = 1
        self.room.save(update_fields=['track_limit'])

        self.client.force_login(self.host)
        arquivo = SimpleUploadedFile('nova.wav', b'RIFF....WAVEfmt ', content_type='audio/wav')
        resp = self.client.post('/api/tracks/', {'file': arquivo, 'room': str(self.room.id)})
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(RoomTrack.objects.filter(room=self.room).count(), 1)

    def test_teto_vazio_significa_sem_limite(self):
        """Nulo é "sem teto"; zero seria "nenhuma faixa", que é outra coisa."""
        self.client.force_login(self.host)

        resp = self.client.patch(f'/api/rooms/{self.room.id}/',
                                 {'track_limit': None}, content_type='application/json')
        self.assertEqual(resp.status_code, 200)
        self.room.refresh_from_db()
        self.assertIsNone(self.room.track_limit)

        resp = self.client.patch(f'/api/rooms/{self.room.id}/',
                                 {'track_limit': 0}, content_type='application/json')
        self.assertEqual(resp.status_code, 400)

    # --- permissão de exclusão ------------------------------------------

    def test_a_permissao_de_exclusao_chega_ao_consumer(self):
        js_regra = (Path(settings.BASE_DIR) / 'rooms/consumers.py').read_text(encoding='utf-8')
        self.assertIn('guests_can_delete_tracks=True', js_regra)

    def test_so_o_host_muda_as_configuracoes(self):
        RoomMembership.objects.create(room=self.room, user=self.convidado)
        self.client.force_login(self.convidado)
        resp = self.client.patch(f'/api/rooms/{self.room.id}/',
                                 {'guest_limit': 5}, content_type='application/json')
        self.assertIn(resp.status_code, (403, 404))

        self.room.refresh_from_db()
        self.assertNotEqual(self.room.guest_limit, 5)

    # --- interface -------------------------------------------------------

    def test_o_modal_reune_os_ajustes_e_o_menu_perdeu_as_acoes_soltas(self):
        self.client.force_login(self.host)
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()

        for elemento in ('roomSettingsModal', 'settingsGuestLimit',
                         'settingsTrackLimit', 'settingsGuestDelete', 'settingsDeleteRoomBtn'):
            self.assertIn(f'id="{elemento}"', html)

        # renomear e deletar viraram parte do modal
        menu = html.split('id="roomMenu"', 1)[1].split('</div>', 1)[0]
        self.assertNotIn('data-action="rename"', menu)
        self.assertNotIn('data-action="delete"', menu)
        self.assertIn('data-action="settings"', menu)

    def test_as_regras_da_sala_chegam_ao_javascript(self):
        self.client.force_login(self.host)
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        self.assertIn('guestLimit:', html)
        self.assertIn('trackLimit:', html)
        self.assertIn('guestsCanDeleteTracks:', html)

    def test_o_modal_da_fila_separa_o_que_vem_a_seguir(self):
        """São duas coisas: o que a sala TEM e o que vem A SEGUIR.
        Misturá-las foi justamente o problema."""
        js = js_da_sala()
        self.assertIn('function renderUpNext', js)
        self.assertIn("secaoDaFila('A seguir'", js)
        self.assertIn("secaoDaFila('Na sala'", js)

    def test_a_fila_a_seguir_vem_do_servidor(self):
        """Se fosse só do navegador, cada pessoa da sala ouviria uma
        próxima faixa diferente."""
        js = (Path(settings.BASE_DIR) / 'static/js/audio/player.js').read_text(encoding='utf-8')
        for metodo in ('upNextAdd', 'upNextRemove', 'upNextClear'):
            self.assertIn(metodo, js)
        self.assertIn("case 'upnext.update'", js)

    def test_a_aureola_desbota_ao_pausar(self):
        js = (Path(settings.BASE_DIR) / 'static/js/audio/ambient.js').read_text(encoding='utf-8')
        self.assertIn('FADE_PAUSA_S = 3', js)
        # o laço de energia é desligado: se continuasse escrevendo
        # `--amb-glow` a cada 120ms, a transição nunca chegaria ao fim
        trecho = js.split('function setTocando', 1)[1].split('function passo', 1)[0]
        self.assertIn('clearInterval', trecho)

        css = css_bundle('room')
        regra = css.split('.room-cover-ambient {', 1)[1].split('}', 1)[0]
        self.assertIn('transition: opacity var(--amb-fade', regra)

    def test_o_volume_usa_o_amarelo_da_agulha(self):
        """Volume e agulha da waveform são a mesma ideia ("onde você
        está"): cor diferente faria parecer que uma quer dizer outra
        coisa."""
        css = css_bundle('base')
        self.assertIn('--sarau-playhead: #fde047', css)

        trilha = css.split('.volume-popover input[type="range"] {', 1)[1].split('}', 1)[0]
        self.assertIn('var(--sarau-playhead)', trilha)
        self.assertIn('--vol-pct', trilha)

        thumb = css.split('::-webkit-slider-thumb {', 1)[1].split('}', 1)[0]
        self.assertIn('var(--sarau-playhead)', thumb)

        # o mesmo valor que o canvas da waveform desenha
        js = js_da_sala()
        self.assertIn("WAVE_HEAD_COLOR = '#fde047'", js)

    def test_tooltip_em_todo_lugar_menos_no_tocador_flutuante(self):
        """No tocador o `title` é REMOVIDO, não só ignorado: deixá-lo faria
        o navegador desenhar o balão nativo dele."""
        ui = (Path(settings.BASE_DIR) / 'static/js/shared/ui.js').read_text(encoding='utf-8')
        self.assertIn('SELETOR_SEM_TOOLTIP', ui)
        self.assertIn('.floating-player', ui)
        # a regra é de exclusão: quem NÃO está no tocador ganha balão
        self.assertIn('return !(el.closest && el.closest(SELETOR_SEM_TOOLTIP));', ui)

        trecho = ui.split('function adoptTitles', 1)[1].split('\n  }', 1)[0]
        self.assertIn("el.removeAttribute('title')", trecho)
        self.assertIn('podeTerTooltip(el)', trecho)
        # o texto não se perde: vira rótulo acessível
        self.assertIn("setAttribute('aria-label', text)", trecho)

    def test_renomear_saiu_do_modal_de_configuracoes(self):
        self.client.force_login(self.host)
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        modal = html.split('id="roomSettingsModal"', 1)[1].split('id="queueMenu"', 1)[0]
        self.assertNotIn('settingsRoomName', modal)
        # e o título da sala continua editável, que é onde o nome está à vista
        self.assertIn('id="roomNameEditable"', html)

    def test_um_botao_salvar_so_ao_lado_de_deletar(self):
        self.client.force_login(self.host)
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        rodape = html.split('class="room-settings-actions"', 1)[1].split('</footer>', 1)[0]
        self.assertIn('id="settingsSaveBtn"', rodape)
        self.assertIn('id="settingsDeleteRoomBtn"', rodape)

        # os botões por campo saíram
        self.assertNotIn('settingsTrackLimitBtn', html)
        self.assertNotIn('settingsRenameBtn', html)

    def test_o_upload_avisa_antes_de_estourar_o_limite(self):
        js = js_da_sala()
        self.assertIn('function vagasDeFaixa', js)
        # conta os uploads em andamento: dois lotes seguidos passariam do
        # limite antes de o primeiro terminar
        trecho = js.split('function vagasDeFaixa', 1)[1].split('}', 1)[0]
        self.assertIn('pendingUploads', trecho)



class ConfiguracoesDeSalaNovasTests(TestCase):
    """Os dois interruptores novos: colaboração de studio e mostrar capa.

    Os dois são regras da SALA, então mudam pra todo mundo que está com a
    página aberta — daí entrarem no payload de `room.update` em vez de só
    valerem no próximo F5 de cada pessoa.
    """

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.guest = User.objects.create_user('bia', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        RoomMembership.objects.create(room=self.room, user=self.guest)
        PlaybackState.objects.create(room=self.room)

    def test_os_dois_interruptores_estao_no_modal(self):
        self.client.force_login(self.host)
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        self.assertIn('id="settingsStudioCollab"', html)
        self.assertIn('Permitir colaboração de studio', html)
        self.assertIn('id="settingsShowCover"', html)
        self.assertIn('Mostrar capa', html)

    def test_o_host_liga_os_dois_pela_api(self):
        self.client.force_login(self.host)
        resp = self.client.patch(f'/api/rooms/{self.room.id}/',
                                 {'studio_collab_enabled': True, 'show_cover': False},
                                 content_type='application/json')
        self.assertEqual(resp.status_code, 200)
        self.room.refresh_from_db()
        self.assertTrue(self.room.studio_collab_enabled)
        self.assertFalse(self.room.show_cover)

    def test_o_convidado_nao_muda_as_regras_da_sala(self):
        self.client.force_login(self.guest)
        resp = self.client.patch(f'/api/rooms/{self.room.id}/',
                                 {'studio_collab_enabled': True},
                                 content_type='application/json')
        self.assertEqual(resp.status_code, 403)

    def test_as_duas_regras_vao_no_payload_de_atualizacao(self):
        from rooms.services.queue import serialize_room

        payload = serialize_room(self.room)
        self.assertIn('show_cover', payload)
        self.assertIn('studio_collab_enabled', payload)

    def test_sem_capa_a_coluna_inteira_sai_da_tela(self):
        """Esconder só a foto deixaria o quadro vazio comendo 400px."""
        self.room.show_cover = False
        self.room.save(update_fields=['show_cover'])
        self.client.force_login(self.host)
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        self.assertIn('room-sidebar is-hidden', html)

        css = css_bundle('room')
        regra = css.split('.room-sidebar.is-hidden {', 1)[1].split('}', 1)[0]
        self.assertIn('display: none', regra)

    def test_com_capa_a_coluna_fica(self):
        self.client.force_login(self.host)
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        self.assertNotIn('room-sidebar is-hidden', html)



class ConfiguracoesEmAbasTests(TestCase):
    """O modal de Configurações ficou alto demais pra uma coluna só."""

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        PlaybackState.objects.create(room=self.room)
        self.client.force_login(self.host)

    def _html(self):
        return self.client.get(f'/rooms/{self.room.id}/').content.decode()

    def test_as_permissoes_ficam_numa_aba_propria(self):
        html = self._html()
        self.assertIn('data-settings-tab="sala"', html)
        self.assertIn('data-settings-tab="permissoes"', html)

        permissoes = html.split('id="settings-pane-permissoes"', 1)[1].split('id="settingsError"', 1)[0]
        for id_ in ('settingsGuestDelete', 'settingsGuestRename',
                    'settingsGuestExport', 'settingsStudioCollab'):
            self.assertIn(f'id="{id_}"', permissoes, id_)

        # o que NÃO é permissão fica na outra aba
        sala = html.split('id="settings-pane-sala"', 1)[1].split('id="settings-pane-permissoes"', 1)[0]
        self.assertIn('id="settingsShowCover"', sala)
        self.assertIn('id="settingsGuestLimit"', sala)

    def test_os_dois_limites_dividem_a_linha(self):
        html = self._html()
        duo = html.split('room-settings-duo', 1)[1].split('</div>', 3)[0]
        self.assertIn('id="settingsGuestLimit"', duo)
        self.assertIn('id="settingsTrackLimit"', duo)

        css = css_bundle('room')
        regra = css.split('.room-settings-duo {', 1)[1].split('}', 1)[0]
        self.assertIn('grid-template-columns: 1fr 1fr', regra)

    def test_um_salvar_so_vale_pelas_duas_abas(self):
        js = js_da_sala()
        trecho = js.split("settingsSaveBtn.addEventListener('click'", 1)[1].split('});', 1)[0]
        for campo in ('guests_can_rename_tracks', 'guests_can_export_tracks',
                      'studio_collab_enabled', 'show_cover'):
            self.assertIn(campo, trecho, campo)

    def test_a_permissao_nova_chega_ao_vivo(self):
        from rooms.services.queue import serialize_room

        payload = serialize_room(self.room)
        self.assertIn('guests_can_rename_tracks', payload)
        self.assertIn('guests_can_export_tracks', payload)



class ConfiguracoesDaSalaEmCartaoTests(TestCase):
    """A aba Sala ganhou o mesmo cartão com rolagem da aba Permissões, e um
    fio cinza separa os botões do rodapé."""

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        PlaybackState.objects.create(room=self.room)
        self.client.force_login(self.host)

    def _css(self):
        return css_bundle('room')

    def test_os_interruptores_da_sala_moram_num_cartao_so(self):
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        sala = html.split('id="settings-pane-sala"', 1)[1].split('id="settings-pane-permissoes"', 1)[0]
        self.assertEqual(sala.count('class="room-settings-list"'), 1)
        cartao = sala.split('class="room-settings-list"', 1)[1].split('</section>', 1)[0]
        for id_ in ('settingsShowCover', 'settingsAuraSync', 'settingsShowAvatars'):
            self.assertIn(f'id="{id_}"', cartao, id_)
        # os limites ficam fora do cartão: são campos, não interruptores
        self.assertNotIn('settingsGuestLimit', cartao)

    def test_o_cartao_respeita_a_quantidade_de_opcoes_por_aba(self):
        js = js_da_sala()
        self.assertIn('function ajustaAlturaDasListas()', js)
        corpo = js.split('function ajustaAlturaDasListas()', 1)[1].split('\n}', 1)[0]
        self.assertIn('Number(lista.dataset.visibleOptions) || 2', corpo)
        self.assertIn('linhas[visiveis - 1]', corpo)
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        permissoes = html.split('id="settings-pane-permissoes"', 1)[1]
        self.assertIn('data-visible-options="3"', permissoes)
        # mede ao abrir o modal e ao trocar de aba
        abrir = js.split("getElementById('roomSettingsBtn')", 1)[1].split('});', 1)[0]
        self.assertIn('ajustaAlturaDasListas()', abrir)
        regra = self._css().split('.room-settings-list {', 1)[1].split('}', 1)[0]
        self.assertIn('overflow: auto', regra)
        self.assertIn('position: relative', regra)

    def test_um_fio_separa_os_botoes_do_conteudo(self):
        regra = self._css().split('.room-settings-actions {', 1)[1].split('}', 1)[0]
        self.assertIn('border-top: 1px solid var(--border)', regra)
        self.assertIn('padding-top', regra)



class PermissoesEmCartaoTests(TestCase):
    """As permissões são um cartão só, com fios entre as linhas.

    Cinco caixas soltas faziam cada uma parecer um ajuste com vida própria;
    o olho precisava reagrupá-las pra perceber que são a mesma pergunta
    feita cinco vezes.
    """

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        PlaybackState.objects.create(room=self.room)
        self.client.login(username='anderson', password='segredo123')

    def _css(self):
        return css_bundle('room')

    def test_as_permissoes_moram_num_cartao_so(self):
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        painel = html.split('id="settings-pane-permissoes"', 1)[1] \
                     .split('id="settingsError"', 1)[0]
        self.assertEqual(painel.count('class="room-settings-list"'), 1)
        self.assertEqual(painel.count('class="room-settings-switch-row"'), 7)
        self.assertIn('Permitir ajuste de sincronização', painel)

    def test_o_fio_separa_a_partir_da_segunda_linha(self):
        """`border-top` no irmão, e não `border-bottom` em todas menos a
        última: assim a regra não precisa saber qual é a última, e uma
        permissão nova não exige mexer no CSS."""
        css = self._css()
        self.assertIn('.room-settings-list .room-settings-switch-row + .room-settings-switch-row {',
                      css)
        regra = css.split(
            '.room-settings-list .room-settings-switch-row + .room-settings-switch-row {', 1
        )[1].split('}', 1)[0]
        self.assertIn('border-top: 1px solid var(--border)', regra)

    def test_ligado_e_verde(self):
        """Verde se lê como "sim" sem precisar ler o rótulo. O azul do
        acento quer dizer "é aqui que você está", que é outra coisa."""
        css = self._css()
        regra = css.split('.sarau-switch.is-on {', 1)[1].split('}', 1)[0]
        self.assertIn('var(--sarau-on)', regra)
        base = css_bundle('base')
        self.assertIn('--sarau-on: #22c55e;', base)

    def test_no_celular_a_linha_do_cartao_nao_empilha(self):
        """Empilhado, o interruptor cai embaixo da explicação e deixa de ser
        óbvio a qual das cinco linhas parecidas ele responde."""
        css = self._css()
        # a regra vive dentro do bloco estreito; o que importa é que ela
        # exista e desempilhe
        self.assertIn('@media (max-width: 480px) {', css)
        regra = css.split('  .room-settings-switch-row {', 1)[1] \
                   .split('}', 1)[0]
        self.assertIn('flex-direction: row', regra)




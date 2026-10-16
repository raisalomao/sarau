"""Regressões de layout."""
from pathlib import Path

from django.conf import settings
from django.contrib.auth import get_user_model
from django.test import TestCase
from rooms.models import PlaybackState, Room, RoomMembership, RoomTrack
from tracks.models import Track

from .helpers import css_bundle, js_da_sala

User = get_user_model()


class InterfaceRegressionTests(TestCase):
    """Regressões da interface. São asserts sobre o HTML/CSS entregue porque
    é onde cada um destes bugs morava — não em Python."""

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        PlaybackState.objects.create(room=self.room)
        t = Track.objects.create(uploader=self.host, file='tracks/1/a.wav',
                                 title='Faixa A', duration_ms=180000, status=Track.Status.READY)
        RoomTrack.objects.create(room=self.room, track=t, added_by=self.host, position=0)
        self.client.force_login(self.host)

    # --- helpers ------------------------------------------------------

    def _asset(self, relative_path):
        from pathlib import Path

        from django.conf import settings

        return (Path(settings.BASE_DIR) / 'static' / relative_path).read_text(encoding='utf-8')

    def _room_html(self):
        return self.client.get(f'/rooms/{self.room.id}/').content.decode()

    # --- waveform -----------------------------------------------------

    def test_waveform_e_arrastavel_sem_input_invisivel(self):
        """O arraste dependia de um <input type=range> transparente por
        cima da onda: o clique funcionava, mas o thumb (que ninguém via)
        era quem controlava o arraste e o `change` só chegava no fim."""
        html = self._room_html()
        self.assertNotIn('waveformScrubber', html)
        self.assertIn('id="waveformContainer"', html)
        self.assertIn('role="slider"', html)   # continua sendo um slider de verdade

        css = css_bundle('room')
        # sem isso o mobile rola a página em vez de arrastar a música
        self.assertIn('touch-action: none', css)

    def test_waveform_da_fila_e_aquecida_antes_do_clique(self):
        """Clicar numa faixa mostrava a barra vazia até o cálculo terminar.
        Agora a fila é aquecida em segundo plano."""
        js = js_da_sala()
        self.assertIn('warmWaveforms', js)
        self.assertIn('scheduleWarmUp', js)
        # uma decodificação por vez, e o clique fura a fila
        self.assertIn('runDecodeWorker', js)
        self.assertIn('urgent', js)

    def test_player_desiste_de_corrigir_em_vez_de_reiniciar_em_loop(self):
        """Com mídia não-buscável, o monitor de deriva corrigia, o seek
        falhava e ele corrigia de novo — a faixa reiniciando a cada 4s."""
        js = self._asset('js/audio/player.js')
        self.assertIn('MAX_FAILED_CORRECTIONS', js)
        self.assertIn('seekUnsupported', js)
        self.assertIn('onSeekUnsupported', js_da_sala())

    def test_waveform_nao_depende_mais_do_celery(self):
        """Sem worker, `waveform_json` fica NULL e TODA faixa desenhava a
        mesma linha reta. O client passou a calcular e a devolver os picos."""
        js = js_da_sala()
        self.assertIn('computePeaksInBrowser', js)
        self.assertIn('decodeAudioData', js)
        self.assertIn('persistPeaks', js)

    # --- avatar e kebab da faixa --------------------------------------

    def test_kebab_da_faixa_fica_sempre_visivel(self):
        """Antes o botão de opções só existia no hover — ou seja, no touch
        ele simplesmente não existia."""
        css = css_bundle('room')
        self.assertNotIn('.track-item:hover .track-action {', css)
        self.assertIn('--track-icon-size', css)   # kebab e avatar na mesma medida

    def test_avatar_de_quem_subiu_fica_discreto(self):
        """O avatar é informação de apoio: nasce apagado e só o hover o traz.

        O teste cravava `opacity: 0.4`. O valor foi afinado pra 0.2 depois,
        e ele passou a falhar sem nada estar errado — media a decoração, e
        não a intenção. Agora exige o que importa: que o avatar nasça
        translúcido, na mesma caixa do kebab.
        """
        css = css_bundle('room')
        bloco = css.split('.track-uploader {', 1)[1].split('}', 1)[0]

        opacidade = [linha for linha in bloco.splitlines() if 'opacity:' in linha]
        self.assertTrue(opacidade, 'o avatar precisa nascer translúcido')
        self.assertLess(float(opacidade[0].split('opacity:')[1].split(';')[0]), 1.0)

        self.assertIn('var(--track-icon-size', bloco)

    # --- menus e tooltips ---------------------------------------------

    def test_menu_tem_a_altura_dos_botoes_que_tem(self):
        """`min-height: 160px` fazia o menu de UMA opção nascer com a
        altura de um de quatro, com o botão boiando no meio."""
        css = css_bundle('room')
        regra = css.split('.room-menu {', 1)[1].split('}', 1)[0]
        # `min-height` continua citado no comentário que explica o bug;
        # o que não pode voltar é a declaração
        declaracoes = [linha.split('/*')[0] for linha in regra.splitlines()]
        self.assertNotIn('min-height', ' '.join(declaracoes))
        self.assertIn('width: max-content', regra)
        self.assertIn('height: auto', regra)

    def test_paginas_carregam_a_camada_de_ui(self):
        """É ela que garante popover exclusivo (dois menus nunca se
        sobrepõem) e um tooltip só na página inteira."""
        for html in (self.client.get('/').content.decode(), self._room_html()):
            self.assertIn('js/shared/ui.js', html)

        ui = self._asset('js/shared/ui.js')
        self.assertIn('function closeAll', ui)
        self.assertIn('sarau-tooltip', ui)

    def test_animacoes_respeitam_reduced_motion(self):
        """O bloco antigo só desligava `transition` — as animações
        continuavam rodando pra quem pediu menos movimento no sistema."""
        css = css_bundle('base')
        trecho = css.split('@media (prefers-reduced-motion: reduce)', 1)[1]
        self.assertIn('animation-duration: 0.001ms !important', trecho)

    # --- sala fixada ---------------------------------------------------

    def test_sala_fixada_mostra_o_alfinete_no_home(self):
        """Sala fixada mostra o alfinete no card; sala normal, não.

        O `assertNotIn` cru não vale mais: o SVG do alfinete também mora
        num <template>, que o home sempre entrega — é dele que o JS clona o
        ícone ao fixar sem recarregar a página. O que importa é o alfinete
        aparecer DENTRO do card, então a checagem ignora o template.
        """
        def alfinetes_no_card(html):
            corpo = html.split('<template id="pinIconTemplate">')[0]
            return corpo.count('room-pin-icon')

        self.assertEqual(alfinetes_no_card(self.client.get('/').content.decode()), 0)

        self.room.is_pinned = True
        self.room.save(update_fields=['is_pinned'])

        html = self.client.get('/').content.decode()
        self.assertEqual(alfinetes_no_card(html), 1)
        self.assertIn('room-pin-icon', html)
        self.assertIn('Sala fixada', html)



class AjustesDeInterfaceTests(TestCase):
    """Data curta, ordem dos botões, hover da faixa, cores dos modais e o
    que mudou no mobile."""

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        PlaybackState.objects.create(room=self.room)

        # com faixa: a lista vazia não renderiza linha nenhuma
        track = Track.objects.create(uploader=self.host, file='tracks/1/a.wav', title='A',
                                     duration_ms=1000, status=Track.Status.READY)
        RoomTrack.objects.create(room=self.room, track=track, added_by=self.host, position=0)
        self.client.force_login(self.host)

    def _html(self):
        return self.client.get(f'/rooms/{self.room.id}/').content.decode()

    def _asset(self, caminho):
        return (Path(settings.BASE_DIR) / 'static' / caminho).read_text(encoding='utf-8')

    # --- data ----------------------------------------------------------

    def test_a_data_da_faixa_nao_repete_o_ano_atual(self):
        """O `naturalday` devolvia "14 De Agosto De 2026" — o ano é ruído
        quando é o ano corrente, e ocupa espaço numa linha estreita."""
        from datetime import timedelta

        from django.utils import timezone

        from rooms.services.queue import data_curta

        agora = timezone.now()
        self.assertEqual(data_curta(agora), 'Hoje')
        self.assertEqual(data_curta(agora - timedelta(days=1)), 'Ontem')

        # uma data do ano corrente: sem ano
        deste_ano = timezone.localtime(agora).replace(month=1, day=14)
        if deste_ano.date() >= timezone.localtime(agora).date():
            deste_ano = deste_ano.replace(year=deste_ano.year)
        texto = data_curta(deste_ano)
        self.assertIn('14 de janeiro', texto)
        self.assertNotIn(str(deste_ano.year), texto)

        # de outro ano: com ano, senão perde a referência
        outro = timezone.localtime(agora).replace(year=timezone.localtime(agora).year - 2)
        self.assertIn(str(outro.year), data_curta(outro))

        self.assertEqual(data_curta(None), '')

    def test_a_fila_manda_o_mesmo_texto_de_data(self):
        """Se fossem duas implementações, a linha do servidor e a criada
        pelo JavaScript diriam a data de jeitos diferentes na mesma lista."""
        from rooms.services.queue import serialize_queue

        track = Track.objects.create(uploader=self.host, file='tracks/1/a.wav', title='A',
                                     duration_ms=1000, status=Track.Status.READY)
        RoomTrack.objects.create(room=self.room, track=track, added_by=self.host, position=0)
        self.assertEqual(serialize_queue(self.room.id)[0]['subtitle'], 'Hoje')

    # --- botões --------------------------------------------------------

    def test_salvar_vem_depois_de_deletar(self):
        rodape = self._html().split('class="room-settings-actions"', 1)[1].split('</footer>', 1)[0]
        self.assertLess(rodape.index('settingsDeleteRoomBtn'), rodape.index('settingsSaveBtn'))

    def test_botoes_de_confirmacao_sao_brancos_com_letra_preta(self):
        css = css_bundle('base')
        regra = css.split('.modal-btn-full.is-primary {', 1)[1].split('}', 1)[0]
        self.assertIn('background: #ffffff', regra)
        self.assertIn('color: #101010', regra)

        pequeno = css.split('.modal-btn.primary {', 1)[1].split('}', 1)[0]
        self.assertIn('#ffffff', pequeno)
        self.assertIn('#101010', pequeno)

    # --- faixa ---------------------------------------------------------

    def test_o_numero_vira_play_no_hover(self):
        self.assertIn('track-num-play', self._html())

        css = css_bundle('room')
        # só no ponteiro fino: no toque não existe "passar por cima", e o
        # ícone ficaria preso na última linha tocada
        self.assertIn('@media (hover: hover)', css)
        trecho = css.split('.track-num-play {', 1)[1][:600]
        self.assertIn('display: none', trecho)

    def test_remover_faixa_pede_confirmacao(self):
        js = js_da_sala()
        trecho = js.split("trackMenuRemove.addEventListener", 1)[1][:1200]
        self.assertIn('askConfirm', trecho)
        # pedir remoção não precisa: quem decide é a outra pessoa
        self.assertLess(trecho.index('requestRemoveTrack'), trecho.index('askConfirm'))

    # --- perfil e topbar ------------------------------------------------

    def test_sair_esta_no_modal_de_perfil_e_nao_na_topbar(self):
        for html in (self._html(), self.client.get('/').content.decode()):
            modal = html.split('id="profileModal"', 1)[1].split('</div>\n</div>', 1)[0]
            self.assertIn('profile-logout', modal)

            # `class="topbar` sem fechar as aspas: a topbar do menu
            # principal virou `class="topbar home-topbar"` e o recorte
            # antigo não a encontrava mais — o teste quebrava por causa do
            # nome da classe, não por "Sair" ter voltado pra lá.
            topbar = html.split('class="topbar', 1)[1].split('</header>', 1)[0]
            self.assertNotIn('logout', topbar)

    # --- disco e câmera -------------------------------------------------

    def test_o_disco_gira_conforme_a_velocidade(self):
        css = css_bundle('base')
        self.assertIn('var(--disco-volta', css)

        js = js_da_sala()
        self.assertIn('DISCO_VOLTA_BASE', js)
        # mudar a DURAÇÃO mantém o ângulo; reiniciar a animação daria um pulo
        self.assertIn("setProperty('--disco-volta'", js)

    def test_a_foto_da_camera_sai_igual_ao_preview(self):
        css = css_bundle('room')
        video = css.split('.cover-camera video {', 1)[1].split('}', 1)[0]
        self.assertIn('scaleX(-1)', video)

        js = self._asset('js/modals/cover.js')
        self.assertIn('ctx.scale(-1, 1)', js)

    # --- auréola --------------------------------------------------------

    def test_a_aureola_usa_as_cores_da_capa(self):
        js = self._asset('js/audio/ambient.js')
        self.assertIn('function paletaDaImagem', js)
        self.assertIn('estado.paleta', js)

        css = css_bundle('room')
        self.assertIn('var(--amb-c1', css)

    def test_a_aureola_cabe_na_tela_do_celular(self):
        """No desktop ela estoura a capa de propósito; em 390px o mesmo
        estouro tingia a página inteira."""
        css = css_bundle('room')
        # A regra de layout vem antes do bloco posterior do player mobile.
        mobile = (Path(settings.BASE_DIR) / 'static/css/room/responsive.css').read_text(encoding='utf-8')
        regra = mobile.split('.room-cover-ambient {', 1)[1].split('}', 1)[0]
        self.assertIn('inset: -6%', regra)
        self.assertIn('blur(28px)', regra)

    # --- topbar ---------------------------------------------------------

    def test_a_topbar_nao_tem_mais_balao(self):
        ui = self._asset('js/shared/ui.js')
        trecho = ui.split('SELETOR_SEM_TOOLTIP', 1)[1][:400]
        self.assertIn("'.topbar'", trecho)



class LinhaDoRodapeTests(TestCase):
    """No menu principal, "Criar uma sala" divide a linha do rodapé com o
    tocador flutuante em vez de cair por cima dele."""

    def setUp(self):
        self.user = User.objects.create_user('anderson', password='segredo123')
        self.client.force_login(self.user)

    def test_a_linha_e_persistente_e_leva_o_tocador(self):
        js = (Path(settings.BASE_DIR) / 'static/js/shared/navigation.js').read_text(encoding='utf-8')
        self.assertIn("bottomRow.className = 'bottom-bar-row'", js)
        self.assertIn("bottomRow.id = 'sarauBottomBar'", js)
        self.assertIn('bottomRow.appendChild(player)', js)

    def test_o_menu_principal_empresta_o_botao_pra_linha(self):
        js = (Path(settings.BASE_DIR) / 'static/js/pages/home.js').read_text(encoding='utf-8')
        self.assertIn("document.getElementById('sarauBottomBar')", js)
        self.assertIn('bottomRow.appendChild(fabWrap)', js)
        # e o devolve na saída: o botão é filho da página que vai embora
        dispose = js.split('return () => {', 1)[1].split('};', 1)[0]
        self.assertIn('root.appendChild(fabWrap)', dispose)

    def test_ao_lado_da_barra_o_botao_e_redondo(self):
        css = css_bundle('base')
        regra = css.split('.bottom-bar-row .fab {', 1)[1].split('}', 1)[0]
        self.assertIn('border-radius: 50%', regra)
        self.assertIn('.bottom-bar-row .fab .fab-label { display: none; }', css)
        # sem barra na tela ele volta a ser a pílula com rótulo, por CSS:
        # quem manda é o [hidden] do tocador
        self.assertIn('.bottom-bar-row .floating-player[hidden] ~ .fab-wrap .fab', css)

    def test_o_rotulo_do_botao_e_um_span(self):
        """Sem o `<span>`, esconder o texto do botão redondo levaria o
        ícone junto — e com ele o `aria-label`, que é o nome do botão pra
        quem não vê o "+"."""
        html = self.client.get('/rooms/').content.decode()
        self.assertIn('class="fab-label">Criar uma sala<', html)
        self.assertIn('aria-label="Criar uma sala"', html)



class IconeDosParticipantesTests(TestCase):
    """"Mostrar ícone dos participantes": o avatar de quem subiu cada faixa."""

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        PlaybackState.objects.create(room=self.room)
        self.client.force_login(self.host)

    def _html(self):
        return self.client.get(f'/rooms/{self.room.id}/').content.decode()

    def test_fica_na_aba_sala_e_nasce_ligada(self):
        self.assertTrue(self.room.show_uploader_avatars)
        html = self._html()
        sala = html.split('id="settings-pane-sala"', 1)[1].split('id="settings-pane-permissoes"', 1)[0]
        self.assertIn('id="settingsShowAvatars"', sala)
        self.assertIn('showUploaderAvatars: true', html)
        self.assertIn('class="track-list" id="trackList"', html)

    def test_desligada_a_lista_nasce_sem_os_avatares(self):
        self.room.show_uploader_avatars = False
        self.room.save(update_fields=['show_uploader_avatars'])
        self.assertIn('class="track-list hide-uploaders" id="trackList"', self._html())

    def test_o_css_esconde_so_dentro_da_lista(self):
        css = css_bundle('room')
        regra = css.split('.track-list.hide-uploaders .track-uploader {', 1)[1].split('}', 1)[0]
        self.assertIn('display: none', regra)

    def test_salva_e_chega_ao_vivo(self):
        from rooms.services.queue import serialize_room

        resp = self.client.patch(f'/api/rooms/{self.room.id}/',
                                 {'show_uploader_avatars': False},
                                 content_type='application/json')
        self.assertEqual(resp.status_code, 200)
        self.room.refresh_from_db()
        self.assertFalse(self.room.show_uploader_avatars)
        self.assertIn('show_uploader_avatars', serialize_room(self.room))

        js = js_da_sala()
        self.assertIn("show_uploader_avatars: settingsShowAvatars.classList.contains('is-on')", js)
        self.assertIn('aplicaMostrarAvatares(room.show_uploader_avatars)', js)




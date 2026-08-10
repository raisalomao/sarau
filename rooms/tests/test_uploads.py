"""Regressões de uploads."""
from pathlib import Path

from django.conf import settings
from django.contrib.auth import get_user_model
from django.test import TestCase
from rooms.models import PlaybackState, Room, RoomMembership, RoomTrack
from tracks.models import Track

from .helpers import css_bundle, js_da_sala

User = get_user_model()


class AvatarDeUploadTests(TestCase):
    """O avatar da faixa recém-enviada tinha cor e iniciais chutadas pelo
    front, então mudava sozinho quando a página era recarregada."""

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        PlaybackState.objects.create(room=self.room)
        self.client.force_login(self.host)

    def test_contexto_traz_cor_e_iniciais_do_usuario(self):
        from rooms.services.queue import _avatar_hue, _initials

        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        self.assertIn(f'currentUserHue: {_avatar_hue(self.host.id)}', html)
        self.assertIn(f"currentUserInitials: '{_initials(self.host.username)}'", html)

    def test_a_linha_de_upload_vira_faixa_pelo_mesmo_template(self):
        """Era o remendo manual que esquecia as barrinhas de "tocando"."""
        js = js_da_sala()
        trecho = js.split('async function uploadOne', 1)[1].split('\n}', 1)[0]
        self.assertIn('trackRowTemplate(item)', trecho)
        # o kebab e a data não são mais colados na mão
        self.assertNotIn("createElement('button')", trecho)



class MenusEModaisNovosTests(TestCase):
    """Ordenar a fila, os dois botões novos da faixa e o painel do EQ."""

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        PlaybackState.objects.create(room=self.room)
        self.client.force_login(self.host)

    def _html(self):
        return self.client.get(f'/rooms/{self.room.id}/').content.decode()

    def _js(self):
        return js_da_sala()

    # --- menu da faixa -------------------------------------------------

    def test_menu_da_faixa_tem_os_tres_itens(self):
        html = self._html()
        for elemento in ('trackMenuQueueNext', 'trackMenuStudio', 'trackMenuRemove'):
            self.assertIn(f'id="{elemento}"', html)

    def test_adicionar_a_fila_nao_mexe_na_ordem_da_sala(self):
        """Antes isto movia a faixa pra logo depois da atual — ou seja,
        escolher a próxima música bagunçava a biblioteca inteira pra todo
        mundo. Agora enfileira numa lista separada."""
        trecho = self._js().split("trackMenuQueueNext').addEventListener", 1)[1][:900]
        self.assertIn('player.upNextAdd', trecho)
        self.assertNotIn('reorderTracks', trecho)

    # --- ficha técnica --------------------------------------------------

    def test_a_ficha_tecnica_mora_no_cabecalho_do_studio(self):
        """O Studio tomou o lugar de "Mais informações" no menu da faixa, e
        a ficha (tom, BPM, formato) veio junto em vez de sumir — é a mesma
        informação, agora onde se trabalha a faixa."""
        html = self._html()
        for elemento in ('studioChipKey', 'studioChipBpm', 'studioChipSpecs'):
            self.assertIn(f'id="{elemento}"', html)
        self.assertNotIn('id="trackInfoModal"', html)

    def test_tom_e_bpm_sao_calculados_no_navegador_e_devolvidos(self):
        js = self._js()
        self.assertIn('SarauTrackAnalysis', js)
        self.assertIn('/analysis/', js)
        # o arquivo da análise é carregado antes de quem o usa
        self.assertIn('js/audio/analysis.js', self._html())

    # --- ordenar -------------------------------------------------------

    def test_submenu_de_ordenar_tem_os_tres_criterios(self):
        html = self._html()
        self.assertIn('id="sortTracksBtn"', html)
        self.assertIn('id="sortMenu"', html)
        for criterio in ('alpha', 'upload', 'duration'):
            self.assertIn(f'data-sort="{criterio}"', html)

    def test_ordenar_persiste_a_ordem(self):
        """Sem persistir, a lista voltaria ao normal no próximo
        `queue.update` — e as outras pessoas veriam a ordem antiga."""
        trecho = self._js().split('const CRITERIOS', 1)[1][:2500]
        self.assertIn('player.reorderTracks(ordem)', trecho)

    def test_a_fila_expoe_a_data_de_adicao(self):
        """É por ela que "Ordenar por data de upload" desempata, já que
        `position` guarda a ordem manual."""
        from rooms.services.queue import serialize_queue

        track = Track.objects.create(uploader=self.host, file='tracks/1/a.wav', title='A',
                                     duration_ms=1000, status=Track.Status.READY)
        RoomTrack.objects.create(room=self.room, track=track, added_by=self.host, position=0)
        item = serialize_queue(self.room.id)[0]
        self.assertIn('added_at', item)
        self.assertTrue(item['added_at'])

    # --- equalizador ---------------------------------------------------

    def test_painel_do_eq_tem_titulo_bypass_e_palco(self):
        html = self._html()
        self.assertIn('class="eq-panel"', html)
        self.assertIn('class="eq-stage"', html)
        # o Bypass vive DENTRO do palco: some junto com a aba, sem o JS
        # precisar escondê-lo nas outras
        palco = html.split('class="eq-stage"', 1)[1].split('</div>', 1)[0]
        self.assertIn('id="eqBypassBtn"', palco)
        self.assertIn('id="eqVisualizer"', html)
        # a bolinha é o ÚNICO controle do ganho: os knobs saíram, e com
        # eles a chance de o mesmo ajuste discordar em dois lugares
        self.assertNotIn('eq-knob', html)
        for knob in ('eqKnobLow', 'eqKnobMid', 'eqKnobHigh'):
            self.assertNotIn(f'id="{knob}"', html)

    def test_a_curva_vem_dos_filtros_de_verdade(self):
        """`getFrequencyResponse` é o próprio navegador respondendo o que o
        biquad faz — desenhar a fórmula à mão seria uma segunda verdade."""
        player_js = (Path(settings.BASE_DIR) / 'static/js/audio/player.js').read_text(encoding='utf-8')
        self.assertIn('getFrequencyResponse', player_js)
        self.assertIn('getEqResponse', self._js())

    def test_as_bolinhas_sao_arrastaveis_no_toque(self):
        js = self._js()
        self.assertIn("canvas.addEventListener('pointerdown'", js)
        self.assertIn("canvas.setPointerCapture(e.pointerId)", js)
        css = css_bundle('base')
        # sem isto o mobile rola a página em vez de mexer na curva
        bloco = css.split('.eq-visualizer {', 1)[1].split('}', 1)[0]
        self.assertIn('touch-action: none', bloco)



class UploadEVolumeTests(TestCase):
    """Indicador de upload discreto, volume com mudo e submenu que não fecha
    o menu de origem."""

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        PlaybackState.objects.create(room=self.room)
        self.client.force_login(self.host)

    def _asset(self, caminho):
        return (Path(settings.BASE_DIR) / 'static' / caminho).read_text(encoding='utf-8')

    # --- upload --------------------------------------------------------

    def test_upload_sem_barra_de_progresso(self):
        for corpo in (js_da_sala(), css_bundle('room')):
            self.assertNotIn('track-upload-bar', corpo)

    def test_indicador_de_upload_e_discreto_mas_o_erro_nao(self):
        css = css_bundle('room')
        # a mesma cor do "Hoje"/"Ontem": a linha que sobe ocupa o lugar da data
        data = css.split('.track-date {', 1)[1].split('}', 1)[0]
        subindo = css.split('.track-date.is-uploading {', 1)[1].split('}', 1)[0]
        self.assertIn('var(--text-faint)', data)
        self.assertIn('var(--text-faint)', subindo)

        falhou = css.split('.track-date.is-failed {', 1)[1].split('}', 1)[0]
        self.assertIn('#ff6b6b', falhou)

    def test_a_ficha_tecnica_chega_ao_banco(self):
        """`update_fields` sem os campos novos descartava taxa, bits, canais
        e tamanho em silêncio — o modal de informações ficava vazio."""
        views = (Path(settings.BASE_DIR) / 'tracks/views.py').read_text(encoding='utf-8')
        salvamento = views.split('extract_basic_metadata(track', 1)[1].split('track.save(', 1)[1]
        salvamento = salvamento.split(')', 1)[0]
        for campo in ('sample_rate', 'bit_depth', 'channels', 'file_size'):
            self.assertIn(campo, salvamento)

    # --- volume --------------------------------------------------------

    def test_o_botao_de_volume_tem_os_dois_icones(self):
        """Alternar por `hidden` em vez de reescrever o innerHTML: trocar o
        conteúdo destrói o nó que recebeu o pointerdown."""
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        self.assertIn('volume-icon-on', html)
        self.assertIn('volume-icon-off', html)

    def test_a_pilula_do_volume_engloba_o_botao(self):
        css = css_bundle('base')
        popover = css.split('.volume-popover {', 1)[1].split('}', 1)[0]
        # desce até atrás do ícone: os dois viram uma peça só
        self.assertIn('bottom: -7px', popover)
        self.assertIn('padding: 18px 0 46px', popover)
        # e o botão fica por cima, senão o clique cairia na pílula
        self.assertIn('#volumeBtn {', css)

    def test_clicar_no_icone_com_o_controle_aberto_muta(self):
        js = js_da_sala()
        trecho = js.split("volumeBtn.addEventListener('click'", 1)[1][:700]
        self.assertIn('alternaMudo()', trecho)
        self.assertIn('isOpen(volumePopover)', trecho)

    # --- submenu -------------------------------------------------------

    def test_o_submenu_de_ordenar_preserva_o_menu_da_sala(self):
        ui = self._asset('js/shared/ui.js')
        self.assertIn('paiDoPopover', ui)

        js = js_da_sala()
        trecho = js.split("sortTracksBtn.addEventListener('click'", 1)[1][:900]
        self.assertIn('parent: roomMenu', trecho)




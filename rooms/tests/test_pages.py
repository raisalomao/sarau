"""Regressões de pages."""
from pathlib import Path

from django.conf import settings
from django.contrib.auth import get_user_model
from django.test import TestCase
from rooms.models import PlaybackState, Room, RoomMembership, RoomTrack
from tracks.models import Track

from .helpers import css_bundle, js_da_sala

User = get_user_model()


class PageSmokeTests(TestCase):
    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        PlaybackState.objects.create(room=self.room)
        t = Track.objects.create(uploader=self.host, file='tracks/1/a.wav',
                                 title='Faixa A', duration_ms=180000, status=Track.Status.READY)
        RoomTrack.objects.create(room=self.room, track=t, added_by=self.host, position=0)
        self.client.force_login(self.host)

    def test_home_renderiza(self):
        r = self.client.get('/')
        self.assertEqual(r.status_code, 200)

    def test_sala_renderiza_com_avatar_na_faixa(self):
        r = self.client.get(f'/rooms/{self.room.id}/')
        self.assertEqual(r.status_code, 200)
        html = r.content.decode()
        self.assertIn('track-uploader', html)
        self.assertIn('AN', html)                 # iniciais de "anderson"
        self.assertIn('dropOverlay', html)        # área de arrastar arquivos
        self.assertIn('syncPrompt', html)         # aviso de sincronia
        self.assertIn('added_by_initials', html)  # contexto JS da fila
        self.assertNotIn('memberAvatars', html)   # saiu da barra de ações

    def test_elementos_com_hidden_nascem_ocultos(self):
        """Regressão: `display: flex` vencia o [hidden] do overlay de arquivos e do aviso de sincronia."""
        from pathlib import Path

        from django.conf import settings

        css_dir = Path(settings.BASE_DIR) / 'static' / 'css'
        sarau_css = css_bundle('base')
        room_css = css_bundle('room')

        # rede de segurança global
        self.assertIn('[hidden] { display: none !important; }', sarau_css)

        # e a regra explícita de cada overlay novo
        for selector in ('.drop-overlay[hidden]', '.sync-prompt[hidden]'):
            self.assertIn(selector, room_css)

    def test_cor_da_capa_e_estavel(self):
        from rooms.views.pages import _cover_hues
        self.assertEqual(_cover_hues(self.room.id, 1), _cover_hues(self.room.id, 1))



class BuscaDeSalaVaziaTests(TestCase):
    """Busca aberta e vazia mostra um cartaz com a lupa no lugar da grade."""

    def setUp(self):
        self.user = User.objects.create_user('anderson', password='segredo123')
        self.client.force_login(self.user)

    def test_o_cartaz_existe_e_nasce_escondido(self):
        html = self.client.get('/rooms/').content.decode()
        self.assertIn('id="roomSearchIdle"', html)
        self.assertIn('Pesquise por uma sala', html)
        # a lupa grande do cartaz, e não a do campo
        self.assertIn('empty-state-icon', html)
        # nasce escondido: a busca começa fechada
        trecho = html.split('id="roomSearchIdle"', 1)[1].split('>', 1)[0]
        self.assertIn('hidden', trecho)

    def test_quem_acende_o_cartaz_e_a_falta_do_que_buscar(self):
        js = (Path(settings.BASE_DIR) / 'static/js/pages/home.js').read_text(encoding='utf-8')
        trecho = js.split('function filterRooms()', 1)[1].split('\n      }', 1)[0]
        self.assertIn("byId('roomSearchIdle')", trecho)
        self.assertIn('searchIdle.hidden = !waitingForQuery', trecho)



class FecharABuscaTests(TestCase):
    """O botão ao lado do campo é "Fechar" e limpa o campo e o filtro de estilo."""

    def setUp(self):
        self.user = User.objects.create_user('anderson', password='segredo123')
        self.client.force_login(self.user)

    def test_o_botao_diz_fechar(self):
        html = self.client.get('/rooms/').content.decode()
        self.assertIn('id="closeRoomSearch"', html)
        self.assertIn('>Fechar<', html)
        self.assertNotIn('clearRoomSearch', html)

    def test_o_clique_fecha_a_busca(self):
        js = (Path(settings.BASE_DIR) / 'static/js/pages/home.js').read_text(encoding='utf-8')
        trecho = js.split("closeSearchButton.addEventListener('click'", 1)[1].split('});', 1)[0]
        self.assertIn('closeSearch()', trecho)
        # e o foco volta pra lupa, que é de onde o gesto saiu
        self.assertIn('searchButton.focus()', trecho)



class SemDicaDeRenomearTests(TestCase):
    """Sem tooltip nem realce de hover nos nomes da sala e da faixa."""

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        PlaybackState.objects.create(room=self.room)
        self.client.login(username='anderson', password='segredo123')

    def test_o_tooltip_sumiu_dos_dois(self):
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        self.assertNotIn('Clique para renomear', html)

    def test_o_titulo_do_studio_nao_acende_no_hover(self):
        css = css_bundle('room')
        self.assertNotIn('.studio-track-title.is-editable:hover', css)
        # o foco continua marcando: aí a edição está de fato acontecendo
        self.assertIn('.studio-track-title.is-editable:focus', css)



class MenuDeCompartilharTests(TestCase):
    """O menu mostra o código em vez de prometer copiá-lo."""

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        PlaybackState.objects.create(room=self.room)
        self.client.login(username='anderson', password='segredo123')

    def _html(self):
        return self.client.get(f'/rooms/{self.room.id}/').content.decode()

    def test_o_codigo_aparece_escrito_no_menu(self):
        """"Copiar código" mostra o código antes do clique, para ditar a alguém."""
        html = self._html()
        menu = html.split('id="shareMenu"', 1)[1].split('</div>', 1)[0]
        self.assertIn('id="shareRoomCode"', menu)
        self.assertIn(self.room.code, menu)
        self.assertNotIn('Copiar código', menu)

    def test_o_codigo_vem_do_servidor_e_nao_do_javascript(self):
        """Escrito pelo template, ele está na tela antes de qualquer script
        rodar — e continua lá se algum script falhar."""
        html = self._html()
        self.assertIn(f'id="shareRoomCode">{self.room.code}<', html)

    def test_clicar_continua_copiando(self):
        js = js_da_sala()
        copiar = js.split("""[data-action="copy-code"]').addEventListener""", 1)[1] \
                   .split('});', 1)[0]
        self.assertIn('navigator.clipboard.writeText(CTX.roomCode)', copiar)

    def test_o_qr_perdeu_o_verbo(self):
        """O menu inteiro é de ações: "Gerar" não distinguia este item dos
        outros, só o deixava mais comprido."""
        html = self._html()
        menu = html.split('id="shareMenu"', 1)[1].split('</div>', 1)[0]
        self.assertIn('QR Code', menu)
        self.assertNotIn('Gerar QR Code', menu)





class ShareMetaTests(TestCase):
    """O que um buscador ou o WhatsApp veem sem estar logados."""

    def test_robots_txt_bloqueia_o_que_exige_login(self):
        r = self.client.get('/robots.txt')
        self.assertEqual(r.status_code, 200)
        self.assertTrue(r['Content-Type'].startswith('text/plain'))
        corpo = r.content.decode()
        for caminho in ('/rooms/', '/api/', '/admin/', '/media/'):
            self.assertIn(f'Disallow: {caminho}', corpo)

    def test_login_tem_previa_de_link_com_imagem_absoluta(self):
        r = self.client.get('/login/', secure=True, HTTP_HOST='sarau.app.br')
        html = r.content.decode()
        self.assertIn('<meta name="description"', html)
        self.assertIn('property="og:title"', html)
        self.assertIn('content="https://sarau.app.br/static/', html)
        self.assertIn('og-sarau', html)

    def test_imagem_da_previa_existe_no_tamanho_certo(self):
        from PIL import Image
        caminho = Path(settings.BASE_DIR) / 'static' / 'img' / 'og-sarau.png'
        with Image.open(caminho) as img:
            self.assertEqual(img.size, (1200, 630))

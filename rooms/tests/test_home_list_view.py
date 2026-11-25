"""Home em coletânea ou em lista (botão ao lado da busca)."""
from pathlib import Path

from django.conf import settings
from django.contrib.auth import get_user_model
from django.test import TestCase

from rooms.models import Room, RoomMembership, RoomTrack
from tracks.models import Track


class HomeListViewTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.user = get_user_model().objects.create_user('ouvinte')
        cls.room = Room.objects.create(host=cls.user, name='Sala cheia')
        RoomMembership.objects.create(room=cls.room, user=cls.user, is_host=True)
        # posições fora da ordem de criação: a lista segue a ordem da sala
        for posicao, titulo in [(6, 'Sétima'), (0, 'Primeira'), (1, 'Segunda'), (2, ''),
                                (3, 'Quarta'), (4, 'Quinta'), (5, 'Sexta')]:
            track = Track.objects.create(uploader=cls.user, file=f'tracks/1/{posicao}.wav', title=titulo,
                                         duration_ms=60_000, status=Track.Status.READY)
            RoomTrack.objects.create(room=cls.room, track=track, added_by=cls.user, position=posicao)
        cls.empty = Room.objects.create(host=cls.user, name='Sala vazia')
        RoomMembership.objects.create(room=cls.empty, user=cls.user, is_host=True)

    def setUp(self):
        self.client.force_login(self.user)

    def html(self):
        return self.client.get('/rooms/').content.decode()

    def test_sem_cookie_abre_em_lista(self):
        html = self.html()
        self.assertIn('class="room-grid is-entrando is-list" id="roomSearchGrid"', html)
        self.assertIn('id="roomsViewToggle"', html)
        self.assertIn('data-view="list"', html)
        self.assertIn('Ver em coletânea', html)

    def test_cookie_de_coletanea_desenha_a_grade(self):
        self.client.cookies['sarau_rooms_view'] = 'grid'
        html = self.html()
        self.assertIn('class="room-grid is-entrando" id="roomSearchGrid"', html)
        self.assertIn('data-view="grid"', html)
        self.assertIn('Ver em lista', html)

    def test_cookie_de_lista_ja_desenha_a_lista(self):
        self.client.cookies['sarau_rooms_view'] = 'list'
        html = self.html()
        self.assertIn('class="room-grid is-entrando is-list" id="roomSearchGrid"', html)
        self.assertIn('data-view="list"', html)
        self.assertIn('Ver em coletânea', html)

    def test_cookie_invalido_volta_para_o_padrao_lista(self):
        self.client.cookies['sarau_rooms_view'] = '"><script>'
        html = self.html()
        self.assertIn('class="room-grid is-entrando is-list" id="roomSearchGrid"', html)
        self.assertNotIn('<script>"', html)

    def test_card_traz_contagem_duracao_e_as_cinco_primeiras_na_ordem_da_sala(self):
        sala = self.client.get('/rooms/').context['rooms']
        sala = next(r for r in sala if r.id == self.room.id)
        self.assertEqual(sala.track_count, 7)
        self.assertEqual(sala.total_duration, '7m 0s')
        self.assertEqual(sala.preview_titles, ['Primeira', 'Segunda', 'Sem título', 'Quarta', 'Quinta'])

        html = self.html()
        self.assertIn('<span>7 faixas</span> · <span>7m 0s</span> · <span>1 ouvinte</span>', html)
        self.assertIn('<span class="room-track-num">5.</span>Quinta', html)
        self.assertNotIn('Sexta', html)

    def test_sala_sem_faixas_nao_tem_lista_vazia(self):
        html = self.html()
        self.assertIn('<span>Nenhuma faixa ainda</span> · <span>1 ouvinte</span>', html)
        self.assertNotIn('0 faixas', html)
        self.assertEqual(html.count('class="room-tracks"'), 1)

    def test_o_botao_fica_ao_lado_da_busca(self):
        html = self.html()
        self.assertLess(html.index('id="profileBtn"'), html.index('id="roomsViewToggle"'))
        self.assertLess(html.index('id="roomsViewToggle"'), html.index('id="focusRoomSearch"'))

    def test_js_grava_o_cookie_que_o_servidor_le(self):
        js = (Path(settings.BASE_DIR) / 'static/js/pages/home.js').read_text(encoding='utf-8')
        self.assertIn('sarau_rooms_view=', js)
        self.assertIn("classList.toggle('is-list'", js)

    def test_css_esconde_o_que_e_da_lista_na_coletanea(self):
        css = (Path(settings.BASE_DIR) / 'static/css/home/rooms.css').read_text(encoding='utf-8')
        self.assertIn('.room-grid:not(.is-list) .room-tracks', css)
        self.assertIn('mask-image: linear-gradient(to bottom', css)

    def test_icone_do_botao_nao_depende_do_id(self):
        """Na navegação sem recarregar, o navigation.js troca os ids do home
        (`home-roomsViewToggle`): regra presa ao id mostrava os dois ícones."""
        css = (Path(settings.BASE_DIR) / 'static/css/home/rooms.css').read_text(encoding='utf-8')
        self.assertIn('.rooms-view-toggle[data-view="grid"] .view-icon-grid', css)
        self.assertNotIn('#roomsViewToggle', css)
        self.assertIn('class="icon-btn rooms-view-toggle"', self.html())

    def test_capa_da_lista_tem_o_tamanho_da_coletanea(self):
        """A capa não muda de tamanho ao trocar de modo (no desktop)."""
        css = (Path(settings.BASE_DIR) / 'static/css/home/rooms.css').read_text(encoding='utf-8')
        bloco = css.split('.room-grid.is-list .room-cover {', 1)[1].split('}', 1)[0]
        self.assertNotIn('width', bloco)
        self.assertNotIn('height', bloco)

    def test_lista_nao_vaza_da_tela_estreita(self):
        """`1fr` não deixa a coluna ficar menor que o conteúdo: um nome de
        faixa comprido alargava a lista além da tela do celular."""
        css = (Path(settings.BASE_DIR) / 'static/css/home/rooms.css').read_text(encoding='utf-8')
        bloco = css.split('.room-grid.is-list {', 1)[1].split('}', 1)[0]
        self.assertIn('grid-template-columns: minmax(0, 1fr);', bloco)

    def test_no_celular_e_sempre_lista_e_o_botao_some(self):
        base = Path(settings.BASE_DIR)
        css = (base / 'static/css/home/rooms.css').read_text(encoding='utf-8')
        self.assertIn('@media (max-width: 640px) {\n  .rooms-view-toggle {\n    display: none;', css)
        js = (base / 'static/js/pages/home.js').read_text(encoding='utf-8')
        self.assertIn("const MODO_LISTA_FIXO = '(max-width: 640px)';", js)
        self.assertIn("celular.addEventListener('change', pintaGrade);", js)
        # o script que liga a lista antes de a página aparecer vem logo
        # depois da grade, mesmo com o cookie de coletânea
        self.client.cookies['sarau_rooms_view'] = 'grid'
        html = self.html()
        grade = html.index('id="roomSearchGrid"')
        script = html.index("matchMedia('(max-width: 640px)')")
        self.assertLess(grade, script)
        self.assertLess(script, html.index('id="roomSearchEmpty"'))

    def test_botao_de_entrar_tem_balao_mesmo_na_topbar(self):
        """A topbar não ganha balão a partir de `title` (o ui.js o remove);
        o de entrar numa sala vem direto em `data-sarau-tip`."""
        html = self.html()
        botao = html.split('id="joinByCodeBtn"', 1)[1].split('>', 1)[0]
        self.assertIn('data-sarau-tip="Entrar em uma sala"', botao)
        self.assertNotIn('title=', botao)

    def test_lista_nao_pinta_fundo_no_hover(self):
        css = (Path(settings.BASE_DIR) / 'static/css/home/rooms.css').read_text(encoding='utf-8')
        self.assertNotIn('.room-grid.is-list .room-card:hover', css)


class RenomearSemSelecionarTudoTests(TestCase):
    """Abrir "Renomear" põe o cursor no fim do nome, sem selecionar o texto."""

    def test_nenhum_renomear_seleciona_o_nome_inteiro(self):
        base = Path(settings.BASE_DIR) / 'static/js'
        for arquivo in ('pages/home.js', 'room/modals/rename.js'):
            js = (base / arquivo).read_text(encoding='utf-8')
            self.assertNotIn('renameInput.select()', js, arquivo)
            self.assertIn('renameInput.setSelectionRange(fim, fim)', js, arquivo)


class CampoDeCodigoTests(TestCase):
    """Com 6 caracteres o campo rolava 9px e as letras saíam de cima dos
    traços: o `letter-spacing` também conta depois da última letra."""

    def test_o_campo_cabe_os_seis_caracteres_sem_rolar(self):
        base = Path(settings.BASE_DIR)
        css = (base / 'static/css/modals/base.css').read_text(encoding='utf-8')
        bloco = css.split('.modal-field.code-field {', 1)[1].split('}', 1)[0]
        self.assertIn('width: calc(6 * var(--code-slot) + 12px);', bloco)
        self.assertIn('calc(6 * var(--code-slot)) 2px no-repeat', bloco)
        js = (base / 'static/js/pages/home.js').read_text(encoding='utf-8')
        self.assertIn('joinCodeInput.scrollLeft = 0;', js)


class BotaoAdicionarTests(TestCase):
    """O botão do rodapé virou "Adicionar" e abre um menu com "Criar sala" e
    "Entrar na sala"."""

    def setUp(self):
        user = get_user_model().objects.create_user('alguem')
        self.client.force_login(user)

    def test_o_menu_tem_criar_e_entrar_e_nasce_fechado(self):
        html = self.client.get('/rooms/').content.decode()
        self.assertIn('class="fab-label">Adicionar<', html)
        self.assertIn('aria-haspopup="menu" aria-expanded="false" aria-controls="fabMenu"', html)
        # sem balão: o botão já tem o texto, e o balão cobria o menu aberto
        self.assertNotIn('title=', html.split('id="fabAddBtn"', 1)[1].split('>', 1)[0])
        menu = html.split('id="fabMenu"', 1)[1].split('id="fabAddBtn"', 1)[0]
        self.assertIn('hidden>', html.split('id="fabMenu"', 1)[1].split('\n', 1)[0])
        self.assertIn('id="createRoomBtn"', menu)
        self.assertIn('<span>Criar sala</span>', menu)
        self.assertIn('id="fabJoinBtn"', menu)
        self.assertIn('<span>Entrar na sala</span>', menu)
        # o menu é filho do `.fab-wrap`: vai junto quando o botão é
        # emprestado para a linha do tocador
        wrap = html.split('<div class="fab-wrap">', 1)[1]
        self.assertLess(wrap.index('id="fabMenu"'), wrap.index('id="fabAddBtn"'))

    def test_o_js_alterna_o_rotulo_e_fecha_fora(self):
        js = (Path(settings.BASE_DIR) / 'static/js/pages/home.js').read_text(encoding='utf-8')
        self.assertIn("const rotulo = aberto ? 'Fechar' : 'Adicionar';", js)
        self.assertIn("document.addEventListener('click', fechaFabFora, true);", js)
        dispose = js.split('return () => {', 1)[1].split('};', 1)[0]
        self.assertIn("document.removeEventListener('click', fechaFabFora, true);", dispose)
        entrar = js.split("byId('fabJoinBtn').addEventListener('click', () => {", 1)[1].split('});', 1)[0]
        self.assertIn('openModal(joinModal, joinCodeInput);', entrar)


class VoltarAoInicioTests(TestCase):
    """Voltar após 3 s tocados recomeça a faixa do 00:00."""

    def test_voltar_recomeca_do_zero_na_hora(self):
        js = (Path(settings.BASE_DIR) / 'static/js/audio/player.js').read_text(encoding='utf-8')
        agora = js.split('playTrackNow(trackId) {', 1)[1].split('\n  }', 1)[0]
        self.assertIn('const mesmaFaixa = this._loadedTrackId === trackId;', agora)
        self.assertIn('this.audioEl.currentTime = 0;', agora)
        # e quem está na sala vai junto já na mensagem, sem esperar a deriva
        mudou = js.split('const transportChanged = ', 1)[1].split(';', 1)[0]
        self.assertIn("msg.action === 'change_track'", mudou)

    def test_em_00_01_voltar_recomeca_e_em_00_00_vai_pra_anterior(self):
        js = (Path(settings.BASE_DIR) / 'static/js/room/player/seek.js').read_text(encoding='utf-8')
        self.assertIn('const VOLTAR_RECOMECA_APOS_S = 1;', js)
        voltar = js.split('function goPrevTrack() {', 1)[1].split('\n}', 1)[0]
        self.assertIn('player.audioEl.currentTime >= VOLTAR_RECOMECA_APOS_S', voltar)
        self.assertNotIn('currentTime > 3', voltar)


class SalaTocandoNaCapaTests(TestCase):
    """A sala do tocador flutuante mostra o disco saindo da capa e o botão de
    pausar/tocar no canto dela."""

    def setUp(self):
        user = get_user_model().objects.create_user('ouvinte2')
        room = Room.objects.create(host=user, name='Sala')
        RoomMembership.objects.create(room=room, user=user, is_host=True)
        self.client.force_login(user)

    def test_o_card_traz_o_disco_e_o_botao(self):
        html = self.client.get('/rooms/').content.decode()
        self.assertIn('class="room-disc" aria-hidden="true"', html)
        botao = html.split('class="room-cover-play"', 1)[1].split('</button>', 1)[0]
        self.assertIn('room-cover-play-icon is-play', botao)
        self.assertIn('room-cover-play-icon is-pause', botao)

    def test_a_sala_avisa_e_o_home_escuta(self):
        base = Path(settings.BASE_DIR) / 'static/js'
        sala = (base / 'room/player/playback.js').read_text(encoding='utf-8')
        icone = sala.split('function updatePlayIcon(isPlaying) {', 1)[1].split('\n}', 1)[0]
        self.assertIn("new CustomEvent('sarau:playback'", icone)
        home = (base / 'pages/home.js').read_text(encoding='utf-8')
        self.assertIn("window.addEventListener('sarau:playback', aoTocar);", home)
        dispose = home.split('return () => {', 1)[1].split('};', 1)[0]
        self.assertIn("window.removeEventListener('sarau:playback', aoTocar);", dispose)
        # o botão comanda o próprio tocador e não deixa o <a> abrir a sala
        clique = home.split("e.target.closest('.room-cover-play')", 1)[1].split('});', 1)[0]
        self.assertIn('e.preventDefault();', clique)
        self.assertIn("document.getElementById('floatingPlayPause')", clique)

    def test_o_botao_aparece_tocando_ou_pausado_com_o_tocador_na_tela(self):
        css = (Path(settings.BASE_DIR) / 'static/css/home/rooms.css').read_text(encoding='utf-8')
        self.assertIn('.room-card.is-playing .room-cover-play,\n.room-card.is-in-player .room-cover-play {\n  display: flex;', css)
        # sala aberta sem play (tocador escondido) não mostra botão
        self.assertNotIn('.room-card.is-now-playing .room-cover-play', css)
        js = (Path(settings.BASE_DIR) / 'static/js/pages/home.js').read_text(encoding='utf-8')
        self.assertIn("document.querySelector('.floating-player:not([hidden])')", js)

    def test_no_celular_o_disco_sai_por_baixo(self):
        css = (Path(settings.BASE_DIR) / 'static/css/home/rooms.css').read_text(encoding='utf-8')
        self.assertIn('.room-card.is-playing .room-disc {\n  transform: translateX(12%);', css)
        celular = css.rsplit('@media (max-width: 640px) {', 1)[1]
        self.assertIn('transform: translateY(12%);', celular)


class AvisoDeConexaoTests(TestCase):
    """Queda curta (como a que às vezes acontece ao entrar na sala) não
    mostra "Reconectando…" nem "Conexão restabelecida."."""

    def test_queda_curta_nao_avisa(self):
        js = (Path(settings.BASE_DIR) / 'static/js/room/player/playback.js').read_text(encoding='utf-8')
        self.assertIn('const AVISO_DE_QUEDA_APOS_MS = 4000;', js)
        queda = js.split('player.onConnectionIssue = (reason) => {', 1)[1].split('\n};', 1)[0]
        self.assertIn('setTimeout(', queda)
        volta = js.split('player.onConnectionRestored = () => {', 1)[1].split('\n};', 1)[0]
        self.assertIn('if (!connectionToast) return;', volta)
        self.assertLess(volta.index('if (!connectionToast) return;'), volta.index("showToast('Conexão restabelecida.'"))


class BalaoDeCompartilharTests(TestCase):
    def test_o_botao_de_compartilhar_da_sala_tem_balao(self):
        user = get_user_model().objects.create_user('dono')
        room = Room.objects.create(host=user, name='Sala')
        RoomMembership.objects.create(room=room, user=user, is_host=True)
        self.client.force_login(user)
        html = self.client.get(f'/rooms/{room.id}/').content.decode()
        botao = html.split('id="shareBtn"', 1)[1].split('>', 1)[0]
        self.assertIn('data-sarau-tip="Clique para compartilhar"', botao)
        self.assertNotIn('title=', botao)

    def test_balao_de_foco_so_pelo_teclado(self):
        """Clicar também dá foco: o balão aparecia por cima do menu aberto."""
        ui = (Path(settings.BASE_DIR) / 'static/js/shared/ui.js').read_text(encoding='utf-8')
        foco = ui.split("document.addEventListener('focusin', (e) => {", 1)[1].split('});', 1)[0]
        self.assertIn("e.target.matches(':focus-visible')", foco)


class ComentarioDeTemplateTests(TestCase):
    """`{# #}` do Django só vale numa linha: em várias, o texto ia parar na
    página (aconteceu na topbar da sala)."""

    def test_nenhum_comentario_de_uma_linha_quebrado_em_varias(self):
        base = Path(settings.BASE_DIR)
        quebrados = []
        for pasta in (base / 'rooms/templates', base / 'templates'):
            for arquivo in pasta.rglob('*.html'):
                for n, linha in enumerate(arquivo.read_text(encoding='utf-8').splitlines(), 1):
                    if '{#' in linha and '#}' not in linha:
                        quebrados.append(f'{arquivo.name}:{n}')
        self.assertEqual(quebrados, [])

    def test_a_topbar_da_sala_nao_mostra_o_comentario(self):
        user = get_user_model().objects.create_user('dono2')
        room = Room.objects.create(host=user, name='Sala')
        RoomMembership.objects.create(room=room, user=user, is_host=True)
        self.client.force_login(user)
        html = self.client.get(f'/rooms/{room.id}/').content.decode()
        self.assertNotIn('SELETOR_SEM_TOOLTIP', html)
        self.assertNotIn('{#', html)


class RecuoDasFaixasTests(TestCase):
    def test_a_lista_recua_a_largura_da_coluna_dos_numeros(self):
        """Os números começam onde antes começavam os nomes das faixas."""
        css = (Path(settings.BASE_DIR) / 'static/css/home/rooms.css').read_text(encoding='utf-8')
        lista = css.split('\n.room-tracks {', 1)[1].split('}', 1)[0]
        numero = css.split('\n.room-track-num {', 1)[1].split('}', 1)[0]
        self.assertIn('padding: 0 0 0 20px;', lista)
        self.assertIn('min-width: 20px;', numero)


class LogoDaSalaTests(TestCase):
    """Na sala o logo é só "[sarau]"; o menu principal continua
    "[sarau]. / rooms"."""

    def test_a_sala_mostra_so_o_nome_do_app(self):
        user = get_user_model().objects.create_user('raisalomao')
        room = Room.objects.create(host=user, name='Sala')
        RoomMembership.objects.create(room=room, user=user, is_host=True)
        self.client.force_login(user)
        home = self.client.get('/rooms/').content.decode()
        self.assertIn('<span class="dot">.</span> / rooms</a>', home)
        self.assertNotIn('logo-sub', home)
        sala = self.client.get(f'/rooms/{room.id}/').content.decode()
        logo = sala.split('id="leaveRoomLink">', 1)[1].split('</a>', 1)[0]
        self.assertEqual(logo, '<span style="color: var(--text-dim);">[sarau]</span>')


class InicioDaFaixaNovaTests(TestCase):
    """Faixa nova começa um pouco no futuro: todo mundo carrega o arquivo,
    espera parado no 0:00 e começa junto, sem pular o começo."""

    def test_o_servidor_marca_o_comeco_com_folga(self):
        from rooms import consumers
        self.assertGreater(consumers.INICIO_DE_FAIXA_FOLGA_MS, 0)
        codigo = (Path(settings.BASE_DIR) / 'rooms/consumers.py').read_text(encoding='utf-8')
        trecho = codigo.split("if action == 'change_track':", 1)[1].split('state.save(', 1)[0]
        self.assertIn('state.position_ms = -folga', trecho)
        self.assertIn("INICIO_DE_FAIXA_PRONTA_MS if content.get('pronta') is True", trecho)
        self.assertLess(consumers.INICIO_DE_FAIXA_PRONTA_MS, consumers.INICIO_DE_FAIXA_FOLGA_MS)

    def test_a_proxima_faixa_e_baixada_antes_da_atual_acabar(self):
        js = (Path(settings.BASE_DIR) / 'static/js/room/player/playback.js').read_text(encoding='utf-8')
        self.assertIn('if (proxima != null && proxima !== CURRENT_TRACK_ID) player.preloadTrack(proxima);', js)
        troca = js.split('function playTrackId(trackId) {', 1)[1].split('\n}\n', 1)[0]
        self.assertLess(troca.index('player.faixaPronta(trackId)'), troca.index('player.playTrackNow(trackId)'))
        self.assertIn('player.changeTrack(trackId, pronta);', troca)
        lista = (Path(settings.BASE_DIR) / 'static/js/room/tracks/list.js').read_text(encoding='utf-8')
        self.assertIn('sorteioDaProxima.de !== CURRENT_TRACK_ID', lista)

    def test_o_tocador_espera_no_zero_ate_a_hora_marcada(self):
        js = (Path(settings.BASE_DIR) / 'static/js/audio/player.js').read_text(encoding='utf-8')
        aplica = js.split('  _applyState(seek = true) {', 1)[1].split('\n  }\n', 1)[0]
        self.assertIn('const espera = this.msAteComecar();', aplica)
        self.assertIn('this._seekTo(0);', aplica)
        self.assertIn('this._inicioTimer = setTimeout(', aplica)
        pendente = js.split('  _applyPendingSeek() {', 1)[1].split('\n  }\n', 1)[0]
        self.assertIn('this.msAteComecar() <= 0', pendente)
        clique = js.split('  playTrackNow(trackId) {', 1)[1].split('\n  }\n', 1)[0]
        self.assertIn('this.audioEl.pause();', clique)


class BotaoAdicionarPorCimaDasCapasTests(TestCase):
    """As capas têm `z-index: 1`; sem camada própria, o botão "Adicionar"
    ficava por baixo delas quando a lista rolava por trás dele."""

    def test_o_botao_tem_camada_acima_das_capas(self):
        css = (Path(settings.BASE_DIR) / 'static/css/home/rooms.css').read_text(encoding='utf-8')
        fab = css.split('\n.fab-wrap {', 1)[1].split('}', 1)[0]
        self.assertIn('position: fixed;', fab)
        self.assertIn('z-index: 60;', fab)


class EntradaDasSalasTests(TestCase):
    """Ao abrir o menu principal as salas descem uma a uma."""

    def test_as_salas_entram_de_cima_para_baixo_em_sequencia(self):
        user = get_user_model().objects.create_user('entrada')
        for nome in ('A', 'B', 'C'):
            room = Room.objects.create(host=user, name=nome)
            RoomMembership.objects.create(room=room, user=user, is_host=True)
        self.client.force_login(user)
        html = self.client.get('/rooms/').content.decode()
        self.assertIn('class="room-grid is-entrando', html)
        for i in range(3):
            self.assertIn(f'style="--entrada: {i}"', html)
        css = (Path(settings.BASE_DIR) / 'static/css/home/rooms.css').read_text(encoding='utf-8')
        quadros = css.split('@keyframes sarau-sala-entra {', 1)[1].split('\n}\n', 1)[0]
        self.assertIn('transform: translateY(-20px);', quadros)
        self.assertIn('.room-grid.is-entrando .room-card {', css)
        js = (Path(settings.BASE_DIR) / 'static/js/pages/home.js').read_text(encoding='utf-8')
        self.assertIn("gradeDeEntrada.classList.remove('is-entrando')", js)
        self.assertIn('clearTimeout(fimDaEntrada);', js)


class EntradaDasFaixasTests(TestCase):
    """Na sala, só as faixas descem uma a uma, como as salas no menu."""

    def test_as_faixas_entram_de_cima_para_baixo_em_sequencia(self):
        user = get_user_model().objects.create_user('faixas')
        room = Room.objects.create(host=user, name='Sala')
        RoomMembership.objects.create(room=room, user=user, is_host=True)
        for i in range(3):
            track = Track.objects.create(uploader=user, file=f'tracks/f{i}.wav', title=f'F{i}', duration_ms=1000)
            RoomTrack.objects.create(room=room, track=track, added_by=user, position=i)
        self.client.force_login(user)
        html = self.client.get(f'/rooms/{room.id}/').content.decode()
        self.assertIn('class="track-list is-entrando', html)
        for i in range(3):
            self.assertIn(f'class="track-item" style="--entrada: {i}"', html)
        css = (Path(settings.BASE_DIR) / 'static/css/room/tracks.css').read_text(encoding='utf-8')
        js = (Path(settings.BASE_DIR) / 'static/js/room/tracks/list.js').read_text(encoding='utf-8')
        self.assertIn('.track-list.is-entrando > .track-item {', css)
        self.assertIn('animation: sarau-faixa-entra 0.6s', css)
        render = js.split('function renderQueue(queue) {', 1)[1]
        self.assertIn('if (!jaEmOrdem) linhas.forEach((el) => trackList.appendChild(el));', render)
        self.assertIn("trackList.classList.remove('is-entrando')", js)


class AudioSemPicoteNoCelularTests(TestCase):
    """No celular o contexto não pede o menor buffer e o EQ não passa o som pelo grafo no iPhone (WebKit 221334)."""

    def test_celular_usa_buffer_de_reproducao(self):
        tocador = (Path(settings.BASE_DIR) / 'static/js/audio/player.js').read_text(encoding='utf-8')
        self.assertIn("latencyHint: ehCelular ? 'playback' : 'interactive',", tocador)
        self.assertIn('this._preferNativeOutput = nativeOutput ?? ehIos;', tocador)

    def test_abrir_o_equalizador_nao_troca_a_saida_no_iphone(self):
        eq = (Path(settings.BASE_DIR) / 'static/js/room/sound/equalizer.js').read_text(encoding='utf-8')
        inicio = eq.split('function startVisualizer() {', 1)[1].split('\n}', 1)[0]
        self.assertNotIn('Grafo', inicio)
        self.assertNotIn('_ensureProcessedOutput', inicio)


class TrocaDeSalaTests(TestCase):
    """Com uma sala aberta por trás do menu, abrir OUTRA sala derruba a
    atual: antes, a pessoa confirma ou cancela."""

    def test_abrir_outra_sala_pergunta_antes(self):
        base = Path(settings.BASE_DIR) / 'static/js'
        nav = (base / 'shared/navigation.js').read_text(encoding='utf-8')
        self.assertIn("title: 'Parar a música?',", nav)
        self.assertIn("message: 'Continua tocando para quem ficar na sala.',", nav)
        self.assertIn("confirmLabel: 'Trocar de sala',", nav)
        self.assertIn("cancelLabel: 'Continuar ouvindo',", nav)
        self.assertIn('tocando: session.agora?.() || null,', nav)
        self.assertIn('return !!sala && sala[1] !== String(session.roomId);', nav)
        ui = (base / 'shared/ui.js').read_text(encoding='utf-8')
        clique = ui.split("document.addEventListener('click', (e) => {\n    const link", 1)[1].split('\n  });', 1)[0]
        self.assertIn('precisaConfirmarTroca?.(url.href)', clique)
        self.assertIn('confirmaTrocaDeSala().then((ok) => { if (ok) sai(url.href); });', clique)
        navega = ui.split('  function navigate(url) {', 1)[1].split('\n  }', 1)[0]
        self.assertIn('precisaConfirmarTroca?.(url)', navega)
        boot = (base / 'room/boot.js').read_text(encoding='utf-8')
        self.assertIn('confirmar: askConfirm,', boot)


class PerfilNumaTelaSoTests(TestCase):
    """Perfil em tela única: câmera sobre a foto, nome editável, "Remover foto" só com foto, Cancelar/Salvar."""

    def test_perfil_numa_tela_so(self):
        user = get_user_model().objects.create_user('perfil')
        self.client.force_login(user)
        html = self.client.get('/rooms/').content.decode()
        modal = html.split('id="profileModal"', 1)[1].split('id="profileSaveBtn"', 1)[0]
        self.assertIn('data-modal-proprio', modal)
        self.assertIn('class="profile-photo-cam" id="profilePhotoChooseBtn"', modal)
        self.assertIn('id="profilePhotoRemoveBtn" hidden>Remover foto', modal)
        self.assertIn('class="profile-name-input" id="profileNameInput"', modal)
        self.assertIn('value="perfil"', modal)
        self.assertIn('id="profileCancelBtn">Cancelar</button>', modal)
        self.assertNotIn('Editar perfil', modal)
        self.assertNotIn('profileEditBtn', modal)
        self.assertNotIn('Joined', modal)
        # ordem: foto, remover, nome, preferências, botões
        ordem = [modal.index(x) for x in ('profilePhotoChooseBtn', 'profilePhotoRemoveBtn',
                                          'profileNameInput', 'profile-preferences', 'profileCancelBtn')]
        self.assertEqual(ordem, sorted(ordem))
        js = (Path(settings.BASE_DIR) / 'static/js/modals/profile.js').read_text(encoding='utf-8')
        self.assertIn("cancelar.addEventListener('click', fechar);", js)

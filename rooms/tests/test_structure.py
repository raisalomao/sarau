"""Regressões de structure."""
import re
from pathlib import Path

from django.conf import settings
from django.contrib.auth import get_user_model
from django.test import TestCase
from rooms.models import PlaybackState, Room, RoomMembership


User = get_user_model()


class ModularizacaoTests(TestCase):
    """A página virou `base.html` + partials. Estes testes existem pra que
    apagar um `{% include %}` por engano quebre um teste, e não a sala."""

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        PlaybackState.objects.create(room=self.room)
        self.client.force_login(self.host)

    # ids que só existem porque algum partial foi incluído
    IDS_DA_SALA = [
        'notificationsPanel', 'shareMenu', 'qrModal', 'roomMenu', 'dropOverlay',
        'syncPrompt', 'roomCoverLarge', 'trackList', 'trackMenu', 'queueMenu',
        'joinOtherRoomModal', 'renameModal', 'confirmModal', 'coverModal',
        'coverOptionsMenu', 'floatingPlayer', 'queueListModal', 'soundSettingsModal',
        'waveformContainer', 'volumePopover',
    ]

    IDS_DO_HOME = ['roomMenu', 'pinIconTemplate', 'joinModal', 'renameModal',
                   'deleteModal', 'createRoomBtn']

    def test_sala_monta_todos_os_partials(self):
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        faltando = [i for i in self.IDS_DA_SALA if f'id="{i}"' not in html]
        self.assertEqual(faltando, [], f'partials que sumiram da sala: {faltando}')

    def test_home_monta_todos_os_partials(self):
        html = self.client.get('/').content.decode()
        faltando = [i for i in self.IDS_DO_HOME if f'id="{i}"' not in html]
        self.assertEqual(faltando, [], f'partials que sumiram do home: {faltando}')

    def test_as_duas_paginas_herdam_do_base(self):
        for template in ('rooms/home.html', 'rooms/room_detail.html'):
            corpo = (Path(settings.BASE_DIR) / 'rooms/templates' / template).read_text(encoding='utf-8')
            self.assertIn('{% extends "base.html" %}', corpo)

    def test_ordem_dos_scripts_e_preservada(self):
        """ui.js define window.SarauUI, que os scripts de página usam já na
        avaliação — se ele descer na lista, a sala quebra no carregamento."""
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        # só <script src>: a URL do worklet do pitch também aparece no
        # HTML, mas como dado dentro do SARAU_CONTEXT
        carregados = re.findall(r'<script src="[^"]*?js/(.*?)\.js', html)
        carregados = [p for p in carregados if not p.startswith('room/')]
        # a sala em si virou vários arquivos em js/room/ (ver
        # ModularizacaoDoJsTests); aqui só interessam os que vêm antes e
        # depois dela
        self.assertEqual(
            carregados,
            ['shared/theme', 'shared/ui', 'shared/avatar', 'shared/navigation', 'pages/home', 'audio/player',
             'audio/analysis', 'audio/effects', 'audio/ambient', 'modals/profile', 'modals/cover'])

    def test_nada_de_template_vaza_pro_html(self):
        """Um `{# comentário #}` escrito em DUAS linhas não é comentário: o
        Django entrega o texto literal. Aconteceu dentro do <script> do
        SARAU_CONTEXT e derrubou a sala inteira com um SyntaxError — o
        `CTX.csrfToken` virava undefined e nada mais carregava.

        Este teste pega qualquer sintaxe de template que sobreviva à
        renderização, seja comentário, tag ou variável."""
        vazia = Room.objects.create(name='Vazia', host=self.host)
        RoomMembership.objects.create(room=vazia, user=self.host, is_host=True)
        PlaybackState.objects.create(room=vazia)

        for url in ('/', f'/rooms/{self.room.id}/', f'/rooms/{vazia.id}/'):
            html = self.client.get(url).content.decode()
            for marcador in ('{#', '#}', '{%', '%}'):
                self.assertNotIn(marcador, html, f'sintaxe de template vazou em {url}: {marcador}')
            # `{{` sobreviveria de uma variável mal escrita
            self.assertNotIn('{{', html, f'variável não renderizada em {url}')

    def test_o_contexto_js_e_javascript_valido(self):
        """O SARAU_CONTEXT é montado por template: qualquer escorregão ali
        quebra a página inteira, não só uma feature."""
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        bloco = re.search(r'<script>\s*(window\.SARAU_CONTEXT.*?)</script>', html, re.S)
        self.assertIsNotNone(bloco, 'não achei o bloco do SARAU_CONTEXT')
        corpo = bloco.group(1)

        # chaves e colchetes equilibrados: é o que um `{#` solto quebra
        for abre, fecha in (('{', '}'), ('[', ']')):
            self.assertEqual(corpo.count(abre), corpo.count(fecha),
                             f'{abre}{fecha} desequilibrados no SARAU_CONTEXT')

        for campo in ('csrfToken', 'roomId', 'queue', 'trackUrls',
                      'currentUserHue', 'pitchWorkletUrl'):
            self.assertIn(f'{campo}:', corpo)

    def test_partials_seguem_a_convencao_de_nome(self):
        """Prefixo `_` no arquivo, e cada um dentro da pasta do seu assunto.

        As quatro pastas são:

          home/    a lista de salas (topbar, card, FAB, menu e modais de lá)
          room/    a sala aberta (topbar, capa, conteúdo, player, scripts)
          menus/   o que abre num clique e fecha no próximo
          modals/  o que cobre a página inteira

        Com tudo num nível só, eram 34 arquivos em ordem alfabética, onde
        `_modal_cover` (trocar a capa) e `_room_cover` (mostrar a capa)
        caíam longe um do outro e `_topbar` e `_home_topbar` caíam juntos
        sem serem parentes. A pasta responde "de onde é isto?" antes de
        abrir o arquivo — e é ela que deixa `menus/_room.html` e
        `modals/_room_settings.html` terem nomes curtos sem se confundirem.
        """
        pasta = Path(settings.BASE_DIR) / 'rooms/templates/rooms/partials'
        PASTAS = {'home', 'room', 'menus', 'modals'}

        # nenhum partial solto na raiz: a pasta é o assunto, e um arquivo
        # sem pasta é um assunto que ninguém decidiu
        solto = [f.name for f in pasta.glob('*.html')]
        self.assertEqual(solto, [], f'partials fora de qualquer pasta: {solto}')

        for arquivo in pasta.rglob('*.html'):
            relativo = arquivo.relative_to(pasta)
            self.assertIn(relativo.parts[0], PASTAS,
                          f'pasta que não é uma das quatro: {relativo}')
            self.assertTrue(arquivo.name.startswith('_'),
                            f'partial sem o prefixo _: {relativo}')



class ModularizacaoDoJsTests(TestCase):
    """Os módulos da sala compartilham escopo e têm ordem explícita.

    Não são ES modules: a ordem de carga É parte do código, e cada arquivo
    só pode usar o que os anteriores declararam. Estes testes existem pra
    que um módulo novo não fique de fora da lista sem ninguém notar.
    """

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        PlaybackState.objects.create(room=self.room)
        self.client.force_login(self.host)

    @property
    def pasta(self):
        return Path(settings.BASE_DIR) / 'static/js/room'

    def _ordem_do_template(self):
        corpo = (Path(settings.BASE_DIR)
                 / 'rooms/templates/rooms/partials/room/_scripts.html').read_text(encoding='utf-8')
        return re.findall(r'js/room/([\w_/]+)\.js', corpo)

    def test_todo_modulo_da_pasta_esta_no_template(self):
        """Um arquivo que ninguém carrega é código morto que parece vivo."""
        na_pasta = sorted(f.relative_to(self.pasta).with_suffix('').as_posix() for f in self.pasta.rglob('*.js'))
        no_template = sorted(self._ordem_do_template())
        self.assertEqual(na_pasta, no_template)

    def test_o_contexto_vem_primeiro_e_o_boot_por_ultimo(self):
        ordem = self._ordem_do_template()
        self.assertEqual(ordem[0], 'context',
                         'o contexto declara o que todo o resto usa')
        self.assertEqual(ordem[-1], 'boot',
                         'o boot só faz chamadas: tudo que ele usa já tem de existir')

    def test_a_pagina_carrega_os_modulos_na_ordem(self):
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        na_pagina = re.findall(r'js/room/([\w_/]+)\.js', html)
        self.assertEqual(na_pagina, self._ordem_do_template())

    def test_o_arquivo_gigante_nao_existe_mais(self):
        self.assertFalse((Path(settings.BASE_DIR) / 'static/js/room_detail.js').exists(),
                         'o room_detail.js voltou — a modularização foi desfeita')
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        self.assertNotIn('js/room_detail.js', html)

    def test_nenhum_modulo_ficou_grande_demais(self):
        """O ponto da divisão era achar as coisas. Um arquivo de mil linhas
        desfaz isso."""
        grandes = {f.name: len(f.read_text(encoding='utf-8').splitlines())
                   for f in self.pasta.rglob('*.js')
                   if len(f.read_text(encoding='utf-8').splitlines()) > 750}
        self.assertEqual(grandes, {}, f'módulos grandes demais: {grandes}')

    def test_cada_modulo_se_apresenta(self):
        """Quem abre um arquivo solto precisa entender o que ele é e que a
        ordem importa."""
        for arquivo in self.pasta.rglob('*.js'):
            corpo = arquivo.read_text(encoding='utf-8')
            self.assertTrue(corpo.startswith('/*'),
                            f'{arquivo.name} não começa com um cabeçalho')
            self.assertIn('room/_scripts.html', corpo,
                          f'{arquivo.name} não diz onde a ordem de carga é definida')




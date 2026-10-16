"""Regressões de queue."""
import re
from pathlib import Path

from django.conf import settings
from django.contrib.auth import get_user_model
from django.test import TestCase
from rooms.models import PlaybackState, Room, RoomMembership

from .helpers import css_bundle, js_da_sala

User = get_user_model()


class ArrasteComRodaDoMouseTests(TestCase):
    """Arrastar uma faixa não desliga mais a roda do mouse.

    O arraste era o nativo do HTML5, e durante ele o navegador não entrega
    evento de roda a NINGUÉM — é comportamento de plataforma. Numa lista
    com trinta faixas isso queria dizer que só dava pra mover uma faixa até
    onde a tela alcançava: pra levá-la ao fim era soltar, rolar, pegar de
    novo, soltar, rolar.
    """

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        PlaybackState.objects.create(room=self.room)
        self.client.login(username='anderson', password='segredo123')

    def _arraste(self):
        return (Path(settings.BASE_DIR) / 'static/js/room/tracks/drag.js').read_text(encoding='utf-8')

    def test_nada_de_arraste_nativo(self):
        """`draggable="true"` devolve o gesto ao navegador, e com ele a
        perda da roda."""
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        lista = html.split('id="trackList"', 1)[1].split('</section>', 1)[0]
        self.assertNotIn('draggable', lista)

        js = js_da_sala()
        self.assertNotIn('.draggable = true', js)

        # o arraste de ARQUIVO de fora (soltar um .wav na página) continua
        # sendo o nativo, e deve continuar: ele é do sistema operacional,
        # não da lista. O que não pode ter evento nativo é o arraste DAS
        # LINHAS — os dois arquivos que mexem nelas.
        pasta = Path(settings.BASE_DIR) / 'static/js/room'
        for nome in ('tracks/drag.js', 'tracks/actions.js', 'modals/queue.js'):
            corpo = (pasta / nome).read_text(encoding='utf-8')
            for evento in ("'dragstart'", "'dragover'", "'dragend'", "'drop'"):
                self.assertNotIn(f"addEventListener({evento}", corpo,
                                 f'{nome} ainda usa o arraste do navegador')

    def test_o_arraste_e_de_ponteiro(self):
        arraste = self._arraste()
        for evento in ("'pointerdown'", "'pointermove'", "'pointerup'", "'pointercancel'"):
            self.assertIn(f"addEventListener({evento}", arraste)
        self.assertIn('setPointerCapture', arraste)

    def test_rolar_recalcula_o_alvo(self):
        """A roda não mexe o ponteiro, então nenhum `pointermove` chega —
        mas a lista andou debaixo dele e o alvo é outro."""
        arraste = self._arraste()
        self.assertIn("addEventListener('scroll', aoRolar", arraste)
        aoRolar = arraste.split('const aoRolar = ', 1)[1].split(';', 1)[0]
        self.assertIn('marca(ultimoX, ultimoY)', aoRolar)

    def test_encostar_na_borda_rola_sozinho(self):
        arraste = self._arraste()
        self.assertIn('ARRASTE_BORDA_PX', arraste)
        passo = arraste.split('function passoDeRolagem()', 1)[1].split('\n  }', 1)[0]
        self.assertIn('requestAnimationFrame(passoDeRolagem)', passo)
        self.assertIn('marca(ultimoX, ultimoY)', passo)

    def test_um_clique_tremido_nao_vira_arraste(self):
        """Sem folga, um clique com a mão trêmula no trackpad virava um
        arraste de um pixel e a faixa não tocava — e tocar é o que quase
        todo clique numa faixa quer."""
        arraste = self._arraste()
        self.assertIn('ARRASTE_LIMIAR_PX', arraste)
        self.assertIn('< ARRASTE_LIMIAR_PX) return;', arraste)

    def test_soltar_no_lugar_novo_nao_toca_a_faixa(self):
        arraste = self._arraste()
        self.assertIn("item.dataset.arrastou = '1';", arraste)
        engole = arraste.split("item.addEventListener('click', (e) => {", 1)[1] \
                        .split('}, true);', 1)[0]
        self.assertIn('stopImmediatePropagation', engole)

    def test_as_duas_listas_usam_o_mesmo_arraste(self):
        """Eram duas cópias quase iguais (faixas e fila), e corrigir uma não
        corrigia a outra."""
        js = js_da_sala()
        self.assertEqual(js.count('function ligaArrasteDeLista('), 1)
        self.assertEqual(js.count('ligaArrasteDeLista({'), 3)   # a definição + os dois usos

    def test_o_modal_da_fila_rola_no_proprio_contorno(self):
        """Lá quem rola é o contêiner, não a janela: usar a borda da tela
        faria a auto-rolagem começar no lugar errado."""
        js = js_da_sala()
        self.assertIn('rolavel: queueListContainer,', js)



class FilaAlinhadaComATocadorTests(TestCase):
    """A fila é o popover do botão de fila DA BARRA, então a caixa dela é a
    da barra.

    Enquanto ela era um irmão solto na página, com `left: 50%` e a largura
    da barra escrita à mão, as duas só coincidiam por sorte: na sala a
    barra também está centralizada. No menu principal, onde a barra divide
    a linha do rodapé com o "Criar uma sala" e escorrega pra esquerda, a
    fila ficava desalinhada.
    """

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        PlaybackState.objects.create(room=self.room)
        self.client.force_login(self.host)

    def test_a_fila_e_filha_da_barra(self):
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        # o popover entra DENTRO do .floating-player, e não ao lado dele
        barra = html.split('id="floatingPlayer"', 1)[1].split('<div class="app"', 1)[0]
        self.assertIn('id="queueListModal"', barra)
        # e o include saiu do room_detail.html (ele mora no partial da barra)
        pagina = (Path(settings.BASE_DIR)
                  / 'rooms/templates/rooms/room_detail.html').read_text(encoding='utf-8')
        self.assertNotIn('menus/_queue_popover.html', pagina)
        tocador = (Path(settings.BASE_DIR)
                   / 'rooms/templates/rooms/partials/room/_floating_player.html'
                   ).read_text(encoding='utf-8')
        self.assertIn('menus/_queue_popover.html', tocador)

    def test_a_fila_e_posicionada_pela_barra_e_nao_pela_tela(self):
        css = css_bundle('room')
        regra = css.split('.queue-popover {', 1)[1].split('\n}', 1)[0]
        # só as DECLARAÇÕES: o comentário da regra conta o que era antes, e
        # é justamente o `left: 50%` que os asserts abaixo proíbem
        regra = re.sub(r'/\*.*?\*/', '', regra, flags=re.S)
        self.assertIn('position: absolute', regra)
        self.assertIn('bottom: calc(100% + 12px)', regra)
        # nada de centralizar na viewport nem de largura escrita à mão
        self.assertNotIn('left: 50%', regra)
        self.assertNotIn('789px', regra)

    def test_a_barra_continua_sendo_a_referencia_dentro_da_linha(self):
        """Item estático devolveria a referência pra linha do rodapé, que
        ocupa a tela inteira — e a fila voltaria a se alinhar com a
        viewport."""
        css = css_bundle('base')
        regra = css.split('.bottom-bar-row .floating-player,', 1)[1].split('\n}', 1)[0]
        self.assertIn('position: relative', regra)

    def test_a_fila_viaja_dentro_da_barra(self):
        js = (Path(settings.BASE_DIR) / 'static/js/shared/navigation.js').read_text(encoding='utf-8')
        trecho = js.split('registerRoom(options)', 1)[1].split('displayedUrl', 1)[0]
        # tirá-la pra fora do tocador a desancoraria da barra
        self.assertNotIn("'queueListModal'", trecho)




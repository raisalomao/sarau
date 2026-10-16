"""Regressões de navigation."""
import re
from pathlib import Path

from django.conf import settings
from django.contrib.auth import get_user_model
from django.test import TestCase
from rooms.models import PlaybackState, Room, RoomMembership

from .helpers import js_da_sala

User = get_user_model()


class SemReloadRegressionTests(TestCase):
    """Renomear e trocar a capa não podem depender de F5: a mudança sai
    por WebSocket e cada página repinta o que exibe nome/capa."""

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        PlaybackState.objects.create(room=self.room)
        self.client.force_login(self.host)

    def _asset(self, relative_path):
        from pathlib import Path

        from django.conf import settings

        return (Path(settings.BASE_DIR) / 'static' / relative_path).read_text(encoding='utf-8')

    def test_consumer_e_player_falam_room_update(self):
        from rooms.consumers import RoomConsumer

        self.assertTrue(hasattr(RoomConsumer, 'room_update'))
        self.assertIn("case 'room.update'", self._asset('js/audio/player.js'))

    def test_renomear_avisa_a_sala(self):
        """PATCH no nome tem que disparar o broadcast — é ele que atualiza
        quem já estava com a sala aberta."""
        from unittest.mock import patch

        with patch('rooms.services.events._broadcast') as broadcast:
            resp = self.client.patch(
                f'/api/rooms/{self.room.id}/',
                {'name': 'Estúdio 2'},
                content_type='application/json',
            )

        self.assertEqual(resp.status_code, 200)
        tipos = [chamada.args[1]['type'] for chamada in broadcast.call_args_list]
        self.assertIn('room.update', tipos)

    def test_titulo_da_aba_acompanha_o_nome(self):
        js = js_da_sala()
        self.assertIn('document.title = `[${clean} — sarau]`', js)

    def test_nenhum_dialogo_nativo_sobrou_na_sala(self):
        """confirm()/prompt() do navegador ignoram o tema, travam a aba e
        não deixam rotular os botões — tudo virou modal."""
        import re

        for codigo in (js_da_sala(), self._asset('js/pages/home.js'), self._asset('js/modals/cover.js')):
            sem_comentarios = re.sub(r'/\*.*?\*/', '', codigo, flags=re.S)
            sem_comentarios = re.sub(r'//.*', '', sem_comentarios)
            for nativo in (r'\bconfirm\(', r'\bprompt\(', r'\balert\('):
                self.assertIsNone(
                    re.search(nativo, sem_comentarios),
                    f'ainda há um diálogo nativo ({nativo}) no JavaScript',
                )

    def test_modais_seguem_o_padrao_do_de_deletar(self):
        """Todos os modais (menos o de Configurações de Som, que é outro
        bicho) usam card centralizado e botões empilhados."""
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()

        for modal_id in ('qrModal', 'joinOtherRoomModal', 'renameModal', 'confirmModal'):
            trecho = html.split(f'id="{modal_id}"', 1)[1].split('</div>', 6)[0]
            self.assertIn('modal-card centered', trecho, modal_id)

        self.assertIn('modal-actions-stacked', html)
        self.assertIn('soundSettingsModal', html)   # esse continua com as abas



class TocadorNaoAbreComASalaPausadaTests(TestCase):
    """Entrar numa sala parada não abre o tocador flutuante.

    A sala guarda a última faixa escolhida, então ela existe no estado
    mesmo com tudo pausado — e abrir a barra por causa disso enchia o
    rodapé de um tocador que ninguém pediu. A barra é "o que está
    tocando": ela abre no primeiro play, ou já aberta se a sala estava
    tocando quando você entrou. E, revelada, FICA — pausar não pode
    esconder o botão de retomar.
    """

    def test_a_barra_depende_de_ter_tocado(self):
        js = js_da_sala()
        trecho = js.split('function updateNowPlaying(', 1)[1].split('\n}', 1)[0]
        self.assertIn('floatingPlayer.hidden = !tocadorRevelado', trecho)
        # a sala já tocando revela na entrada
        self.assertIn('if (playing) tocadorRevelado = true', trecho)
        # faixa nenhuma: some e volta ao começo
        self.assertIn('tocadorRevelado = false', trecho)

    def test_quem_revela_e_o_play(self):
        """Play chega de vários caminhos (botão do cabeçalho, da barra,
        teclado, faixa clicada, estado do servidor) e todos passam pelo
        `updatePlayIcon` — por isso é lá que a barra é revelada."""
        js = js_da_sala()
        trecho = js.split('function updatePlayIcon(isPlaying)', 1)[1].split('\n}', 1)[0]
        self.assertIn('if (isPlaying) revelaTocadorFlutuante()', trecho)




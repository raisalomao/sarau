"""Regressões de covers."""
import shutil
from pathlib import Path

from django.conf import settings
from django.contrib.auth import get_user_model
from django.test import TestCase
from rooms.models import PlaybackState, Room, RoomMembership

from .helpers import css_bundle

User = get_user_model()


class RoomCoverApiTests(TestCase):
    """A capa da sala: quem pode trocar, o que acontece com o histórico e
    o que sai no payload que a página usa pra se atualizar sem reload.

    O MEDIA_ROOT aponta pra uma pasta temporária: sem isso, cada rodada de
    teste deixava PNGs de verdade dentro de `media/covers` do projeto.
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

    # --- helpers ------------------------------------------------------

    @staticmethod
    def _png(color=(90, 140, 220), size=(600, 400)):
        """Um PNG de verdade em memória — o endpoint abre a imagem com
        Pillow, então bytes falsos não passariam."""
        import io

        from django.core.files.uploadedfile import SimpleUploadedFile
        from PIL import Image

        buffer = io.BytesIO()
        Image.new('RGB', size, color).save(buffer, format='PNG')
        return SimpleUploadedFile('capa.png', buffer.getvalue(), content_type='image/png')

    def _post_cover(self, **kwargs):
        return self.client.post(f'/api/rooms/{self.room.id}/cover/', kwargs)

    # --- permissão ----------------------------------------------------

    def test_convidado_nao_troca_a_capa(self):
        self.client.force_login(self.guest)
        resp = self._post_cover(image=self._png())
        self.assertEqual(resp.status_code, 403)
        self.room.refresh_from_db()
        self.assertIsNone(self.room.cover_id)

    def test_host_envia_a_capa(self):
        self.client.force_login(self.host)
        resp = self._post_cover(image=self._png())

        self.assertEqual(resp.status_code, 200)
        self.room.refresh_from_db()
        self.assertIsNotNone(self.room.cover_id)
        self.assertTrue(resp.json()['room']['cover_url'])
        # a resposta já traz o histórico: a página não precisa de um
        # segundo request pra redesenhar as recentes
        self.assertEqual(len(resp.json()['covers']), 1)

    def test_arquivo_que_nao_e_imagem_e_recusado(self):
        from django.core.files.uploadedfile import SimpleUploadedFile

        self.client.force_login(self.host)
        resp = self._post_cover(
            image=SimpleUploadedFile('capa.png', b'isto nao e uma imagem', content_type='image/png')
        )
        self.assertEqual(resp.status_code, 400)
        self.room.refresh_from_db()
        self.assertIsNone(self.room.cover_id)

    def test_imagem_grande_e_reduzida_ao_salvar(self):
        """Foto de celular chega com milhares de pixels; guardar o original
        é desperdício, já que a capa é exibida num quadrado pequeno."""
        from PIL import Image

        from rooms.services.covers import COVER_MAX_SIDE
        from rooms.models import RoomCover

        self.client.force_login(self.host)
        self._post_cover(image=self._png(size=(3000, 2000)))

        cover = RoomCover.objects.get(room=self.room)
        with Image.open(cover.image.path) as saved:
            self.assertLessEqual(max(saved.size), COVER_MAX_SIDE)

    # --- histórico ----------------------------------------------------

    def test_reusar_capa_do_historico_nao_cria_imagem_nova(self):
        from rooms.models import RoomCover

        self.client.force_login(self.host)
        self._post_cover(image=self._png(color=(200, 60, 60)))
        primeira_id = RoomCover.objects.get(room=self.room).id
        self._post_cover(image=self._png(color=(60, 200, 60)))
        self.assertEqual(RoomCover.objects.filter(room=self.room).count(), 2)

        resp = self.client.post(
            f'/api/rooms/{self.room.id}/cover/',
            {'cover_id': primeira_id},
            content_type='application/json',
        )

        self.assertEqual(resp.status_code, 200)
        self.room.refresh_from_db()
        self.assertEqual(self.room.cover_id, primeira_id)
        self.assertEqual(RoomCover.objects.filter(room=self.room).count(), 2)

    def test_capa_de_outra_sala_e_recusada(self):
        from rooms.models import RoomCover

        outra = Room.objects.create(name='Outra', host=self.host)
        self.client.force_login(self.host)
        self.client.post(f'/api/rooms/{outra.id}/cover/', {'image': self._png()})
        alheia = RoomCover.objects.get(room=outra)

        resp = self.client.post(
            f'/api/rooms/{self.room.id}/cover/',
            {'cover_id': alheia.id},
            content_type='application/json',
        )
        self.assertEqual(resp.status_code, 400)

    def test_historico_nao_cresce_pra_sempre(self):
        from rooms.models import RoomCover

        self.client.force_login(self.host)
        for i in range(RoomCover.HISTORY_LIMIT + 3):
            self._post_cover(image=self._png(color=(i * 8 % 255, 100, 150)))

        self.assertLessEqual(
            RoomCover.objects.filter(room=self.room).count(), RoomCover.HISTORY_LIMIT
        )
        # e a capa em uso continua de pé
        self.room.refresh_from_db()
        self.assertIsNotNone(self.room.cover_url)

    def test_remover_capa_volta_pro_gradiente(self):
        self.client.force_login(self.host)
        self._post_cover(image=self._png())

        resp = self.client.delete(f'/api/rooms/{self.room.id}/cover/')

        self.assertEqual(resp.status_code, 200)
        self.room.refresh_from_db()
        self.assertIsNone(self.room.cover_id)
        self.assertIsNone(self.room.cover_url)

    # --- contexto da página --------------------------------------------

    def test_sala_entrega_capa_e_historico_pro_javascript(self):
        self.client.force_login(self.host)
        self._post_cover(image=self._png())

        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        self.assertIn('id="roomData"', html)
        self.assertIn('id="roomCoversData"', html)
        self.assertIn('id="roomCoverPhoto"', html)
        self.assertIn('changeCoverBtn', html)   # só o host vê o botão

    def test_convidado_nao_ve_o_botao_de_trocar_capa(self):
        self.client.force_login(self.guest)
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        self.assertNotIn('changeCoverBtn', html)



class AureolaSegueACapaTests(TestCase):
    """A auréola é da COR DA CAPA, inclusive quando a capa é a gerada.

    Com foto, a auréola sempre seguiu a foto. Sem foto, ela seguia a
    tonalidade da música — e o resultado era uma sala de capa verde com uma
    auréola roxa que ainda mudava de cor a cada faixa. Era essa diferença
    que dava a impressão de que a auréola "só funciona com capa".
    """

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        PlaybackState.objects.create(room=self.room)
        self.client.login(username='anderson', password='segredo123')

    def test_o_matiz_da_sala_e_escrito_pelo_servidor(self):
        """Antes do primeiro quadro de JavaScript. Sem isso a auréola nascia
        no azul/roxo/teal do CSS e piscava a cor errada em toda sala."""
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        bloco = html.split('id="roomCoverAmbient"', 1)[0][-200:] \
            + html.split('id="roomCoverAmbient"', 1)[1][:200]
        self.assertIn('--amb-hue:', bloco)

    def test_o_css_deriva_as_tres_cores_do_mesmo_matiz(self):
        css = css_bundle('room')
        regra = css.split('.room-cover-ambient {', 1)[1].split('\n    }', 1)[0]
        # nada de cor literal de reserva: o padrão de cada mancha é o matiz
        # da sala em outra claridade
        self.assertEqual(regra.count('var(--amb-hue, 220)'), 3)
        self.assertNotIn('hsl(265', regra)
        self.assertNotIn('hsl(180', regra)

    def test_a_capa_gerada_manda_mais_que_a_tonalidade(self):
        ambiente = (Path(settings.BASE_DIR) / 'static/js/audio/ambient.js').read_text(encoding='utf-8')
        escolha = ambiente.split('function definirFaixa(', 1)[1].split('aplica();', 1)[0]
        # foto > capa gerada > tonalidade
        self.assertIn('let matiz = daCapa != null ? daCapa : coverHue;', escolha)
        self.assertIn('if (matiz == null) matiz = daTonalidade;', escolha)

    def test_sem_foto_as_tres_manchas_sao_do_mesmo_matiz(self):
        """Girar 45° e -40° punha verde, azul e amarelo atrás de um quadrado
        liso. Variar a claridade dá o mesmo movimento sem inventar cor."""
        ambiente = (Path(settings.BASE_DIR) / 'static/js/audio/ambient.js').read_text(encoding='utf-8')
        leque = ambiente.split('const cores = estado.paleta || [', 1)[1].split('];', 1)[0]
        self.assertEqual(leque.count('h: estado.matiz,'), 3)
        self.assertNotIn('estado.matiz + 45', leque)
        self.assertNotIn('estado.matiz - 40', leque)

    def test_a_tonalidade_nao_some_do_efeito(self):
        """Ela deixou de mandar na COR, mas continua fazendo a auréola
        respirar junto com a música — que é o ponto do "Music Sync"."""
        ambiente = (Path(settings.BASE_DIR) / 'static/js/audio/ambient.js').read_text(encoding='utf-8')
        self.assertIn('estado.saturacao = Math.max(', ambiente)
        self.assertIn('modoMenor ? -8 : 8', ambiente)




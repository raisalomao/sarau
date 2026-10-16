"""Regressões de track permissions."""
import shutil

from django.conf import settings
from django.contrib.auth import get_user_model
from django.test import TestCase
from rooms.models import PlaybackState, Room, RoomMembership, RoomTrack
from tracks.models import Track

from .helpers import js_da_sala

User = get_user_model()


class PermissoesDeFaixaTests(TestCase):
    """Renomear e exportar uma faixa: o host sempre pode; o convidado, só
    com a permissão da sala ligada.

    As duas passam pela SALA, e não pela faixa, porque a permissão é da
    sala — a mesma faixa pode estar em duas salas com regras diferentes.
    """

    @classmethod
    def tearDownClass(cls):
        media_root = settings.MEDIA_ROOT
        super().tearDownClass()
        shutil.rmtree(media_root, ignore_errors=True)

    def setUp(self):
        from django.core.files.base import ContentFile

        self.host = User.objects.create_user('anderson', password='segredo123')
        self.guest = User.objects.create_user('bia', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        RoomMembership.objects.create(room=self.room, user=self.guest)
        PlaybackState.objects.create(room=self.room)

        self.track = Track.objects.create(
            uploader=self.host, title='Faixa A', duration_ms=1000,
            status=Track.Status.READY)
        self.track.file.save('original.wav', ContentFile(b'RIFFwave'), save=True)
        RoomTrack.objects.create(room=self.room, track=self.track,
                                 added_by=self.host, position=0)

    def _renomear(self, titulo='Outro nome'):
        return self.client.post(f'/api/rooms/{self.room.id}/rename-track/',
                                {'track': self.track.id, 'title': titulo},
                                content_type='application/json')

    def _exportar(self):
        return self.client.get(f'/api/rooms/{self.room.id}/export-track/',
                               {'track': self.track.id})

    # --- renomear -------------------------------------------------------

    def test_o_host_renomeia_sempre(self):
        self.client.force_login(self.host)
        self.assertEqual(self._renomear('Meu último semestre').status_code, 200)
        self.track.refresh_from_db()
        self.assertEqual(self.track.title, 'Meu último semestre')

    def test_o_convidado_so_renomeia_com_a_permissao(self):
        self.client.force_login(self.guest)
        self.assertEqual(self._renomear().status_code, 403)

        self.room.guests_can_rename_tracks = True
        self.room.save(update_fields=['guests_can_rename_tracks'])
        self.assertEqual(self._renomear('Nome do convidado').status_code, 200)
        self.track.refresh_from_db()
        self.assertEqual(self.track.title, 'Nome do convidado')

    def test_nome_vazio_e_recusado(self):
        self.client.force_login(self.host)
        self.assertEqual(self._renomear('   ').status_code, 400)

    def test_renomear_direto_pela_faixa_e_barrado(self):
        """Sem esta trava, um PATCH em /api/tracks/<id>/ passava por cima
        da permissão da sala."""
        self.client.force_login(self.guest)
        self.room.guests_can_rename_tracks = False
        self.room.save(update_fields=['guests_can_rename_tracks'])

        resp = self.client.patch(f'/api/tracks/{self.track.id}/',
                                 {'title': 'pelas costas'},
                                 content_type='application/json')
        self.assertEqual(resp.status_code, 403)
        self.track.refresh_from_db()
        self.assertEqual(self.track.title, 'Faixa A')

    def test_o_nome_novo_chega_na_sala_sem_reload(self):
        """Renomear atualiza a lista, a fila e o tocador de todo mundo pelo
        mesmo caminho de uma faixa nova: `queue.update`."""
        self.client.force_login(self.host)
        fila = self._renomear('Nome novo').json()['queue']
        self.assertEqual(fila[0]['title'], 'Nome novo')

    # --- exportar -------------------------------------------------------

    def test_o_host_exporta_sempre(self):
        self.client.force_login(self.host)
        resp = self._exportar()
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(b''.join(resp.streaming_content), b'RIFFwave')

    def test_o_convidado_so_exporta_com_a_permissao(self):
        self.client.force_login(self.guest)
        self.assertEqual(self._exportar().status_code, 403)

        self.room.guests_can_export_tracks = True
        self.room.save(update_fields=['guests_can_export_tracks'])
        self.assertEqual(self._exportar().status_code, 200)

    def test_o_arquivo_baixa_com_o_nome_da_faixa(self):
        """No disco a faixa pode se chamar `a1b2c3.wav`; na pasta de quem
        baixa, o nome que ela tem na sala. Quem manda nisso é o
        `Content-Disposition` — o `download` do `<a>` perde pra ele."""
        self.client.force_login(self.host)
        self.track.title = 'Meu último semestre: parte 2/3'
        self.track.save(update_fields=['title'])

        cabecalho = self._exportar()['Content-Disposition']
        self.assertIn('attachment', cabecalho)
        self.assertIn('.wav', cabecalho)
        self.assertIn('Meu', cabecalho)
        # sem o que atrapalha num sistema de arquivos
        self.assertNotIn('2/3', cabecalho)

    # --- a interface ----------------------------------------------------

    def test_os_itens_nascem_escondidos_no_menu_da_faixa(self):
        self.client.force_login(self.host)
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        for id_ in ('trackMenuRename', 'trackMenuExport'):
            trecho = html.split(f'id="{id_}"', 1)[1].split('>', 1)[0]
            self.assertIn('hidden', trecho, id_)

        js = js_da_sala()
        self.assertIn('function podeRenomearFaixa()', js)
        self.assertIn('IS_HOST || GUESTS_CAN_RENAME', js)
        self.assertIn('IS_HOST || GUESTS_CAN_EXPORT', js)

    def test_no_studio_se_renomeia_no_proprio_titulo(self):
        """Mesmo gesto do nome da sala: clica no texto e edita ali. Um
        lápis ao lado seria um alvo a mais pra acertar pra fazer o que o
        próprio título já diz que é."""
        self.client.force_login(self.host)
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        self.assertNotIn('id="studioRenameBtn"', html)
        self.assertIn('id="studioTrackTitle"', html)

        js = js_da_sala()
        # o campo é ligado pela PERMISSÃO, não pelo HTML: nascer editável
        # prometeria a um convidado uma edição que o servidor recusa
        self.assertIn("titulo.contentEditable = podeRenomearFaixa() ? 'true' : 'false'", js)
        # Enter salva (pelo blur), Esc desfaz
        trecho = js.split("studioTituloEl?.addEventListener('keydown'", 1)[1].split('});', 1)[0]
        self.assertIn('studioTituloEl.blur()', trecho)
        self.assertIn('studioTituloEl.textContent = studioNomeDaFaixa()', trecho)

    def test_o_esc_no_titulo_nao_fecha_o_studio(self):
        """Esc dentro de um campo é "desfaz o que eu estava escrevendo"."""
        js = js_da_sala()
        self.assertIn('e.stopPropagation()',
                      js.split("studioTituloEl?.addEventListener('keydown'", 1)[1].split('});', 1)[0])
        # The Studio document guard is exercised with real key events by
        # tests/studio_ready.test.cjs, including cancellation while loading.

    def test_renomear_tem_um_caminho_so(self):
        """O modal do menu e a edição no título salvam pela mesma função:
        a permissão, o erro e o aviso pra sala são os mesmos nos dois."""
        js = js_da_sala()
        self.assertIn('async function salvaNomeDaFaixa(trackId, nome)', js)
        self.assertIn('salvar: (nome) => salvaNomeDaFaixa(trackId, nome)', js)
        self.assertIn('await salvaNomeDaFaixa(studio.trackId, novo)', js)

    def test_o_modal_de_renomear_serve_pros_dois(self):
        """Mesma pergunta, mesma resposta: dois modais seriam dois de tudo
        pra manter — inclusive do erro e do Enter que confirma."""
        js = js_da_sala()
        self.assertIn('function openRenameModal({ titulo, apoio, valor, placeholder, salvar })', js)




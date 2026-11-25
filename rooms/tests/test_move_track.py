"""Mover faixa entre salas: só o host, só para salas que ele criou; Studio e anotações vão junto."""
from unittest import mock

from django.contrib.auth import get_user_model
from django.test import TestCase
from rooms.models import (PlaybackState, QueuedTrack, Room, RoomMembership, RoomTrack, StudioMessage,
                          StudioSession, StudioTask)
from tracks.models import Track

User = get_user_model()


class MoverFaixaTests(TestCase):
    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.guest = User.objects.create_user('bia', password='segredo123')
        self.origem = Room.objects.create(name='Origem', host=self.host)
        self.destino = Room.objects.create(name='Destino', host=self.host)
        self.alheia = Room.objects.create(name='Da Bia', host=self.guest)
        for sala, dono in ((self.origem, self.host), (self.destino, self.host), (self.alheia, self.guest)):
            RoomMembership.objects.create(room=sala, user=dono, is_host=True)
            PlaybackState.objects.create(room=sala)
        RoomMembership.objects.create(room=self.origem, user=self.guest)
        RoomMembership.objects.create(room=self.alheia, user=self.host)
        self.faixa = Track.objects.create(uploader=self.guest, file='tracks/1/a.wav', title='Febril',
                                          duration_ms=1000, status=Track.Status.READY)
        self.outra = Track.objects.create(uploader=self.host, file='tracks/1/b.wav', title='B',
                                          duration_ms=1000, status=Track.Status.READY)
        self.linha = RoomTrack.objects.create(room=self.origem, track=self.faixa, added_by=self.guest, position=0)
        RoomTrack.objects.create(room=self.origem, track=self.outra, added_by=self.host, position=1)
        RoomTrack.objects.create(room=self.destino, track=self.outra, added_by=self.host, position=0)

    def _move(self, user, target, track=None):
        self.client.force_login(user)
        return self.client.post(f'/api/rooms/{self.origem.id}/move-track/',
                                {'track': (track or self.faixa).id, 'target': str(target.id)},
                                content_type='application/json')

    def test_menu_mostra_mover_so_para_o_host(self):
        self.client.force_login(self.host)
        menu = self.client.get(f'/rooms/{self.origem.id}/').content.decode().split('id="trackMenu"', 1)[1].split('</div>', 1)[0]
        self.assertIn('id="trackMenuMove"', menu)
        self.client.force_login(self.guest)
        menu = self.client.get(f'/rooms/{self.origem.id}/').content.decode().split('id="trackMenu"', 1)[1].split('</div>', 1)[0]
        self.assertNotIn('trackMenuMove', menu)

    def test_destinos_sao_so_as_salas_criadas_pelo_host(self):
        self.client.force_login(self.host)
        resp = self.client.get(f'/api/rooms/{self.origem.id}/move-targets/', {'track': self.outra.id})
        self.assertEqual(resp.status_code, 200)
        salas = {s['name']: s for s in resp.json()['rooms']}
        self.assertEqual(set(salas), {'Destino'})
        self.assertTrue(salas['Destino']['has_track'])
        self.assertEqual(salas['Destino']['track_count'], 1)
        self.assertEqual(salas['Destino']['duration_ms'], 1000)

    def test_convidado_nao_move(self):
        self.assertEqual(self._move(self.guest, self.destino).status_code, 403)
        self.client.force_login(self.guest)
        self.assertEqual(self.client.get(f'/api/rooms/{self.origem.id}/move-targets/',
                                         {'track': self.faixa.id}).status_code, 403)
        self.assertTrue(RoomTrack.objects.filter(room=self.origem, track=self.faixa).exists())

    def test_nao_move_para_sala_de_outra_pessoa(self):
        resp = self._move(self.host, self.alheia)
        self.assertEqual(resp.status_code, 400)
        self.assertFalse(RoomTrack.objects.filter(room=self.alheia).exists())

    def test_nao_move_se_o_destino_ja_tem_a_faixa(self):
        resp = self._move(self.host, self.destino, track=self.outra)
        self.assertEqual(resp.status_code, 400)
        self.assertIn('já está', str(resp.json()['target']))
        self.assertTrue(RoomTrack.objects.filter(room=self.origem, track=self.outra).exists())

    def test_nao_move_para_sala_cheia(self):
        self.destino.track_limit = 1
        self.destino.save(update_fields=['track_limit'])
        resp = self._move(self.host, self.destino)
        self.assertEqual(resp.status_code, 400)
        self.assertIn('cheia', str(resp.json()['target']))

    @mock.patch('rooms.views.tracks._broadcast')
    def test_move_a_faixa_com_studio_e_anotacoes(self, aviso):
        StudioSession.objects.create(room=self.origem, track=self.faixa, settings={'speed': 1.1})
        StudioTask.objects.create(room=self.origem, track=self.faixa, text='Mixar')
        StudioMessage.objects.create(room=self.origem, track=self.faixa, text='oi', author=self.host)
        QueuedTrack.objects.create(room=self.origem, room_track=self.linha, position=0)

        resp = self._move(self.host, self.destino)
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json()['target']['name'], 'Destino')

        self.assertFalse(RoomTrack.objects.filter(room=self.origem, track=self.faixa).exists())
        nova = RoomTrack.objects.get(room=self.destino, track=self.faixa)
        self.assertEqual(nova.position, 1)
        self.assertEqual(nova.added_by, self.guest)
        self.assertFalse(QueuedTrack.objects.filter(room=self.origem).exists())
        self.assertEqual(StudioSession.objects.get(track=self.faixa).room, self.destino)
        self.assertEqual(StudioTask.objects.get(track=self.faixa).room, self.destino)
        self.assertEqual(StudioMessage.objects.get(track=self.faixa).room, self.destino)
        self.assertEqual(Track.objects.get(id=self.faixa.id).uploader, self.guest)

        salas = [chamada.args[0] for chamada in aviso.call_args_list]
        self.assertIn(self.origem.id, salas)
        self.assertIn(self.destino.id, salas)

    @mock.patch('rooms.views.tracks._broadcast')
    def test_move_para_uma_sala_nova(self, aviso):
        antes = set(Room.objects.values_list('id', flat=True))
        self.client.force_login(self.host)
        resp = self.client.post(f'/api/rooms/{self.origem.id}/move-track/',
                                {'track': self.faixa.id, 'target': 'new'}, content_type='application/json')
        self.assertEqual(resp.status_code, 200)
        self.assertTrue(resp.json()['target']['created'])
        nova = Room.objects.exclude(id__in=antes).get()
        self.assertEqual(nova.host, self.host)
        self.assertTrue(RoomMembership.objects.filter(room=nova, user=self.host, is_host=True).exists())
        self.assertTrue(PlaybackState.objects.filter(room=nova).exists())
        self.assertEqual(list(RoomTrack.objects.filter(room=nova).values_list('track_id', flat=True)), [self.faixa.id])
        self.assertFalse(RoomTrack.objects.filter(room=self.origem, track=self.faixa).exists())

    def test_convidado_nao_cria_sala_nova_movendo(self):
        antes = Room.objects.count()
        self.client.force_login(self.guest)
        resp = self.client.post(f'/api/rooms/{self.origem.id}/move-track/',
                                {'track': self.faixa.id, 'target': 'new'}, content_type='application/json')
        self.assertEqual(resp.status_code, 403)
        self.assertEqual(Room.objects.count(), antes)

    @mock.patch('rooms.views.tracks._broadcast')
    def test_se_era_a_faixa_tocando_a_origem_para(self, aviso):
        estado = PlaybackState.objects.get(room=self.origem)
        estado.track = self.faixa
        estado.is_playing = True
        estado.position_ms = 5000
        estado.save()
        self._move(self.host, self.destino)
        estado.refresh_from_db()
        self.assertIsNone(estado.track_id)
        self.assertFalse(estado.is_playing)
        tipos = [chamada.args[1]['type'] for chamada in aviso.call_args_list]
        self.assertIn('playback.update', tipos)

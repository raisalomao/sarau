"""Anotações do Studio: tarefas e conversa por faixa, com a mesma permissão do Studio."""
from unittest import mock

from django.contrib.auth import get_user_model
from django.test import TestCase
from rooms.models import (PlaybackState, Room, RoomMembership, RoomTrack, StudioMessage,
                          StudioTask)
from rooms.services.studio import discard_sessions
from tracks.models import Track

User = get_user_model()


class StudioAnotacoesTests(TestCase):
    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.guest = User.objects.create_user('bia', password='segredo123')
        self.estranho = User.objects.create_user('caio', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        RoomMembership.objects.create(room=self.room, user=self.guest)
        PlaybackState.objects.create(room=self.room)
        self.track = Track.objects.create(
            uploader=self.host, file='tracks/1/a.wav', title='Faixa A',
            duration_ms=180000, status=Track.Status.READY)
        RoomTrack.objects.create(room=self.room, track=self.track, added_by=self.host, position=0)
        self.url = f'/api/rooms/{self.room.id}/studio-notes/'

    def _envia(self, metodo, **corpo):
        corpo.setdefault('track', self.track.id)
        return getattr(self.client, metodo)(self.url, corpo, content_type='application/json')

    def test_comeca_vazio(self):
        self.client.force_login(self.guest)
        resp = self.client.get(self.url, {'track': self.track.id})
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json()['tasks'], [])
        self.assertEqual(resp.json()['messages'], [])

    def test_quem_nao_e_da_sala_nao_le(self):
        self.client.force_login(self.estranho)
        self.assertEqual(self.client.get(self.url, {'track': self.track.id}).status_code, 403)

    def test_faixa_de_outra_sala_e_recusada(self):
        outra = Track.objects.create(uploader=self.host, file='tracks/1/b.wav', title='B',
                                     duration_ms=1000, status=Track.Status.READY)
        self.client.force_login(self.host)
        self.assertEqual(self.client.get(self.url, {'track': outra.id}).status_code, 400)

    def test_convidado_sem_colaboracao_le_mas_nao_escreve(self):
        StudioTask.objects.create(room=self.room, track=self.track, text='Afinar', created_by=self.host)
        self.client.force_login(self.guest)
        self.assertEqual(len(self.client.get(self.url, {'track': self.track.id}).json()['tasks']), 1)
        self.assertEqual(self._envia('post', kind='message', text='oi').status_code, 403)

    @mock.patch('rooms.views.studio.broadcast_studio_annotations')
    def test_tarefa_criada_marcada_e_apagada(self, aviso):
        self.client.force_login(self.host)
        resp = self._envia('post', kind='task', text='  Regravar   o refrão ')
        self.assertEqual(resp.status_code, 201)
        tarefa = resp.json()['tasks'][0]
        self.assertEqual(tarefa['text'], 'Regravar o refrão')
        self.assertFalse(tarefa['done'])
        self.assertEqual(tarefa['created_by']['name'], 'anderson')

        resp = self._envia('patch', task=tarefa['id'], done=True)
        self.assertTrue(resp.json()['tasks'][0]['done'])
        self.assertEqual(resp.json()['tasks'][0]['done_by']['name'], 'anderson')

        resp = self._envia('patch', task=tarefa['id'], done=False)
        self.assertIsNone(resp.json()['tasks'][0]['done_by'])

        resp = self._envia('delete', task=tarefa['id'])
        self.assertEqual(resp.json()['tasks'], [])
        self.assertEqual(aviso.call_count, 4)
        aviso.assert_called_with(self.room, self.track.id, self.host.id)

    def test_mensagem_da_conversa_vem_com_autor(self):
        self.room.studio_collab_enabled = True
        self.room.save(update_fields=['studio_collab_enabled'])
        self.client.force_login(self.guest)
        resp = self._envia('post', kind='message', text='Ficou ótimo o take 2')
        self.assertEqual(resp.status_code, 201)
        mensagem = resp.json()['messages'][0]
        self.assertEqual(mensagem['text'], 'Ficou ótimo o take 2')
        self.assertEqual(mensagem['author']['name'], 'bia')
        self.assertIn('hue', mensagem['author'])
        self.assertTrue(mensagem['created_at'])

    def test_anotacao_tem_no_maximo_250_caracteres(self):
        self.client.force_login(self.host)
        self.assertEqual(self._envia('post', kind='message', text='a' * 251).status_code, 400)
        self.assertEqual(self._envia('post', kind='message', text='a' * 250).status_code, 201)
        self.assertEqual(StudioMessage.objects.get().text, 'a' * 250)

    def test_texto_vazio_ou_tipo_desconhecido_e_recusado(self):
        self.client.force_login(self.host)
        self.assertEqual(self._envia('post', kind='task', text='   ').status_code, 400)
        self.assertEqual(self._envia('post', kind='outro', text='x').status_code, 400)
        self.assertFalse(StudioTask.objects.exists())

    def test_tarefa_inexistente_da_404(self):
        self.client.force_login(self.host)
        self.assertEqual(self._envia('patch', task=999, done=True).status_code, 404)
        self.assertEqual(self._envia('delete', task='abc').status_code, 404)

    def test_limite_de_tarefas_por_faixa(self):
        StudioTask.objects.bulk_create([
            StudioTask(room=self.room, track=self.track, text=str(i))
            for i in range(StudioTask.MAX_POR_FAIXA)])
        self.client.force_login(self.host)
        self.assertEqual(self._envia('post', kind='task', text='mais uma').status_code, 400)

    def test_quem_escreveu_apaga_a_propria_mensagem(self):
        mensagem = StudioMessage.objects.create(room=self.room, track=self.track, text='oi', author=self.guest)
        self.client.force_login(self.guest)
        resp = self._envia('delete', message=mensagem.id)
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json()['messages'], [])

    def test_ninguem_apaga_a_mensagem_dos_outros(self):
        mensagem = StudioMessage.objects.create(room=self.room, track=self.track, text='oi', author=self.guest)
        self.client.force_login(self.host)
        self.assertEqual(self._envia('delete', message=mensagem.id).status_code, 403)
        self.assertTrue(StudioMessage.objects.filter(id=mensagem.id).exists())

    def test_quem_nao_e_da_sala_nao_apaga_nada(self):
        mensagem = StudioMessage.objects.create(room=self.room, track=self.track, text='oi', author=self.guest)
        RoomMembership.objects.filter(room=self.room, user=self.guest).delete()
        self.client.force_login(self.guest)
        self.assertEqual(self._envia('delete', message=mensagem.id).status_code, 403)

    def test_tirar_a_faixa_da_sala_apaga_as_anotacoes(self):
        StudioTask.objects.create(room=self.room, track=self.track, text='x')
        StudioMessage.objects.create(room=self.room, track=self.track, text='y')
        discard_sessions(self.room.id, [self.track.id])
        self.assertFalse(StudioTask.objects.exists())
        self.assertFalse(StudioMessage.objects.exists())

    def test_o_aviso_vai_para_o_grupo_da_sala(self):
        from rooms.services.events import broadcast_studio_annotations
        with mock.patch('rooms.services.events._broadcast') as envia:
            broadcast_studio_annotations(self.room, self.track.id, self.host.id)
        envia.assert_called_once_with(self.room.id, {
            'type': 'studio.annotations', 'track_id': self.track.id, 'by': self.host.id})

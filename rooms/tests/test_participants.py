"""Participantes: o item no menu da sala e os dados que a lista usa."""
from django.contrib.auth import get_user_model
from django.test import TestCase
from django.utils import timezone
from rooms.models import PlaybackState, Room, RoomMembership
from rooms.services.queue import serialize_members

User = get_user_model()


class ParticipantesTests(TestCase):
    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.guest = User.objects.create_user('bia', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        RoomMembership.objects.create(room=self.room, user=self.guest, last_listened_at=timezone.now())
        PlaybackState.objects.create(room=self.room)

    def _menu(self, user):
        self.client.force_login(user)
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        return html, html.split('id="roomMenu"', 1)[1].split('</div>', 1)[0]

    def test_host_e_convidado_veem_participantes_no_menu(self):
        for user in (self.host, self.guest):
            html, menu = self._menu(user)
            self.assertIn('data-action="participants"', menu, user.username)
            self.assertIn('Participantes', menu)
            self.assertIn('id="participantsModal"', html)

    def test_o_modal_nao_tem_acao_de_expulsar(self):
        html, _ = self._menu(self.host)
        modal = html.split('id="participantsModal"', 1)[1].split('<script', 1)[0]
        self.assertNotIn('Expulsar', modal)

    def test_a_lista_traz_quando_entrou_e_quando_ouviu(self):
        membros = {m['username']: m for m in serialize_members(self.room.id)}
        self.assertTrue(membros['anderson']['is_host'])
        self.assertTrue(membros['anderson']['joined_at'])
        self.assertIsNone(membros['anderson']['last_listened_at'])
        self.assertTrue(membros['bia']['last_listened_at'])
        self.assertFalse(membros['bia']['is_host'])

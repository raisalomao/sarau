from django.contrib.auth import get_user_model
from django.test import TestCase
from django.utils import timezone

from rooms.models import Room, RoomMembership


class RecentListeningTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.user = get_user_model().objects.create_user('listener')
        cls.other = get_user_model().objects.create_user('other-listener')
        cls.old = Room.objects.create(host=cls.user, name='Old room')
        cls.new = Room.objects.create(host=cls.user, name='New room')
        cls.pinned = Room.objects.create(host=cls.user, name='Pinned', is_pinned=True)
        for room in (cls.old, cls.new, cls.pinned):
            RoomMembership.objects.create(room=room, user=cls.user)
            RoomMembership.objects.create(room=room, user=cls.other)

    def setUp(self):
        self.client.force_login(self.user)

    def order(self):
        return [room.id for room in self.client.get('/rooms/').context['rooms']]

    def test_last_listened_room_follows_pinned_rooms_and_survives_reload(self):
        self.assertEqual(self.order(), [self.pinned.id, self.new.id, self.old.id])
        response = self.client.post(f'/api/rooms/{self.old.id}/listened/')
        self.assertEqual(response.status_code, 200)
        self.assertIsNotNone(RoomMembership.objects.get(room=self.old, user=self.user).last_listened_at)
        self.assertEqual(self.order(), [self.pinned.id, self.old.id, self.new.id])
        self.client.logout()
        self.client.force_login(self.user)
        self.assertEqual(self.order(), [self.pinned.id, self.old.id, self.new.id])
        self.client.post(f'/api/rooms/{self.new.id}/listened/')
        self.assertEqual(self.order(), [self.pinned.id, self.new.id, self.old.id])

    def test_unpinning_uses_listening_order(self):
        self.client.post(f'/api/rooms/{self.old.id}/listened/')
        Room.objects.filter(pk=self.pinned.pk).update(is_pinned=False)
        self.assertEqual(self.order(), [self.old.id, self.pinned.id, self.new.id])

    def test_other_users_listening_does_not_change_my_order(self):
        RoomMembership.objects.filter(room=self.old, user=self.other).update(last_listened_at=timezone.now())
        self.assertEqual(self.order(), [self.pinned.id, self.new.id, self.old.id])
        self.client.force_login(self.other)
        self.assertEqual(self.order(), [self.pinned.id, self.old.id, self.new.id])

    def test_opening_room_without_playback_does_not_update_listening(self):
        self.assertEqual(self.client.get(f'/rooms/{self.old.id}/').status_code, 200)
        self.assertIsNone(RoomMembership.objects.get(room=self.old, user=self.user).last_listened_at)
        self.assertEqual(self.order(), [self.pinned.id, self.new.id, self.old.id])

    def test_unauthorized_listener_cannot_write_history(self):
        outsider = get_user_model().objects.create_user('outsider')
        self.client.force_login(outsider)
        self.assertEqual(self.client.post(f'/api/rooms/{self.old.id}/listened/').status_code, 403)
        self.assertFalse(RoomMembership.objects.filter(room=self.old, user=outsider).exists())
        self.client.logout()
        self.assertIn(self.client.post(f'/api/rooms/{self.old.id}/listened/').status_code, (401, 403))

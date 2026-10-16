from django.contrib.auth import get_user_model
from django.test import TestCase

from rooms.models import Room, RoomMembership, RoomTrack
from tracks.genres import track_genres
from tracks.models import Track


class HomeSearchTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.user = get_user_model().objects.create_user('ouvinte')
        cls.other = get_user_model().objects.create_user('outro')
        cls.room = Room.objects.create(host=cls.user, name='Estúdio da Praça')
        cls.track = Track.objects.create(uploader=cls.user, file='tracks/noite.mp3',
                                        title='Noite de São João', artist='Cantor', genre='Forró; Rap')
        RoomTrack.objects.create(room=cls.room, track=cls.track, added_by=cls.user, position=0)
        private = Room.objects.create(host=cls.other, name='Privada')
        secret = Track.objects.create(uploader=cls.other, title='Segredo', genre='Trap')
        RoomTrack.objects.create(room=private, track=secret, added_by=cls.other, position=0)

    def setUp(self):
        self.client.force_login(self.user)

    def test_filters_only_include_genres_in_accessible_rooms(self):
        response = self.client.get('/rooms/')
        self.assertEqual(dict(response.context['genres']), {'forro': 'Forró', 'rap': 'Rap'})
        self.assertNotContains(response, 'Segredo')
        self.assertNotContains(response, 'Privada')

    def test_search_combines_accent_insensitive_words_and_genre(self):
        for query in ['praca', 'sao joao', 'cantor', 'estudio noite']:
            response = self.client.get('/rooms/', {'q': query, 'genre': 'forro'})
            self.assertEqual(response.context['search_matches'], 1, query)
        response = self.client.get('/rooms/', {'q': 'noite', 'genre': 'trap'})
        self.assertEqual(response.context['search_matches'], 0)

    def test_membership_does_not_duplicate_results(self):
        RoomMembership.objects.create(room=self.room, user=self.user)
        response = self.client.get('/rooms/')
        self.assertEqual(len(response.context['rooms']), 1)

    def test_untagged_track_uses_explicit_genre_words_only(self):
        track = Track(title='Meu beat de Trap', file='tracks/forro_live.wav', genre='')
        self.assertEqual(track_genres(track), {'trap': 'Trap', 'forro': 'Forró'})
        track.title, track.file = 'Um retrato', 'tracks/carrapato.wav'
        self.assertEqual(track_genres(track), {})

    def test_real_metadata_takes_precedence_over_filename(self):
        track = Track(title='Trap', genre='Sertanejo', file='tracks/rap.wav')
        self.assertEqual(track_genres(track), {'sertanejo': 'Sertanejo'})

    def test_search_metadata_is_escaped_in_html(self):
        self.track.title = '\"><script>alert(1)</script>'
        self.track.save()
        self.assertNotContains(self.client.get('/rooms/'), '<script>alert(1)</script>')

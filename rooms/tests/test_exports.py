from io import BytesIO
from unittest.mock import patch
from zipfile import ZipFile

from django.contrib.auth import get_user_model
from django.core.files.base import ContentFile
from django.core.files.storage import InMemoryStorage
from django.test import TestCase

from rooms.models import Room, RoomCover, RoomMembership, RoomTrack
from tracks.models import StemJob, Track


class RoomExportTests(TestCase):
    def setUp(self):
        self.host = get_user_model().objects.create_user('export-host')
        self.guest = get_user_model().objects.create_user('export-guest')
        self.other = get_user_model().objects.create_user('export-other')
        self.room = Room.objects.create(host=self.host, name='São João / Live')
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        RoomMembership.objects.create(room=self.room, user=self.guest)
        self.client.force_login(self.host)
        storage_patch = patch.object(Track._meta.get_field('file'), 'storage', InMemoryStorage())
        storage_patch.start()
        self.addCleanup(storage_patch.stop)
        cover_storage_patch = patch.object(RoomCover._meta.get_field('image'), 'storage', InMemoryStorage())
        cover_storage_patch.start()
        self.addCleanup(cover_storage_patch.stop)
        self.url = f'/api/rooms/{self.room.id}/export/'

    def track(self, title, audio=b'audio', position=0):
        track = Track.objects.create(uploader=self.host, title=title)
        track.file.save('original.wav', ContentFile(audio))
        RoomTrack.objects.create(room=self.room, track=track, added_by=self.host, position=position)
        return track

    def test_zip_includes_all_files_in_room_order_and_safe_unique_names(self):
        self.track('../../Mix', b'second', position=2)
        self.track('Mix', b'first', position=1)
        self.track('Mix (2)', b'third', position=3)
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response['Content-Type'], 'application/zip')
        self.assertIn('S%C3%A3o%20Jo%C3%A3o%20%20Live%20%5Bsarau%5D.zip', response['Content-Disposition'])
        with ZipFile(BytesIO(b''.join(response.streaming_content))) as archive:
            self.assertEqual(archive.namelist(), ['Mix.wav', 'Mix (2).wav', 'Mix (2) (2).wav'])
            self.assertEqual([archive.read(name) for name in archive.namelist()], [b'first', b'second', b'third'])
        response.close()

    def test_zip_includes_current_cover_in_its_saved_format(self):
        from PIL import Image

        self.track('Faixa', b'audio')
        for extension, image_format in (('jpg', 'JPEG'), ('png', 'PNG')):
            with self.subTest(extension=extension):
                content = BytesIO()
                Image.new('RGB', (2, 2), 'red').save(content, format=image_format)
                cover = RoomCover(room=self.room, added_by=self.host)
                cover.image.save(f'original.{extension}', ContentFile(content.getvalue()))
                self.room.cover = cover
                self.room.save(update_fields=['cover'])

                response = self.client.get(self.url)
                self.addCleanup(response.close)
                self.assertEqual(response.status_code, 200)
                with ZipFile(BytesIO(b''.join(response.streaming_content))) as archive:
                    self.assertEqual(archive.namelist(), [f'São João  Live.{extension}', 'Faixa.wav'])
                    self.assertEqual(archive.read(f'São João  Live.{extension}'), content.getvalue())
                    self.assertEqual(archive.read('Faixa.wav'), b'audio')

    def test_zip_omits_cover_history_when_no_cover_is_selected(self):
        self.track('Faixa')
        cover = RoomCover(room=self.room, added_by=self.host)
        cover.image.save('old.jpg', ContentFile(b'old cover'))
        response = self.client.get(self.url)
        self.addCleanup(response.close)
        self.assertEqual(response.status_code, 200)
        with ZipFile(BytesIO(b''.join(response.streaming_content))) as archive:
            self.assertEqual(archive.namelist(), ['Faixa.wav'])

    def test_unavailable_cover_returns_error_instead_of_incomplete_zip(self):
        self.track('Faixa')
        cover = RoomCover(room=self.room, added_by=self.host)
        cover.image.save('missing.jpg', ContentFile(b'cover'))
        self.room.cover = cover
        self.room.save(update_fields=['cover'])
        cover.image.storage.delete(cover.image.name)
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, 400)
        self.assertIn('A imagem da sala não está disponível.', str(response.data))

    def test_guest_needs_export_permission_and_outsider_cannot_export(self):
        self.track('Faixa')
        self.client.force_login(self.guest)
        self.room.guests_can_export_tracks = False
        self.room.save()
        self.assertEqual(self.client.get(self.url).status_code, 403)
        self.room.guests_can_export_tracks = True
        self.room.save()
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, 200)
        response.close()
        self.client.force_login(self.other)
        self.assertIn(self.client.get(self.url).status_code, (403, 404))

    def test_empty_or_missing_audio_returns_error_instead_of_incomplete_zip(self):
        self.assertEqual(self.client.get(self.url).status_code, 400)
        self.track('Good')
        missing = self.track('Missing')
        missing.file.storage.delete(missing.file.name)
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, 400)
        self.assertIn('Missing', str(response.data))

    def test_member_can_follow_a_shared_stem_job_but_outsider_cannot(self):
        track = self.track('Stems')
        job = StemJob.objects.create(track=track, requested_by=self.host)
        url = f'/api/stem-jobs/{job.pk}/'
        self.client.force_login(self.guest)
        self.assertEqual(self.client.get(url).status_code, 200)
        self.client.force_login(self.other)
        self.assertEqual(self.client.get(url).status_code, 404)

    def test_restore_lists_only_own_active_jobs_in_this_room(self):
        track = self.track('Música em andamento')
        pending = StemJob.objects.create(track=track, requested_by=self.host, status='queued')
        processing = StemJob.objects.create(track=track, requested_by=self.host, status='processing')
        StemJob.objects.create(track=track, requested_by=self.host, status='ready')
        StemJob.objects.create(track=track, requested_by=self.host, status='failed')
        guest_job = StemJob.objects.create(track=track, requested_by=self.guest)
        elsewhere = Track.objects.create(uploader=self.host, title='Outra sala')
        StemJob.objects.create(track=elsewhere, requested_by=self.host)
        url = f'/api/stem-jobs/active/?room={self.room.id}'
        response = self.client.get(url)
        self.assertEqual(response.status_code, 200)
        self.assertEqual({row['id'] for row in response.data}, {pending.id, processing.id})
        self.assertTrue(all(row['track_title'] == track.title for row in response.data))
        self.client.force_login(self.guest)
        self.assertEqual([row['id'] for row in self.client.get(url).data], [guest_job.id])
        self.client.force_login(self.other)
        self.assertEqual(self.client.get(url).data, [])

    def test_restore_validates_room_and_does_not_create_jobs(self):
        for room in ('', 'invalid'):
            response = self.client.get(f'/api/stem-jobs/active/?room={room}')
            self.assertEqual(response.status_code, 400)
        self.assertEqual(StemJob.objects.count(), 0)

    def test_restore_requires_login(self):
        self.client.logout()
        response = self.client.get(f'/api/stem-jobs/active/?room={self.room.id}')
        self.assertIn(response.status_code, (401, 403))


class AvisoDeDownloadTests(TestCase):
    """O aviso "Preparando seu download" some quando o cookie `sarau_dl_<marca>` chega com o arquivo."""

    setUp = RoomExportTests.setUp
    track = RoomExportTests.track

    def test_zip_marca_o_cookie_do_aviso(self):
        self.track('Faixa', b'audio')
        response = self.client.get(self.url, {'dl': 'abc123'})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.cookies['sarau_dl_abc123'].value, '1')
        response.close()

    def test_faixa_marca_o_cookie_do_aviso(self):
        track = self.track('Faixa', b'audio')
        response = self.client.get(f'/api/rooms/{self.room.id}/export-track/', {'track': track.id, 'dl': 'x9'})
        self.assertEqual(response.status_code, 200)
        self.assertIn('sarau_dl_x9', response.cookies)
        response.close()

    def test_marca_estranha_nao_vira_cookie(self):
        self.track('Faixa', b'audio')
        for marca in ('a;b', 'á', 'x' * 40, ''):
            with self.subTest(marca=marca):
                response = self.client.get(self.url, {'dl': marca})
                self.assertFalse([nome for nome in response.cookies if nome.startswith('sarau_dl_')])
                response.close()

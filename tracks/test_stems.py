import tempfile
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

from django.contrib.auth import get_user_model
from django.core.files.base import ContentFile
from django.db import IntegrityError, transaction
from django.test import TestCase, override_settings
from django.utils import timezone

from tracks.models import StemJob, Track
from tracks.tasks import separate_stems


class StemPipelineTests(TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        override = override_settings(MEDIA_ROOT=temporary.name)
        override.enable()
        self.addCleanup(override.disable)
        self.user = get_user_model().objects.create_user('stem-user')
        self.client.force_login(self.user)
        self.track = Track.objects.create(uploader=self.user)
        self.track.file.save('original.wav', ContentFile(b'audio'))
        self.url = f'/api/tracks/{self.track.pk}/stems/'

    def job(self, **kwargs):
        return StemJob.objects.create(track=self.track, requested_by=self.user,
                                      source_file=self.track.file.name, **kwargs)

    def request(self):
        with self.captureOnCommitCallbacks(execute=True):
            return self.client.post(self.url)

    def fake_separation(self, source, output):
        self.assertEqual(source, self.track.file.path)
        output.mkdir()
        files = []
        for name in ('vocals', 'drums', 'bass', 'other'):
            path = output / f'{name}.wav'
            path.write_bytes(name.encode())
            files.append(path)
        return files

    @patch('tracks.views.separate_stems.apply_async')
    def test_repeated_requests_share_one_job_and_dispatch(self, enqueue):
        first, second = self.request(), self.request()
        self.assertEqual(first.status_code, 201)
        self.assertEqual(second.status_code, 200)
        self.assertEqual(first.data['id'], second.data['id'])
        enqueue.assert_called_once_with((first.data['id'],), retry=False)

    def test_database_rejects_duplicate_active_source(self):
        self.job()
        with self.assertRaises(IntegrityError), transaction.atomic():
            self.job()

    @patch('tracks.views.separate_stems.apply_async')
    def test_ready_download_returns_without_dispatch(self, enqueue):
        job = self.job(status='ready')
        job.zip_file.save('existing.zip', ContentFile(b'zip'))
        response = self.request()
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['id'], job.id)
        self.assertTrue(response.data['zip_url'])
        enqueue.assert_not_called()

    def test_download_usa_o_nome_da_faixa(self):
        self.track.title = 'no coração feat. drey'
        self.track.save(update_fields=['title'])
        job = self.job(status='ready')
        job.zip_file.save('1_1_stems.zip', ContentFile(b'zip'))
        response = self.client.get(f'/api/stem-jobs/{job.pk}/download/')
        self.assertEqual(response.status_code, 200)
        from urllib.parse import unquote
        # nome com acento vai no `filename*=utf-8''...`, codificado
        cabecalho = unquote(response['Content-Disposition'])
        self.assertIn('no coração feat drey [stems].zip', cabecalho)
        self.assertEqual(b''.join(response.streaming_content), b'zip')

    def test_download_antes_de_ficar_pronto_da_404(self):
        job = self.job(status='processing')
        response = self.client.get(f'/api/stem-jobs/{job.pk}/download/')
        self.assertEqual(response.status_code, 404)

    @patch('tracks.views.separate_stems.apply_async')
    def test_missing_zip_can_be_rebuilt(self, enqueue):
        old = self.job(status='ready', zip_file='missing.zip')
        response = self.request()
        self.assertEqual(response.status_code, 201)
        self.assertNotEqual(response.data['id'], old.id)
        old.refresh_from_db()
        self.assertEqual(old.status, 'failed')
        enqueue.assert_called_once()

    @patch('tracks.views.separate_stems.apply_async')
    def test_replacing_audio_does_not_reuse_old_stems(self, enqueue):
        old = self.job(status='ready')
        old.zip_file.save('old.zip', ContentFile(b'old'))
        self.track.file.save('replacement.wav', ContentFile(b'new'))
        response = self.request()
        self.assertEqual(response.status_code, 201)
        self.assertNotEqual(response.data['id'], old.id)
        enqueue.assert_called_once()

    @patch('tracks.views.separate_stems.apply_async')
    def test_interrupted_processing_can_be_retried(self, enqueue):
        from datetime import timedelta
        old = self.job(status='processing')
        StemJob.objects.filter(pk=old.pk).update(updated_at=timezone.now() - timedelta(days=1))
        response = self.request()
        self.assertEqual(response.status_code, 201)
        self.assertNotEqual(response.data['id'], old.id)
        enqueue.assert_called_once()

    @patch('tracks.views.separate_stems.apply_async', side_effect=ConnectionError('offline'))
    def test_broker_failure_is_retryable(self, enqueue):
        self.request()
        self.assertEqual(StemJob.objects.get().status, 'failed')
        self.request()
        self.assertEqual(StemJob.objects.count(), 2)

    @patch('tracks.views.separate_stems.apply_async')
    def test_outsider_cannot_request_or_read_stems(self, enqueue):
        job = self.job()
        other = get_user_model().objects.create_user('other')
        self.client.force_login(other)
        self.assertEqual(self.request().status_code, 404)
        self.assertEqual(self.client.get(f'/api/stem-jobs/{job.pk}/').status_code, 404)
        enqueue.assert_not_called()

    @patch('tracks.stem_engine.separate_to_directory')
    def test_task_publishes_four_stems_and_skips_duplicate_delivery(self, separate):
        separate.side_effect = self.fake_separation
        job = self.job()
        separate_stems(job.id)
        job.refresh_from_db()
        self.assertEqual(job.status, 'ready', job.error_message)
        with job.zip_file.open('rb') as stream, ZipFile(stream) as archive:
            self.assertEqual(set(archive.namelist()), {'vocals.wav', 'drums.wav', 'bass.wav', 'other.wav'})
            self.assertEqual(archive.read('vocals.wav'), b'vocals')
            self.assertIsNone(archive.testzip())
        separate_stems(job.id)
        separate.assert_called_once()

    @patch('tracks.stem_engine.separate_to_directory')
    def test_legacy_queued_job_populates_source_cache(self, separate):
        separate.side_effect = self.fake_separation
        job = StemJob.objects.create(track=self.track, requested_by=self.user)
        separate_stems(job.id)
        job.refresh_from_db()
        self.assertEqual(job.status, 'ready', job.error_message)
        self.assertEqual(job.source_file, self.track.file.name)

    @patch('tracks.stem_engine.separate_to_directory')
    def test_legacy_job_does_not_repeat_a_newer_request(self, separate):
        old = StemJob.objects.create(track=self.track, requested_by=self.user)
        current = self.job()
        separate_stems(old.id)
        old.refresh_from_db()
        current.refresh_from_db()
        self.assertEqual(old.status, 'failed')
        self.assertEqual(current.status, 'queued')
        separate.assert_not_called()

    @patch('tracks.stem_engine.separate_to_directory')
    def test_changed_source_before_processing_skips_inference(self, separate):
        job = self.job()
        self.track.file.save('changed.wav', ContentFile(b'new'))
        separate_stems(job.id)
        job.refresh_from_db()
        self.assertEqual(job.status, 'failed')
        separate.assert_not_called()

    @patch('tracks.stem_engine.separate_to_directory')
    def test_changed_source_during_processing_does_not_publish_zip(self, separate):
        def replace(source, output):
            paths = self.fake_separation(source, output)
            self.track.file.save('changed.wav', ContentFile(b'new'))
            return paths
        separate.side_effect = replace
        job = self.job()
        separate_stems(job.id)
        job.refresh_from_db()
        self.assertEqual(job.status, 'failed')
        self.assertFalse(job.zip_file)

    @patch('tracks.stem_engine.separate_to_directory', side_effect=TimeoutError('Tempo limite'))
    def test_processing_failure_does_not_publish_partial_download(self, separate):
        job = self.job()
        separate_stems(job.id)
        job.refresh_from_db()
        self.assertEqual(job.status, 'failed')
        self.assertFalse(job.zip_file)
        self.assertEqual(job.error_message, 'Tempo limite')

    @patch('tracks.stem_engine.separate_to_directory', return_value=[])
    def test_empty_output_never_becomes_ready(self, separate):
        job = self.job()
        separate_stems(job.id)
        job.refresh_from_db()
        self.assertEqual(job.status, 'failed')
        self.assertFalse(job.zip_file)

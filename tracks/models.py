from django.conf import settings
from django.db import models

from .storage import OverwriteStorage

_track_storage = OverwriteStorage()


def track_upload_path(instance, filename):
    return f'tracks/{instance.uploader_id}/{filename}'


class Track(models.Model):
    class Status(models.TextChoices):
        PROCESSING = 'processing', 'Processando'
        READY = 'ready', 'Pronta'
        FAILED = 'failed', 'Falhou'

    uploader = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    file = models.FileField(upload_to=track_upload_path, storage=_track_storage)

    title = models.CharField(max_length=200, blank=True)
    artist = models.CharField(max_length=200, blank=True)
    duration_ms = models.IntegerField(null=True, blank=True)
    waveform_json = models.JSONField(null=True, blank=True)  # picos pra desenhar a waveform na UI

    status = models.CharField(max_length=20, choices=Status.choices, default=Status.PROCESSING)
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return self.title or self.file.name


def stem_zip_path(instance, filename):
    return f'stems/{instance.track_id}/{filename}'


class StemJob(models.Model):
    """Um job de separação de stems (vocals/drums/bass/other) de uma faixa."""
    class Status(models.TextChoices):
        QUEUED = 'queued', 'Na fila'
        PROCESSING = 'processing', 'Processando'
        READY = 'ready', 'Pronto'
        FAILED = 'failed', 'Falhou'

    track = models.ForeignKey(Track, on_delete=models.CASCADE, related_name='stem_jobs')
    requested_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.QUEUED)
    zip_file = models.FileField(upload_to=stem_zip_path, blank=True, null=True)
    error_message = models.TextField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self):
        return f'StemJob<{self.track_id}:{self.status}>'

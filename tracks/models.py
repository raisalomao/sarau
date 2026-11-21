from django.conf import settings
from django.db import models

from .storage import OverwriteStorage

_track_storage = OverwriteStorage()


def track_upload_path(instance, filename):
    """Uma pasta UUID por upload, com o nome original dentro, para arquivos homônimos não se sobrescreverem."""
    import uuid

    return f'tracks/{instance.uploader_id}/{uuid.uuid4().hex}/{filename}'


class Track(models.Model):
    class Status(models.TextChoices):
        PROCESSING = 'processing', 'Processando'
        READY = 'ready', 'Pronta'
        FAILED = 'failed', 'Falhou'

    uploader = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    # 255 caracteres: o caminho inclui a pasta UUID e nomes originais costumam ser longos.
    file = models.FileField(upload_to=track_upload_path, storage=_track_storage,
                            max_length=255)

    title = models.CharField(max_length=200, blank=True)
    artist = models.CharField(max_length=200, blank=True)
    genre = models.CharField(max_length=200, blank=True)
    duration_ms = models.IntegerField(null=True, blank=True)
    waveform_json = models.JSONField(null=True, blank=True)  # picos pra desenhar a waveform na UI

    # --- ficha técnica ---
    # Lidos do cabeçalho do arquivo (mutagen) já no upload, sem decodificar o áudio.
    sample_rate = models.IntegerField(null=True, blank=True)
    bit_depth = models.IntegerField(null=True, blank=True)
    channels = models.IntegerField(null=True, blank=True)
    file_size = models.BigIntegerField(null=True, blank=True)

    # Calculados no navegador (ver static/js/audio/analysis.js), como a waveform.
    bpm = models.FloatField(null=True, blank=True)
    musical_key = models.CharField(max_length=12, blank=True)

    # Âncora da grade de batidas: instante de uma batida em ms; com o BPM, grade = ancora + n × 60/bpm.
    # Guardada como instante absoluto (ver static/js/audio/analysis.js).
    beat_offset_ms = models.IntegerField(null=True, blank=True)

    # Versão do analisador que gerou BPM e tom, para permitir um único recálculo quando ele muda.
    # 0 = antes do versionamento; a atual é ANALYSIS_VERSION em tracks/views.py.
    analysis_version = models.PositiveSmallIntegerField(default=0)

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
    # O caminho muda em cada substituição de áudio: stems antigos não podem
    # ser reutilizados só porque o ID da faixa continuou o mesmo.
    source_file = models.CharField(max_length=255, blank=True, default='')
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.QUEUED)
    zip_file = models.FileField(upload_to=stem_zip_path, blank=True, null=True)
    error_message = models.TextField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [models.UniqueConstraint(
            fields=['track', 'source_file'],
            condition=(models.Q(status__in=['queued', 'processing', 'ready'])
                       & ~models.Q(source_file='')),
            name='unique_stems_per_source',
        )]

    def __str__(self):
        return f'StemJob<{self.track_id}:{self.status}>'

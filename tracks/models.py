from django.conf import settings
from django.db import models

from .storage import OverwriteStorage

_track_storage = OverwriteStorage()


def track_upload_path(instance, filename):
    """Uma pasta por upload, com o nome original dentro.

    Era `tracks/<usuário>/<nome do arquivo>`, e o nome do arquivo é do
    usuário: subir duas músicas chamadas "master.wav" fazia a segunda
    apagar a primeira do disco (ver OverwriteStorage) e as duas faixas
    passavam a tocar o mesmo áudio, sem erro nenhum na tela.

    O UUID no meio garante que isso não aconteça, e mantê-lo numa PASTA (em
    vez de colar no nome do arquivo) preserva o nome original legível pra
    quem for olhar o disco — que é o motivo de ele estar aqui desde o
    começo.
    """
    import uuid

    return f'tracks/{instance.uploader_id}/{uuid.uuid4().hex}/{filename}'


class Track(models.Model):
    class Status(models.TextChoices):
        PROCESSING = 'processing', 'Processando'
        READY = 'ready', 'Pronta'
        FAILED = 'failed', 'Falhou'

    uploader = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    # 255 e não os 100 do padrão: o caminho agora carrega uma pasta de UUID
    # (33 caracteres) além do nome original, que costuma ser longo
    # ("artista - música - Eb Minor - 128 BPM.wav"). Com 100 o upload
    # falhava por um motivo que não tem nada a ver com quem está subindo.
    file = models.FileField(upload_to=track_upload_path, storage=_track_storage,
                            max_length=255)

    title = models.CharField(max_length=200, blank=True)
    artist = models.CharField(max_length=200, blank=True)
    genre = models.CharField(max_length=200, blank=True)
    duration_ms = models.IntegerField(null=True, blank=True)
    waveform_json = models.JSONField(null=True, blank=True)  # picos pra desenhar a waveform na UI

    # --- ficha técnica ---------------------------------------------------
    # Estes quatro saem do cabeçalho do arquivo (mutagen) já no upload:
    # é leitura de header, não decodificação, então custa quase nada.
    sample_rate = models.IntegerField(null=True, blank=True)
    bit_depth = models.IntegerField(null=True, blank=True)
    channels = models.IntegerField(null=True, blank=True)
    file_size = models.BigIntegerField(null=True, blank=True)

    # Estes dois exigem analisar o áudio de verdade. Quem calcula é o
    # navegador (ver static/js/audio/analysis.js), pelo mesmo caminho da
    # waveform: sem worker do Celery de pé, o servidor nunca preencheria.
    bpm = models.FloatField(null=True, blank=True)
    musical_key = models.CharField(max_length=12, blank=True)

    # A ÂNCORA da grade de batidas: o instante de UMA batida, em ms do
    # começo da faixa. Com o BPM, ela dá a grade inteira
    # (`ancora + n × 60/bpm`).
    #
    # Sem isto o metrônomo sabia o andamento e mesmo assim batia fora,
    # porque começava a contar no instante em que alguém clicou no botão —
    # e a chance de esse instante cair em cima de uma batida é o acaso.
    # Guardada como instante absoluto, e não reduzida pro primeiro
    # compasso: ver o comentário em static/js/audio/analysis.js.
    beat_offset_ms = models.IntegerField(null=True, blank=True)

    # Qual VERSÃO do analisador produziu os dois números acima.
    #
    # Sem isto, "só preenche o que está vazio" — a regra que protege o
    # servidor de um cliente teimoso — congelava para sempre o resultado de
    # um detector que depois foi trocado: as faixas analisadas pela versão
    # antiga continuariam mostrando o BPM errado dela, e nenhum conserto no
    # navegador as alcançaria. Com o número aqui, o cliente que roda um
    # analisador mais novo pode recalcular UMA vez por faixa — e só ele.
    #
    # 0 = analisado antes de existir versão (envelope de energia +
    # Goertzel). O valor de hoje é ANALYSIS_VERSION, em tracks/views.py.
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

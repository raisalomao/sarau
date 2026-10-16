from celery import shared_task


import re


def _title_from_filename(filename):
    """'tracks/1/aleluia_eb_minor_155_bpm.wav' -> 'aleluia eb minor 155 bpm'
    'minha_musica [aBc123XyZ9].mp3' -> 'minha musica' (tira o código no final,
    comum em arquivo baixado de serviços tipo YouTube)"""
    name = filename.rsplit('/', 1)[-1]           # tira o caminho (tracks/1/...)
    name = re.sub(r'\.[^.]+$', '', name)          # tira a extensão
    # tira um código/hash entre colchetes ou parênteses no final (ex: "[aBc123XyZ9]")
    name = re.sub(r'\s*[\[\(][A-Za-z0-9_-]{6,}[\]\)]\s*$', '', name)
    name = name.replace('_', ' ').replace('-', ' ')
    return re.sub(r'\s+', ' ', name).strip()


def extract_basic_metadata(track, original_filename=None):
    """
    Lê título/artista/duração do arquivo com mutagen. É rápido (só lê o
    cabeçalho, não decodifica o áudio inteiro), por isso é seguro chamar
    de forma síncrona logo no upload — assim a duração aparece na hora,
    mesmo que não tenha nenhum worker Celery rodando.

    Se o arquivo não tiver tag de título (ID3 etc.), usa o nome do
    arquivo limpo (sem caminho, sem "_"/"-", sem extensão) como título.

    `original_filename`, se fornecido, é o nome que o usuário mandou (antes
    do Django renomear o arquivo salvo pra evitar colisão — ex:
    "musica.wav" -> "musica_XFkHCih.wav" no disco). Sem isso, o fallback
    usaria o nome já renomeado e o código apareceria no título.
    """
    import os

    from mutagen import File as MutagenFile

    try:
        path = track.file.path if track.file else None
        if not path or not os.path.exists(path):
            raise FileNotFoundError(path)
        audio = MutagenFile(path, easy=True)
        if audio is not None:
            from .genres import genre_from_audio
            track.genre = track.genre or genre_from_audio(audio)
            tag_title = (audio.get('title', ['']) or [''])[0]
            tag_title = re.sub(r'\s*[\[\(][A-Za-z0-9_-]{6,}[\]\)]\s*$', '', tag_title).strip()
            fallback_name = original_filename or track.file.name
            track.title = track.title or tag_title or _title_from_filename(fallback_name)
            track.artist = track.artist or (audio.get('artist', [''])[0])
            track.duration_ms = int(audio.info.length * 1000) if audio.info else None

            # ficha técnica: tudo isso está no cabeçalho, então é leitura
            # barata. `bits_per_sample` só existe em formatos sem perda
            # (WAV/FLAC/AIFF) — num mp3 não existe "bits por amostra".
            info = audio.info
            if info is not None:
                track.sample_rate = getattr(info, 'sample_rate', None)
                track.channels = getattr(info, 'channels', None)
                track.bit_depth = getattr(info, 'bits_per_sample', None)
            try:
                track.file_size = os.path.getsize(path)
            except OSError:
                pass

            track.status = track.Status.READY
    except Exception:
        # não marca como failed aqui: a faixa ainda toca normalmente, só
        # tenta pelo menos deixar um título legível
        if not track.title:
            track.title = _title_from_filename(original_filename or track.file.name)
        if track.duration_ms is None:
            track.duration_ms = 0  # evita reler o arquivo a cada page load


@shared_task
def process_track(track_id: int):
    """
    Roda em background após o upload:
    1. Re-extrai metadata (idempotente, caso a extração síncrona do upload
       tenha falhado ou o worker rode bem depois)
    2. Gera os picos de waveform (pra desenhar na UI) com librosa — essa
       parte é pesada de propósito, por isso fica só aqui, nunca síncrona

    Pitch e speed NÃO são pré-processados aqui — são aplicados em tempo
    real no client via Web Audio API (ver player.js), então cada usuário
    pode ajustar seu próprio tom/velocidade sem gerar nenhum arquivo extra.
    """
    from .models import Track

    track = Track.objects.get(id=track_id)

    try:
        extract_basic_metadata(track)

        # Waveform: picos reduzidos pra não pesar no front-end.
        #
        # Decodifica em 8 kHz mono em vez da taxa original: a barrinha usa
        # ~800 picos, então 44,1 kHz só queimava CPU e RAM (um WAV de 5 min
        # em 44,1 kHz são ~13 milhões de amostras contra ~2,4 milhões aqui).
        # O cálculo dos picos também virou vetorizado, sem laço em Python.
        try:
            import librosa
            import numpy as np

            y, _sr = librosa.load(track.file.path, sr=8000, mono=True)
            target_peaks = 800
            if y.size:
                hop = max(y.size // target_peaks, 1)
                usable = (y.size // hop) * hop
                blocks = np.abs(y[:usable]).reshape(-1, hop)
                peaks = blocks.max(axis=1)
                # normaliza pra 0..1 — assim faixas mais baixas não desenham
                # uma waveform quase reta
                loudest = float(peaks.max()) if peaks.size else 0.0
                if loudest > 0:
                    peaks = peaks / loudest
                track.waveform_json = [round(float(p), 4) for p in peaks]
            else:
                track.waveform_json = None
        except Exception:
            track.waveform_json = None  # não bloqueia o upload se falhar

        track.status = Track.Status.READY
    except Exception:
        track.status = Track.Status.FAILED

    track.save(update_fields=['title', 'artist', 'genre', 'duration_ms', 'waveform_json', 'status'])


@shared_task
def separate_stems(job_id: int):
    """Reutiliza o modelo do worker e publica um ZIP apenas do áudio solicitado."""
    import logging
    import tempfile
    import time
    import zipfile
    from pathlib import Path

    from django.conf import settings
    from django.core.files import File
    from django.db import IntegrityError, transaction
    from django.utils import timezone

    from .models import StemJob, Track
    from .stem_engine import separate_to_directory

    logger = logging.getLogger(__name__)
    # Entregas repetidas do broker não devem executar a rede neural duas vezes.
    claimed = StemJob.objects.filter(id=job_id, status=StemJob.Status.QUEUED).update(
        status=StemJob.Status.PROCESSING, updated_at=timezone.now())
    if not claimed:
        return
    job = StemJob.objects.select_related('track').get(id=job_id)
    source = job.source_file or job.track.file.name
    started = time.monotonic()
    logger.info('stems job=%s queue_seconds=%.3f', job_id,
                (timezone.now() - job.created_at).total_seconds())
    try:
        if job.track.file.name != source:
            raise ValueError('O áudio da faixa mudou. Solicite os stems novamente.')
        if not job.source_file:
            # Pedidos que já estavam na fila antes da migração também passam
            # a alimentar o cache, sem disputar inferência com um pedido novo.
            try:
                with transaction.atomic():
                    StemJob.objects.filter(pk=job.id).update(source_file=source)
            except IntegrityError:
                raise ValueError('Já existe uma separação desta faixa. Clique novamente para acompanhá-la.')
        with tempfile.TemporaryDirectory(prefix='sarau-stems-') as tmp:
            stem_files = separate_to_directory(job.track.file.path, Path(tmp) / 'separated')
            if {path.name for path in stem_files} != {'vocals.wav', 'drums.wav', 'bass.wav', 'other.wav'}:
                raise RuntimeError('A separação não produziu os quatro stems esperados.')
            packaged = time.monotonic()
            zip_path = Path(tmp) / f'{job.track_id}_stems.zip'
            level = settings.SARAU_STEMS_ZIP_LEVEL
            compression = zipfile.ZIP_STORED if level == 0 else zipfile.ZIP_DEFLATED
            with zipfile.ZipFile(zip_path, 'w', compression, compresslevel=level or None) as archive:
                for path in sorted(stem_files):
                    archive.write(path, arcname=path.name)
            # File transmite em blocos; não duplica um ZIP inteiro na memória.
            with zip_path.open('rb') as stream:
                job.zip_file.save(f'{job.track_id}_{job.id}_stems.zip', File(stream), save=False)
            logger.info('stems job=%s zip_seconds=%.3f total_seconds=%.3f',
                        job_id, time.monotonic() - packaged, time.monotonic() - started)

        if not Track.objects.filter(id=job.track_id, file=source).exists():
            raise ValueError('O áudio da faixa mudou durante a separação. Tente novamente.')
        published = StemJob.objects.filter(id=job_id, status=StemJob.Status.PROCESSING).update(
            status=StemJob.Status.READY, zip_file=job.zip_file.name,
            error_message='', updated_at=timezone.now())
        if not published:
            job.zip_file.delete(save=False)
    except Exception as exc:
        logger.exception('stems job=%s failed after %.3fs', job_id, time.monotonic() - started)
        if job.zip_file:
            job.zip_file.delete(save=False)
        if isinstance(exc, ImportError):
            message = 'O worker de stems está sem uma dependência de áudio. Verifique a instalação do Demucs e PyTorch.'
        elif isinstance(exc, FileNotFoundError):
            message = 'Arquivo de áudio ou FFmpeg/FFprobe não encontrado no worker de stems.'
        else:
            message = str(exc)[:2000]
        StemJob.objects.filter(id=job_id, status=StemJob.Status.PROCESSING).update(
            status=StemJob.Status.FAILED, error_message=message, updated_at=timezone.now())

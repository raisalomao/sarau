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
    from mutagen import File as MutagenFile

    try:
        audio = MutagenFile(track.file.path, easy=True)
        if audio is not None:
            tag_title = (audio.get('title', ['']) or [''])[0]
            tag_title = re.sub(r'\s*[\[\(][A-Za-z0-9_-]{6,}[\]\)]\s*$', '', tag_title).strip()
            fallback_name = original_filename or track.file.name
            track.title = track.title or tag_title or _title_from_filename(fallback_name)
            track.artist = track.artist or (audio.get('artist', [''])[0])
            track.duration_ms = int(audio.info.length * 1000) if audio.info else None
            track.status = track.Status.READY
    except Exception:
        # não marca como failed aqui: a faixa ainda toca normalmente, só
        # tenta pelo menos deixar um título legível
        if not track.title:
            track.title = _title_from_filename(original_filename or track.file.name)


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

        # Waveform: picos reduzidos pra não pesar no front-end
        try:
            import librosa
            import numpy as np

            y, sr = librosa.load(track.file.path, sr=None, mono=True)
            hop = max(len(y) // 800, 1)
            peaks = [float(np.max(np.abs(y[i:i + hop]))) for i in range(0, len(y), hop)]
            track.waveform_json = peaks
        except Exception:
            track.waveform_json = None  # não bloqueia o upload se falhar

        track.status = Track.Status.READY
    except Exception:
        track.status = Track.Status.FAILED

    track.save()


@shared_task
def separate_stems(job_id: int):
    """
    Separa a faixa em 4 stems (vocals, drums, bass, other) usando o Demucs
    e empacota o resultado num .zip pra download.

    Requer o pacote `demucs` instalado no worker (puxa torch/torchaudio).
    Na primeira execução, o Demucs baixa os pesos do modelo pré-treinado
    da internet — isso precisa de um worker com acesso à rede e é pesado
    o suficiente pra rodar num Celery worker dedicado, nunca no processo
    web. Se o `demucs` não estiver disponível, o job é marcado como
    'failed' com uma mensagem explicando o motivo, em vez de travar.
    """
    import subprocess
    import tempfile
    import zipfile
    from pathlib import Path

    from django.core.files.base import ContentFile

    from .models import StemJob

    job = StemJob.objects.select_related('track').get(id=job_id)
    job.status = StemJob.Status.PROCESSING
    job.save(update_fields=['status'])

    track = job.track

    try:
        with tempfile.TemporaryDirectory() as tmp:
            out_dir = Path(tmp) / 'separated'

            # -n htdemucs: modelo padrão que gera os 4 stems (vocals, drums, bass, other)
            cmd = [
                'python', '-m', 'demucs',
                '-n', 'htdemucs',
                '--out', str(out_dir),
                track.file.path,
            ]
            result = subprocess.run(cmd, capture_output=True, text=True, timeout=1800)
            if result.returncode != 0:
                raise RuntimeError((result.stderr or 'demucs falhou sem detalhes')[-2000:])

            track_stem_dir = next(out_dir.glob('htdemucs/*'), None)
            if not track_stem_dir or not track_stem_dir.is_dir():
                raise RuntimeError('saída do demucs não encontrada')

            zip_path = Path(tmp) / f'{track.id}_stems.zip'
            with zipfile.ZipFile(zip_path, 'w', zipfile.ZIP_DEFLATED) as zf:
                for stem_file in sorted(track_stem_dir.glob('*.wav')):
                    zf.write(stem_file, arcname=stem_file.name)

            with open(zip_path, 'rb') as f:
                job.zip_file.save(f'{track.id}_stems.zip', ContentFile(f.read()), save=False)

        job.status = StemJob.Status.READY
        job.error_message = ''
    except FileNotFoundError:
        job.status = StemJob.Status.FAILED
        job.error_message = (
            'Demucs não está instalado neste worker. Rode `pip install demucs` '
            '(vai instalar torch/torchaudio junto) e garanta acesso à internet '
            'na primeira execução pra baixar os pesos do modelo.'
        )
    except Exception as e:
        job.status = StemJob.Status.FAILED
        job.error_message = str(e)[:2000]

    job.save()

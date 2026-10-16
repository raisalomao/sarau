"""Room downloads use temporary files so audio size does not determine RAM use."""
from pathlib import PurePosixPath
from shutil import copyfileobj
from tempfile import TemporaryFile
from zipfile import ZIP_STORED, ZipFile

from django.http import FileResponse
from rest_framework.exceptions import ValidationError


def download_name(value, fallback):
    return ''.join(c for c in value if c.isalnum() or c in ' -_()[]').strip()[:100] or fallback


def room_archive(room):
    tracks = list(room.room_tracks.select_related('track').order_by('position', 'added_at', 'id'))
    if not tracks:
        raise ValidationError({'detail': 'Esta sala ainda não tem faixas para exportar.'})

    archive = TemporaryFile(mode='w+b')
    try:
        used = set()
        with ZipFile(archive, 'w', compression=ZIP_STORED, allowZip64=True) as bundle:
            if room.cover_id:
                image = room.cover.image
                suffix = PurePosixPath(image.name or '').suffix.lower()
                suffix = '.' + ''.join(c for c in suffix[1:] if c.isalnum()) if suffix else '.image'
                name = f'{download_name(room.name, "sala")}{suffix}'
                try:
                    with image.open('rb') as source, bundle.open(name, 'w', force_zip64=True) as target:
                        copyfileobj(source, target, length=1024 * 1024)
                except (OSError, ValueError) as exc:
                    raise ValidationError({'detail': 'A imagem da sala não está disponível.'}) from exc
                used.add(name.casefold())
            for item in tracks:
                track = item.track
                if not track.file:
                    raise ValidationError({'detail': f'A faixa "{track.title}" está sem arquivo.'})
                suffix = PurePosixPath(track.file.name).suffix.lower()
                suffix = '.' + ''.join(c for c in suffix[1:] if c.isalnum()) if suffix else '.audio'
                title = download_name(track.title or '', 'faixa')
                name, number = title + suffix, 1
                while name.casefold() in used:
                    number += 1
                    name = f'{title} ({number}){suffix}'
                used.add(name.casefold())
                try:
                    with track.file.open('rb') as source, bundle.open(name, 'w', force_zip64=True) as target:
                        copyfileobj(source, target, length=1024 * 1024)
                except (OSError, ValueError) as exc:
                    raise ValidationError({'detail': f'O arquivo da faixa "{track.title}" não está disponível.'}) from exc
        archive.seek(0)
        filename = f'{download_name(room.name, "sala")} [sarau].zip'
        return FileResponse(archive, as_attachment=True, filename=filename, content_type='application/zip')
    except Exception:
        archive.close()
        raise

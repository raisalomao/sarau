"""Validação, armazenamento e leitura das fotos de perfil."""
from io import BytesIO
import logging
import warnings

from django.core.files.base import ContentFile
from PIL import Image, ImageOps, UnidentifiedImageError
from rest_framework.exceptions import ValidationError

from .models import Profile

MAX_PHOTO_BYTES = 5 * 1024 * 1024
MAX_PHOTO_PIXELS = 20_000_000
PHOTO_SIDE = 512
logger = logging.getLogger(__name__)


def photo_url(user):
    if user is None:
        return ''
    try:
        return user.profile.photo.url if user.profile.photo else ''
    except (Profile.DoesNotExist, ValueError):
        return ''


def prepare_photo(upload):
    if upload.size > MAX_PHOTO_BYTES:
        raise ValidationError({'detail': 'A foto deve ter no máximo 5 MB.'})
    try:
        with warnings.catch_warnings():
            warnings.simplefilter('error', Image.DecompressionBombWarning)
            raw = upload.read()
            with Image.open(BytesIO(raw)) as image:
                if image.format not in {'JPEG', 'PNG', 'WEBP'}:
                    raise ValidationError({'detail': 'Use uma foto JPG, PNG ou WebP.'})
                if image.width * image.height > MAX_PHOTO_PIXELS:
                    raise ValidationError({'detail': 'A resolução da foto é muito grande. Escolha uma imagem menor.'})
                image.verify()
            with Image.open(BytesIO(raw)) as image:
                image = ImageOps.exif_transpose(image)
                image = ImageOps.fit(image.convert('RGBA'), (PHOTO_SIDE, PHOTO_SIDE),
                                     method=Image.Resampling.LANCZOS)
                # Fundo sólido evita que a transparência revele as iniciais.
                background = Image.new('RGB', image.size, '#ffffff')
                background.paste(image, mask=image.getchannel('A'))
                output = BytesIO()
                background.save(output, format='JPEG', quality=90, optimize=True)
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError,
            Image.DecompressionBombWarning):
        raise ValidationError({'detail': 'Não foi possível ler essa foto. Escolha outra imagem.'})
    return ContentFile(output.getvalue())


def delete_photo(storage, name):
    """Limpa arquivos antigos sem invalidar uma atualização já confirmada."""
    if name:
        try:
            storage.delete(name)
        except OSError:
            logger.warning('Não foi possível remover a foto antiga %s', name, exc_info=True)

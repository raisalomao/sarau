"""Valida (via Pillow), reduz e corrige a orientação EXIF das imagens de capa antes de gravar."""
import io
import os

from django.core.files.base import ContentFile
from rest_framework.exceptions import ValidationError

# Formatos que o Pillow abre; HEIC/HEIF fica de fora por exigir `pillow-heif`.
ALLOWED_IMAGE_EXTENSIONS = {'.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp'}

MAX_COVER_UPLOAD_BYTES = 12 * 1024 * 1024   # antes de reprocessar
COVER_MAX_SIDE = 1200                       # lado maior da imagem guardada
COVER_JPEG_QUALITY = 88


def _fail(message):
    raise ValidationError({'image': message})


def prepare_cover_image(uploaded_file):
    """Valida e normaliza a imagem; devolve um `ContentFile` ou levanta ValidationError."""
    if uploaded_file is None:
        _fail('Envie uma imagem.')

    if uploaded_file.size and uploaded_file.size > MAX_COVER_UPLOAD_BYTES:
        limit_mb = MAX_COVER_UPLOAD_BYTES // (1024 * 1024)
        _fail(f'Imagem maior que o limite de {limit_mb} MB.')

    ext = os.path.splitext(uploaded_file.name or '')[1].lower()
    if ext and ext not in ALLOWED_IMAGE_EXTENSIONS:
        _fail(f'Formato não suportado ({ext}). Use JPG, PNG, WEBP ou GIF.')

    try:
        from PIL import Image, ImageOps
    except ImportError:  # pragma: no cover - Pillow entra junto com qrcode[pil]
        _fail('O servidor está sem suporte a imagens (Pillow não instalado).')

    raw = uploaded_file.read()
    uploaded_file.seek(0)

    try:
        # `verify()` consome o arquivo, então a imagem é reaberta depois
        Image.open(io.BytesIO(raw)).verify()
        image = Image.open(io.BytesIO(raw))
        image = ImageOps.exif_transpose(image)
    except Exception:
        _fail('Não consegui ler essa imagem — ela pode estar corrompida.')

    # PNG/WEBP com transparência viram PNG (JPEG não tem canal alfa e a
    # transparência viraria um fundo preto sem aviso); o resto vira JPEG.
    has_alpha = image.mode in ('RGBA', 'LA') or (
        image.mode == 'P' and 'transparency' in image.info
    )

    image.thumbnail((COVER_MAX_SIDE, COVER_MAX_SIDE), Image.LANCZOS)

    buffer = io.BytesIO()
    if has_alpha:
        image.convert('RGBA').save(buffer, format='PNG', optimize=True)
        extension = 'png'
    else:
        image.convert('RGB').save(
            buffer, format='JPEG', quality=COVER_JPEG_QUALITY, optimize=True, progressive=True
        )
        extension = 'jpg'

    return ContentFile(buffer.getvalue()), extension

"""
Preparação das imagens de capa de sala.

Tudo que chega pelo seletor de capa (arquivo do dispositivo ou foto tirada
na hora) passa por aqui antes de virar arquivo no disco. São três motivos:

  1. **Confiança**: extensão e content-type são chute do cliente. Quem diz
     se aquilo é uma imagem é o Pillow, abrindo o arquivo.
  2. **Tamanho**: foto de celular chega com 4000px e 8 MB. A capa é exibida
     no máximo em ~400px (e num quadrado), então guardar o original é
     desperdício de disco e de banda de quem entra na sala.
  3. **Orientação**: foto de celular vem "deitada" com a rotação só no EXIF.
     `exif_transpose` resolve isso de uma vez, na gravação.
"""
import io
import os

from django.core.files.base import ContentFile
from rest_framework.exceptions import ValidationError

# o que o Pillow padrão abre. HEIC/HEIF de iPhone ficam de fora de
# propósito: sem o plugin `pillow-heif` o arquivo não abre, e é melhor
# dizer isso na hora do que salvar uma capa quebrada.
ALLOWED_IMAGE_EXTENSIONS = {'.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp'}

MAX_COVER_UPLOAD_BYTES = 12 * 1024 * 1024   # antes de reprocessar
COVER_MAX_SIDE = 1200                       # lado maior da imagem guardada
COVER_JPEG_QUALITY = 88


def _fail(message):
    raise ValidationError({'image': message})


def prepare_cover_image(uploaded_file):
    """Valida e normaliza a imagem enviada.

    Devolve um `ContentFile` pronto pra ir pro ImageField. Levanta
    ValidationError com mensagem em português quando o arquivo não serve.
    """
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

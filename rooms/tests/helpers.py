"""Leitura dos mesmos manifests de arquivos usados pelas páginas."""
from pathlib import Path
import re

from django.conf import settings


def css_paths(group):
    manifest = Path(settings.BASE_DIR) / 'templates/assets' / f'_{group}_styles.html'
    return re.findall(r"static_v '([^']+\.css)'", manifest.read_text(encoding='utf-8'))


def css_bundle(group):
    return ''.join((Path(settings.BASE_DIR) / 'static' / name).read_text(encoding='utf-8')
                   for name in css_paths(group))


def js_da_sala():
    manifest = Path(settings.BASE_DIR) / 'rooms/templates/rooms/partials/room/_scripts.html'
    paths = re.findall(r"static_v '([^']+\.js)'", manifest.read_text(encoding='utf-8'))
    return '\n'.join((Path(settings.BASE_DIR) / 'static' / name).read_text(encoding='utf-8')
                     for name in paths)

"""Contratos de carregamento: arquivos existentes, alcançáveis e únicos."""
from collections import Counter
from pathlib import Path
import re

from django.conf import settings
from django.test import SimpleTestCase

from .helpers import css_paths


class AssetStructureTests(SimpleTestCase):
    def templates(self):
        root = Path(settings.BASE_DIR)
        return {
            file.relative_to(folder).as_posix(): file.read_text(encoding='utf-8')
            for folder in [root / 'templates', root / 'rooms/templates']
            for file in folder.rglob('*.html')
        }

    def test_template_includes_resolve_and_all_partials_are_used(self):
        templates = self.templates()
        used = set()

        def visit(name):
            self.assertIn(name, templates, f'Template ausente: {name}')
            if name in used:
                return
            used.add(name)
            for dependency in re.findall(r'{%\s*(?:include|extends)\s+[\'"]([^\'"]+)', templates[name]):
                visit(dependency)

        for name in ['registration/login.html', 'rooms/home.html', 'rooms/room_detail.html', 'rooms/room_full.html']:
            visit(name)
        self.assertEqual(set(templates) - used, set(), 'Templates sem nenhum consumidor')

    def test_static_paths_resolve_and_all_source_assets_are_used(self):
        root = Path(settings.BASE_DIR) / 'static'
        references = set()
        for template in self.templates().values():
            references.update(re.findall(r'{%\s*static(?:_v)?\s+[\'"]([^\'"]+)', template))
        for name in references:
            self.assertTrue((root / name).is_file(), f'Arquivo estático ausente: {name}')
        source_files = {file.relative_to(root).as_posix() for folder in ['js', 'css']
                        for file in (root / folder).rglob('*') if file.is_file()}
        self.assertEqual(source_files - references, set(), 'JS/CSS sem nenhum consumidor')

    def test_css_manifests_do_not_load_the_same_file_twice(self):
        paths = css_paths('base') + css_paths('room') + ['css/base/theme.css']
        repeated = [path for path, count in Counter(paths).items() if count > 1]
        self.assertEqual(repeated, [])

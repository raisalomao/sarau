from django import template
from django.templatetags.static import static

register = template.Library()


@register.simple_tag
def static_v(path):
    """Igual a {% static %}, mas com ?v=<mtime do arquivo> para furar o cache do navegador."""
    import os

    from django.contrib.staticfiles import finders

    url = static(path)
    try:
        abs_path = finders.find(path)
        if abs_path:
            version = int(os.path.getmtime(abs_path))
            return f'{url}?v={version}'
    except Exception:
        pass
    return url


@register.filter
def data_curta(quando):
    """"Hoje", "Ontem", "14 de agosto"; reaproveita `rooms.services.queue` para igualar ao texto do WebSocket."""
    from rooms.services.queue import data_curta as _data_curta

    return _data_curta(quando)

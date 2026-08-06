from django import template
from django.templatetags.static import static

register = template.Library()


@register.simple_tag
def static_v(path):
    """Igual a {% static %}, mas adiciona ?v=<timestamp do arquivo> —
    assim toda vez que um .css/.js muda, a URL muda, e o navegador não
    serve mais uma versão antiga em cache. Sem isso, corrigir um bug no
    servidor não adianta nada se o browser continua rodando o JS velho."""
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
    """"Hoje", "Ontem", "14 de agosto" — com o ano só quando não é o atual.

    A implementação vive em `rooms.services.queue` porque o WebSocket manda o
    mesmo texto no campo `subtitle`: se fossem duas, a linha renderizada
    pelo servidor e a criada pelo JavaScript diriam a data de jeitos
    diferentes na mesma lista.
    """
    from rooms.services.queue import data_curta as _data_curta

    return _data_curta(quando)

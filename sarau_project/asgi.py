"""
ASGI config for sarau_project.

Roteia requisições HTTP normais para o Django, e conexões WebSocket
(usadas pela sincronização em tempo real das salas) para o Channels.
"""
import os

from channels.auth import AuthMiddlewareStack
from channels.routing import ProtocolTypeRouter, URLRouter
from django.core.asgi import get_asgi_application

os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'sarau_project.settings')

django_asgi_app = get_asgi_application()

# import depois do get_asgi_application() para evitar apps not ready
import rooms.routing  # noqa: E402

application = ProtocolTypeRouter({
    'http': django_asgi_app,
    'websocket': AuthMiddlewareStack(
        URLRouter(rooms.routing.websocket_urlpatterns)
    ),
})

"""Rotas do sarau_project."""
from django.conf import settings
from django.contrib import admin
from django.contrib.auth import views as auth_views
from django.http import HttpResponse
from django.urls import include, path

from accounts.views import signup, update_profile
from sarau_project.media_serve import media_urlpatterns
from rooms.views import home, room_detail, room_qrcode

# Só a página de entrada interessa a buscadores; salas, API e mídia exigem login.
ROBOTS_TXT = """User-agent: *
Allow: /$
Allow: /login/
Disallow: /rooms/
Disallow: /api/
Disallow: /api-auth/
Disallow: /accounts/
Disallow: /admin/
Disallow: /media/
"""


def robots_txt(request):
    return HttpResponse(ROBOTS_TXT, content_type='text/plain; charset=utf-8')


urlpatterns = [
    path('robots.txt', robots_txt, name='robots_txt'),
    path('', home, name='home'),
    path('rooms/', home, name='home'),
    path('rooms/<uuid:room_id>/', room_detail, name='room_detail'),
    path('rooms/<uuid:room_id>/qrcode.png', room_qrcode, name='room_qrcode'),
    path('login/', auth_views.LoginView.as_view(
        template_name='registration/login.html',
        extra_context={
            'google_configured': bool(settings.SOCIALACCOUNT_PROVIDERS.get('google', {}).get('APP', {}).get('client_id')),
            'apple_configured': bool(settings.SOCIALACCOUNT_PROVIDERS.get('apple', {}).get('APP', {}).get('client_id')),
        },
    ), name='login'),
    path('signup/', signup, name='signup'),
    path('logout/', auth_views.LogoutView.as_view(next_page='login'), name='logout'),
    path('accounts/', include('allauth.urls')),  # login social: /accounts/google/login/, /accounts/apple/login/
    path('admin/', admin.site.urls),
    path('api/profile/', update_profile, name='update_profile'),
    path('api/', include('rooms.urls')),
    path('api/', include('tracks.urls')),
    path('api-auth/', include('rest_framework.urls')),
]

if settings.DEBUG:
    # `static()` ignora o cabeçalho Range e quebra a busca no <audio>; ver media_serve.py.
    urlpatterns += media_urlpatterns(settings.MEDIA_URL, settings.MEDIA_ROOT)

"""
URL configuration for sarau_project project.

The `urlpatterns` list routes URLs to views. For more information please see:
    https://docs.djangoproject.com/en/6.0/topics/http/urls/
Examples:
Function views
    1. Add an import:  from my_app import views
    2. Add a URL to urlpatterns:  path('', views.home, name='home')
Class-based views
    1. Add an import:  from other_app.views import Home
    2. Add a URL to urlpatterns:  path('', Home.as_view(), name='home')
Including another URLconf
    1. Import the include() function: from django.urls import include, path
    2. Add a URL to urlpatterns:  path('blog/', include('blog.urls'))
"""
from django.conf import settings
from django.contrib import admin
from django.contrib.auth import views as auth_views
from django.urls import include, path

from accounts.views import signup, update_profile
from sarau_project.media_serve import media_urlpatterns
from rooms.views import home, room_detail, room_qrcode

urlpatterns = [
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
    # `static()` usa o `django.views.static.serve`, que IGNORA o cabeçalho
    # Range: o <audio> não consegue buscar e a faixa reinicia toda vez que
    # se clica num ponto da waveform. Ver sarau_project/media_serve.py.
    urlpatterns += media_urlpatterns(settings.MEDIA_URL, settings.MEDIA_ROOT)

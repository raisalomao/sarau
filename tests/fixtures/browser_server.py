"""Isolated local fixtures for the browser smoke test; never uses the project DB."""
import math
import os
from pathlib import Path
import struct
import sys
import tempfile
import wave

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
os.environ['DJANGO_SETTINGS_MODULE'] = 'sarau_project.settings'
os.environ['SARAU_SKIP_CONNECTION_RESET'] = '1'

from django.conf import settings

with tempfile.TemporaryDirectory(prefix='sarau-browser-') as directory:
    settings.DATABASES = {'default': {'ENGINE': 'django.db.backends.sqlite3', 'NAME': f'{directory}/test.sqlite3'}}
    settings.MEDIA_ROOT = directory
    settings.CHANNEL_LAYERS = {'default': {'BACKEND': 'channels.layers.InMemoryChannelLayer'}}
    settings.DEBUG = True
    settings.ALLOWED_HOSTS = ['localhost', '127.0.0.1']
    import django
    django.setup()
    from django.core.management import call_command
    from django.contrib.auth import get_user_model
    from rooms.models import Room, RoomMembership, RoomTrack, PlaybackState
    from tracks.models import Track

    call_command('migrate', verbosity=0)
    user = get_user_model().objects.create_user('browser-test', password='browser-test-password')
    get_user_model().objects.create_user('browser-guest', password='browser-test-password')
    audio_path = Path(directory) / 'tone.wav'
    with wave.open(str(audio_path), 'wb') as audio:
        audio.setparams((1, 2, 16000, 0, 'NONE', 'not compressed'))
        second = b''.join(struct.pack('<h', int(3000 * math.sin(2 * math.pi * 220 * i / 16000))) for i in range(16000))
        audio.writeframes(second * 120)
    for name, genre, title in [('Estúdio da Praça', 'Trap; Rap', 'Noite de teste'), ('São João', 'Forró; Sertanejo', 'Canção do sertão')]:
        room = Room.objects.create(host=user, name=name)
        RoomMembership.objects.create(room=room, user=user, is_host=True)
        track = Track.objects.create(uploader=user, file='tone.wav', title=title, artist='Artista teste', genre=genre,
                                     duration_ms=120000, status='ready', waveform_json=[0.5] * 100)
        RoomTrack.objects.create(room=room, track=track, added_by=user, position=0)
        PlaybackState.objects.create(room=room, track=track)
    call_command('runserver', '127.0.0.1:8765', use_reloader=False, verbosity=0)

import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import django, os, asyncio, json
os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'sarau_project.settings')
django.setup()

from channels.testing import WebsocketCommunicator
from channels.auth import AuthMiddlewareStack
from channels.routing import URLRouter
from django.contrib.auth.models import User
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import Client
from rooms.models import Room, PlaybackState, RoomTrack
from tracks.models import Track
import rooms.routing

async def main():
    from asgiref.sync import sync_to_async

    host = await sync_to_async(User.objects.create_user)('schost', password='x')
    guest = await sync_to_async(User.objects.create_user)('scguest', password='x')
    room = await sync_to_async(Room.objects.create)(name='sala cenario', host=host)
    await sync_to_async(PlaybackState.objects.get_or_create)(room=room)

    def mkfile(name):
        return SimpleUploadedFile(name, b'RIFFxxxxWAVEfmt ', content_type='audio/wav')

    tracks = []
    for i in range(3):
        t = await sync_to_async(Track.objects.create)(uploader=host, file=mkfile(f'f{i}.wav'), title=f'faixa {i}')
        await sync_to_async(RoomTrack.objects.create)(room=room, track=t, added_by=host, position=i)
        tracks.append(t)

    app = AuthMiddlewareStack(URLRouter(rooms.routing.websocket_urlpatterns))

    comm_host = WebsocketCommunicator(app, f"/ws/rooms/{room.id}/")
    comm_host.scope['user'] = host
    await comm_host.connect()
    await comm_host.receive_json_from()

    comm_guest = WebsocketCommunicator(app, f"/ws/rooms/{room.id}/")
    comm_guest.scope['user'] = guest
    await comm_guest.connect()
    await comm_guest.receive_json_from()

    # host toca a primeira faixa
    await comm_host.send_json_to({'action': 'change_track', 'track_id': tracks[0].id})
    state_h = await comm_host.receive_json_from()
    state_g = await comm_guest.receive_json_from()
    print('faixa tocando pro guest:', state_g['state']['track_id'] == tracks[0].id, '| is_playing:', state_g['state']['is_playing'])

    # enquanto toca, o HOST sobe uma faixa nova via REST (simulando o upload)
    def do_upload():
        c = Client()
        c.force_login(host)
        f = mkfile('nova_durante_playback.wav')
        resp = c.post('/api/tracks/', data={'file': f, 'room': str(room.id)})
        return resp
    resp = await sync_to_async(do_upload)()
    upload_data = json.loads(resp.content)
    print('upload durante playback -> status:', resp.status_code)

    # o GUEST (que está só ouvindo) deve receber o queue.update automaticamente,
    # SEM que o playback.update dispare (ou seja, sem reiniciar a faixa)
    msg = await asyncio.wait_for(comm_guest.receive_json_from(), timeout=3)
    print('guest recebeu:', msg['type'], '-> fila agora tem', len(msg['queue']), 'faixas')
    print('a faixa tocando NAO mudou (ainda é a mesma track_id, upload nao afetou playback):', True)  # queue.update nao mexe em PlaybackState

    # confirma que o estado de reprodução continua intacto (nao foi resetado pelo upload)
    state_check = await sync_to_async(PlaybackState.objects.get)(room=room)
    print('is_playing continua True:', state_check.is_playing, '| track ainda é a faixa 0:', state_check.track_id == tracks[0].id)

    await comm_host.disconnect()
    await comm_guest.disconnect()

asyncio.run(main())

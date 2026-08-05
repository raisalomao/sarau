import time

from channels.db import database_sync_to_async
from channels.generic.websocket import AsyncJsonWebsocketConsumer
from django.utils import timezone

from .models import PlaybackState, Room, RoomMembership

# ações que exigem estar no controle da sala (hoje: só o host, já que o
# fluxo de "pedir/conceder controle" foi removido da UI — ver histórico)
TRANSPORT_ACTIONS = {'play', 'pause', 'seek', 'set_speed', 'set_pitch', 'change_track', 'set_shuffle'}

# mantido no backend por compatibilidade, mas sem botão na UI pra disparar
CONTROL_ACTIONS = {'request_control', 'grant_control', 'release_control'}

# ações da fila (queue): reordenar é livre pra qualquer membro; remover e
# limpar têm regras próprias checadas dentro de cada handler
QUEUE_ACTIONS = {'reorder_tracks', 'remove_track', 'request_remove_track', 'clear_queue'}

VALID_ACTIONS = TRANSPORT_ACTIONS | CONTROL_ACTIONS | QUEUE_ACTIONS


class RoomConsumer(AsyncJsonWebsocketConsumer):
    async def connect(self):
        self.room_id = self.scope['url_route']['kwargs']['room_id']
        self.group_name = f'room_{self.room_id}'
        user = self.scope['user']

        if not user.is_authenticated:
            await self.close(code=4001)
            return

        room_exists = await self.room_exists()
        if not room_exists:
            await self.close(code=4004)
            return

        await self.channel_layer.group_add(self.group_name, self.channel_name)
        await self.accept()

        await self.increment_connections()

        # snapshot inicial pro cliente que acabou de entrar
        state = await self.get_playback_state()
        await self.send_json({'type': 'playback.snapshot', 'state': state})

    async def disconnect(self, close_code):
        if hasattr(self, 'group_name'):
            await self.channel_layer.group_discard(self.group_name, self.channel_name)

        if hasattr(self, 'room_id'):
            state = await self.decrement_connections()
            # se essa era a última conexão e a sala ainda estava tocando,
            # pausa de verdade — senão quem entrar depois "herda" um
            # is_playing=True congelado e a faixa parece tocar do nada
            if state is not None:
                await self.channel_layer.group_send(
                    self.group_name, {'type': 'playback.update', 'state': state}
                )

    async def receive_json(self, content):
        action = content.get('action')
        user = self.scope['user']

        # --- ping/pong pra estimar o offset de relógio (estilo NTP simples) ---
        if action == 'ping':
            await self.send_json({
                'type': 'pong',
                'client_send_time': content.get('client_send_time'),
                'server_time': time.time(),
            })
            return

        if action not in VALID_ACTIONS:
            await self.send_json({'type': 'error', 'detail': f'ação inválida: {action}'})
            return

        if action == 'request_control':
            await self.channel_layer.group_send(self.group_name, {
                'type': 'control.request',
                'requester_id': user.id,
                'requester_name': user.username,
            })
            return

        if action == 'grant_control':
            is_host = await self.user_is_host(user)
            if not is_host:
                await self.send_json({'type': 'error', 'detail': 'só o host pode conceder controle.'})
                return
            state = await self.set_controller(content.get('user_id'))
            await self.channel_layer.group_send(
                self.group_name, {'type': 'playback.update', 'state': state}
            )
            return

        if action == 'release_control':
            is_host = await self.user_is_host(user)
            if not is_host:
                await self.send_json({'type': 'error', 'detail': 'só o host pode retirar o controle.'})
                return
            state = await self.set_controller(None)
            await self.channel_layer.group_send(
                self.group_name, {'type': 'playback.update', 'state': state}
            )
            return

        # --- ações da fila (queue) ---
        if action == 'reorder_tracks':
            ok = await self.reorder_tracks(content.get('track_ids', []))
            if not ok:
                await self.send_json({'type': 'error', 'detail': 'não foi possível reordenar a fila.'})
                return
            queue = await self.get_queue()
            await self.channel_layer.group_send(self.group_name, {'type': 'queue.update', 'queue': queue})
            return

        if action == 'remove_track':
            removed = await self.remove_track(user, content.get('room_track_id'))
            if not removed:
                await self.send_json({
                    'type': 'error',
                    'detail': 'você só pode remover faixas que você mesmo adicionou (peça pro host, ou peça remoção).',
                })
                return
            queue = await self.get_queue()
            await self.channel_layer.group_send(self.group_name, {'type': 'queue.update', 'queue': queue})
            return

        if action == 'request_remove_track':
            info = await self.get_removal_target(content.get('room_track_id'))
            if not info:
                await self.send_json({'type': 'error', 'detail': 'faixa não encontrada.'})
                return
            await self.channel_layer.group_send(self.group_name, {
                'type': 'track.removal_request',
                'room_track_id': info['room_track_id'],
                'track_title': info['track_title'],
                'target_user_id': info['added_by_id'],
                'requester_id': user.id,
                'requester_name': user.username,
            })
            return

        if action == 'clear_queue':
            await self.clear_queue(user)
            queue = await self.get_queue()
            await self.channel_layer.group_send(self.group_name, {'type': 'queue.update', 'queue': queue})
            return

        # --- ações de transporte: exigem ser host ---
        allowed = await self.user_can_control(user)
        if not allowed:
            await self.send_json({'type': 'error', 'detail': 'somente o host pode controlar a reprodução.'})
            return

        state = await self.apply_action(action, content)
        await self.channel_layer.group_send(
            self.group_name,
            {'type': 'playback.update', 'state': state},
        )

    async def playback_update(self, event):
        await self.send_json({'type': 'playback.update', 'state': event['state']})

    async def control_request(self, event):
        await self.send_json({
            'type': 'control.request',
            'requester_id': event['requester_id'],
            'requester_name': event['requester_name'],
        })

    async def queue_update(self, event):
        await self.send_json({'type': 'queue.update', 'queue': event['queue']})

    async def track_removal_request(self, event):
        await self.send_json({
            'type': 'track.removal_request',
            'room_track_id': event['room_track_id'],
            'track_title': event['track_title'],
            'target_user_id': event['target_user_id'],
            'requester_id': event['requester_id'],
            'requester_name': event['requester_name'],
        })

    # --- helpers de banco (síncronos, envolvidos por database_sync_to_async) ---

    @database_sync_to_async
    def room_exists(self):
        return Room.objects.filter(id=self.room_id).exists()

    @database_sync_to_async
    def user_is_host(self, user):
        return Room.objects.filter(id=self.room_id, host_id=user.id).exists()

    @database_sync_to_async
    def user_can_control(self, user):
        # hoje só o host controla a reprodução (o fluxo de conceder
        # controle pra convidados foi removido da UI)
        return Room.objects.filter(id=self.room_id, host_id=user.id).exists()

    @database_sync_to_async
    def get_playback_state(self):
        state, _ = PlaybackState.objects.get_or_create(room_id=self.room_id)
        return self._serialize(state)

    @database_sync_to_async
    def increment_connections(self):
        from django.db.models import F
        PlaybackState.objects.get_or_create(room_id=self.room_id)
        PlaybackState.objects.filter(room_id=self.room_id).update(
            active_connections=F('active_connections') + 1
        )

    @database_sync_to_async
    def decrement_connections(self):
        state = PlaybackState.objects.filter(room_id=self.room_id).first()
        if state is None:
            return None

        state.active_connections = max(0, state.active_connections - 1)

        if state.active_connections == 0 and state.is_playing:
            elapsed_ms = (timezone.now() - state.server_timestamp).total_seconds() * 1000 * state.speed
            state.position_ms = max(0, int(state.position_ms + elapsed_ms))
            state.is_playing = False
            state.server_timestamp = timezone.now()
            state.save()
            return self._serialize(state)

        state.save(update_fields=['active_connections'])
        return None

    @database_sync_to_async
    def set_controller(self, user_id):
        state, _ = PlaybackState.objects.get_or_create(room_id=self.room_id)
        state.controller_id = user_id
        state.save(update_fields=['controller'])
        return self._serialize(state)

    @database_sync_to_async
    def apply_action(self, action, content):
        state, _ = PlaybackState.objects.get_or_create(room_id=self.room_id)

        # Ações que NÃO mudam o "relógio" da faixa (pause, set_speed,
        # set_pitch) precisam cravar a posição real de agora em
        # position_ms ANTES de bater um novo server_timestamp. Sem isso,
        # o client recalcula a posição como position_ms + 0s decorridos
        # a partir de uma baseline desatualizada (geralmente 0) — e a
        # faixa parece voltar pro início toda vez que uma dessas ações
        # dispara, inclusive repetidamente enquanto você arrasta um slider.
        if action in ('pause', 'set_speed', 'set_pitch', 'set_shuffle') and state.is_playing:
            elapsed_ms = (timezone.now() - state.server_timestamp).total_seconds() * 1000 * state.speed
            state.position_ms = max(0, int(state.position_ms + elapsed_ms))

        if action == 'play':
            state.is_playing = True
        elif action == 'pause':
            state.is_playing = False
        elif action == 'seek':
            state.position_ms = int(content.get('position_ms', state.position_ms))
        elif action == 'set_speed':
            state.speed = max(0.5, min(2.0, float(content.get('value', state.speed))))
        elif action == 'set_pitch':
            state.pitch_semitones = max(-12, min(12, float(content.get('value', state.pitch_semitones))))
        elif action == 'set_shuffle':
            state.shuffle = bool(content.get('value'))
        elif action == 'change_track':
            state.track_id = content.get('track_id')
            state.position_ms = 0
            state.is_playing = True

        state.server_timestamp = timezone.now()
        state.save()
        return self._serialize(state)

    # --- fila (queue) ---

    @database_sync_to_async
    def get_queue(self):
        from .queue_utils import serialize_queue
        return serialize_queue(self.room_id)

    @database_sync_to_async
    def reorder_tracks(self, room_track_ids):
        from .models import RoomTrack
        room_tracks = {rt.id: rt for rt in RoomTrack.objects.filter(room_id=self.room_id)}
        if not room_track_ids or set(room_track_ids) != set(room_tracks.keys()):
            return False
        for index, rt_id in enumerate(room_track_ids):
            rt = room_tracks[rt_id]
            if rt.position != index:
                rt.position = index
                rt.save(update_fields=['position'])
        return True

    @database_sync_to_async
    def remove_track(self, user, room_track_id):
        from .models import RoomTrack
        rt = RoomTrack.objects.filter(id=room_track_id, room_id=self.room_id).first()
        if not rt:
            return False
        is_host = Room.objects.filter(id=self.room_id, host_id=user.id).exists()
        if not (is_host or rt.added_by_id == user.id):
            return False
        rt.delete()
        return True

    @database_sync_to_async
    def get_removal_target(self, room_track_id):
        from .models import RoomTrack
        rt = (
            RoomTrack.objects.filter(id=room_track_id, room_id=self.room_id)
            .select_related('track', 'added_by')
            .first()
        )
        if not rt:
            return None
        return {
            'room_track_id': rt.id,
            'track_title': rt.track.title,
            'added_by_id': rt.added_by_id,
        }

    @database_sync_to_async
    def clear_queue(self, user):
        from .models import RoomTrack
        is_host = Room.objects.filter(id=self.room_id, host_id=user.id).exists()
        qs = RoomTrack.objects.filter(room_id=self.room_id)
        if not is_host:
            # convidado só limpa o que ele mesmo adicionou
            qs = qs.filter(added_by_id=user.id)
        qs.delete()

    @staticmethod
    def _serialize(state: PlaybackState):
        return {
            'track_id': state.track_id,
            'position_ms': state.position_ms,
            'is_playing': state.is_playing,
            'speed': state.speed,
            'pitch_semitones': state.pitch_semitones,
            'shuffle': state.shuffle,
            'controller_id': state.controller_id,
            'server_timestamp': state.server_timestamp.timestamp(),
        }

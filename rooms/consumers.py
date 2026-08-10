"""
Canal WebSocket de uma sala.

Responsabilidades:
  * validar quem pode fazer o quê (host / controller / membro);
  * manter o PlaybackState (a fonte da verdade da reprodução);
  * mandar um snapshot completo (estado + fila + membros) pra quem acabou
    de conectar — é isso que faz um convidado cair direto na música que
    já está tocando;
  * contar conexões ativas pra pausar e limpar as configurações de som
    quando a sala esvazia.

Cada mensagem recebida faz no máximo UMA ida ao banco: as permissões que
não mudam durante a conexão (é host? é membro?) são resolvidas no connect
e ficam em memória, e a checagem de "controller" acontece dentro da mesma
transação que aplica a ação.
"""
import time
from collections import deque

from channels.db import database_sync_to_async
from channels.generic.websocket import AsyncJsonWebsocketConsumer
from django.db import transaction
from django.core import signing

from .models import PlaybackState, Room, RoomMembership, RoomTrack
from rooms.services.queue import (
    serialize_members,
    serialize_playback_state,
    serialize_queue,
    serialize_presence,
    serialize_up_next,
    serialize_room,
)

TRANSPORT_ACTIONS = {'play', 'pause', 'seek', 'set_speed', 'set_pitch', 'set_varispeed', 'change_track', 'set_shuffle'}
CONTROL_ACTIONS = {'request_control', 'grant_control', 'release_control'}
QUEUE_ACTIONS = {'reorder_tracks', 'remove_track', 'request_remove_track', 'respond_remove_track', 'clear_queue'}

# Fila "a seguir" — separada da biblioteca da sala. Ficam fora de
# QUEUE_ACTIONS porque não mexem em `RoomTrack`: a ordem da lista principal
# não pode mudar quando alguém escolhe a próxima música.
UP_NEXT_ACTIONS = {'up_next_add', 'up_next_remove', 'up_next_clear'}

# Efeitos sonoros. Só o host espalha pra sala; convidado ouve só no próprio
# navegador — e essa decisão é do SERVIDOR, não do botão: senão bastaria
# mandar a mensagem na mão pra tocar airhorn na sala dos outros.
FX_ACTIONS = {'play_effect'}

# ids válidos, espelhando static/js/audio/effects.js. É uma lista curta e
# fechada de propósito: o que chega pelo socket vira som na máquina de
# todo mundo, então não pode ser texto livre.
VALID_EFFECTS = frozenset({
    'airhorn', 'impacto', 'riser', 'scratch', 'palmas', 'laser', 'sino', 'rimshot',
})
VALID_ACTIONS = (TRANSPORT_ACTIONS | CONTROL_ACTIONS | QUEUE_ACTIONS
                 | UP_NEXT_ACTIONS | FX_ACTIONS)

# Proteção contra flood (slider de speed arrastado, script malicioso, bug
# de loop no client). Mensagens acima do limite são descartadas em silêncio
# — derrubar a conexão seria pior pra quem só arrastou rápido demais.
RATE_LIMIT_WINDOW_S = 1.0
RATE_LIMIT_MAX_MESSAGES = 45

MAX_QUEUE_REORDER = 500


class RoomConsumer(AsyncJsonWebsocketConsumer):
    # --- ciclo de vida -----------------------------------------------

    async def connect(self):
        self.room_id = self.scope['url_route']['kwargs']['room_id']
        self.group_name = f'room_{self.room_id}'
        self.is_host = False
        self._counted = False
        self._recent_messages = deque()

        user = self.scope['user']
        if not user.is_authenticated:
            await self.close(code=4001)
            return

        ctx = await self.load_context(user)
        if ctx is None:
            await self.close(code=4004)  # sala não existe
            return
        if not ctx['is_member']:
            # entrar pela página (/rooms/<id>/) cria o vínculo; sem vínculo,
            # ninguém escuta nem mexe no estado de uma sala alheia
            await self.close(code=4003)
            return

        self.is_host = ctx['is_host']
        self.user_id = user.id

        await self.channel_layer.group_add(self.group_name, self.channel_name)
        await self.accept()

        state = await self.register_connection()
        self._counted = True
        presenca = await self.register_presence()

        snapshot = await self.build_snapshot(state)
        await self.send_json(snapshot)

        # avisa a sala que a lista de membros pode ter mudado
        await self.channel_layer.group_send(
            self.group_name, {'type': 'members.update', 'members': snapshot['members']}
        )
        # ...e quem está com a sala aberta agora
        await self.channel_layer.group_send(
            self.group_name, {'type': 'presence.update', 'presence': presenca}
        )

    async def disconnect(self, close_code):
        if getattr(self, 'group_name', None):
            await self.channel_layer.group_discard(self.group_name, self.channel_name)

        if not getattr(self, '_counted', False):
            return

        presenca = await self.unregister_presence()
        await self.channel_layer.group_send(
            self.group_name, {'type': 'presence.update', 'presence': presenca}
        )

        # se essa era a última conexão: crava a posição, pausa e devolve as
        # configurações de som ao padrão (elas são de sessão, não da sala)
        state = await self.unregister_connection()
        if state is not None:
            await self.channel_layer.group_send(
                self.group_name, {'type': 'playback.update', 'state': state}
            )

    # --- recepção -----------------------------------------------------

    def _rate_limited(self):
        now = time.monotonic()
        window = self._recent_messages
        while window and now - window[0] > RATE_LIMIT_WINDOW_S:
            window.popleft()
        if len(window) >= RATE_LIMIT_MAX_MESSAGES:
            return True
        window.append(now)
        return False

    async def receive_json(self, content, **kwargs):
        if not isinstance(content, dict):
            return

        action = content.get('action')
        user = self.scope['user']

        # ping/pong: fora do rate limit e sem tocar no banco
        if action == 'ping':
            await self.send_json({
                'type': 'pong',
                'client_send_time': content.get('client_send_time'),
                'server_time': time.time(),
            })
            return

        if self._rate_limited():
            return

        if action not in VALID_ACTIONS:
            await self.send_json({'type': 'error', 'detail': f'ação inválida: {action}'})
            return

        if action in CONTROL_ACTIONS:
            await self._handle_control(action, content, user)
            return

        if action in QUEUE_ACTIONS:
            await self._handle_queue(action, content, user)
            return

        if action in UP_NEXT_ACTIONS:
            await self._handle_up_next(action, content, user)
            return

        if action in FX_ACTIONS:
            await self._handle_effect(content, user)
            return

        await self._handle_transport(action, content, user)

    # --- handlers -----------------------------------------------------

    async def _handle_control(self, action, content, user):
        if action == 'request_control':
            await self.channel_layer.group_send(self.group_name, {
                'type': 'control.request',
                'requester_id': user.id,
                'requester_name': user.username,
            })
            return

        if not self.is_host:
            await self.send_json({'type': 'error', 'detail': 'só o host pode conceder ou retirar o controle.'})
            return

        target_id = content.get('user_id') if action == 'grant_control' else None
        state = await self.set_controller(target_id)
        if state is None:
            await self.send_json({'type': 'error', 'detail': 'esse usuário não está na sala.'})
            return
        await self.channel_layer.group_send(
            self.group_name, {'type': 'playback.update', 'state': state}
        )

    async def _handle_queue(self, action, content, user):
        if action == 'request_remove_track':
            info = await self.get_removal_target(content.get('room_track_id'))
            if not info:
                await self.send_json({'type': 'error', 'detail': 'faixa não encontrada.'})
                return
            await self.channel_layer.group_send(self.group_name, {
                'type': 'track.removal_request',
                'request_token': signing.dumps({
                    'room_id': str(self.room_id),
                    'room_track_id': info['room_track_id'],
                    'requester_id': user.id,
                    'target_user_id': info['added_by_id'],
                    'track_title': info['track_title'],
                }, salt='track-removal'),
                'room_track_id': info['room_track_id'],
                'track_title': info['track_title'],
                'target_user_id': info['added_by_id'],
                'requester_id': user.id,
                'requester_name': user.username,
            })
            return

        if action == 'respond_remove_track':
            try:
                request = signing.loads(content.get('request_token', ''),
                                        salt='track-removal', max_age=60)
            except (signing.BadSignature, TypeError, ValueError):
                await self.send_json({'type': 'error', 'detail': 'pedido inválido ou expirado.'})
                return
            if (request['room_id'] != str(self.room_id)
                    or not (self.is_host or request['target_user_id'] == user.id)
                    or not isinstance(content.get('accepted'), bool)):
                await self.send_json({'type': 'error', 'detail': 'você não pode responder a esse pedido.'})
                return
            accepted = content['accepted']
            if accepted and not await self.remove_track(user, request['room_track_id']):
                await self.send_json({'type': 'error', 'detail': 'faixa indisponível para remoção.'})
                return
            await self.channel_layer.group_send(self.group_name, {
                'type': 'track.removal_result',
                'requester_id': request['requester_id'],
                'room_track_id': request['room_track_id'],
                'track_title': request['track_title'],
                'accepted': accepted,
            })
            if not accepted:
                return

        if action == 'reorder_tracks':
            ok = await self.reorder_tracks(content.get('track_ids', []))
            if not ok:
                await self.send_json({'type': 'error', 'detail': 'não foi possível reordenar a fila.'})
                return

        elif action == 'remove_track':
            removed = await self.remove_track(user, content.get('room_track_id'))
            if not removed:
                await self.send_json({
                    'type': 'error',
                    'detail': 'você só pode remover faixas que você mesmo adicionou — use "Pedir remoção".',
                })
                return

        elif action == 'clear_queue':
            await self.clear_queue(user)

        queue = await self.get_queue()
        await self.channel_layer.group_send(self.group_name, {'type': 'queue.update', 'queue': queue})

        # a faixa que estava tocando pode ter saído da fila: nesse caso o
        # estado precisa parar de apontar pra ela, senão todo mundo fica
        # ouvindo uma faixa que não existe mais na lista
        state = await self.drop_orphan_track()
        if state is not None:
            await self.channel_layer.group_send(
                self.group_name, {'type': 'playback.update', 'state': state}
            )

    async def _handle_up_next(self, action, content, user):
        """Fila "a seguir". Qualquer pessoa da sala pode enfileirar: é a
        forma menos invasiva de participar da seleção — não interrompe o
        que está tocando nem mexe na ordem da biblioteca."""
        if action == 'up_next_add':
            ok = await self.up_next_add(user, content.get('room_track_id'))
            if not ok:
                await self.send_json({'type': 'error', 'detail': 'faixa não encontrada nesta sala.'})
                return

        elif action == 'up_next_remove':
            await self.up_next_remove(content.get('entry_id'))

        elif action == 'up_next_clear':
            await self.up_next_clear()

        up_next = await self.get_up_next()
        await self.channel_layer.group_send(
            self.group_name, {'type': 'upnext.update', 'up_next': up_next}
        )

    async def _handle_effect(self, content, user):
        """Efeito sonoro tocado pra sala inteira.

        Só o host chega aqui: pra quem é convidado, o botão toca localmente
        e nem manda mensagem. A checagem é repetida aqui porque esconder o
        caminho na interface não é o mesmo que fechá-lo.
        """
        if not self.is_host:
            await self.send_json({
                'type': 'error',
                'detail': 'só o host pode tocar efeitos para a sala.',
            })
            return

        effect = content.get('effect')
        if effect not in VALID_EFFECTS:
            await self.send_json({'type': 'error', 'detail': 'efeito desconhecido.'})
            return

        await self.channel_layer.group_send(self.group_name, {
            'type': 'effect.play',
            'effect': effect,
            'by_id': user.id,
            'by_name': user.username,
        })

    async def _handle_transport(self, action, content, user):
        state, error = await self.apply_transport_action(user, action, content)
        if error:
            await self.send_json({'type': 'error', 'detail': error})
            return
        await self.channel_layer.group_send(
            self.group_name, {'type': 'playback.update', 'state': state, 'action': action}
        )

    # --- eventos vindos do grupo ---------------------------------------

    async def playback_update(self, event):
        await self.send_json({'type': 'playback.update', 'state': event['state'],
                              'action': event.get('action')})

    async def control_request(self, event):
        await self.send_json({
            'type': 'control.request',
            'requester_id': event['requester_id'],
            'requester_name': event['requester_name'],
        })

    async def effect_play(self, event):
        await self.send_json({
            'type': 'effect.play',
            'effect': event['effect'],
            'by_id': event['by_id'],
            'by_name': event['by_name'],
        })

    async def presence_update(self, event):
        await self.send_json({'type': 'presence.update', 'presence': event['presence']})

    async def upnext_update(self, event):
        await self.send_json({'type': 'upnext.update', 'up_next': event['up_next']})

    async def queue_update(self, event):
        await self.send_json({'type': 'queue.update', 'queue': event['queue']})

    async def members_update(self, event):
        await self.send_json({'type': 'members.update', 'members': event['members']})

    async def room_update(self, event):
        """Nome / capa / alfinete mudaram (quem mudou foi a API REST).

        A sala inteira repinta o que depende disso sem recarregar a página.
        """
        await self.send_json({'type': 'room.update', 'room': event['room']})

    async def studio_update(self, event):
        """Alguém salvou o Studio de uma faixa (ou gravou/apagou camada).

        Vai pra sala inteira porque com a colaboração ligada duas pessoas
        podem estar na mesma faixa: quem está com ela aberta recebe o
        estado novo em vez de continuar editando um que já não existe.
        """
        await self.send_json({
            'type': 'studio.update',
            'track_id': event['track_id'],
            'studio': event['studio'],
            # quem salvou: o autor também recebe a própria mensagem, e o
            # painel dele não pode ser avisado de que "alguém" salvou
            'by': event.get('by'),
        })

    async def track_replaced(self, event):
        """O arquivo de uma faixa foi trocado pela mistura do Studio.

        Quem está na sala precisa largar o arquivo antigo e carregar o
        novo: a URL mudou de nome justamente pra que o <audio> não continue
        tocando o que ficou em cache.
        """
        await self.send_json({
            'type': 'track.replaced',
            'track_id': event['track_id'],
            'file_url': event['file_url'],
            'duration_ms': event.get('duration_ms'),
            'by': event.get('by'),
        })

    async def track_removal_request(self, event):
        if not (self.is_host or event['target_user_id'] == self.user_id):
            return
        await self.send_json({
            'type': 'track.removal_request',
            'request_token': event['request_token'],
            'room_track_id': event['room_track_id'],
            'track_title': event['track_title'],
            'target_user_id': event['target_user_id'],
            'requester_id': event['requester_id'],
            'requester_name': event['requester_name'],
        })

    async def track_removal_result(self, event):
        if event['requester_id'] == self.user_id:
            await self.send_json({key: value for key, value in event.items()})

    # --- acesso ao banco (síncrono, via database_sync_to_async) ---------

    @database_sync_to_async
    def load_context(self, user):
        room = Room.objects.filter(id=self.room_id).values('host_id').first()
        if not room:
            return None
        is_host = room['host_id'] == user.id
        is_member = is_host or RoomMembership.objects.filter(
            room_id=self.room_id, user_id=user.id
        ).exists()
        return {'is_host': is_host, 'is_member': is_member}

    @database_sync_to_async
    def register_presence(self):
        """Marca esta conexão como presente. `update_or_create` pelo
        `channel_name` porque uma reconexão rápida pode chegar antes de a
        linha antiga ter sido apagada."""
        from rooms.models import RoomPresence

        RoomPresence.objects.update_or_create(
            channel_name=self.channel_name,
            defaults={'room_id': self.room_id, 'user_id': self.user_id},
        )
        return serialize_presence(self.room_id)

    @database_sync_to_async
    def unregister_presence(self):
        from rooms.models import RoomPresence

        RoomPresence.objects.filter(channel_name=self.channel_name).delete()
        return serialize_presence(self.room_id)

    @database_sync_to_async
    def register_connection(self):
        """Soma 1 na contagem de conexões. Se a sala estava vazia, começa
        limpa: sem reprodução herdada e com o som no padrão."""
        with transaction.atomic():
            state, _ = PlaybackState.objects.select_for_update().get_or_create(room_id=self.room_id)
            was_empty = state.active_connections <= 0
            state.active_connections = max(0, state.active_connections) + 1

            if was_empty:
                state.freeze_position()
                state.is_playing = False
                state.reset_sound_settings()
                state.save(update_fields=[
                    'active_connections', 'is_playing', 'position_ms',
                    'speed', 'pitch_semitones', 'varispeed', 'controller', 'server_timestamp',
                ])
            else:
                state.save(update_fields=['active_connections'])
            return serialize_playback_state(state)

    @database_sync_to_async
    def unregister_connection(self):
        with transaction.atomic():
            state = PlaybackState.objects.select_for_update().filter(room_id=self.room_id).first()
            if state is None:
                return None

            state.active_connections = max(0, state.active_connections - 1)
            if state.active_connections > 0:
                state.save(update_fields=['active_connections'])
                return None

            # último ouvinte saiu
            state.freeze_position()
            state.is_playing = False
            state.reset_sound_settings()
            state.save(update_fields=[
                'active_connections', 'is_playing', 'position_ms',
                'speed', 'pitch_semitones', 'varispeed', 'controller', 'server_timestamp',
            ])
            return serialize_playback_state(state)

    @database_sync_to_async
    def build_snapshot(self, state):
        return {
            'type': 'playback.snapshot',
            'state': state,
            'queue': serialize_queue(self.room_id),
            'up_next': serialize_up_next(self.room_id),
            'presence': serialize_presence(self.room_id),
            'members': serialize_members(self.room_id),
            'room': serialize_room(Room.objects.select_related('cover').get(pk=self.room_id)),
            'server_time': time.time(),
        }

    @database_sync_to_async
    def set_controller(self, user_id):
        with transaction.atomic():
            state, _ = PlaybackState.objects.select_for_update().get_or_create(room_id=self.room_id)
            if user_id is not None:
                is_member = RoomMembership.objects.filter(
                    room_id=self.room_id, user_id=user_id
                ).exists() or Room.objects.filter(id=self.room_id, host_id=user_id).exists()
                if not is_member:
                    return None
            state.freeze_position()
            state.controller_id = user_id
            state.save(update_fields=['controller', 'position_ms', 'server_timestamp'])
            return serialize_playback_state(state)

    @database_sync_to_async
    def apply_transport_action(self, user, action, content):
        """Aplica play/pause/seek/speed/pitch/shuffle/change_track.

        A permissão é checada aqui dentro (na mesma transação) porque
        depende do `controller`, que pode mudar a qualquer momento.
        Retorna (state, None) em caso de sucesso ou (None, mensagem).
        """
        with transaction.atomic():
            state, _ = PlaybackState.objects.select_for_update().get_or_create(room_id=self.room_id)

            # pular faixa é de qualquer membro enquanto "Deixar as pessoas
            # mudarem o som" estiver ligada; o resto do transporte é do host
            # ou de quem recebeu o controle
            if action == 'change_track':
                pode_trocar = self.is_host or state.controller_id == user.id or \
                    Room.objects.filter(id=self.room_id, guests_can_change_tracks=True).exists()
                if not pode_trocar:
                    return None, 'o host desta sala não deixa trocar a faixa que está tocando.'
                track_id = content.get('track_id')
                if not RoomTrack.objects.filter(room_id=self.room_id, track_id=track_id).exists():
                    return None, 'essa faixa não está na fila desta sala.'
                state.track_id = track_id
                state.position_ms = 0
                state.is_playing = True
                state.save(update_fields=['track', 'position_ms', 'is_playing', 'server_timestamp'])
                return serialize_playback_state(state), None

            if not (self.is_host or state.controller_id == user.id):
                return None, 'somente o host pode controlar a reprodução.'

            if action == 'set_shuffle' and not self.is_host:
                return None, 'somente o host pode ativar o modo aleatório.'

            # ações que não movem o "relógio" da faixa precisam cravar a
            # posição atual antes de bater um server_timestamp novo
            if action in ('play', 'pause', 'set_speed', 'set_pitch', 'set_varispeed', 'set_shuffle'):
                state.freeze_position()

            fields = ['server_timestamp']

            if action == 'play':
                state.is_playing = True
                fields += ['is_playing', 'position_ms']
            elif action == 'pause':
                state.is_playing = False
                fields += ['is_playing', 'position_ms']
            elif action == 'seek':
                try:
                    state.position_ms = max(0, int(content.get('position_ms', state.position_ms)))
                except (TypeError, ValueError):
                    return None, 'posição inválida.'
                fields.append('position_ms')
            elif action == 'set_speed':
                try:
                    state.speed = max(0.5, min(2.0, float(content.get('value', state.speed))))
                except (TypeError, ValueError):
                    return None, 'velocidade inválida.'
                fields += ['speed', 'position_ms']
            elif action == 'set_pitch':
                try:
                    state.pitch_semitones = max(-12.0, min(12.0, float(content.get('value', state.pitch_semitones))))
                except (TypeError, ValueError):
                    return None, 'tom inválido.'
                fields += ['pitch_semitones', 'position_ms']
            elif action == 'set_shuffle':
                state.shuffle = bool(content.get('value'))
                fields += ['shuffle', 'position_ms']
            elif action == 'set_varispeed':
                if not isinstance(content.get('value'), bool):
                    return None, 'varispeed inválido.'
                state.varispeed = content['value']
                fields += ['varispeed', 'position_ms']

            state.save(update_fields=fields)
            return serialize_playback_state(state), None

    @database_sync_to_async
    def drop_orphan_track(self):
        """Se a faixa apontada pelo estado não está mais na fila, limpa o
        estado. Retorna o novo estado só quando houve mudança."""
        with transaction.atomic():
            state = PlaybackState.objects.select_for_update().filter(room_id=self.room_id).first()
            if state is None or state.track_id is None:
                return None
            if RoomTrack.objects.filter(room_id=self.room_id, track_id=state.track_id).exists():
                return None
            state.track_id = None
            state.position_ms = 0
            state.is_playing = False
            state.save(update_fields=['track', 'position_ms', 'is_playing', 'server_timestamp'])
            return serialize_playback_state(state)

    # --- fila ----------------------------------------------------------

    @database_sync_to_async
    def get_queue(self):
        return serialize_queue(self.room_id)

    @database_sync_to_async
    def get_up_next(self):
        return serialize_up_next(self.room_id)

    @database_sync_to_async
    def up_next_add(self, user, room_track_id):
        """Põe a faixa no fim da fila "a seguir". A biblioteca não é tocada."""
        from rooms.models import QueuedTrack, RoomTrack

        rt = RoomTrack.objects.filter(id=room_track_id, room_id=self.room_id).first()
        if rt is None:
            return False

        ultima = (QueuedTrack.objects.filter(room_id=self.room_id)
                  .order_by('-position').values_list('position', flat=True).first())
        QueuedTrack.objects.create(
            room_id=self.room_id, room_track=rt, added_by=user,
            position=(ultima + 1) if ultima is not None else 0,
        )
        return True

    @database_sync_to_async
    def up_next_remove(self, entry_id):
        from rooms.models import QueuedTrack

        # a remoção é por ENTRADA, não por faixa: a mesma música pode estar
        # enfileirada duas vezes e tirar as duas seria surpresa
        QueuedTrack.objects.filter(id=entry_id, room_id=self.room_id).delete()
        return True

    @database_sync_to_async
    def up_next_clear(self):
        from rooms.models import QueuedTrack

        QueuedTrack.objects.filter(room_id=self.room_id).delete()
        return True

    @database_sync_to_async
    def reorder_tracks(self, room_track_ids):
        if not isinstance(room_track_ids, list) or not room_track_ids:
            return False
        if len(room_track_ids) > MAX_QUEUE_REORDER:
            return False
        try:
            room_track_ids = [int(i) for i in room_track_ids]
        except (TypeError, ValueError):
            return False

        with transaction.atomic():
            room_tracks = {rt.id: rt for rt in RoomTrack.objects.filter(room_id=self.room_id)}
            if set(room_track_ids) != set(room_tracks.keys()):
                return False

            changed = []
            for index, rt_id in enumerate(room_track_ids):
                rt = room_tracks[rt_id]
                if rt.position != index:
                    rt.position = index
                    changed.append(rt)
            if changed:
                # um UPDATE só, em vez de um por faixa
                RoomTrack.objects.bulk_update(changed, ['position'])
        return True

    @database_sync_to_async
    def remove_track(self, user, room_track_id):
        rt = RoomTrack.objects.filter(id=room_track_id, room_id=self.room_id).first()
        if not rt:
            return False
        # Regra padrão: host apaga qualquer uma, convidado só a que subiu.
        # A sala pode afrouxar isso em Configurações ("Permitir exclusão por
        # usuários convidados"), e aí qualquer membro apaga qualquer faixa.
        if not (self.is_host or rt.added_by_id == user.id):
            liberado = Room.objects.filter(
                id=self.room_id, guests_can_delete_tracks=True
            ).exists()
            if not liberado:
                return False
        track_id = rt.track_id
        rt.delete()
        # o Studio daquela faixa sai junto: a receita (e as gravações no
        # disco) não tem mais faixa pra se aplicar nesta sala
        from rooms.services.studio import discard_sessions
        discard_sessions(self.room_id, [track_id])
        return True

    @database_sync_to_async
    def get_removal_target(self, room_track_id):
        rt = (
            RoomTrack.objects.filter(id=room_track_id, room_id=self.room_id)
            .select_related('track')
            .first()
        )
        if not rt:
            return None
        return {
            'room_track_id': rt.id,
            'track_title': rt.track.title or 'Sem título',
            'added_by_id': rt.added_by_id,
        }

    @database_sync_to_async
    def clear_queue(self, user):
        qs = RoomTrack.objects.filter(room_id=self.room_id)
        if not self.is_host:
            liberado = Room.objects.filter(
                id=self.room_id, guests_can_delete_tracks=True
            ).exists()
            if not liberado:
                qs = qs.filter(added_by_id=user.id)  # convidado limpa só o que ele subiu
        track_ids = list(qs.values_list('track_id', flat=True))
        qs.delete()
        from rooms.services.studio import discard_sessions
        discard_sessions(self.room_id, track_ids)

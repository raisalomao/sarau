"""Publicação de atualizações no canal da sala."""
from .queue import serialize_room

def _broadcast(room_id, payload):
    """Manda um evento pro grupo da sala, sem derrubar a request se o
    channel layer não estiver disponível."""
    try:
        from asgiref.sync import async_to_sync
        from channels.layers import get_channel_layer

        channel_layer = get_channel_layer()
        if channel_layer is None:
            return
        async_to_sync(channel_layer.group_send)(f'room_{room_id}', payload)
    except Exception:
        pass


def broadcast_room_update(room):
    """Avisa a sala que nome, capa ou alfinete mudaram, para repintar sem F5."""
    _broadcast(room.id, {'type': 'room.update', 'room': serialize_room(room)})


def broadcast_studio_update(room, track_id, payload, by_user_id=None):
    """Avisa a sala que o Studio da faixa mudou; quem está olhando recarrega.
    `by_user_id` evita que o próprio autor seja avisado."""
    _broadcast(room.id, {
        'type': 'studio.update',
        'track_id': track_id,
        'studio': payload,
        'by': by_user_id,
    })


def broadcast_studio_annotations(room, track_id, by_user_id=None):
    """Avisa a sala que as anotações do Studio da faixa mudaram; quem está com ela aberta busca de novo."""
    _broadcast(room.id, {
        'type': 'studio.annotations',
        'track_id': track_id,
        'by': by_user_id,
    })

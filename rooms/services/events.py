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
    """Avisa quem está na sala que nome/capa/alfinete mudaram.

    É o que permite renomear ou trocar a capa sem ninguém dar F5: a página
    recebe o payload e repinta o que depende dele (título da aba inclusive).
    """
    _broadcast(room.id, {'type': 'room.update', 'room': serialize_room(room)})


def broadcast_studio_update(room, track_id, payload, by_user_id=None):
    """Avisa a sala que o Studio daquela faixa mudou.

    Com "Permitir colaboração de studio" ligado, duas pessoas podem estar
    com a mesma faixa aberta: quem salvou manda o estado novo, quem está
    olhando recarrega em vez de continuar editando uma versão que já não
    existe mais.

    `by_user_id` é quem fez a mudança, e vai no evento porque o autor
    também recebe a própria mensagem: sem isso, quem acabou de salvar era
    avisado de que "alguém salvou esta faixa".
    """
    _broadcast(room.id, {
        'type': 'studio.update',
        'track_id': track_id,
        'studio': payload,
        'by': by_user_id,
    })



"""Mover uma faixa de uma sala para outra do mesmo host.

A faixa (`tracks.Track`) é a mesma: só a linha da biblioteca (`RoomTrack`) troca de sala.
A edição do Studio e as anotações vão junto; a fila "a seguir" da origem perde a faixa.
"""
from django.db import transaction

from rooms.models import (PlaybackState, RoomTrack, StudioEditLock, StudioMessage,
                          StudioSession, StudioTask)
from rooms.services.queue import next_queue_position, serialize_playback_state


class FaixaNaoMovida(Exception):
    """A faixa não pode ir para a sala escolhida; a mensagem diz por quê."""


def mover_faixa(origem, destino, track):
    """Tira `track` de `origem` e põe no fim de `destino`.

    Devolve o novo estado de reprodução da origem quando a faixa que saiu era a atual
    (a origem fica sem faixa), ou None."""
    from rooms.services.studio import discard_sessions

    with transaction.atomic():
        linha = RoomTrack.objects.select_for_update().filter(room=origem, track=track).first()
        if linha is None:
            raise FaixaNaoMovida('Essa faixa não está mais nesta sala.')
        if RoomTrack.objects.filter(room=destino, track=track).exists():
            raise FaixaNaoMovida(f'Essa faixa já está em "{destino.name}".')
        if destino.track_limit and RoomTrack.objects.filter(room=destino).count() >= destino.track_limit:
            raise FaixaNaoMovida(f'"{destino.name}" está cheia ({destino.track_limit} faixas).')

        quem_adicionou = linha.added_by_id
        linha.delete()
        RoomTrack.objects.create(
            room=destino, track=track, added_by_id=quem_adicionou,
            position=next_queue_position(destino.id),
        )

        discard_sessions(destino.id, [track.id])
        StudioSession.objects.filter(room=origem, track=track).update(room=destino)
        StudioTask.objects.filter(room=origem, track=track).update(room=destino)
        StudioMessage.objects.filter(room=origem, track=track).update(room=destino)
        StudioEditLock.objects.filter(room=origem, track=track).delete()

        estado = PlaybackState.objects.select_for_update().filter(room=origem, track=track).first()
        if estado is None:
            return None
        estado.track = None
        estado.position_ms = 0
        estado.is_playing = False
        estado.save(update_fields=['track', 'position_ms', 'is_playing', 'server_timestamp'])
        return serialize_playback_state(estado)

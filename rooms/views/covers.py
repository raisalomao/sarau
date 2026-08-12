"""Histórico e troca de capas pela API de salas."""
import uuid

from django.utils import timezone
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response

from rooms.models import RoomCover
from rooms.services.queue import serialize_cover, serialize_covers, serialize_room
from rooms.services.events import broadcast_room_update


class RoomCoverActions:
    @action(detail=True, methods=['get'])
    def covers(self, request, pk=None):
        """Histórico de capas (o seletor mostra as mais recentes)."""
        room = self.get_object()
        self._require_membership(room)
        return Response({
            'current_id': room.cover_id,
            'covers': serialize_covers(room.id),
        })

    @action(detail=True, methods=['post', 'delete'])
    def cover(self, request, pk=None):
        """Troca a capa da sala. Só o host.

        POST aceita duas formas:
          * `image`  (multipart) — imagem nova, do dispositivo ou da câmera;
          * `cover_id` (JSON)    — reusa uma capa que já está no histórico.

        DELETE devolve a sala pro gradiente, mantendo o histórico.
        """
        room = self.get_object()
        self._require_host(room)

        if request.method == 'DELETE':
            room.cover = None
            room.save(update_fields=['cover'])
            broadcast_room_update(room)
            return Response({'room': serialize_room(room), 'covers': serialize_covers(room.id)})

        cover_id = request.data.get('cover_id')
        if cover_id not in (None, ''):
            cover = RoomCover.objects.filter(id=cover_id, room=room).first()
            if not cover:
                raise ValidationError({'cover_id': 'Essa capa não é desta sala.'})
            # reusar traz a capa pro topo dos recentes sem mexer na data de
            # adição — é ela que o modal mostra ("Adicionada em ...")
            cover.last_used_at = timezone.now()
            cover.save(update_fields=['last_used_at'])
        else:
            from rooms.services.covers import prepare_cover_image

            content, extension = prepare_cover_image(request.FILES.get('image'))
            cover = RoomCover(room=room, added_by=request.user)
            cover.image.save(f'{uuid.uuid4().hex}.{extension}', content, save=False)
            cover.save()

        room.cover = cover
        room.save(update_fields=['cover'])
        RoomCover.prune_history(room.id, keep_ids=[cover.id])

        broadcast_room_update(room)
        return Response({
            'room': serialize_room(room),
            'cover': serialize_cover(cover),
            'covers': serialize_covers(room.id),
        })


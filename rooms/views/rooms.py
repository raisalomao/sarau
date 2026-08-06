"""CRUD, entrada, saída e histórico de escuta da sala."""

from django.utils import timezone
from rest_framework import permissions, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.response import Response

from rooms.models import PlaybackState, Room, RoomCover, RoomMembership, StudioLayer
from rooms.services.queue import serialize_queue
from rooms.serializers import PlaybackStateSerializer, RoomSerializer
from rooms.services.events import _broadcast, broadcast_room_update
from rooms.services.membership import sala_esta_cheia
from .covers import RoomCoverActions
from .studio import RoomStudioActions
from .tracks import RoomTrackActions


class RoomViewSet(RoomCoverActions, RoomStudioActions, RoomTrackActions, viewsets.ModelViewSet):
    serializer_class = RoomSerializer
    permission_classes = [permissions.IsAuthenticated]
    # o upload de capa chega como multipart; o resto do viewset continua JSON
    parser_classes = [JSONParser, MultiPartParser, FormParser]

    def get_queryset(self):
        return Room.objects.select_related('host', 'cover').all()

    def _require_membership(self, room):
        if room.host_id == self.request.user.id:
            return
        if not RoomMembership.objects.filter(room=room, user=self.request.user).exists():
            raise PermissionDenied('você não é membro dessa sala.')

    def _require_host(self, room):
        if room.host_id != self.request.user.id:
            raise PermissionDenied('só quem criou a sala pode alterar a capa.')

    def perform_create(self, serializer):
        room = serializer.save(host=self.request.user)
        RoomMembership.objects.create(room=room, user=self.request.user, is_host=True)
        PlaybackState.objects.get_or_create(room=room)

    def perform_update(self, serializer):
        if serializer.instance.host_id != self.request.user.id:
            raise PermissionDenied('só o host pode editar a sala.')
        room = serializer.save()
        # renomear/fixar precisa chegar em quem já está com a sala aberta
        broadcast_room_update(room)

    def perform_destroy(self, instance):
        if instance.host_id != self.request.user.id:
            raise PermissionDenied('só o host pode deletar a sala.')

        from tracks.models import StemJob, Track

        # as capas somem junto com a sala (CASCADE), mas os arquivos no
        # disco ficariam órfãos pra sempre se não fossem apagados aqui
        for cover in RoomCover.objects.filter(room=instance):
            if cover.image:
                cover.image.delete(save=False)

        # as camadas do Studio também: a linha cai por CASCADE, o arquivo
        # gravado ficaria no disco pra sempre
        for camada in StudioLayer.objects.filter(session__room=instance):
            if camada.audio:
                camada.audio.delete(save=False)

        # apaga as faixas (e os arquivos no disco) que só existem NESSA sala
        track_ids = list(instance.room_tracks.values_list('track_id', flat=True))
        for track in Track.objects.filter(id__in=track_ids):
            if track.roomtrack_set.exclude(room=instance).exists():
                continue

            for stem_job in StemJob.objects.filter(track=track):
                if stem_job.zip_file:
                    stem_job.zip_file.delete(save=False)

            if track.file:
                track.file.delete(save=False)
            track.delete()

        instance.delete()

    @action(detail=True, methods=['post'])
    def join(self, request, pk=None):
        room = self.get_object()
        if sala_esta_cheia(room, request.user):
            return Response({'detail': 'Esta sala já atingiu o limite de convidados.'}, status=403)
        RoomMembership.objects.get_or_create(room=room, user=request.user)
        state, _ = PlaybackState.objects.get_or_create(room=room)
        return Response(PlaybackStateSerializer(state).data)

    @action(detail=True, methods=['get'])
    def queue(self, request, pk=None):
        room = self.get_object()
        self._require_membership(room)
        return Response(serialize_queue(room.id))

    @action(detail=True, methods=['post'])
    def listened(self, request, pk=None):
        """Registra a escuta deste usuário, sem alterar o estado da sala."""
        room = self.get_object()
        self._require_membership(room)
        membership, _ = RoomMembership.objects.get_or_create(
            room=room, user=request.user, defaults={'is_host': room.host_id == request.user.id},
        )
        membership.last_listened_at = timezone.now()
        membership.save(update_fields=['last_listened_at'])
        return Response({'last_listened_at': membership.last_listened_at.isoformat()})

    @action(detail=True, methods=['post'])
    def leave(self, request, pk=None):
        """Sai da sala de vez (some da lista de salas do usuário)."""
        room = self.get_object()
        if room.host_id == request.user.id:
            return Response(
                {'detail': 'o host não pode sair da própria sala — delete-a se quiser encerrar.'},
                status=400,
            )
        RoomMembership.objects.filter(room=room, user=request.user).delete()

        from rooms.services.queue import serialize_members
        _broadcast(room.id, {'type': 'members.update', 'members': serialize_members(room.id)})
        return Response(status=204)

    @action(detail=False, methods=['post'], url_path='join-by-code')
    def join_by_code(self, request):
        code = str(request.data.get('code', '')).strip().upper()
        if not code:
            return Response({'detail': 'Informe um código.'}, status=400)

        room = Room.objects.filter(code=code).first()
        if not room:
            return Response({'detail': 'Código inválido.'}, status=404)

        if sala_esta_cheia(room, request.user):
            return Response({'detail': 'Esta sala já atingiu o limite de convidados.'}, status=403)

        RoomMembership.objects.get_or_create(room=room, user=request.user)
        return Response({'id': str(room.id), 'name': room.name})



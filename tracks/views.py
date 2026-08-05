from rest_framework import permissions, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from .models import StemJob, Track
from .serializers import StemJobSerializer, TrackSerializer
from .tasks import extract_basic_metadata, process_track, separate_stems


class TrackViewSet(viewsets.ModelViewSet):
    queryset = Track.objects.all()
    serializer_class = TrackSerializer
    permission_classes = [permissions.IsAuthenticated]

    def create(self, request, *args, **kwargs):
        self._room_track = None
        response = super().create(request, *args, **kwargs)
        if self._room_track is not None:
            response.data['room_track_id'] = self._room_track.id
            response.data['added_by_id'] = self._room_track.added_by_id
        return response

    def perform_create(self, serializer):
        original_filename = None
        uploaded_file = self.request.FILES.get('file')
        if uploaded_file is not None:
            original_filename = uploaded_file.name

        track = serializer.save(uploader=self.request.user)

        # duração/título saem na hora, sem depender de worker Celery rodando
        extract_basic_metadata(track, original_filename=original_filename)
        track.save()

        try:
            process_track.delay(track.id)  # waveform (pesado) fica async
        except Exception:
            # broker (Redis) indisponível: não derruba o upload, só deixa
            # a waveform pendente até o worker conseguir pegar o job.
            pass

        room_id = self.request.data.get('room')
        if room_id:
            from rooms.models import Room, RoomTrack

            room = Room.objects.filter(id=room_id).first()
            if room:
                position = RoomTrack.objects.filter(room=room).count()
                self._room_track = RoomTrack.objects.create(
                    room=room, track=track, added_by=self.request.user, position=position
                )

                # avisa quem já está conectado na sala (via WS) que a fila
                # mudou — sem isso, só quem recarregar a página vê a faixa
                # nova, e quem estiver ouvindo teria que dar reload (o que
                # reinicia a reprodução de todo mundo).
                try:
                    from asgiref.sync import async_to_sync
                    from channels.layers import get_channel_layer

                    from rooms.queue_utils import serialize_queue

                    channel_layer = get_channel_layer()
                    async_to_sync(channel_layer.group_send)(
                        f'room_{room.id}',
                        {'type': 'queue.update', 'queue': serialize_queue(room.id)},
                    )
                except Exception:
                    # sem channel layer disponível: a faixa continua salva
                    # normalmente, só não propaga em tempo real
                    pass

    @action(detail=True, methods=['post'])
    def stems(self, request, pk=None):
        """Dispara a separação de stems (vocals/drums/bass/other) da faixa."""
        track = self.get_object()
        job = StemJob.objects.create(track=track, requested_by=request.user)

        try:
            separate_stems.delay(job.id)
        except Exception as e:
            job.status = StemJob.Status.FAILED
            job.error_message = f'Não foi possível enfileirar o job (broker indisponível): {e}'
            job.save()

        return Response(StemJobSerializer(job, context={'request': request}).data, status=201)


class StemJobViewSet(viewsets.ReadOnlyModelViewSet):
    """Só pra consultar o status de um job de stems (usado no polling do front-end)."""
    queryset = StemJob.objects.all()
    serializer_class = StemJobSerializer
    permission_classes = [permissions.IsAuthenticated]

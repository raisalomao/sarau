from rest_framework import permissions, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response

from django.contrib.auth.decorators import login_required
from django.db.models import Count, Q
from django.shortcuts import get_object_or_404, render

from .models import PlaybackState, Room, RoomMembership, RoomTrack
from .serializers import PlaybackStateSerializer, RoomSerializer


def _cover_hues(room_id, n):
    """Gera N tons de matiz determinísticos a partir do id da sala,
    só pra dar variedade visual às capas sem precisar de imagens reais."""
    seed = int(hash(str(room_id)))
    return [(seed + i * 67) % 360 for i in range(n)]


def _format_duration(total_ms):
    total_seconds = (total_ms or 0) // 1000
    hours, remainder = divmod(total_seconds, 3600)
    minutes, seconds = divmod(remainder, 60)
    if hours:
        return f'{hours}h {minutes}m'
    return f'{minutes}m {seconds}s'


@login_required
def home(request):
    rooms = (
        Room.objects.filter(Q(host=request.user) | Q(memberships__user=request.user))
        .distinct()
        .annotate(member_count=Count('memberships'))
        .order_by('-is_pinned', '-created_at')
    )
    for room in rooms:
        tile_count = 4 if room.member_count > 1 else 1
        room.cover_tiles = _cover_hues(room.id, tile_count)

    # se alguma sala do usuário estiver tocando agora, mostra o tocador
    # flutuante aqui também — assim sair da sala não "some" com o player
    now_playing_room = None
    playing_state = (
        PlaybackState.objects
        .filter(Q(room__host=request.user) | Q(room__memberships__user=request.user), is_playing=True)
        .select_related('room')
        .order_by('-server_timestamp')
        .first()
    )
    if playing_state:
        now_playing_room = playing_state.room
        now_playing_room.cover_hue = _cover_hues(now_playing_room.id, 1)[0]

    return render(request, 'rooms/home.html', {'rooms': rooms, 'now_playing_room': now_playing_room})


@login_required
def room_detail(request, room_id):
    room = get_object_or_404(Room, id=room_id)
    state, _ = PlaybackState.objects.get_or_create(room=room)

    # quem abre a sala (mesmo por link direto, sem passar pelo "Entrar com
    # código") precisa virar membro — senão nunca aparece na lista de
    # avatares pra quem já estava lá
    RoomMembership.objects.get_or_create(room=room, user=request.user)

    member_count = room.memberships.count()
    room.cover_tiles = _cover_hues(room.id, 1)
    members = list(
        room.memberships.exclude(user_id=request.user.id).select_related('user').order_by('joined_at')[:5]
    )
    other_member_count = member_count - 1 if room.memberships.filter(user_id=request.user.id).exists() else member_count
    extra_members = max(0, other_member_count - len(members))

    room_tracks = list(
        RoomTrack.objects.filter(room=room).select_related('track').order_by('position', 'added_at')
    )

    # conserta retroativamente faixas que subiram sem o worker Celery rodando
    # (duração zerada), sem título (mostrando o caminho cru do arquivo), ou
    # com um código/hash sobrando no final do nome (comum em download do YouTube)
    import re

    from tracks.tasks import extract_basic_metadata

    code_suffix_re = re.compile(r'\s*[\[\(][A-Za-z0-9_-]{6,}[\]\)]\s*$')

    def _has_django_random_suffix(title):
        """Detecta o sufixo de 7 caracteres que o Django cola no nome do
        arquivo quando já existe outro com o mesmo nome (ex: "musica
        XFkHCih" -> o "XFkHCih" é gerado por get_random_string(7), letras
        maiúsculas/minúsculas misturadas com dígitos — bem diferente de
        uma palavra normal)."""
        last_word = title.rsplit(' ', 1)[-1]
        return (
            len(last_word) == 7
            and last_word.isalnum()
            and not last_word.isdigit()
            and not last_word.islower()
            and not last_word.isupper()
        )

    for rt in room_tracks:
        if rt.track.duration_ms is None or not rt.track.title:
            extract_basic_metadata(rt.track)
            rt.track.save()
        elif code_suffix_re.search(rt.track.title):
            rt.track.title = code_suffix_re.sub('', rt.track.title).strip()
            rt.track.save(update_fields=['title'])
        elif _has_django_random_suffix(rt.track.title):
            rt.track.title = rt.track.title.rsplit(' ', 1)[0].strip()
            rt.track.save(update_fields=['title'])

    total_ms = sum((rt.track.duration_ms or 0) for rt in room_tracks)

    return render(request, 'rooms/room_detail.html', {
        'room': room,
        'state': state,
        'room_tracks': room_tracks,
        'track_count': len(room_tracks),
        'total_duration': _format_duration(total_ms),
        'total_duration_ms': total_ms,
        'is_host': room.host_id == request.user.id,
        'members': members,
        'extra_members': extra_members,
    })


@login_required
def room_qrcode(request, room_id):
    """PNG com QR code que leva direto pra sala (usado no modal de compartilhar)."""
    import io

    import qrcode
    from django.http import HttpResponse

    room = get_object_or_404(Room, id=room_id)
    url = request.build_absolute_uri(f'/rooms/{room.id}/')

    img = qrcode.make(url, box_size=8, border=2)
    buf = io.BytesIO()
    img.save(buf, format='PNG')
    return HttpResponse(buf.getvalue(), content_type='image/png')


class RoomViewSet(viewsets.ModelViewSet):
    queryset = Room.objects.all()
    serializer_class = RoomSerializer
    permission_classes = [permissions.IsAuthenticated]

    def perform_create(self, serializer):
        room = serializer.save(host=self.request.user)
        RoomMembership.objects.create(room=room, user=self.request.user, is_host=True)
        PlaybackState.objects.create(room=room)

    def perform_update(self, serializer):
        if serializer.instance.host_id != self.request.user.id:
            raise PermissionDenied('só o host pode editar a sala.')
        serializer.save()

    def perform_destroy(self, instance):
        if instance.host_id != self.request.user.id:
            raise PermissionDenied('só o host pode deletar a sala.')
        instance.delete()

    @action(detail=True, methods=['post'])
    def join(self, request, pk=None):
        room = self.get_object()
        RoomMembership.objects.get_or_create(room=room, user=request.user)
        state = PlaybackState.objects.get(room=room)
        return Response(PlaybackStateSerializer(state).data)

    @action(detail=True, methods=['get'])
    def queue(self, request, pk=None):
        from .queue_utils import serialize_queue
        room = self.get_object()
        return Response(serialize_queue(room.id))

    @action(detail=True, methods=['post'])
    def leave(self, request, pk=None):
        """Sai da sala definitivamente — some da lista de salas do usuário
        (diferente de só navegar pra home, que mantém o vínculo)."""
        room = self.get_object()
        if room.host_id == request.user.id:
            return Response({'detail': 'o host não pode sair da própria sala — delete-a se quiser encerrar.'}, status=400)
        RoomMembership.objects.filter(room=room, user=request.user).delete()
        return Response(status=204)

    @action(detail=False, methods=['post'], url_path='join-by-code')
    def join_by_code(self, request):
        code = str(request.data.get('code', '')).strip().upper()
        if not code:
            return Response({'detail': 'Informe um código.'}, status=400)

        room = Room.objects.filter(code=code).first()
        if not room:
            return Response({'detail': 'Código inválido.'}, status=404)

        RoomMembership.objects.get_or_create(room=room, user=request.user)
        return Response({'id': str(room.id), 'name': room.name})

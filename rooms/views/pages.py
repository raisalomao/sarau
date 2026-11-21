"""Páginas da lista de salas, sala aberta e QR code."""
import hashlib

from django.contrib.auth.decorators import login_required
from django.db.models import Count, F, OuterRef, Prefetch, Q, Subquery
from django.shortcuts import get_object_or_404, render

from accounts.photos import photo_url

from rooms.models import PlaybackState, Room, RoomMembership, RoomTrack
from rooms.services.queue import _avatar_hue, _initials, serialize_covers, serialize_queue, serialize_room
from rooms.services.events import _broadcast
from rooms.services.membership import sala_esta_cheia


def _cover_hues(room_id, n):
    """N matizes determinísticos a partir do id da sala (md5, estável entre restarts)."""
    seed = int(hashlib.md5(str(room_id).encode()).hexdigest()[:8], 16)
    return [(seed + i * 67) % 360 for i in range(n)]


def _format_duration(total_ms):
    total_seconds = (total_ms or 0) // 1000
    hours, remainder = divmod(total_seconds, 3600)
    minutes, seconds = divmod(remainder, 60)
    if hours:
        return f'{hours}h {minutes}m'
    return f'{minutes}m {seconds}s'


# Modo de exibição do home (lista ou coletânea), guardado em cookie para o servidor já renderizar certo.
ROOMS_VIEW_COOKIE = 'sarau_rooms_view'
ROOMS_VIEW_MODES = ('grid', 'list')
ROOMS_VIEW_DEFAULT = 'list'

# quantas faixas o modo lista mostra embaixo do título
ROOM_PREVIEW_TRACKS = 5


@login_required
def home(request):
    from tracks.genres import normalize_search, track_genres

    rooms = (
        Room.objects.filter(Q(host=request.user) | Q(memberships__user=request.user))
        .select_related('host', 'cover')
        .distinct()
        .annotate(
            member_count=Count('memberships', distinct=True),
            last_listened_at=Subquery(RoomMembership.objects.filter(
                room=OuterRef('pk'), user=request.user,
            ).values('last_listened_at')[:1]),
        )
        # na ordem da sala: o modo lista mostra as primeiras faixas dela
        .prefetch_related(Prefetch('room_tracks', queryset=RoomTrack.objects.select_related('track')
                                   .order_by('position', 'added_at')))
        .order_by('-is_pinned', F('last_listened_at').desc(nulls_last=True), '-created_at', 'id')
    )
    genres = {}
    query = request.GET.get('q', '').strip()
    selected_genre = request.GET.get('genre', '')
    matches = 0
    for room in rooms:
        room.cover_tiles = _cover_hues(room.id, 1)
        tracks = [item.track for item in room.room_tracks.all()]
        room.track_count = len(tracks)
        room.total_duration = _format_duration(sum(track.duration_ms or 0 for track in tracks))
        room.preview_titles = [track.title or 'Sem título' for track in tracks[:ROOM_PREVIEW_TRACKS]]
        room_genres = {}
        for track in tracks:
            room_genres.update(track_genres(track))
        genres.update(room_genres)
        room.genre_slugs = list(room_genres)
        room.search_details = normalize_search(' '.join([
            room.host.username, room.code,
            *[f'{track.title} {track.artist} {track.genre} {track.file.name.rsplit("/", 1)[-1]}' for track in tracks],
            *room_genres.values(),
        ]))
        room.search_text = normalize_search(f'{room.name} {room.search_details}')
        room.matches_search = (all(word in room.search_text for word in normalize_search(query).split())
                               and (not selected_genre or selected_genre in room_genres))
        matches += int(room.matches_search)

    rooms_view = request.COOKIES.get(ROOMS_VIEW_COOKIE)
    if rooms_view not in ROOMS_VIEW_MODES:
        rooms_view = ROOMS_VIEW_DEFAULT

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

    return render(request, 'rooms/home.html', {
        # avatar do modal de perfil (a cor vem do id, não do nome)
        'current_user_hue': _avatar_hue(request.user.id),
        'current_user_initials': _initials(request.user.username),
        'current_user_photo_url': photo_url(request.user),
        'rooms': rooms, 'now_playing_room': now_playing_room,
        'genres': sorted(genres.items(), key=lambda item: normalize_search(item[1])),
        'search_query': query, 'selected_genre': selected_genre, 'search_matches': matches,
        'rooms_view': rooms_view,
    })


@login_required
def room_detail(request, room_id):
    room = get_object_or_404(Room.objects.select_related('host', 'cover'), id=room_id)
    state, _ = PlaybackState.objects.get_or_create(room=room)

    # quem abre a sala (inclusive por link direto) vira membro — é isso que
    # libera a conexão WebSocket e faz o avatar aparecer pra quem já estava lá
    if sala_esta_cheia(room, request.user):
        return render(request, 'rooms/room_full.html', {'room': room}, status=403)

    _membership, is_new_member = RoomMembership.objects.get_or_create(room=room, user=request.user)
    if is_new_member:
        from rooms.services.queue import serialize_members
        _broadcast(room.id, {'type': 'members.update', 'members': serialize_members(room.id)})

    room.cover_tiles = _cover_hues(room.id, 1)

    room_tracks = list(
        RoomTrack.objects.filter(room=room)
        .select_related('track', 'added_by__profile')
        .order_by('position', 'added_at')
    )

    # Corrige só faixas sem duração ou título (subiram sem worker Celery).
    broken = [rt.track for rt in room_tracks if rt.track.duration_ms is None or not rt.track.title]
    if broken:
        from tracks.tasks import extract_basic_metadata

        for track in broken:
            extract_basic_metadata(track)
            track.save(update_fields=['title', 'artist', 'genre', 'duration_ms', 'status'])

    # dados do avatar de quem subiu cada faixa (aparece na própria linha)
    for rt in room_tracks:
        username = rt.added_by.username if rt.added_by else None
        rt.uploader_name = username or 'desconhecido'
        rt.uploader_initials = _initials(username)
        rt.uploader_hue = _avatar_hue(rt.added_by_id)
        rt.uploader_photo_url = photo_url(rt.added_by)
        rt.is_mine = rt.added_by_id == request.user.id

    total_ms = sum((rt.track.duration_ms or 0) for rt in room_tracks)
    all_member_ids = list(room.memberships.values_list('user_id', flat=True))

    return render(request, 'rooms/room_detail.html', {
        'room': room,
        # mesmas funções que a fila usa: o avatar de quem sobe uma faixa
        # não pode mudar de cor entre o upload e o recarregar da página
        'current_user_hue': _avatar_hue(request.user.id),
        'current_user_initials': _initials(request.user.username),
        'current_user_photo_url': photo_url(request.user),
        'state': state,
        # Fila inicial gerada pela mesma função do WebSocket para não divergir campos.
        'initial_queue': serialize_queue(room.id),
        'room_tracks': room_tracks,
        'track_count': len(room_tracks),
        'total_duration': _format_duration(total_ms),
        'total_duration_ms': total_ms,
        'is_host': room.host_id == request.user.id,
        'all_member_ids': all_member_ids,
        'member_count': len(all_member_ids),
        'room_cover_url': room.cover_url,
        'room_json': serialize_room(room),
        'covers_json': serialize_covers(room.id),
    })


@login_required
def room_qrcode(request, room_id):
    """PNG com QR code que leva direto pra sala (modal de compartilhar)."""
    import io

    import qrcode
    from django.http import HttpResponse

    room = get_object_or_404(Room, id=room_id)
    url = request.build_absolute_uri(f'/rooms/{room.id}/')

    img = qrcode.make(url, box_size=8, border=2)
    buf = io.BytesIO()
    img.save(buf, format='PNG')
    response = HttpResponse(buf.getvalue(), content_type='image/png')
    response['Cache-Control'] = 'public, max-age=86400'
    return response



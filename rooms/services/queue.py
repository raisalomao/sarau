"""
Serializadores "crus" (sem DRF) usados tanto pelo consumer (WebSocket)
quanto pelas views REST — assim os dois lados emitem exatamente o mesmo
formato de payload e o front-end tem um contrato só.
"""
from django.db.models import Max

from accounts.photos import photo_url
from rooms.models import RoomTrack


def _initials(username):
    """'anderson' -> 'AN'. Usado no avatar redondo de quem subiu a faixa."""
    if not username:
        return '??'
    parts = [p for p in username.replace('.', ' ').replace('_', ' ').split() if p]
    if len(parts) >= 2:
        return (parts[0][0] + parts[1][0]).upper()
    return username[:2].upper()


MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho',
         'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']


def data_curta(quando):
    """Data como uma pessoa diria: "Hoje", "Ontem", "14 de agosto".

    O ano só aparece quando NÃO é o atual. O `naturalday` do Django
    devolvia "14 De Agosto De 2026" pra qualquer data passada — o ano é
    ruído quando é o ano corrente, e ocupa espaço numa linha estreita.
    """
    if quando is None:
        return ''

    from django.utils import timezone

    local = timezone.localtime(quando) if timezone.is_aware(quando) else quando
    hoje = timezone.localtime(timezone.now()).date()
    dia = local.date()

    if dia == hoje:
        return 'Hoje'
    if (hoje - dia).days == 1:
        return 'Ontem'

    texto = f'{local.day} de {MESES[local.month - 1]}'
    return texto if dia.year == hoje.year else f'{texto} de {dia.year}'


def _avatar_hue(user_id):
    """Cor determinística por usuário — mesmo usuário, mesma cor em qualquer
    sala e em qualquer processo (nada de hash() do Python, que é aleatório
    por processo)."""
    if user_id is None:
        return 220
    return (int(user_id) * 137) % 360


def serialize_playback_state(state):
    return {
        'track_id': state.track_id,
        'position_ms': state.position_ms,
        'is_playing': state.is_playing,
        'speed': state.speed,
        'pitch_semitones': state.pitch_semitones,
        'varispeed': state.varispeed,
        'shuffle': state.shuffle,
        'controller_id': state.controller_id,
        'server_timestamp': state.server_timestamp.timestamp(),
    }


def serialize_queue(room_id):
    """Serializa a fila de uma sala (uma query só, com select_related)."""
    from rooms.models import RoomTrack

    room_tracks = (
        RoomTrack.objects.filter(room_id=room_id)
        .select_related('track', 'added_by__profile')
        .order_by('position', 'added_at')
    )

    items = []
    for rt in room_tracks:
        try:
            file_url = rt.track.file.url if rt.track.file else None
        except ValueError:
            # arquivo sumiu do storage: a faixa continua listada, mas sem URL
            file_url = None

        username = rt.added_by.username if rt.added_by else None
        items.append({
            'room_track_id': rt.id,
            'track_id': rt.track_id,
            'title': rt.track.title or 'Sem título',
            'file_url': file_url,
            'duration_ms': rt.track.duration_ms or 0,
            'status': rt.track.status,
            'added_by_id': rt.added_by_id,
            'added_by_username': username,
            'added_by_initials': _initials(username),
            'added_by_photo_url': photo_url(rt.added_by),
            'added_by_hue': _avatar_hue(rt.added_by_id),
            'position': rt.position,
            # quando a faixa entrou na sala — é por aqui que "Ordenar por
            # data de upload" desempata, já que `position` é a ordem manual
            'added_at': rt.added_at.isoformat() if rt.added_at else None,
            # o mesmo texto que o template mostra, pra linha criada pelo
            # JavaScript não escrever a data de um jeito diferente
            'subtitle': data_curta(rt.added_at),
        })
    return items


def serialize_cover(cover):
    """Uma capa do histórico, no formato que o seletor de capa espera."""
    if cover is None:
        return None
    try:
        url = cover.image.url if cover.image else None
    except ValueError:
        url = None
    return {
        'id': cover.id,
        'url': url,
        'added_at': cover.added_at.isoformat() if cover.added_at else None,
        'added_by_id': cover.added_by_id,
    }


def serialize_room(room):
    """Os dados da sala que a página mantém em dia sem recarregar: nome,
    capa, o estado do alfinete e as duas regras que mudam a interface na
    hora. É o payload do evento `room.update`.

    As permissões entram aqui pelo mesmo motivo da capa: ligá-las ou
    desligá-las precisa chegar em QUEM JÁ ESTÁ na sala — é o que faz um
    item aparecer ou sumir do menu da faixa na hora, em vez de só no
    próximo F5 de cada pessoa.
    """
    return {
        'id': str(room.id),
        'name': room.name,
        'is_pinned': room.is_pinned,
        'cover_id': room.cover_id,
        'cover_url': room.cover_url,
        'cover': serialize_cover(room.cover if room.cover_id else None),
        'show_cover': room.show_cover,
        'aura_music_sync': room.aura_music_sync,
        'studio_collab_enabled': room.studio_collab_enabled,
        'guests_can_export_tracks': room.guests_can_export_tracks,
        'guests_can_delete_tracks': room.guests_can_delete_tracks,
        'guests_can_adjust_sync': room.guests_can_adjust_sync,
        'guests_can_rename_tracks': room.guests_can_rename_tracks,
        'guests_can_replace_tracks': room.guests_can_replace_tracks,
        'guests_can_change_tracks': room.guests_can_change_tracks,
        'show_uploader_avatars': room.show_uploader_avatars,
    }


def serialize_covers(room_id):
    """Histórico de capas da sala, da mais recente pra mais antiga."""
    from rooms.models import RoomCover

    covers = RoomCover.objects.filter(room_id=room_id)[:RoomCover.HISTORY_LIMIT]
    return [serialize_cover(c) for c in covers]


def serialize_members(room_id):
    """Quem já entrou na sala (membros persistidos, não conexões ativas)."""
    from rooms.models import Room, RoomMembership

    room = Room.objects.filter(id=room_id).values('host_id').first()
    if not room:
        return []

    memberships = (
        RoomMembership.objects.filter(room_id=room_id)
        .select_related('user__profile')
        .order_by('joined_at')
    )
    return [
        {
            'user_id': m.user_id,
            'username': m.user.username,
            'initials': _initials(m.user.username),
            'photo_url': photo_url(m.user),
            'hue': _avatar_hue(m.user_id),
            'is_host': m.user_id == room['host_id'],
        }
        for m in memberships
    ]


def serialize_up_next(room_id):
    """A fila "a seguir": o que vai tocar depois da faixa atual.

    Cada entrada carrega os mesmos campos de uma faixa da biblioteca (pra
    o modal desenhar igual) mais o `entry_id`, que é como se remove uma
    entrada específica — a mesma faixa pode estar na fila duas vezes.
    """
    from rooms.models import QueuedTrack

    entradas = (
        QueuedTrack.objects
        .filter(room_id=room_id)
        .select_related('room_track__track', 'added_by__profile')
        .order_by('position', 'created_at')
    )

    itens = []
    for entrada in entradas:
        rt = entrada.room_track
        track = rt.track
        username = entrada.added_by.username if entrada.added_by else 'desconhecido'
        itens.append({
            'entry_id': entrada.id,
            'room_track_id': rt.id,
            'track_id': track.id,
            'title': track.title or 'Sem título',
            'duration_ms': track.duration_ms or 0,
            'added_by_id': entrada.added_by_id,
            'added_by_username': username,
            'added_by_initials': _initials(username),
            'added_by_photo_url': photo_url(entrada.added_by),
            'added_by_hue': _avatar_hue(entrada.added_by_id),
        })
    return itens


def serialize_presence(room_id):
    """Quem está com a sala ABERTA agora — pessoas, não conexões.

    Duas abas da mesma pessoa são uma pessoa só: é o `distinct` que faz
    isso. O contador `active_connections` responde outra pergunta (quantos
    sockets há) e não serve pra mostrar na tela.
    """
    from rooms.models import Room, RoomPresence

    room = Room.objects.filter(id=room_id).values('host_id').first()
    if not room:
        return {'count': 0, 'guests': 0, 'users': []}

    presencas = (
        RoomPresence.objects
        .filter(room_id=room_id)
        .select_related('user__profile')
        .order_by('connected_at')
    )

    vistos = {}
    for presenca in presencas:
        if presenca.user_id in vistos:
            continue
        vistos[presenca.user_id] = {
            'user_id': presenca.user_id,
            'username': presenca.user.username,
            'initials': _initials(presenca.user.username),
            'photo_url': photo_url(presenca.user),
            'hue': _avatar_hue(presenca.user_id),
            'is_host': presenca.user_id == room['host_id'],
        }

    usuarios = list(vistos.values())
    return {
        'count': len(usuarios),
        # quantos NÃO são o host: o contador na tela só aparece quando há
        # gente além de quem criou a sala
        'guests': sum(1 for u in usuarios if not u['is_host']),
        'users': usuarios,
    }


def next_queue_position(room_id):
    """Próxima posição livre na fila, sem race condition de COUNT()."""
    last = RoomTrack.objects.filter(room_id=room_id).aggregate(m=Max('position'))['m']
    return 0 if last is None else last + 1

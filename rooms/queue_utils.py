def serialize_queue(room_id):
    """Serializa a fila de uma sala. Usado tanto pelo consumer (WS) quanto
    pela view de upload (REST) — assim os dois disparam o mesmo formato
    de evento 'queue.update' pro front-end."""
    from .models import RoomTrack

    room_tracks = (
        RoomTrack.objects.filter(room_id=room_id)
        .select_related('track', 'added_by')
        .order_by('position', 'added_at')
    )
    return [
        {
            'room_track_id': rt.id,
            'track_id': rt.track_id,
            'title': rt.track.title,
            'file_url': rt.track.file.url,
            'duration_ms': rt.track.duration_ms or 0,
            'added_by_id': rt.added_by_id,
            'added_by_username': rt.added_by.username if rt.added_by else None,
            'position': rt.position,
        }
        for rt in room_tracks
    ]

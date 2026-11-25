"""Substituição, renomeação e exportação de faixas da sala."""
import uuid

from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.response import Response

from rooms.models import RoomTrack
from rooms.services.queue import serialize_queue
from rooms.services.events import _broadcast


def _avisa_download(request, resposta):
    """Marca com um cookie curto que o arquivo começou a descer, para o aviso "Preparando seu download" sumir na hora certa."""
    marca = request.query_params.get('dl', '')
    if marca.isascii() and marca.isalnum() and len(marca) <= 32:
        resposta.set_cookie(f'sarau_dl_{marca}', '1', max_age=120, samesite='Lax')
    return resposta


class RoomTrackActions:
    @action(detail=True, methods=['post'], url_path='replace-track')
    def replace_track(self, request, pk=None):
        """Arrastar A sobre B: B fica com arquivo, nome e ficha de A, e A sai da sala.
        O arquivo é copiado com nome novo (A pode estar em outras salas e a URL nova evita cache)."""
        import os

        from django.core.files.base import ContentFile

        room = self.get_object()
        alvo = self._studio_track(room, request.data.get('target'))
        origem = self._studio_track(room, request.data.get('source'))
        if alvo.id == origem.id:
            raise ValidationError({'source': 'Uma faixa não substitui a si mesma.'})
        self._require_replace(room, alvo)

        if not origem.file:
            raise ValidationError({'source': 'Essa faixa está sem arquivo.'})
        try:
            origem.file.open('rb')
            conteudo = origem.file.read()
        except (OSError, ValueError):
            raise ValidationError({'source': 'Não consegui ler o arquivo dessa faixa.'})
        finally:
            try:
                origem.file.close()
            except Exception:
                pass

        extensao = os.path.splitext(origem.file.name or '')[1].lower() or '.wav'
        antigo = alvo.file.name if alvo.file else None
        alvo.file.save(f'{uuid.uuid4().hex}{extensao}', ContentFile(conteudo), save=False)
        if antigo and antigo != alvo.file.name:
            alvo.file.storage.delete(antigo)

        # A ficha acompanha o arquivo, para não exibir a análise do áudio antigo.
        alvo.title = origem.title
        alvo.artist = origem.artist
        alvo.duration_ms = origem.duration_ms
        alvo.waveform_json = origem.waveform_json
        alvo.bpm = origem.bpm
        alvo.musical_key = origem.musical_key
        alvo.beat_offset_ms = origem.beat_offset_ms
        alvo.analysis_version = origem.analysis_version
        alvo.sample_rate = origem.sample_rate
        alvo.bit_depth = origem.bit_depth
        alvo.channels = origem.channels
        alvo.file_size = origem.file_size
        alvo.status = origem.status
        alvo.save(update_fields=[
            'file', 'title', 'artist', 'genre', 'duration_ms', 'waveform_json', 'bpm',
            'musical_key', 'beat_offset_ms', 'analysis_version', 'sample_rate',
            'bit_depth', 'channels', 'file_size', 'status'])

        # a receita de Studio do ALVO era do áudio anterior: aplicá-la por
        # cima do novo repetiria cortes em trechos que não existem mais
        from rooms.services.studio import discard_sessions
        discard_sessions(room.id, [alvo.id, origem.id])

        # e A sai da sala — ela virou a versão nova de B
        RoomTrack.objects.filter(room=room, track=origem).delete()

        fila = serialize_queue(room.id)
        _broadcast(room.id, {'type': 'queue.update', 'queue': fila})
        _broadcast(room.id, {
            'type': 'track.replaced',
            'track_id': alvo.id,
            'file_url': alvo.file.url,
            'duration_ms': alvo.duration_ms,
            'by': request.user.id,
        })
        return Response({
            'track_id': alvo.id,
            'removed_track_id': origem.id,
            'title': alvo.title,
            'file_url': alvo.file.url,
            'duration_ms': alvo.duration_ms,
            'queue': fila,
        })

    @action(detail=True, methods=['post'], url_path='replace-track-file')
    def replace_track_file(self, request, pk=None):
        """Nova versão de uma faixa a partir de um arquivo do dispositivo; a linha e o título ficam.
        Onda, BPM, tom e âncora são zerados; a permissão é a mesma do arraste (`_require_replace`)."""
        import os

        from tracks.tasks import extract_basic_metadata, process_track
        from tracks.views import ALLOWED_AUDIO_EXTENSIONS, MAX_UPLOAD_BYTES

        room = self.get_object()
        alvo = self._studio_track(room, request.data.get('track'))
        self._require_replace(room, alvo)

        arquivo = request.FILES.get('file')
        if arquivo is None:
            raise ValidationError({'file': 'Envie um arquivo de áudio.'})

        # as MESMAS regras do upload comum (tracks.views): um arquivo que
        # não entraria na fila também não pode entrar por cima de uma faixa
        extensao = os.path.splitext(arquivo.name or '')[1].lower()
        if extensao not in ALLOWED_AUDIO_EXTENSIONS:
            raise ValidationError({
                'file': f'Formato não suportado ({extensao or "sem extensão"}). '
                        f'Aceitos: {", ".join(sorted(ALLOWED_AUDIO_EXTENSIONS))}.'
            })
        if arquivo.size and arquivo.size > MAX_UPLOAD_BYTES:
            limite = MAX_UPLOAD_BYTES // (1024 * 1024)
            raise ValidationError({'file': f'Arquivo maior que o limite de {limite} MB.'})

        # Nome novo no disco para mudar a URL e o <audio> não tocar o cache.
        antigo = alvo.file.name if alvo.file else None
        alvo.file.save(f'{uuid.uuid4().hex}{extensao}', arquivo, save=False)
        if antigo and antigo != alvo.file.name:
            alvo.file.storage.delete(antigo)

        alvo.waveform_json = None
        alvo.bpm = None
        alvo.musical_key = ''
        alvo.beat_offset_ms = None
        # Duração e ficha técnica saem do cabeçalho (mutagen); título e artista só se estiverem vazios.
        alvo.duration_ms = None
        extract_basic_metadata(alvo, original_filename=arquivo.name)
        alvo.save(update_fields=[
            'file', 'title', 'artist', 'duration_ms', 'waveform_json', 'bpm',
            'musical_key', 'beat_offset_ms', 'status',
            'sample_rate', 'bit_depth', 'channels', 'file_size'])

        try:
            process_track.apply_async((alvo.id,), retry=False)   # a onda, pesada
        except Exception:
            pass    # broker fora do ar: a faixa toca, só fica sem waveform

        # a receita de Studio era do áudio anterior: aplicá-la por cima do
        # novo repetiria cortes em trechos que não existem mais
        from rooms.services.studio import discard_sessions
        discard_sessions(room.id, [alvo.id])

        fila = serialize_queue(room.id)
        _broadcast(room.id, {'type': 'queue.update', 'queue': fila})
        _broadcast(room.id, {
            'type': 'track.replaced',
            'track_id': alvo.id,
            'file_url': alvo.file.url,
            'duration_ms': alvo.duration_ms,
            'by': request.user.id,
        })
        return Response({
            'track_id': alvo.id,
            'title': alvo.title,
            'file_url': alvo.file.url,
            'duration_ms': alvo.duration_ms,
            'queue': fila,
        })

    @action(detail=True, methods=['get'], url_path='move-targets')
    def move_targets(self, request, pk=None):
        """Salas para onde o host pode mover a faixa: as outras salas que ele criou."""
        from django.db.models import Count, Sum

        from rooms.models import Room
        from rooms.views.pages import _cover_hues

        room = self.get_object()
        self._require_move(room)
        track = self._studio_track(room, request.query_params.get('track'))
        salas = list(
            Room.objects.filter(host=request.user).exclude(id=room.id)
            .select_related('cover').annotate(n_faixas=Count('room_tracks'), total_ms=Sum('room_tracks__track__duration_ms'))
            .order_by('-is_pinned', '-created_at')
        )
        ja_tem = set(RoomTrack.objects.filter(track=track, room__in=salas).values_list('room_id', flat=True))
        return Response({'rooms': [{
            'id': str(sala.id),
            'name': sala.name,
            'track_count': sala.n_faixas,
            'duration_ms': sala.total_ms or 0,
            'track_limit': sala.track_limit,
            'cover_url': sala.cover_url,
            'hue': _cover_hues(sala.id, 1)[0],
            'has_track': sala.id in ja_tem,
            'full': bool(sala.track_limit and sala.n_faixas >= sala.track_limit),
        } for sala in salas]})

    @action(detail=True, methods=['post'], url_path='move-track')
    def move_track(self, request, pk=None):
        """Move a faixa desta sala para outra sala do mesmo host (só o host)."""
        from django.core.exceptions import ValidationError as ErroDeValor
        from django.db import transaction

        from rooms.models import PlaybackState, Room, RoomMembership
        from rooms.services.move import FaixaNaoMovida, mover_faixa
        from rooms.services.queue import serialize_up_next

        room = self.get_object()
        self._require_move(room)
        track = self._studio_track(room, request.data.get('track'))
        alvo = request.data.get('target')
        nova = alvo == 'new'
        try:
            with transaction.atomic():
                if nova:
                    # mesmo caminho do "+ Nova sala": nasce 'default', pública, com o host dentro
                    destino = Room.objects.create(name='default', is_public=True, host=request.user)
                    RoomMembership.objects.create(room=destino, user=request.user, is_host=True)
                    PlaybackState.objects.get_or_create(room=destino)
                else:
                    try:
                        destino = Room.objects.filter(id=alvo, host=request.user).first()
                    except (ErroDeValor, ValueError):
                        destino = None
                    if destino is None or destino.id == room.id:
                        raise ValidationError({'target': 'Escolha outra sala criada por você.'})
                estado = mover_faixa(room, destino, track)
        except FaixaNaoMovida as erro:
            raise ValidationError({'target': str(erro)})

        fila = serialize_queue(room.id)
        _broadcast(room.id, {'type': 'queue.update', 'queue': fila})
        _broadcast(room.id, {'type': 'upnext.update', 'up_next': serialize_up_next(room.id)})
        if estado is not None:
            _broadcast(room.id, {'type': 'playback.update', 'state': estado})
        _broadcast(destino.id, {'type': 'queue.update', 'queue': serialize_queue(destino.id)})
        return Response({'target': {'id': str(destino.id), 'name': destino.name, 'created': nova}, 'queue': fila})

    def _require_move(self, room):
        if room.host_id != self.request.user.id:
            raise PermissionDenied('só o host pode mover faixas entre salas.')

    def _require_replace(self, room, alvo):
        """Pode substituir por arraste: host, quem subiu ou trouxe a faixa coberta,
        ou qualquer membro com "Permitir substituir faixas"."""
        self._require_membership(room)
        eu = self.request.user.id
        if room.host_id == eu:
            return
        if alvo.uploader_id == eu:
            return
        if RoomTrack.objects.filter(room=room, track=alvo, added_by_id=eu).exists():
            return
        if not room.guests_can_replace_tracks:
            raise PermissionDenied('esta sala não permite substituir faixas de outras pessoas.')

    def _require_track_permission(self, room, campo, o_que):
        """Host sempre; convidado só com a permissão da sala ligada."""
        self._require_membership(room)
        if room.host_id == self.request.user.id:
            return
        if not getattr(room, campo):
            raise PermissionDenied(f'esta sala não permite {o_que}.')

    @action(detail=True, methods=['post'], url_path='rename-track')
    def rename_track(self, request, pk=None):
        """Muda o TÍTULO da faixa na sala (o arquivo não é tocado)."""
        room = self.get_object()
        self._require_track_permission(room, 'guests_can_rename_tracks', 'renomear faixas')
        track = self._studio_track(room, request.data.get('track'))

        titulo = str(request.data.get('title') or '').strip()
        if not titulo:
            raise ValidationError({'title': 'Escreva um nome pra faixa.'})
        if len(titulo) > 200:
            raise ValidationError({'title': 'O nome tem no máximo 200 caracteres.'})

        track.title = titulo
        track.save(update_fields=['title'])

        # a lista de faixas, a fila e o tocador de todo mundo mostram o
        # nome novo na hora — é o mesmo caminho de quando uma faixa entra
        fila = serialize_queue(room.id)
        _broadcast(room.id, {'type': 'queue.update', 'queue': fila})
        return Response({'track_id': track.id, 'title': track.title, 'queue': fila})

    @action(detail=True, methods=['get'], url_path='export-track')
    def export_track(self, request, pk=None):
        """Entrega o arquivo para download com o nome da faixa na sala, aplicando a permissão aos bytes."""
        import os

        from django.http import FileResponse

        room = self.get_object()
        self._require_track_permission(room, 'guests_can_export_tracks', 'exportar faixas')
        track = self._studio_track(room, request.query_params.get('track'))

        if not track.file:
            raise ValidationError({'track': 'Esta faixa está sem arquivo.'})

        extensao = os.path.splitext(track.file.name)[1].lower() or '.audio'
        # nome limpo: título da faixa, sem o que atrapalha num sistema de
        # arquivos, e com a extensão do arquivo de verdade
        limpo = ''.join(
            c for c in (track.title or 'faixa') if c.isalnum() or c in ' -_()[]'
        ).strip() or 'faixa'

        try:
            arquivo = track.file.open('rb')
        except (FileNotFoundError, ValueError):
            raise ValidationError({'track': 'O arquivo desta faixa não está no servidor.'})
        return _avisa_download(request, FileResponse(arquivo, as_attachment=True, filename=f'{limpo[:80]}{extensao}'))

    @action(detail=True, methods=['get'], url_path='export')
    def export_room(self, request, pk=None):
        """Download all room tracks without retaining the archive in memory."""
        from rooms.services.exports import room_archive

        room = self.get_object()
        self._require_track_permission(room, 'guests_can_export_tracks', 'exportar faixas')
        return _avisa_download(request, room_archive(room))


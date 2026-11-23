"""Sessões, camadas e renderização do Studio pela API de salas."""
import uuid

from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.response import Response

from rooms.models import RoomTrack, StudioEditLock, StudioLayer, StudioMessage, StudioSession, StudioTask
from rooms.services.queue import serialize_queue
from rooms.services.events import _broadcast, broadcast_studio_annotations, broadcast_studio_update

# Formatos que o MediaRecorder dos navegadores produz (webm/opus no Chrome e
# Firefox, mp4/aac no Safari), mais os que alguém possa mandar de um arquivo.
STUDIO_LAYER_EXTENSIONS = {'.webm', '.ogg', '.oga', '.opus', '.mp4', '.m4a', '.wav', '.mp3'}
# Uma camada é um take por cima de uma faixa, não um álbum: 40 MB já dá
# muitos minutos de opus e segura o disco de encher com gravação esquecida.
MAX_STUDIO_LAYER_BYTES = 40 * 1024 * 1024

# A mixagem final sobe em WAV (~10 MB/min); 120 MB dão cerca de 12 minutos.
MAX_STUDIO_RENDER_BYTES = 120 * 1024 * 1024


class RoomStudioActions:
    def _require_studio(self, room):
        """Quem pode editar no Studio: o host, ou convidados com a colaboração ligada (checado no servidor)."""
        self._require_membership(room)
        if room.host_id == self.request.user.id:
            return
        if not room.studio_collab_enabled:
            raise PermissionDenied(
                'a colaboração de studio está desligada nesta sala.')

    def _lock_de_outro(self, room, track):
        """A trava da faixa, se está com OUTRA pessoa e ainda vale."""
        trava = (StudioEditLock.objects.filter(room=room, track=track)
                 .select_related('user').first())
        if trava and trava.user_id != self.request.user.id and trava.is_fresh():
            return trava
        return None

    def _require_studio_lock(self, room, track):
        """Gravar e salvar exigem a trava (ou nenhuma trava de outra pessoa)."""
        trava = self._lock_de_outro(room, track)
        if trava:
            from rest_framework.exceptions import APIException

            class Ocupado(APIException):
                status_code = 409
                default_code = 'studio_locked'

            raise Ocupado({'detail': f'{trava.user.username} está editando esta faixa no Studio.',
                           'editing_by': trava.user.username})

    @action(detail=True, methods=['post', 'delete'], url_path='studio-lock')
    def studio_lock(self, request, pk=None):
        """POST pega ou renova a trava de edição (a cada ~20 s); DELETE solta.
        Se outra pessoa edita, responde 409 com o nome dela."""
        from django.utils import timezone

        room = self.get_object()
        self._require_studio(room)
        track = self._studio_track(room, request.data.get('track'))

        if request.method == 'DELETE':
            StudioEditLock.objects.filter(
                room=room, track=track, user=request.user).delete()
            return Response(status=204)

        trava = self._lock_de_outro(room, track)
        if trava:
            return Response({'detail': f'{trava.user.username} está editando esta faixa no Studio.',
                             'editing_by': trava.user.username}, status=409)
        StudioEditLock.objects.update_or_create(
            room=room, track=track,
            defaults={'user': request.user, 'heartbeat_at': timezone.now()})
        return Response({'ok': True, 'ttl_seconds': StudioEditLock.TTL_SECONDS})

    def _can_edit_studio(self, room):
        return room.host_id == self.request.user.id or room.studio_collab_enabled

    def _studio_track(self, room, track_id):
        """A faixa tem de estar NESTA sala: sem isto, o id de uma faixa de
        outra sala abriria uma sessão de Studio aqui."""
        if track_id in (None, ''):
            raise ValidationError({'track': 'Informe a faixa.'})
        room_track = (
            RoomTrack.objects.filter(room=room, track_id=track_id)
            .select_related('track').first()
        )
        if not room_track:
            raise ValidationError({'track': 'Essa faixa não está nesta sala.'})
        return room_track.track

    def _studio_payload(self, room, track):
        from rooms.services.studio import serialize_session

        session = (
            StudioSession.objects.filter(room=room, track=track)
            .prefetch_related('layers').first()
        )
        return serialize_session(room, track.id, session, self._can_edit_studio(room))

    @action(detail=True, methods=['get', 'post', 'patch', 'delete'], url_path='studio-notes')
    def studio_notes(self, request, pk=None):
        """Anotações do Studio de uma faixa: GET lê; POST cria tarefa ou mensagem;
        PATCH marca uma tarefa; DELETE apaga uma tarefa ou uma mensagem. Escrever exige acesso ao Studio;
        apagar a própria mensagem só exige ser da sala."""
        from rest_framework.exceptions import NotFound
        from rooms.services.studio import serialize_annotations

        room = self.get_object()
        self._require_membership(room)
        dados = request.query_params if request.method == 'GET' else (request.data or request.query_params)
        track = self._studio_track(room, dados.get('track'))
        apaga_mensagem = request.method == 'DELETE' and dados.get('message') is not None
        if request.method != 'GET' and not apaga_mensagem:
            self._require_studio(room)

        if request.method == 'POST':
            tipo = dados.get('kind')
            texto = ' '.join(str(dados.get('text') or '').split())
            if not texto:
                raise ValidationError({'text': 'Escreva alguma coisa.'})
            if tipo == 'task':
                if StudioTask.objects.filter(room=room, track=track).count() >= StudioTask.MAX_POR_FAIXA:
                    raise ValidationError({'text': f'Limite de {StudioTask.MAX_POR_FAIXA} tarefas por faixa.'})
                StudioTask.objects.create(room=room, track=track, text=texto[:200], created_by=request.user)
            elif tipo == 'message':
                if len(texto) > StudioMessage.MAX_TEXTO:
                    raise ValidationError({'text': f'Use no máximo {StudioMessage.MAX_TEXTO} caracteres.'})
                StudioMessage.objects.create(room=room, track=track, text=texto, author=request.user)
            else:
                raise ValidationError({'kind': 'Use "task" ou "message".'})
        elif apaga_mensagem:
            ident = str(dados.get('message') or '')
            mensagem = (StudioMessage.objects.filter(room=room, track=track, id=int(ident)).first()
                        if ident.isdigit() else None)
            if mensagem is None:
                raise NotFound('Mensagem não encontrada.')
            if mensagem.author_id != request.user.id:
                raise PermissionDenied('Só quem escreveu a mensagem pode apagá-la.')
            mensagem.delete()
        elif request.method in ('PATCH', 'DELETE'):
            ident = str(dados.get('task') or '')
            tarefa = (StudioTask.objects.filter(room=room, track=track, id=int(ident)).first()
                      if ident.isdigit() else None)
            if tarefa is None:
                raise NotFound('Tarefa não encontrada.')
            if request.method == 'DELETE':
                tarefa.delete()
            else:
                feita = dados.get('done') in (True, 'true', '1', 1)
                tarefa.done = feita
                tarefa.done_by = request.user if feita else None
                tarefa.save(update_fields=['done', 'done_by'])

        if request.method != 'GET':
            broadcast_studio_annotations(room, track.id, request.user.id)
        payload = serialize_annotations(room.id, track.id, self._can_edit_studio(room))
        return Response(payload, status=201 if request.method == 'POST' else 200)

    @action(detail=True, methods=['get', 'post'])
    def studio(self, request, pk=None):
        """GET: o que já foi feito na faixa. POST: salva a receita inteira de uma vez (botão "Salvar")."""
        room = self.get_object()
        self._require_membership(room)
        dados = request.data if request.method == 'POST' else request.query_params
        track = self._studio_track(room, dados.get('track'))

        if request.method == 'GET':
            return Response(self._studio_payload(room, track))

        self._require_studio(room)
        self._require_studio_lock(room, track)
        from rooms.services.studio import sanitize_clip, sanitize_session

        session, _ = StudioSession.objects.get_or_create(
            room=room, track=track, defaults={'settings': {}})
        session.settings = sanitize_session(dados.get('settings'))
        session.updated_by = request.user
        session.save(update_fields=['settings', 'updated_by', 'updated_at'])

        # os ajustes das camadas vêm na mesma leva; só as desta sessão são
        # aceitas (um id de camada de outra sala não encosta aqui)
        camadas = dados.get('layers')
        if isinstance(camadas, list):
            por_id = {c.id: c for c in session.layers.all()}
            for entrada in camadas:
                if not isinstance(entrada, dict):
                    continue
                camada = por_id.get(entrada.get('id'))
                if camada is None:
                    continue
                camada.settings = sanitize_clip(entrada.get('settings'))
                camada.offset_ms = max(0, int(entrada.get('offset_ms') or 0))
                nome = str(entrada.get('name') or camada.name)[:60]
                camada.name = nome
                camada.save(update_fields=['settings', 'offset_ms', 'name'])

        payload = self._studio_payload(room, track)
        broadcast_studio_update(room, track.id, payload, request.user.id)
        return Response(payload)

    @action(detail=True, methods=['post', 'delete'], url_path='studio-layers')
    def studio_layers(self, request, pk=None):
        """POST (multipart) guarda uma gravação assim que o take termina; DELETE apaga uma."""
        room = self.get_object()
        self._require_studio(room)

        if request.method == 'DELETE':
            dados = request.data if request.data else request.query_params
            track = self._studio_track(room, dados.get('track'))
            self._require_studio_lock(room, track)
            camada = StudioLayer.objects.filter(
                id=dados.get('layer'), session__room=room, session__track=track).first()
            if not camada:
                raise ValidationError({'layer': 'Camada não encontrada nesta faixa.'})
            if camada.audio:
                camada.audio.delete(save=False)
            camada.delete()
            payload = self._studio_payload(room, track)
            broadcast_studio_update(room, track.id, payload, request.user.id)
            return Response(payload)

        track = self._studio_track(room, request.data.get('track'))
        self._require_studio_lock(room, track)
        arquivo = request.FILES.get('audio')
        if arquivo is None:
            raise ValidationError({'audio': 'Envie a gravação.'})

        import os

        extensao = os.path.splitext(arquivo.name or '')[1].lower()
        if extensao not in STUDIO_LAYER_EXTENSIONS:
            raise ValidationError({
                'audio': f'Formato não suportado ({extensao or "sem extensão"}).'})
        if arquivo.size and arquivo.size > MAX_STUDIO_LAYER_BYTES:
            limite = MAX_STUDIO_LAYER_BYTES // (1024 * 1024)
            raise ValidationError({'audio': f'Gravação maior que o limite de {limite} MB.'})

        from rooms.services.studio import sanitize_clip

        session, _ = StudioSession.objects.get_or_create(
            room=room, track=track, defaults={'settings': {}})

        ajustes = request.data.get('settings')
        if isinstance(ajustes, str):
            import json
            try:
                ajustes = json.loads(ajustes)
            except ValueError:
                ajustes = None

        camada = StudioLayer(
            session=session,
            name=str(request.data.get('name') or '')[:60] or 'Gravação',
            offset_ms=max(0, int(float(request.data.get('offset_ms') or 0))),
            duration_ms=max(0, int(float(request.data.get('duration_ms') or 0))),
            settings=sanitize_clip(ajustes),
            created_by=request.user,
        )
        camada.audio.save(f'{uuid.uuid4().hex}{extensao}', arquivo, save=False)
        camada.save()

        payload = self._studio_payload(room, track)
        broadcast_studio_update(room, track.id, payload, request.user.id)
        return Response(payload, status=201)

    @action(detail=True, methods=['post'], url_path='studio-render')
    def studio_render(self, request, pk=None):
        """Troca o arquivo da faixa pela mixagem feita no navegador e descarta a receita.
        O nome novo muda a URL para o <audio> não tocar o cache."""
        import os

        room = self.get_object()
        self._require_studio(room)
        track = self._studio_track(room, request.data.get('track'))
        self._require_studio_lock(room, track)

        arquivo = request.FILES.get('audio')
        if arquivo is None:
            raise ValidationError({'audio': 'Envie a mistura.'})
        extensao = os.path.splitext(arquivo.name or '')[1].lower()
        if extensao not in STUDIO_LAYER_EXTENSIONS:
            raise ValidationError({
                'audio': f'Formato não suportado ({extensao or "sem extensão"}).'})
        if arquivo.size and arquivo.size > MAX_STUDIO_RENDER_BYTES:
            limite = MAX_STUDIO_RENDER_BYTES // (1024 * 1024)
            raise ValidationError({'audio': f'Mistura maior que o limite de {limite} MB.'})

        antigo = track.file.name if track.file else None
        track.file.save(f'{uuid.uuid4().hex}{extensao}', arquivo, save=False)
        if antigo and antigo != track.file.name:
            track.file.storage.delete(antigo)

        duracao = request.data.get('duration_ms')
        try:
            track.duration_ms = max(0, int(float(duracao))) or track.duration_ms
        except (TypeError, ValueError):
            pass

        # Onda e âncora são zeradas para recálculo; BPM e tom vêm do Studio, que sabe o que aplicou.
        from tracks.views import (
            ANALYSIS_VERSION, BPM_MAXIMO, BPM_MINIMO, TONALIDADES_VALIDAS)

        bpm = request.data.get('bpm')
        try:
            bpm = round(float(bpm), 4) if bpm not in (None, '') else None
        except (TypeError, ValueError):
            bpm = None
        if bpm is not None and not (BPM_MINIMO <= bpm <= BPM_MAXIMO):
            bpm = None
        chave = str(request.data.get('key') or '').strip()
        if chave not in TONALIDADES_VALIDAS:
            chave = ''

        track.waveform_json = None
        track.bpm = bpm
        track.musical_key = chave
        track.beat_offset_ms = None
        # com BPM e tom vindos daqui, valem como medidos pela versão atual:
        # a reanálise só completa a âncora, não troca os dois
        if bpm is not None or chave:
            track.analysis_version = ANALYSIS_VERSION
        track.file_size = getattr(arquivo, 'size', None) or track.file_size
        track.save(update_fields=[
            'file', 'duration_ms', 'waveform_json', 'bpm', 'musical_key',
            'beat_offset_ms', 'analysis_version', 'file_size'])

        from rooms.services.studio import discard_sessions
        discard_sessions(room.id, [track.id])

        fila = serialize_queue(room.id)
        _broadcast(room.id, {'type': 'queue.update', 'queue': fila})
        _broadcast(room.id, {
            'type': 'track.replaced',
            'track_id': track.id,
            'file_url': track.file.url,
            'duration_ms': track.duration_ms,
            'by': request.user.id,
        })
        return Response({
            'track_id': track.id,
            'file_url': track.file.url,
            'duration_ms': track.duration_ms,
            'queue': fila,
        })


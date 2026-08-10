import os

from django.conf import settings
from django.db import transaction
from django.db.models import Q
from rest_framework import permissions, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle

from .models import StemJob, Track
from .serializers import StemJobSerializer, TrackSerializer
from .tasks import extract_basic_metadata, process_track, separate_stems

# Extensões que o pipeline (mutagen + <audio> do browser) realmente aceita.
ALLOWED_AUDIO_EXTENSIONS = {
    '.mp3', '.wav', '.flac', '.ogg', '.oga', '.opus',
    '.m4a', '.mp4', '.aac', '.aif', '.aiff', '.wma',
}
MAX_UPLOAD_BYTES = getattr(settings, 'SARAU_MAX_TRACK_UPLOAD_BYTES', 200 * 1024 * 1024)

# Limites da waveform enviada pelo navegador (ver TrackViewSet.waveform).
WAVEFORM_MIN_PEAKS = 32
WAVEFORM_MAX_PEAKS = 4000

# Limites da análise enviada pelo navegador (ver TrackViewSet.analysis).
BPM_MINIMO = 40
BPM_MAXIMO = 240

# Versão do analisador que roda no navegador — o espelho de ANALISE_VERSAO
# em static/js/audio/analysis.js, e por isso os dois mudam em par.
#
# Subir este número é dizer "o que está guardado foi medido por um detector
# que não existe mais": a próxima pessoa que abrir a faixa recalcula e
# regrava, uma vez só. É o que destrava o "cada campo só é aceito uma vez"
# sem abrir mão dele — um cliente NA MESMA versão continua sem conseguir
# sobrescrever nada.
#
#   1  envelope de energia + autocorrelação (tempo); Goertzel nas 12 notas
#      com energia absoluta (tom). Errava os dois com música de verdade.
#   2  STFT única: fluxo espectral com desempate de nível métrico pelo
#      grave (tempo); cromagrama normalizado por quadro, com desconto de
#      harmônicas e peneira de som afinado (tom).
#   3  cromagrama numa passada própria de janela longa — o registro do
#      baixo passa a ser legível, com peso reduzido pra ele não decidir
#      sozinho; andamento afinado por varredura fina (128,1 -> 128,02 numa
#      faixa medida em 128,00) e a ÂNCORA da batida junto.
#   4  grade da batida afinada num envelope de ataques de 1 ms, no domínio
#      do tempo: a da STFT saía 75–85 ms adiantada (rótulo no começo da
#      janela) e às vezes no contratempo (chimbal). BPM com 4 casas.
#   5  escolha do nível métrico: o BPM da STFT concorre com 1/3, 1/2, 2/3,
#      3/4, 4/3, 3/2, 2x e 3x dele, e ganha quem tem grade, compasso e loop
#      batendo nos ataques (13/13 nas faixas da sala com BPM no nome,
#      contra 8/13 da v4 — errava metade/dobro e tercinas).
ANALYSIS_VERSION = 5
_NOTAS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
TONALIDADES_VALIDAS = frozenset(
    f'{nota} {modo}' for nota in _NOTAS for modo in ('Maj', 'Min')
)


class TrackViewSet(viewsets.ModelViewSet):
    serializer_class = TrackSerializer
    permission_classes = [permissions.IsAuthenticated]
    throttle_scope = 'stems'  # usado só na action stems (ver throttle_classes lá)

    def get_queryset(self):
        """Antes era Track.objects.all(): qualquer usuário logado conseguia
        ler (e apagar) faixa de qualquer outro só chutando o id. Agora só
        aparece o que você subiu ou o que está numa sala da qual você
        participa."""
        user = self.request.user
        return (
            Track.objects
            .filter(Q(uploader=user) | Q(roomtrack__room__memberships__user=user))
            .distinct()
        )

    # --- upload -------------------------------------------------------

    def _validate_upload(self, uploaded_file):
        if uploaded_file is None:
            raise ValidationError({'file': 'Envie um arquivo de áudio.'})

        ext = os.path.splitext(uploaded_file.name)[1].lower()
        if ext not in ALLOWED_AUDIO_EXTENSIONS:
            raise ValidationError({
                'file': f'Formato não suportado ({ext or "sem extensão"}). '
                        f'Aceitos: {", ".join(sorted(ALLOWED_AUDIO_EXTENSIONS))}.'
            })

        if uploaded_file.size and uploaded_file.size > MAX_UPLOAD_BYTES:
            limit_mb = MAX_UPLOAD_BYTES // (1024 * 1024)
            raise ValidationError({'file': f'Arquivo maior que o limite de {limit_mb} MB.'})

    def _resolve_room(self, room_id):
        """Só dá pra jogar faixa numa sala da qual você participa."""
        from django.core.exceptions import ValidationError as DjangoValidationError

        from rooms.models import Room, RoomMembership

        # O id da sala vem CRU do formulário, e a chave de Room é UUID:
        # filtrar por um texto que não é UUID não devolve vazio, LEVANTA —
        # e o `ValidationError` do Django não é o do DRF, então escapava do
        # tratamento e virava 500 em vez de 400. Acontecia de verdade
        # sempre que o campo chegava vazio ou com o literal "undefined"
        # (uma página aberta há muito tempo, um arquivo solto fora da
        # sala), e o usuário via "erro no servidor" no lugar de um recado.
        try:
            room = Room.objects.filter(id=room_id).first()
        except (DjangoValidationError, ValueError, TypeError):
            raise ValidationError({'room': 'Sala não encontrada.'})
        if not room:
            raise ValidationError({'room': 'Sala não encontrada.'})
        is_member = room.host_id == self.request.user.id or RoomMembership.objects.filter(
            room=room, user=self.request.user
        ).exists()
        if not is_member:
            raise PermissionDenied('você não é membro dessa sala.')

        # Teto de faixas da sala (Configurações). Nulo = sem teto.
        #
        # Esta é a checagem "educada", que devolve o erro antes de gastar
        # tempo com o arquivo. Ela NÃO basta sozinha: o navegador sobe
        # vários arquivos em paralelo, e três requisições simultâneas
        # olhavam a contagem ANTES de qualquer uma gravar — as três viam
        # espaço e as três passavam. A checagem que vale é a de
        # `perform_create`, dentro da transação que grava.
        self._checa_teto_de_faixas(room)
        return room

    @staticmethod
    def _checa_teto_de_faixas(room):
        from rooms.models import RoomTrack

        if room.track_limit is None:
            return
        atuais = RoomTrack.objects.filter(room=room).count()
        if atuais >= room.track_limit:
            raise ValidationError({
                'detail': f'Esta sala aceita no máximo {room.track_limit} faixa(s).'
            })

    def create(self, request, *args, **kwargs):
        self._room_track = None
        self._validate_upload(request.FILES.get('file'))
        response = super().create(request, *args, **kwargs)
        if self._room_track is not None:
            from accounts.photos import photo_url
            from rooms.services.queue import _avatar_hue, _initials

            response.data['room_track_id'] = self._room_track.id
            response.data['added_by_id'] = self._room_track.added_by_id
            response.data['added_by_username'] = request.user.username
            response.data['position'] = self._room_track.position

            # A cor e as iniciais do avatar vêm do servidor, com as MESMAS
            # funções que a fila usa. Antes o front chutava (cor fixa 220 e
            # duas primeiras letras), então a faixa recém-enviada aparecia
            # com um avatar diferente do que surgia ao recarregar a página.
            response.data['added_by_hue'] = _avatar_hue(self._room_track.added_by_id)
            response.data['added_by_initials'] = _initials(request.user.username)
            response.data['added_by_photo_url'] = photo_url(request.user)
        return response

    def perform_create(self, serializer):
        from rooms.services.queue import serialize_queue
        from rooms.services.events import _broadcast
        from rooms.services.queue import next_queue_position

        uploaded_file = self.request.FILES.get('file')
        original_filename = uploaded_file.name if uploaded_file is not None else None

        room_id = self.request.data.get('room')
        room = self._resolve_room(room_id) if room_id else None

        track = serializer.save(uploader=self.request.user)

        # duração/título saem na hora (mutagen só lê o cabeçalho), sem
        # depender de ter um worker Celery de pé
        extract_basic_metadata(track, original_filename=original_filename)
        # a lista tem de acompanhar tudo que `extract_basic_metadata`
        # preenche: campo que fica de fora é silenciosamente descartado, e
        # foi assim que taxa/bits/tamanho nunca chegaram ao banco
        track.save(update_fields=[
            'title', 'artist', 'genre', 'duration_ms', 'status',
            'sample_rate', 'bit_depth', 'channels', 'file_size',
        ])

        # `retry=False`: sem isso, a publicação tenta de novo três vezes com
        # espera crescente antes de desistir, e quem está esperando é a
        # requisição de upload. Uma tentativa basta — com o broker de pé ela
        # funciona, e sem ele nenhuma quantidade de tentativas vai ajudar.
        try:
            process_track.apply_async((track.id,), retry=False)  # waveform (pesada) fica async
        except Exception:
            pass  # broker fora do ar: a faixa toca, só fica sem waveform

        if room is not None:
            from django.db import transaction

            from rooms.models import RoomTrack

            # Grava PRIMEIRO e confere DEPOIS, dentro da mesma transação.
            #
            # Parece invertido, mas é o que segura upload em paralelo: no
            # SQLite a transação só ganha o cadeado de escrita no primeiro
            # INSERT. Contar antes disso não vale nada — foi assim que três
            # arquivos entraram numa sala com teto de dois: as três
            # requisições contaram zero antes de qualquer uma gravar.
            #
            # Contando depois do INSERT, quem chegou depois enxerga a linha
            # de quem chegou antes, e o `raise` desfaz a inserção.
            try:
                with transaction.atomic():
                    self._room_track = RoomTrack.objects.create(
                        room=room,
                        track=track,
                        added_by=self.request.user,
                        position=next_queue_position(room.id),
                    )
                    if room.track_limit is not None:
                        total = RoomTrack.objects.filter(room=room).count()
                        if total > room.track_limit:
                            raise ValidationError({
                                'detail': f'Esta sala aceita no máximo '
                                          f'{room.track_limit} faixa(s).'
                            })
            except ValidationError:
                # a faixa em si já foi criada fora desta transação: sem esta
                # limpeza sobraria um registro órfão e o arquivo no disco
                self._room_track = None
                track.file.delete(save=False)
                track.delete()
                raise
            # quem já está na sala vê a faixa nova na hora, sem reload
            _broadcast(room.id, {'type': 'queue.update', 'queue': serialize_queue(room.id)})

    def perform_update(self, serializer):
        """Editar a faixa direto só quem subiu.

        Renomear pela sala é outra porta (`/api/rooms/<id>/rename-track/`),
        que confere a permissão "Permitir renomear faixas". Sem esta trava,
        bastava um PATCH aqui pra passar por cima dessa regra.
        """
        if serializer.instance.uploader_id != self.request.user.id:
            raise PermissionDenied('só quem subiu a faixa pode editá-la por aqui.')
        serializer.save()

    def perform_destroy(self, instance):
        if instance.uploader_id != self.request.user.id:
            raise PermissionDenied('só quem subiu a faixa pode apagá-la.')
        if instance.file:
            instance.file.delete(save=False)
        instance.delete()

    # --- endpoints auxiliares ------------------------------------------

    @action(detail=True, methods=['get', 'post'])
    def analysis(self, request, pk=None):
        """Ficha técnica da faixa (o modal "Mais informações").

        GET devolve tudo que se sabe. Formato, taxa, bits e tamanho saem do
        cabeçalho no upload; tonalidade e BPM exigem analisar o áudio, e
        quem faz isso é o navegador — mesmo arranjo da waveform, pelo mesmo
        motivo: sem worker do Celery de pé o servidor nunca preencheria.

        POST recebe o resultado dessa análise. Como na waveform, só aceita
        preencher o que ainda está vazio.
        """
        track = self.get_object()

        if request.method == 'POST':
            return self._store_analysis(track, request.data)

        nome = (track.file.name or '').rsplit('.', 1)
        return Response({
            'id': track.id,
            'title': track.title,
            'duration_ms': track.duration_ms or 0,
            'format': (nome[1].upper() if len(nome) == 2 else ''),
            'sample_rate': track.sample_rate,
            'bit_depth': track.bit_depth,
            'channels': track.channels,
            'file_size': track.file_size,
            'bpm': round(track.bpm) if track.bpm else None,
            # o BPM com casas: é o que o metrônomo usa pra montar a grade,
            # e arredondar 128,02 pra 128 já desalinha o clique no fim de
            # uma faixa de três minutos
            'bpm_exato': track.bpm,
            'beat_offset_ms': track.beat_offset_ms,
            'key': track.musical_key or None,
            # o cliente compara com a versão DELE pra saber se o que está
            # guardado foi medido por um detector que já foi trocado
            'analysis_version': track.analysis_version,
            'analyzer_version': ANALYSIS_VERSION,
        })

    @staticmethod
    def _store_analysis(track, dados):
        """Grava tonalidade e BPM vindos do navegador, com desconfiança.

        A regra continua sendo "cada campo só é aceito uma vez" — é ela que
        impede um cliente qualquer de ficar reescrevendo a ficha de uma
        faixa que já foi medida. A exceção é a VERSÃO: quando o navegador
        diz que rodou um analisador mais novo que o que produziu o valor
        guardado, o valor novo entra por cima. Sem essa porta, o conserto
        de um detector nunca alcançaria as faixas que o detector velho já
        tinha errado.
        """
        salvos = []

        try:
            versao = int(dados.get('version') or 0)
        except (TypeError, ValueError):
            versao = 0
        # a versão declarada não passa da que o servidor conhece: um cliente
        # mandando 999 poderia reescrever qualquer ficha pra sempre
        versao = max(0, min(ANALYSIS_VERSION, versao))
        mais_novo = versao > track.analysis_version

        bpm = dados.get('bpm')
        if bpm is not None and (track.bpm is None or mais_novo):
            try:
                bpm = float(bpm)
            except (TypeError, ValueError):
                raise ValidationError({'bpm': 'precisa ser um número.'})
            if not (BPM_MINIMO <= bpm <= BPM_MAXIMO):
                raise ValidationError({'bpm': f'fora da faixa {BPM_MINIMO}–{BPM_MAXIMO}.'})
            # 4 casas: o metrônomo monta a grade com este número, e 0,01 BPM
            # a 128 já desloca 7 ms a um minuto e meio da âncora
            track.bpm = round(bpm, 4)
            salvos.append('bpm')

        ancora = dados.get('beat_offset_ms')
        if ancora is not None and (track.beat_offset_ms is None or mais_novo):
            try:
                ancora = int(ancora)
            except (TypeError, ValueError):
                raise ValidationError({'beat_offset_ms': 'precisa ser um número.'})
            # o mesmo teto dos cortes do Studio: 8 horas em ms. Não é sobre
            # música, é sobre não guardar um número absurdo vindo do cliente
            if not (0 <= ancora <= 8 * 60 * 60 * 1000):
                raise ValidationError({'beat_offset_ms': 'fora da faixa.'})
            track.beat_offset_ms = ancora
            salvos.append('beat_offset_ms')

        chave = dados.get('key')
        if chave and (not track.musical_key or mais_novo):
            chave = str(chave).strip()
            if chave not in TONALIDADES_VALIDAS:
                raise ValidationError({'key': 'tonalidade desconhecida.'})
            track.musical_key = chave
            salvos.append('key')

        # A versão sobe mesmo quando a análise não achou NADA: o analisador
        # novo passou por esta faixa e a resposta honesta dele foi "não sei"
        # (uma faixa só de bateria não tem tonalidade). Sem isto, toda
        # abertura da faixa mandaria o navegador recalcular de novo.
        if mais_novo:
            track.analysis_version = versao

        if salvos or mais_novo:
            # nomes de campo, não os rótulos da API: 'key' é `musical_key`
            colunas = ['musical_key' if s == 'key' else s for s in salvos]
            if mais_novo:
                colunas.append('analysis_version')
            track.save(update_fields=colunas)
        return Response({'saved': salvos, 'analysis_version': track.analysis_version},
                        status=200)

    @action(detail=True, methods=['get', 'post'])
    def waveform(self, request, pk=None):
        """GET: só os picos da waveform. POST: recebe os picos do navegador.

        O front-end pedia /api/tracks/<id>/ inteiro só pra desenhar a barra
        — trazia junto todo o resto do serializer a cada troca de faixa.

        O POST existe porque quem gera a waveform é a task `process_track`
        do Celery: sem worker de pé (ou sem librosa), `waveform_json` fica
        NULL pra sempre e TODA faixa desenhava a mesma linha reta. Quando
        isso acontece, o navegador que está tocando decodifica o arquivo,
        calcula os picos e devolve aqui — a próxima pessoa a abrir a faixa
        já recebe pronto, sem recalcular.
        """
        track = self.get_object()  # já limitado pelo get_queryset

        if request.method == 'POST':
            return self._store_waveform(track, request.data.get('waveform'))

        response = Response({
            'id': track.id,
            'duration_ms': track.duration_ms or 0,
            'status': track.status,
            'waveform': track.waveform_json or [],
        })
        if track.waveform_json:
            response['Cache-Control'] = 'private, max-age=3600'
        return response

    @staticmethod
    def _store_waveform(track, peaks):
        """Grava os picos vindos do client, com desconfiança:

        - só aceita quando a faixa AINDA não tem waveform (o valor do
          servidor, gerado pelo Celery, sempre ganha e nunca é sobrescrito);
        - valida tamanho e faixa de cada valor antes de salvar, então um
          payload torto não vira JSON gigante no banco.
        """
        if track.waveform_json:
            return Response({'saved': False, 'detail': 'a faixa já tem waveform.'}, status=200)

        if not isinstance(peaks, list) or not (WAVEFORM_MIN_PEAKS <= len(peaks) <= WAVEFORM_MAX_PEAKS):
            raise ValidationError({
                'waveform': f'envie uma lista de {WAVEFORM_MIN_PEAKS} a {WAVEFORM_MAX_PEAKS} picos.'
            })

        cleaned = []
        for value in peaks:
            if isinstance(value, bool) or not isinstance(value, (int, float)):
                raise ValidationError({'waveform': 'os picos precisam ser números.'})
            cleaned.append(round(min(1.0, max(0.0, float(value))), 4))

        if not any(cleaned):
            raise ValidationError({'waveform': 'waveform vazia (todos os picos são zero).'})

        track.waveform_json = cleaned
        track.save(update_fields=['waveform_json'])
        return Response({'saved': True, 'peaks': len(cleaned)}, status=200)

    @action(detail=True, methods=['post'], throttle_classes=[ScopedRateThrottle])
    def stems(self, request, pk=None):
        """Dispara a separação de stems (vocals/drums/bass/other)."""
        track = self.get_object()  # já limitado pelo get_queryset
        if not track.file:
            raise ValidationError({'file': 'A faixa não tem arquivo de áudio.'})

        from datetime import timedelta
        from django.utils import timezone

        current = StemJob.objects.filter(track=track, source_file=track.file.name)
        # Um worker encerrado não pode deixar a faixa presa para sempre.
        current.filter(status=StemJob.Status.PROCESSING,
                       updated_at__lt=timezone.now() - timedelta(seconds=settings.SARAU_STEMS_TIMEOUT + 120)).update(
            status=StemJob.Status.FAILED, error_message='O worker interrompeu a separação.')
        ready = current.filter(status=StemJob.Status.READY).first()
        if ready and (not ready.zip_file or not ready.zip_file.storage.exists(ready.zip_file.name)):
            current.filter(pk=ready.pk).update(status=StemJob.Status.FAILED,
                                             error_message='O ZIP não está mais disponível.')

        # A restrição no banco resolve também cliques simultâneos de membros da sala.
        job, created = StemJob.objects.get_or_create(
            track=track, source_file=track.file.name,
            status__in=[StemJob.Status.QUEUED, StemJob.Status.PROCESSING, StemJob.Status.READY],
            defaults={'requested_by': request.user},
        )
        if created:
            def enqueue():
                try:
                    separate_stems.apply_async((job.id,), retry=False)
                except Exception:
                    job.status = StemJob.Status.FAILED
                    job.error_message = 'Não foi possível iniciar a separação. O serviço está indisponível.'
                    job.save(update_fields=['status', 'error_message', 'updated_at'])
            transaction.on_commit(enqueue)
        return Response(StemJobSerializer(job, context={'request': request}).data,
                        status=201 if created else 200)


class StemJobViewSet(viewsets.ReadOnlyModelViewSet):
    """Consulta de status do job de stems (polling do front-end)."""
    serializer_class = StemJobSerializer
    permission_classes = [permissions.IsAuthenticated]

    @action(detail=False, methods=['get'])
    def active(self, request):
        """Recupera pedidos próprios após reload, inclusive se o POST perdeu a resposta."""
        from uuid import UUID
        try:
            room_id = UUID(request.query_params.get('room', ''))
        except (ValueError, TypeError, AttributeError):
            raise ValidationError({'room': 'Informe uma sala válida.'})
        jobs = self.get_queryset().filter(
            requested_by=request.user, track__roomtrack__room_id=room_id,
            status__in=[StemJob.Status.QUEUED, StemJob.Status.PROCESSING],
        ).order_by('-created_at')
        return Response(self.get_serializer(jobs, many=True).data)

    @action(detail=True, methods=['get'])
    def download(self, request, pk=None):
        """Entrega o .zip com o nome da faixa: `<título> [stems].zip`.

        O arquivo no disco se chama `<track>_<job>_stems.zip` (precisa ser
        único), e o `download` do `<a>` não muda isso quando o servidor de
        mídia manda o próprio nome — então o nome certo sai daqui, como no
        "Exportar faixa". A permissão é a mesma de consultar o pedido.
        """
        from django.http import FileResponse, Http404

        job = self.get_object()
        if job.status != StemJob.Status.READY or not job.zip_file:
            raise Http404('Os stems ainda não estão prontos.')
        limpo = ''.join(
            c for c in (job.track.title or 'faixa') if c.isalnum() or c in ' -_()'
        ).strip() or 'faixa'
        try:
            arquivo = job.zip_file.open('rb')
        except (FileNotFoundError, ValueError):
            raise Http404('O arquivo dos stems não está mais no servidor.')
        return FileResponse(arquivo, as_attachment=True,
                            filename=f'{limpo[:80]} [stems].zip')

    def get_queryset(self):
        # Shared room jobs must be readable by the same members who can
        # request them; unrelated users still cannot inspect/download them.
        user = self.request.user
        return (
            StemJob.objects
            .filter(Q(requested_by=user) | Q(track__uploader=user)
                    | Q(track__roomtrack__room__memberships__user=user))
            .select_related('track')
            .distinct()
        )

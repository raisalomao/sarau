import secrets
import uuid

from django.conf import settings
from django.db import models

# sem caracteres ambíguos (0/O, 1/I) pra facilitar digitar o código de convite
CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

# Teto do limite de convidados (sincronização confortável num processo só).
MAX_GUEST_LIMIT = 100


# Apelido evita que o campo `settings` do Studio esconda o `django.conf.settings` no corpo da classe.
USER_MODEL = settings.AUTH_USER_MODEL


def generate_room_code():
    return ''.join(secrets.choice(CODE_ALPHABET) for _ in range(6))


class Room(models.Model):
    """Uma sala de escuta compartilhada."""
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    name = models.CharField(max_length=100)
    code = models.CharField(max_length=8, unique=True, editable=False, blank=True)
    host = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='hosted_rooms'
    )
    is_public = models.BooleanField(default=True)
    is_pinned = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    # --- regras da sala (modal de configurações) ---
    # Quantos convidados cabem, sem contar o host.
    guest_limit = models.PositiveIntegerField(default=MAX_GUEST_LIMIT)

    # Teto de faixas na sala. Nulo = sem teto: o campo é opcional de
    # propósito, e 0 significaria "nenhuma faixa", que é outra coisa.
    track_limit = models.PositiveIntegerField(null=True, blank=True)

    # Sem isto, só quem subiu a faixa (ou o host) pode removê-la.
    guests_can_delete_tracks = models.BooleanField(default=False)

    # Libera a compensação manual de atraso apenas no aparelho do convidado.
    guests_can_adjust_sync = models.BooleanField(default=False)

    # "Permitir exportar faixas": ligado, qualquer membro baixa qualquer faixa; desligado, só o host.
    guests_can_export_tracks = models.BooleanField(default=False)

    # "Permitir renomear faixas": ligado, qualquer pessoa da sala muda o
    # título de qualquer faixa (o nome é da sala, não do arquivo).
    guests_can_rename_tracks = models.BooleanField(default=False)

    # "Permitir substituir faixas": qualquer membro troca o arquivo de uma faixa por arraste.
    # Separada da colaboração de studio por ser um gesto rápido e destrutivo.
    guests_can_replace_tracks = models.BooleanField(default=False)

    # "Permitir colaboração de studio": qualquer membro edita no Studio; o host sempre vê a aba.
    studio_collab_enabled = models.BooleanField(default=False)

    # "Deixar as pessoas mudarem o som": qualquer membro troca a faixa tocando.
    # Nasce ligada para não travar convidados de salas já existentes.
    guests_can_change_tracks = models.BooleanField(default=True)

    # "Mostrar capa": esconde a capa grande da lateral (a miniatura do player continua).
    show_cover = models.BooleanField(default=True)

    # "Aura Music Sync": auréola de cor que reage à música (ver static/js/audio/ambient.js); regra da sala.
    aura_music_sync = models.BooleanField(default=True)

    # "Mostrar ícone dos participantes": avatar de quem subiu cada faixa na lista.
    show_uploader_avatars = models.BooleanField(default=True)

    # Capa atual: ponteiro para o histórico (RoomCover), preservando as anteriores.
    # SET_NULL: apagar a imagem devolve a sala ao gradiente.
    cover = models.ForeignKey(
        'RoomCover', null=True, blank=True, on_delete=models.SET_NULL, related_name='+'
    )

    def save(self, *args, **kwargs):
        if not self.code:
            code = generate_room_code()
            while Room.objects.filter(code=code).exists():
                code = generate_room_code()
            self.code = code
        super().save(*args, **kwargs)

    @property
    def cover_url(self):
        """URL da capa atual ou None (gradiente); tolera arquivo sumido do storage."""
        if not self.cover_id:
            return None
        try:
            return self.cover.image.url if self.cover.image else None
        except (ValueError, RoomCover.DoesNotExist):
            return None

    def __str__(self):
        return f'{self.name} ({self.id})'


def room_cover_path(instance, filename):
    return f'covers/{instance.room_id}/{filename}'




class RoomPresence(models.Model):
    """Quem está com a sala aberta agora: uma linha por conexão, contagem por usuário distinto.
    Fica no banco para funcionar com vários workers."""
    room = models.ForeignKey('Room', on_delete=models.CASCADE, related_name='presences')
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE,
                             related_name='+')
    channel_name = models.CharField(max_length=255, unique=True)
    connected_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        indexes = [models.Index(fields=['room', 'user'])]

    def __str__(self):
        return f'{self.user_id}@{self.room_id}'


class QueuedTrack(models.Model):
    """Faixa marcada para tocar a seguir, separada de `RoomTrack` para não mexer na ordem da biblioteca.
    Pode repetir a mesma faixa, por isso não há `unique_together`."""
    room = models.ForeignKey('Room', on_delete=models.CASCADE, related_name='queued')
    room_track = models.ForeignKey('RoomTrack', on_delete=models.CASCADE, related_name='queued_in')
    added_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name='+'
    )
    position = models.PositiveIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['position', 'created_at']
        indexes = [models.Index(fields=['room', 'position'])]

    def __str__(self):
        return f'{self.room_id} #{self.position}'


class RoomCover(models.Model):
    """Imagem que já foi capa da sala; guarda até `HISTORY_LIMIT` (igual a `RECENTS_SHOWN` em cover.js)."""
    HISTORY_LIMIT = 3

    room = models.ForeignKey(Room, on_delete=models.CASCADE, related_name='covers')
    image = models.ImageField(upload_to=room_cover_path)
    added_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL
    )
    added_at = models.DateTimeField(auto_now_add=True)
    # reusar uma capa antiga a traz pro topo da lista de recentes sem
    # inventar uma data de adição nova (o modal mostra `added_at`)
    last_used_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-last_used_at', '-added_at']
        indexes = [models.Index(fields=['room', '-last_used_at'])]

    @classmethod
    def prune_history(cls, room_id, keep_ids=()):
        """Apaga capas além do limite do histórico; `keep_ids` protege a capa em uso."""
        keep = {i for i in keep_ids if i}
        surviving = list(
            cls.objects.filter(room_id=room_id).values_list('id', flat=True)[:cls.HISTORY_LIMIT]
        )
        excess = cls.objects.filter(room_id=room_id).exclude(id__in=set(surviving) | keep)
        for cover in excess:
            if cover.image:
                cover.image.delete(save=False)
            cover.delete()

    def __str__(self):
        return f'RoomCover<{self.room_id}:{self.id}>'


class RoomMembership(models.Model):
    """Relação entre usuário e sala (quem está/esteve na sala)."""
    room = models.ForeignKey(Room, on_delete=models.CASCADE, related_name='memberships')
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    joined_at = models.DateTimeField(auto_now_add=True)
    last_listened_at = models.DateTimeField(null=True, blank=True)
    is_host = models.BooleanField(default=False)

    class Meta:
        unique_together = ('room', 'user')
        indexes = [models.Index(fields=['user', 'room'])]


class RoomTrack(models.Model):
    """Uma faixa na fila de reprodução de uma sala."""
    room = models.ForeignKey(Room, on_delete=models.CASCADE, related_name='room_tracks')
    track = models.ForeignKey('tracks.Track', on_delete=models.CASCADE)
    position = models.PositiveIntegerField(default=0)
    added_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True)
    added_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['position', 'added_at']
        unique_together = ('room', 'track')
        indexes = [models.Index(fields=['room', 'position'])]

    def __str__(self):
        return f'{self.track} @ {self.room}'


def studio_layer_path(instance, filename):
    return f'studio/{instance.session.room_id}/{instance.session.track_id}/{filename}'


class StudioSession(models.Model):
    """Receita do Studio para uma faixa numa sala (o arquivo original não é reescrito).
    `settings` guarda base e reprodução, sempre via `rooms.services.studio.sanitize_session`."""
    room = models.ForeignKey(Room, on_delete=models.CASCADE, related_name='studio_sessions')
    track = models.ForeignKey(
        'tracks.Track', on_delete=models.CASCADE, related_name='studio_sessions'
    )
    updated_by = models.ForeignKey(
        USER_MODEL, null=True, blank=True,
        on_delete=models.SET_NULL, related_name='+',
    )
    settings = models.JSONField(default=dict, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        unique_together = ('room', 'track')
        indexes = [models.Index(fields=['room', 'track'])]

    def __str__(self):
        return f'StudioSession<{self.room_id}:{self.track_id}>'


class StudioLayer(models.Model):
    """Camada gravada sobre a faixa (overdub): arquivo de áudio, `offset_ms` na linha do tempo
    e `settings` no formato do bloco "base" (corte, ganho, mudo e efeitos)."""
    session = models.ForeignKey(StudioSession, on_delete=models.CASCADE, related_name='layers')
    audio = models.FileField(upload_to=studio_layer_path)
    name = models.CharField(max_length=60, blank=True)
    offset_ms = models.PositiveIntegerField(default=0)
    duration_ms = models.PositiveIntegerField(default=0)
    settings = models.JSONField(default=dict, blank=True)
    created_by = models.ForeignKey(
        USER_MODEL, null=True, blank=True,
        on_delete=models.SET_NULL, related_name='+',
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['created_at', 'id']

    @property
    def audio_url(self):
        """Tolera arquivo sumido do storage: uma camada quebrada não pode
        derrubar a abertura do Studio."""
        try:
            return self.audio.url if self.audio else None
        except ValueError:
            return None

    def __str__(self):
        return f'StudioLayer<{self.session_id}:{self.id}>'


class StudioEditLock(models.Model):
    """Trava de edição do Studio por faixa, para um "Salvar" não apagar o de outra pessoa.
    Caduca após `TTL_SECONDS` sem renovação (`heartbeat_at`)."""
    TTL_SECONDS = 45

    room = models.ForeignKey(Room, on_delete=models.CASCADE, related_name='studio_locks')
    track = models.ForeignKey(
        'tracks.Track', on_delete=models.CASCADE, related_name='studio_locks'
    )
    user = models.ForeignKey(USER_MODEL, on_delete=models.CASCADE, related_name='+')
    heartbeat_at = models.DateTimeField()

    class Meta:
        unique_together = ('room', 'track')

    def is_fresh(self, now=None):
        from datetime import timedelta
        from django.utils import timezone
        now = now or timezone.now()
        return self.heartbeat_at >= now - timedelta(seconds=self.TTL_SECONDS)

    def __str__(self):
        return f'StudioEditLock<{self.room_id}:{self.track_id} por {self.user_id}>'


class StudioTask(models.Model):
    """Tarefa das anotações do Studio de uma faixa na sala ("A fazer")."""
    MAX_POR_FAIXA = 100

    room = models.ForeignKey(Room, on_delete=models.CASCADE, related_name='studio_tasks')
    track = models.ForeignKey('tracks.Track', on_delete=models.CASCADE, related_name='studio_tasks')
    text = models.CharField(max_length=200)
    done = models.BooleanField(default=False)
    created_by = models.ForeignKey(USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='+')
    done_by = models.ForeignKey(USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='+')
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['created_at', 'id']
        indexes = [models.Index(fields=['room', 'track'])]

    def __str__(self):
        return f'StudioTask<{self.room_id}:{self.track_id}:{self.id}>'


class StudioMessage(models.Model):
    """Mensagem da conversa nas anotações do Studio de uma faixa na sala."""
    MAX_MOSTRADAS = 200
    MAX_TEXTO = 250

    room = models.ForeignKey(Room, on_delete=models.CASCADE, related_name='studio_messages')
    track = models.ForeignKey('tracks.Track', on_delete=models.CASCADE, related_name='studio_messages')
    author = models.ForeignKey(USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='+')
    text = models.CharField(max_length=MAX_TEXTO)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['created_at', 'id']
        indexes = [models.Index(fields=['room', 'track'])]

    def __str__(self):
        return f'StudioMessage<{self.room_id}:{self.track_id}:{self.id}>'


class PlaybackState(models.Model):
    """Estado único de reprodução por sala, fonte da verdade dos clientes.
    posição_atual_ms = position_ms + (agora - server_timestamp) * speed * 1000 (só se is_playing)"""
    room = models.OneToOneField(Room, on_delete=models.CASCADE, related_name='playback_state')
    track = models.ForeignKey(
        'tracks.Track', null=True, blank=True, on_delete=models.SET_NULL
    )
    position_ms = models.IntegerField(default=0)
    is_playing = models.BooleanField(default=False)

    # ajustes de áudio, aplicados client-side via Web Audio API
    speed = models.FloatField(default=1.0)            # 0.5 - 2.0
    pitch_semitones = models.FloatField(default=0.0)  # -12 a +12
    varispeed = models.BooleanField(default=True)

    # quem pode mandar comandos de transporte agora (além do host, que sempre pode).
    # controlado via "Pedir controle" / concessão do host.
    controller = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True,
        on_delete=models.SET_NULL, related_name='controlled_rooms',
    )

    # Conexões WebSocket ativas; em 0, a reprodução é pausada automaticamente.
    active_connections = models.PositiveIntegerField(default=0)

    # modo aleatório — só o host pode ligar/desligar (ver consumers.py)
    shuffle = models.BooleanField(default=False)

    server_timestamp = models.DateTimeField(auto_now=True)

    # Valores de fábrica do som, usados quando a sala esvazia, quando alguém entra numa sala vazia e nos testes.
    DEFAULT_SPEED = 1.0
    DEFAULT_PITCH = 0.0
    # varispeed vem ligado: mexer na velocidade muda o tom junto, como
    # numa fita. Desligar é que é a escolha consciente.
    DEFAULT_VARISPEED = True

    def freeze_position(self):
        """Crava em position_ms a posição real de agora; chamar antes de pausar, mudar speed ou resetar."""
        if not self.is_playing:
            return
        from django.utils import timezone as _tz
        elapsed_ms = (_tz.now() - self.server_timestamp).total_seconds() * 1000 * self.speed
        self.position_ms = max(0, int(self.position_ms + elapsed_ms))

    def reset_sound_settings(self):
        """Devolve speed/pitch/controle ao padrão sem mexer em track_id/position_ms.
        Retorna True se algo mudou."""
        changed = (
            self.speed != self.DEFAULT_SPEED
            or self.pitch_semitones != self.DEFAULT_PITCH
            or self.varispeed != self.DEFAULT_VARISPEED
            or self.controller_id is not None
        )
        self.freeze_position()
        self.speed = self.DEFAULT_SPEED
        self.pitch_semitones = self.DEFAULT_PITCH
        self.varispeed = self.DEFAULT_VARISPEED
        self.controller_id = None
        return changed

    def __str__(self):
        return f'PlaybackState<{self.room_id}>'

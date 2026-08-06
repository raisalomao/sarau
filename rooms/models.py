import secrets
import uuid

from django.conf import settings
from django.db import models

# sem caracteres ambíguos (0/O, 1/I) pra facilitar digitar o código de convite
CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

# Teto do limite de convidados. Não é um número mágico: acima disso a
# sincronização por WebSocket deixa de ser confortável num processo só, e o
# controle na interface (um slider) perde a precisão.
MAX_GUEST_LIMIT = 100


# Os modelos do Studio têm um campo chamado `settings` (a receita em JSON),
# e dentro do corpo da classe esse nome passa a valer no lugar do
# `django.conf.settings` importado acima — `settings.AUTH_USER_MODEL` virava
# um AttributeError num JSONField. Um apelido de módulo resolve sem
# depender da ordem em que os campos são declarados.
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

    # --- regras da sala (modal de configurações) -------------------------
    # Quantos CONVIDADOS cabem, sem contar o host — é assim que a pessoa
    # pensa ("convidei 10"), e evita a dúvida de se ela mesma ocupa uma vaga.
    guest_limit = models.PositiveIntegerField(default=MAX_GUEST_LIMIT)

    # Teto de faixas na sala. Nulo = sem teto: o campo é opcional de
    # propósito, e 0 significaria "nenhuma faixa", que é outra coisa.
    track_limit = models.PositiveIntegerField(null=True, blank=True)

    # Sem isto, só quem subiu a faixa (ou o host) pode removê-la.
    guests_can_delete_tracks = models.BooleanField(default=False)

    # Libera a compensação manual de atraso apenas no aparelho do convidado.
    guests_can_adjust_sync = models.BooleanField(default=False)

    # "Permitir exportar faixas": ligado, qualquer pessoa da sala baixa o
    # arquivo de qualquer faixa. Desligado, só o host — quem subiu já tem
    # o arquivo, então o que isto controla é o acesso ao dos OUTROS.
    guests_can_export_tracks = models.BooleanField(default=False)

    # "Permitir renomear faixas": ligado, qualquer pessoa da sala muda o
    # título de qualquer faixa (o nome é da sala, não do arquivo).
    guests_can_rename_tracks = models.BooleanField(default=False)

    # "Permitir substituir faixas": ligado, qualquer pessoa da sala arrasta
    # uma música por cima de outra e troca o ARQUIVO dela.
    #
    # É separada da colaboração de studio de propósito, mesmo as duas
    # trocando os bytes de uma faixa: no Studio a pessoa entra, ouve, edita
    # e confirma num botão "Salvar"; aqui é um gesto de meio segundo que
    # descarta a gravação de outra pessoa. Quem topa a primeira não
    # necessariamente topa a segunda.
    guests_can_replace_tracks = models.BooleanField(default=False)

    # "Permitir colaboração de studio": ligado, qualquer pessoa da sala pode
    # abrir o Studio e mexer em qualquer faixa (gravar por cima, cortar,
    # aplicar efeitos). Desligado, a aba "Studio" só existe pro host — que
    # enxerga a aba sempre, independente deste valor.
    studio_collab_enabled = models.BooleanField(default=False)

    # "Deixar as pessoas mudarem o som": ligado, qualquer pessoa da sala
    # troca a faixa que está tocando (clicar numa música, avançar, voltar).
    # Desligado, só o host (e quem recebeu o controle) troca — os outros
    # continuam SUBINDO músicas e enfileirando, só não passam a faixa.
    #
    # Nasce LIGADA, ao contrário das outras permissões: pular faixa sempre
    # foi liberado pra qualquer membro, e uma sala que já existia não pode
    # amanhecer com os convidados travados sem o host ter pedido.
    guests_can_change_tracks = models.BooleanField(default=True)

    # "Mostrar capa": desligado, a sala esconde a capa grande da lateral
    # (a miniatura do player flutuante continua, senão o tocador fica sem
    # referência visual nenhuma).
    show_cover = models.BooleanField(default=True)

    # "Aura Music Sync": a auréola de cor que respira atrás da capa,
    # tirada da tonalidade, do andamento e da energia do que está tocando
    # (ver static/js/audio/ambient.js). Nasce LIGADA — é como a sala foi
    # desenhada — mas é um efeito de movimento contínuo, e quem prefere um
    # fundo parado (ou está numa máquina fraca) precisa de um interruptor.
    # É regra da sala, como "Mostrar capa": vale pra todo mundo nela.
    aura_music_sync = models.BooleanField(default=True)

    # "Mostrar ícone dos participantes": o avatar com as iniciais de quem
    # subiu cada faixa, ao lado do menu dela. Desligado, a lista fica só
    # com número, título e data. É regra da sala, como "Mostrar capa".
    show_uploader_avatars = models.BooleanField(default=True)

    # capa em uso agora. É um ponteiro pro histórico (RoomCover) em vez de
    # um ImageField direto: assim trocar a capa não destrói a anterior e o
    # seletor consegue oferecer "as últimas usadas nesta sala".
    # SET_NULL: apagar uma imagem do histórico devolve a sala pro gradiente,
    # nunca apaga a sala junto.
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
        """URL da capa atual, ou None quando a sala ainda usa o gradiente.

        Tolera arquivo sumido do storage (`.url` estoura ValueError quando o
        FileField está vazio) — uma capa quebrada não pode derrubar a página
        inteira da sala.
        """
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
    """Quem está com a sala ABERTA agora.

    Diferente de `RoomMembership`, que é quem já entrou alguma vez, e do
    contador `PlaybackState.active_connections`, que conta CONEXÕES — duas
    abas da mesma pessoa somavam dois. Aqui a linha é por conexão
    (`channel_name` é único), mas a contagem que interessa é de usuários
    distintos.

    Fica no banco, e não na memória do processo, porque com mais de um
    worker cada um enxergaria só as próprias conexões.
    """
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
    """Uma faixa marcada pra tocar a seguir.

    Por que é uma tabela separada de `RoomTrack`
    --------------------------------------------
    `RoomTrack` é a BIBLIOTECA da sala: a lista de faixas, na ordem que as
    pessoas escolheram. "Adicionar à fila" não deveria mexer nessa ordem —
    antes mexia, e escolher a próxima música bagunçava a lista inteira pra
    todo mundo.

    São duas coisas diferentes, então são duas tabelas:

      RoomTrack     o que a sala TEM        (ordem estável)
      QueuedTrack   o que vem A SEGUIR      (some conforme toca)

    Uma faixa pode entrar na fila mais de uma vez — daí não haver
    `unique_together` com a faixa.
    """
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
    """Uma imagem que já foi capa desta sala.

    O histórico existe por causa do seletor de capa: ele mostra as últimas
    imagens usadas na sala (incluindo a atual) pra dar um clique só de volta
    numa capa antiga. `HISTORY_LIMIT` limita quantas ficam guardadas — o
    resto é apagado do disco junto com a linha (ver `prune_history`).
    """
    HISTORY_LIMIT = 8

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
        """Apaga as capas mais antigas que passaram do limite do histórico.

        `keep_ids` protege a capa em uso: mesmo velha, ela nunca sai.
        """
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
    """As mudanças de Studio feitas sobre UMA faixa dentro de UMA sala.

    Por que (sala, faixa) e não só a faixa
    --------------------------------------
    O arquivo original nunca é reescrito: a mesma faixa pode estar em duas
    salas e cada uma tem o seu próprio sarau por cima. Editar no Studio é
    guardar uma *receita* — corte, ganho, efeitos e as camadas gravadas —
    que o navegador aplica na hora de tocar. Apagar a sessão devolve a
    faixa ao que ela sempre foi.

    `settings` guarda a receita da faixa-base mais os ajustes de
    reprodução que o "Salvar" leva junto:

        {
          "speed": 1.25, "pitch_semitones": 3.9, "varispeed": true,
          "base": {
            "gain": 1.0, "muted": false,
            "trim_start_ms": 0, "trim_end_ms": null,
            "fx": {"compression": {...}, "delay": {...}, "reverb": {...}}
          }
        }

    Tudo que entra aqui passa por `rooms.services.studio.sanitize_session`: é JSON
    vindo do navegador, então nenhuma chave é gravada sem ser reconhecida
    e nenhum número sem ser limitado.
    """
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
    """Uma camada gravada por cima da faixa (o "overdub").

    O áudio é um arquivo de verdade, enviado pelo navegador logo depois da
    gravação — daí ser uma tabela, e não mais um pedaço do JSON da sessão.
    `offset_ms` é onde a camada entra na linha do tempo da faixa-base, e
    `settings` tem o mesmo formato do bloco "base" da sessão (corte, ganho,
    mudo e efeitos), porque compressão/delay/reverb valem por CAMADA — é o
    ponto do Studio: o efeito pega só na faixa selecionada.
    """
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
    """Quem está com o Studio de uma faixa ABERTO agora.

    Duas pessoas editando a mesma faixa ao mesmo tempo terminava com uma
    apagando o trabalho da outra: o "Salvar" regrava o arquivo, e quem
    salvasse por último ganhava. A trava diz a quem chega depois quem está
    editando, e o servidor recusa gravação/salvamento de quem não a tem.

    Não há "soltar" garantido — a aba pode fechar sem avisar —, então a
    trava vale enquanto o dono renova (`heartbeat_at`) e caduca sozinha
    depois de `TTL_SECONDS` sem sinal.
    """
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


class PlaybackState(models.Model):
    """
    Estado único de reprodução por sala. É a fonte da verdade que todos
    os clients usam para calcular a posição atual da faixa.

    posição_atual_ms = position_ms + (agora - server_timestamp) * speed * 1000
    (somado apenas quando is_playing = True)
    """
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

    # quantas conexões WebSocket ativas existem nessa sala agora. Quando
    # chega a 0 (todo mundo saiu), a reprodução é pausada automaticamente
    # — senão, quem voltar depois vê a faixa "tocando do nada" a partir de
    # um is_playing=True que ficou gravado desde que o último saiu.
    active_connections = models.PositiveIntegerField(default=0)

    # modo aleatório — só o host pode ligar/desligar (ver consumers.py)
    shuffle = models.BooleanField(default=False)

    server_timestamp = models.DateTimeField(auto_now=True)

    # valores "de fábrica" das configurações de som da sala. Ficam aqui
    # (e não espalhados pelo consumer) porque três lugares diferentes
    # precisam voltar pra eles: quando o último ouvinte sai, quando
    # alguém entra numa sala que estava vazia, e nos testes.
    DEFAULT_SPEED = 1.0
    DEFAULT_PITCH = 0.0
    # varispeed vem ligado: mexer na velocidade muda o tom junto, como
    # numa fita. Desligar é que é a escolha consciente.
    DEFAULT_VARISPEED = True

    def freeze_position(self):
        """Crava em position_ms a posição real de agora. Precisa ser
        chamado antes de qualquer mudança que rebobine o "relógio" da
        faixa (pausar, mudar speed, resetar), senão o client recalcula a
        posição a partir de uma baseline velha e a faixa parece voltar
        pro início."""
        if not self.is_playing:
            return
        from django.utils import timezone as _tz
        elapsed_ms = (_tz.now() - self.server_timestamp).total_seconds() * 1000 * self.speed
        self.position_ms = max(0, int(self.position_ms + elapsed_ms))

    def reset_sound_settings(self):
        """Devolve speed/pitch/controle ao padrão. As configurações de som
        são de sessão: não sobrevivem a uma sala esvaziada.
        Não mexe em track_id/position_ms — a sala volta de onde parou.
        Retorna True se algo mudou de fato."""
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

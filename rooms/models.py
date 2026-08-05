import secrets
import uuid

from django.conf import settings
from django.db import models

# sem caracteres ambíguos (0/O, 1/I) pra facilitar digitar o código de convite
CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'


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

    def save(self, *args, **kwargs):
        if not self.code:
            code = generate_room_code()
            while Room.objects.filter(code=code).exists():
                code = generate_room_code()
            self.code = code
        super().save(*args, **kwargs)

    def __str__(self):
        return f'{self.name} ({self.id})'


class RoomMembership(models.Model):
    """Relação entre usuário e sala (quem está/esteve na sala)."""
    room = models.ForeignKey(Room, on_delete=models.CASCADE, related_name='memberships')
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    joined_at = models.DateTimeField(auto_now_add=True)
    is_host = models.BooleanField(default=False)

    class Meta:
        unique_together = ('room', 'user')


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

    def __str__(self):
        return f'{self.track} @ {self.room}'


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

    def __str__(self):
        return f'PlaybackState<{self.room_id}>'

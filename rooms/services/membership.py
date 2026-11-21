"""Regras de entrada e capacidade da sala."""
from rooms.models import RoomMembership

def sala_esta_cheia(room, user):
    """Diz se `user` esbarra no limite de convidados; host e membros atuais nunca são barrados."""
    if user.id == room.host_id:
        return False
    if RoomMembership.objects.filter(room=room, user=user).exists():
        return False

    convidados = RoomMembership.objects.filter(room=room).exclude(user_id=room.host_id).count()
    return convidados >= room.guest_limit



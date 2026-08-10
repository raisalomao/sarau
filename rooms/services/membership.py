"""Regras de entrada e capacidade da sala."""
from rooms.models import RoomMembership

def sala_esta_cheia(room, user):
    """Diz se `user` esbarraria no limite de convidados da sala.

    O host nunca conta e nunca é barrado: o limite é sobre CONVIDADOS, e
    trancar o dono pra fora da própria sala seria absurdo. Quem já é membro
    também passa — o limite vale pra entrar, não pra voltar.
    """
    if user.id == room.host_id:
        return False
    if RoomMembership.objects.filter(room=room, user=user).exists():
        return False

    convidados = RoomMembership.objects.filter(room=room).exclude(user_id=room.host_id).count()
    return convidados >= room.guest_limit



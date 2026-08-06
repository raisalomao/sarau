"""Pontos de entrada HTTP usados pelas rotas do projeto."""
from .pages import home, room_detail, room_qrcode
from .rooms import RoomViewSet

__all__ = ["home", "room_detail", "room_qrcode", "RoomViewSet"]

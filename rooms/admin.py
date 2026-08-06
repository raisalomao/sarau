from django.contrib import admin

from .models import (
    PlaybackState, Room, RoomMembership, RoomTrack, StudioEditLock, StudioLayer, StudioSession,
)

admin.site.register(Room)
admin.site.register(RoomMembership)
admin.site.register(RoomTrack)
admin.site.register(PlaybackState)
admin.site.register(StudioSession)
admin.site.register(StudioLayer)
admin.site.register(StudioEditLock)

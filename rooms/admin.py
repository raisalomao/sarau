from django.contrib import admin

from .models import PlaybackState, Room, RoomMembership, RoomTrack

admin.site.register(Room)
admin.site.register(RoomMembership)
admin.site.register(RoomTrack)
admin.site.register(PlaybackState)

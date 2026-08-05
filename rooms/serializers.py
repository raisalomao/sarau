from rest_framework import serializers

from .models import PlaybackState, Room, RoomMembership, RoomTrack


class PlaybackStateSerializer(serializers.ModelSerializer):
    class Meta:
        model = PlaybackState
        fields = ['track', 'position_ms', 'is_playing', 'speed', 'pitch_semitones', 'server_timestamp']


class RoomSerializer(serializers.ModelSerializer):
    host = serializers.ReadOnlyField(source='host.username')
    member_count = serializers.SerializerMethodField()

    class Meta:
        model = Room
        fields = ['id', 'name', 'code', 'host', 'is_public', 'is_pinned', 'created_at', 'member_count']
        read_only_fields = ['id', 'code', 'host', 'created_at']

    def get_member_count(self, obj):
        return obj.memberships.count()

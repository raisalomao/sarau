from rest_framework import serializers

from .models import MAX_GUEST_LIMIT, PlaybackState, Room, RoomMembership, RoomTrack


class PlaybackStateSerializer(serializers.ModelSerializer):
    class Meta:
        model = PlaybackState
        fields = ['track', 'position_ms', 'is_playing', 'speed', 'pitch_semitones', 'varispeed', 'server_timestamp']


class RoomSerializer(serializers.ModelSerializer):
    host = serializers.ReadOnlyField(source='host.username')
    member_count = serializers.SerializerMethodField()
    # a capa é trocada pela action `cover` (upload multipart / reuso do
    # histórico), nunca por PATCH direto no id
    cover_url = serializers.ReadOnlyField()

    class Meta:
        model = Room
        fields = [
            'id', 'name', 'code', 'host', 'is_public', 'is_pinned',
            'created_at', 'member_count', 'cover_url',
            'guest_limit', 'track_limit', 'guests_can_delete_tracks',
            'guests_can_adjust_sync',
            'studio_collab_enabled', 'show_cover', 'aura_music_sync',
            'guests_can_export_tracks', 'guests_can_rename_tracks',
            'guests_can_replace_tracks', 'guests_can_change_tracks',
            'show_uploader_avatars',
        ]
        read_only_fields = ['id', 'code', 'host', 'created_at']

    def get_member_count(self, obj):
        return obj.memberships.count()

    def validate_guest_limit(self, valor):
        if not (1 <= valor <= MAX_GUEST_LIMIT):
            raise serializers.ValidationError(
                f'o limite de convidados vai de 1 a {MAX_GUEST_LIMIT}.')
        return valor

    def validate_track_limit(self, valor):
        # nulo é "sem teto"; zero seria "nenhuma faixa", que é outra coisa
        if valor is not None and valor < 1:
            raise serializers.ValidationError('o limite de faixas precisa ser pelo menos 1.')
        return valor

    def validate(self, dados):
        """Um limite abaixo de quem já está na sala deixaria a sala em
        estado inválido — ninguém é expulso, mas ninguém mais entra e o
        número na tela fica maior que o teto."""
        sala = self.instance
        if sala is None:
            return dados

        limite = dados.get('guest_limit')
        if limite is not None:
            convidados = sala.memberships.exclude(user_id=sala.host_id).count()
            if limite < convidados:
                raise serializers.ValidationError({
                    'guest_limit': f'a sala já tem {convidados} convidado(s). '
                                   'Remova alguém antes de baixar o limite.'
                })

        teto = dados.get('track_limit', serializers.empty)
        if teto not in (serializers.empty, None):
            faixas = sala.room_tracks.count()
            if teto < faixas:
                raise serializers.ValidationError({
                    'track_limit': f'a sala já tem {faixas} faixa(s). '
                                   'Remova algumas antes de baixar o limite.'
                })

        return dados

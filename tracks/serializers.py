from rest_framework import serializers

from .models import StemJob, Track


class TrackSerializer(serializers.ModelSerializer):
    uploader = serializers.ReadOnlyField(source='uploader.username')

    class Meta:
        model = Track
        fields = [
            'id', 'uploader', 'file', 'title', 'artist',
            'duration_ms', 'waveform_json', 'status', 'created_at',
        ]
        read_only_fields = ['uploader', 'artist', 'duration_ms', 'waveform_json', 'status', 'created_at']


class StemJobSerializer(serializers.ModelSerializer):
    zip_url = serializers.SerializerMethodField()

    class Meta:
        model = StemJob
        fields = ['id', 'track', 'status', 'zip_url', 'error_message', 'created_at', 'updated_at']
        read_only_fields = fields

    def get_zip_url(self, obj):
        if not obj.zip_file:
            return None
        request = self.context.get('request')
        url = obj.zip_file.url
        return request.build_absolute_uri(url) if request else url

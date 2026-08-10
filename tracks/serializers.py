from rest_framework import serializers

from .models import StemJob, Track


class TrackSerializer(serializers.ModelSerializer):
    uploader = serializers.ReadOnlyField(source='uploader.username')

    class Meta:
        model = Track
        fields = [
            'id', 'uploader', 'file', 'title', 'artist', 'genre',
            'duration_ms', 'waveform_json', 'status', 'created_at',
        ]
        read_only_fields = ['uploader', 'artist', 'genre', 'duration_ms', 'waveform_json', 'status', 'created_at']


class StemJobSerializer(serializers.ModelSerializer):
    zip_url = serializers.SerializerMethodField()
    track_title = serializers.CharField(source='track.title', read_only=True)

    class Meta:
        model = StemJob
        fields = ['id', 'track', 'track_title', 'status', 'zip_url', 'error_message', 'created_at', 'updated_at']
        read_only_fields = fields

    def get_zip_url(self, obj):
        if not obj.zip_file:
            return None
        # passa pela view de download, que entrega o arquivo com o nome
        # da faixa (`<título> [stems].zip`) em vez do nome que ele tem no disco
        from django.urls import reverse
        request = self.context.get('request')
        url = reverse('stem-job-download', args=[obj.pk])
        return request.build_absolute_uri(url) if request else url

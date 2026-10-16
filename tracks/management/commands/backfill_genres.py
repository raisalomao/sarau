from django.core.management.base import BaseCommand
from mutagen import File, MutagenError

from tracks.genres import genre_from_audio
from tracks.models import Track


class Command(BaseCommand):
    help = 'Importa gêneros das tags das faixas existentes, preservando os demais dados.'

    def handle(self, **options):
        updated = 0
        for track in Track.objects.filter(genre='').iterator():
            try:
                genre = genre_from_audio(File(track.file.path, easy=True))
            except (OSError, ValueError, TypeError, MutagenError):
                continue
            if genre:
                updated += Track.objects.filter(pk=track.pk, genre='').update(genre=genre)
        self.stdout.write(f'{updated} faixa(s) com gênero importado.')

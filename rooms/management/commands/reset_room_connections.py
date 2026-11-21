from django.core.management.base import BaseCommand

from rooms.models import PlaybackState, RoomPresence


class Command(BaseCommand):
    help = (
        'Zera o contador de conexões WebSocket ativas de todas as salas. '
        'Rode no start do deploy quando houver mais de um processo web '
        '(nesse caso, exporte SARAU_SKIP_CONNECTION_RESET=1 pra evitar que '
        'cada processo faça o reset por conta própria).'
    )

    def handle(self, *args, **options):
        updated = PlaybackState.objects.exclude(active_connections=0).update(
            active_connections=0, is_playing=False
        )
        # Presenças que sobraram são de conexões mortas (processo derrubado sem `disconnect`).
        fantasmas, _ = RoomPresence.objects.all().delete()

        self.stdout.write(self.style.SUCCESS(
            f'{updated} sala(s) resetada(s), {fantasmas} presença(s) órfã(s) removida(s).'))

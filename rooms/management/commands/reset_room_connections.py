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
        # as linhas de presença são de conexões que já morreram: um processo
        # derrubado no soco não roda `disconnect` e deixa gente "conectada"
        # pra sempre no contador da sala
        fantasmas, _ = RoomPresence.objects.all().delete()

        self.stdout.write(self.style.SUCCESS(
            f'{updated} sala(s) resetada(s), {fantasmas} presença(s) órfã(s) removida(s).'))

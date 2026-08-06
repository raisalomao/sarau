import logging
import sys
import warnings  # <-- Import do módulo nativo

from django.apps import AppConfig

logger = logging.getLogger('sarau')

# comandos que não devem tocar no banco na subida (o banco pode nem existir)
_SKIP_COMMANDS = {
    'migrate', 'makemigrations', 'collectstatic', 'test', 'shell',
    'createsuperuser', 'dumpdata', 'loaddata', 'check', 'showmigrations',
}


class RoomsConfig(AppConfig):
    name = 'rooms'

    def ready(self):
        """Zera o contador de conexões ativas na subida do processo.

        `active_connections` é o que decide se a sala continua tocando
        quando alguém entra. Se o servidor cair com gente conectada, o
        contador fica preso num número > 0 e a sala nunca mais pausa
        sozinha — e quem entrasse depois pegaria uma faixa "tocando do
        nada" a partir de um timestamp velho. Ninguém está conectado logo
        depois de um restart, então o valor correto aqui é sempre 0.

        Obs.: com vários processos web (gunicorn/daphne com workers), o
        reset deve ser feito uma vez no deploy, não por processo — nesse
        caso rode `python manage.py reset_room_connections` no start e
        exporte SARAU_SKIP_CONNECTION_RESET=1.
        """
        import os

        if os.environ.get('SARAU_SKIP_CONNECTION_RESET'):
            return
        if len(sys.argv) > 1 and sys.argv[1] in _SKIP_COMMANDS:
            return

        try:
            from .models import PlaybackState, RoomPresence

            # Envolvemos a query para o Django ignorar o RuntimeWarning apenas aqui
            with warnings.catch_warnings():
                warnings.simplefilter("ignore", category=RuntimeWarning)

                stale = PlaybackState.objects.exclude(active_connections=0).update(
                    active_connections=0, is_playing=False
                )
                # presenças de conexões que morreram junto com o processo:
                # sem isso a sala mostraria gente ouvindo que já foi embora
                RoomPresence.objects.all().delete()

            if stale:
                logger.info('Reset de %s sala(s) com conexões penduradas de um processo anterior.', stale)
        except Exception:
            # banco ainda não migrado / indisponível: não impede o boot
            pass
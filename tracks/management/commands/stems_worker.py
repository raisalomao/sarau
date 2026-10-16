from django.conf import settings
from django.core.management.base import BaseCommand


class Command(BaseCommand):
    help = 'Inicia worker de stems com o modelo já carregado (uma inferência por vez).'

    def handle(self, *args, **options):
        from sarau_project.celery import app
        from tracks.stem_engine import warm_stem_model

        self.stdout.write('Preparando o separador antes de receber pedidos…')
        info = warm_stem_model()
        self.stdout.write(self.style.SUCCESS(
            f"Modelo {info['model']} pronto em {info['device']}. Fila: {settings.SARAU_STEMS_QUEUE}"))
        # Mesmo processo: um comando separado de aquecimento perderia o cache.
        app.worker_main(['worker', '--pool=solo', '--concurrency=1',
                         '--queues', settings.SARAU_STEMS_QUEUE,
                         '--hostname=stems@%h', '--loglevel=INFO'])

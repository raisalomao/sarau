"""
Diz se o `db.sqlite3` está íntegro.

Existe porque o sintoma de um banco corrompido não parece um problema de
banco: o upload devolve 500, a sala não carrega, e a mensagem
(`database disk image is malformed`) fica escondida no log. Rodar isto
responde em um segundo se o problema é esse.

    python manage.py checar_banco
"""
from django.core.management.base import BaseCommand
from django.db import DatabaseError, connection

MAX_PROBLEMAS = 15


class Command(BaseCommand):
    help = 'Verifica a integridade do banco SQLite.'

    def handle(self, *args, **opcoes):
        if connection.vendor != 'sqlite':
            self.stdout.write('Este comando só vale pra SQLite; '
                              f'o banco atual é {connection.vendor}.')
            return

        caminho = connection.settings_dict['NAME']
        self.stdout.write(f'Banco: {caminho}\n')

        try:
            with connection.cursor() as cur:
                cur.execute('PRAGMA integrity_check')
                problemas = [linha[0] for linha in cur.fetchall()]
        except DatabaseError as erro:
            # o Django embrulha o sqlite3.DatabaseError no dele; pegar só o
            # de baixo deixaria o traceback vazar em cima do diagnóstico
            self._corrompido([str(erro)])
            return

        if problemas == ['ok']:
            self.stdout.write(self.style.SUCCESS('Íntegro.'))
            return

        self._corrompido(problemas)

    def _corrompido(self, problemas):
        self.stdout.write(self.style.ERROR('CORROMPIDO.\n'))
        for problema in problemas[:MAX_PROBLEMAS]:
            self.stdout.write(f'  {problema}')
        if len(problemas) > MAX_PROBLEMAS:
            self.stdout.write(f'  ... e mais {len(problemas) - MAX_PROBLEMAS}')

        self.stdout.write(
            '\nPra recuperar o que ainda dá:\n'
            '  1. pare o servidor\n'
            '  2. ren db.sqlite3 db_corrompido.sqlite3   (mv, no Linux/macOS)\n'
            '  3. python manage.py migrate\n'
            '  4. python manage.py recuperar_banco --origem db_corrompido.sqlite3\n'
            '\nSQLite não convive bem com pasta sincronizada (OneDrive, Dropbox,\n'
            'Google Drive): o sync copia o arquivo no meio de uma escrita. Se o\n'
            'projeto estiver dentro de uma dessas pastas, vale movê-lo pra fora.'
        )

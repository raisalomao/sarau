"""Regressões de database."""
import tempfile

from django.contrib.auth import get_user_model
from django.test import TestCase
from rooms.models import Room


User = get_user_model()


class RecuperacaoDeBancoTests(TestCase):
    """Os comandos de diagnóstico e recuperação existem porque um banco
    corrompido não se anuncia: o sintoma é 500 no upload."""

    def test_os_comandos_estao_registrados(self):
        from django.core.management import get_commands

        comandos = get_commands()
        self.assertIn('checar_banco', comandos)
        self.assertIn('recuperar_banco', comandos)

    def test_checar_banco_aprova_um_banco_saudavel(self):
        from io import StringIO

        from django.core.management import call_command

        saida = StringIO()
        call_command('checar_banco', stdout=saida)
        self.assertIn('Íntegro', saida.getvalue())

    def test_recuperar_banco_recusa_origem_inexistente(self):
        from django.core.management import call_command
        from django.core.management.base import CommandError

        with self.assertRaises(CommandError):
            call_command('recuperar_banco', origem='nao_existe.sqlite3')

    def test_recuperar_banco_traz_as_linhas_de_volta(self):
        """Ensaia o caminho inteiro com um banco intacto: se a cópia não
        funciona no caso fácil, não vai funcionar no corrompido.

        O banco de origem é montado a partir do schema REAL, não de uma
        tabela inventada — a diferença de colunas obrigatórias é justamente
        o que faria a cópia falhar em silêncio.
        """
        import sqlite3
        import tempfile
        from io import StringIO
        from pathlib import Path as P

        from django.core.management import call_command
        from django.db import connection

        dono = User.objects.create_user('dono_recuperado', password='x')
        sala = Room.objects.create(name='Sala Recuperada', host=dono)

        with connection.cursor() as cur:
            cur.execute('PRAGMA table_info(rooms_room)')
            colunas = [linha[1] for linha in cur.fetchall()]
            lista = ', '.join(f'"{c}"' for c in colunas)
            cur.execute(f'select {lista} from rooms_room where name = %s', [sala.name])
            linha = cur.fetchone()
            cur.execute('select sql from sqlite_master where name = %s', ['rooms_room'])
            schema = cur.fetchone()[0]

        origem = P(tempfile.mkdtemp()) / 'origem.sqlite3'
        con = sqlite3.connect(origem)
        con.execute(schema)
        con.execute(f'insert into rooms_room ({lista}) values '
                    f'({", ".join("?" for _ in colunas)})', list(linha))
        con.commit()
        con.close()

        # some com ela do banco atual: é o que a recuperação tem de desfazer
        Room.objects.filter(id=sala.id).delete()
        self.assertFalse(Room.objects.filter(name='Sala Recuperada').exists())

        saida = StringIO()
        call_command('recuperar_banco', origem=str(origem), stdout=saida)

        self.assertTrue(Room.objects.filter(name='Sala Recuperada').exists(),
                        f'a sala não voltou. Saída:\n{saida.getvalue()}')
        self.assertIn('recuperadas', saida.getvalue())

    def test_recuperar_banco_nao_duplica_o_que_ja_existe(self):
        """Rodar duas vezes tem de ser inofensivo — quem está recuperando
        dados costuma repetir o comando."""
        import sqlite3
        import tempfile
        from io import StringIO
        from pathlib import Path as P

        from django.core.management import call_command
        from django.db import connection

        dono = User.objects.create_user('dono2', password='x')
        sala = Room.objects.create(name='Sala Duplicada', host=dono)

        with connection.cursor() as cur:
            cur.execute('PRAGMA table_info(rooms_room)')
            colunas = [linha[1] for linha in cur.fetchall()]
            lista = ', '.join(f'"{c}"' for c in colunas)
            cur.execute(f'select {lista} from rooms_room where name = %s', [sala.name])
            linha = cur.fetchone()
            cur.execute('select sql from sqlite_master where name = %s', ['rooms_room'])
            schema = cur.fetchone()[0]

        origem = P(tempfile.mkdtemp()) / 'origem.sqlite3'
        con = sqlite3.connect(origem)
        con.execute(schema)
        con.execute(f'insert into rooms_room ({lista}) values '
                    f'({", ".join("?" for _ in colunas)})', list(linha))
        con.commit()
        con.close()

        for _ in range(2):
            call_command('recuperar_banco', origem=str(origem), stdout=StringIO())

        self.assertEqual(Room.objects.filter(name='Sala Duplicada').count(), 1)




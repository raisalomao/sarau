"""
Recupera o que ainda é legível de um `db.sqlite3` corrompido.

Quando usar
-----------
Quando o Django começa a devolver 500 com
`sqlite3.DatabaseError: database disk image is malformed`. Dá pra
confirmar antes com:

    python manage.py checar_banco

Como usar
---------
1. Pare o servidor.
2. Guarde o banco quebrado e crie um novo, vazio:

       ren db.sqlite3 db_corrompido.sqlite3     (Windows)
       mv  db.sqlite3 db_corrompido.sqlite3     (Linux/macOS)
       python manage.py migrate

3. Traga de volta o que der:

       python manage.py recuperar_banco --origem db_corrompido.sqlite3

O comando copia tabela por tabela, linha por linha, PULANDO o que estiver
ilegível — a alternativa (um dump inteiro) falha por completo assim que
esbarra na primeira página corrompida, e aí não se salva nada.

Por que um banco corrompe
-------------------------
SQLite não gosta de pasta sincronizada. OneDrive, Dropbox e Google Drive
copiam o arquivo no meio de uma escrita, e o `-wal` fica fora de sincronia
com o `.db`. Se o projeto estiver dentro de uma dessas pastas, vale mover
o banco pra fora (ou o projeto inteiro).
"""
import sqlite3
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError
from django.db import DatabaseError, connection

# ordem importa: quem é referenciado entra antes de quem referencia
ORDEM_SUGERIDA = [
    'auth_user',
    'auth_group',
    'django_content_type',
    'rooms_room',
    'rooms_roomcover',
    'rooms_roommembership',
    'rooms_playbackstate',
    'tracks_track',
    'rooms_roomtrack',
    'tracks_stemjob',
]


class Command(BaseCommand):
    help = 'Copia para o banco atual o que ainda for legível de um SQLite corrompido.'

    def add_arguments(self, parser):
        parser.add_argument('--origem', required=True,
                            help='caminho do banco corrompido (ex: db_corrompido.sqlite3)')
        parser.add_argument('--dry-run', action='store_true',
                            help='só conta o que daria pra recuperar, sem gravar nada')
        parser.add_argument('--anexar-em', metavar='ROOM_ID',
                            help='depois de recuperar, põe na fila desta sala toda faixa '
                                 'que ficou sem sala (ver aviso sobre rooms_roomtrack)')

    def handle(self, *args, **opcoes):
        origem = Path(opcoes['origem'])
        if not origem.exists():
            raise CommandError(f'não achei {origem}')

        if connection.vendor != 'sqlite':
            raise CommandError('este comando é específico do SQLite.')

        velho = sqlite3.connect(f'file:{origem}?mode=ro', uri=True)
        velho.row_factory = sqlite3.Row

        tabelas = self._tabelas_do_destino()
        ordem = [t for t in ORDEM_SUGERIDA if t in tabelas]
        ordem += sorted(t for t in tabelas if t not in ORDEM_SUGERIDA)

        total_ok = 0
        total_perdido = 0

        for tabela in ordem:
            ok, perdidas = self._copia_tabela(velho, tabela, opcoes['dry_run'])
            if ok or perdidas:
                marca = self.style.WARNING('!') if perdidas else ' '
                self.stdout.write(f'  {marca} {tabela:32} {ok:>5} recuperadas'
                                  + (f', {perdidas} perdidas' if perdidas else ''))
            total_ok += ok
            total_perdido += perdidas

        velho.close()

        self.stdout.write('')
        if opcoes['dry_run']:
            self.stdout.write(f'{total_ok} linhas seriam recuperadas '
                              f'({total_perdido} ilegíveis). Nada foi gravado.')
            return

        self.stdout.write(self.style.SUCCESS(f'{total_ok} linhas recuperadas.'))
        if total_perdido:
            self.stdout.write(self.style.WARNING(
                f'{total_perdido} linhas estavam ilegíveis e ficaram para trás.'))
        self._avisa_sobre_fila(opcoes.get('anexar_em'))

        self.stdout.write(
            'Confira a sala no navegador. Arquivos de áudio e capas continuam '
            'em media/ — só o registro no banco pode ter se perdido.')

    def _avisa_sobre_fila(self, room_id):
        """A fila (`rooms_roomtrack`) é só o vínculo entre faixa e sala, sem
        nada além disso — quando a página dela se perde, não há de onde
        deduzir a ordem. As faixas em si continuam inteiras, então dá pra
        remontar a fila de uma vez."""
        from rooms.models import Room, RoomTrack
        from tracks.models import Track

        orfas = Track.objects.exclude(id__in=RoomTrack.objects.values('track_id'))
        quantidade = orfas.count()
        if not quantidade:
            return

        if not room_id:
            self.stdout.write(self.style.WARNING(
                f'\n{quantidade} faixa(s) ficaram sem sala: o vínculo faixa->sala '
                'estava numa parte ilegível do arquivo.\n'
                'Pra jogar todas na fila de uma sala:\n'
                '  python manage.py recuperar_banco --origem <arquivo> --anexar-em <id-da-sala>'))
            return

        sala = Room.objects.filter(id=room_id).first()
        if not sala:
            self.stdout.write(self.style.ERROR(f'sala {room_id} não existe no banco novo.'))
            return

        posicao = (RoomTrack.objects.filter(room=sala).count())
        for faixa in orfas.order_by('created_at', 'id'):
            RoomTrack.objects.create(room=sala, track=faixa,
                                     added_by=faixa.uploader, position=posicao)
            posicao += 1

        self.stdout.write(self.style.SUCCESS(
            f'{quantidade} faixa(s) recolocadas na fila de "{sala.name}".'))

    # ------------------------------------------------------------------

    def _tabelas_do_destino(self):
        with connection.cursor() as cur:
            cur.execute("select name from sqlite_master where type='table' "
                        "and name not like 'sqlite_%'")
            return {linha[0] for linha in cur.fetchall()}

    def _colunas(self, conexao, tabela):
        try:
            return [linha[1] for linha in conexao.execute(f'PRAGMA table_info("{tabela}")')]
        except sqlite3.DatabaseError:
            return []

    def _copia_tabela(self, velho, tabela, dry_run):
        colunas_velhas = self._colunas(velho, tabela)
        if not colunas_velhas:
            return 0, 0

        with connection.cursor() as cur:
            cur.execute(f'PRAGMA table_info("{tabela}")')
            colunas_novas = [linha[1] for linha in cur.fetchall()]

        # só o que existe dos dois lados: o banco velho pode ser de antes de
        # uma migração (ou de depois de uma que foi revertida)
        colunas = [c for c in colunas_velhas if c in colunas_novas]
        if not colunas:
            return 0, 0

        lista = ', '.join(f'"{c}"' for c in colunas)
        # `%s` e não `?`: o cursor do Django troca os marcadores dele pelos
        # do SQLite na hora de executar, e um `?` passaria batido pra
        # formatação de string (TypeError, e nenhuma linha gravada)
        marcadores = ', '.join('%s' for _ in colunas)

        ok = 0
        perdidas = 0
        try:
            cursor = velho.execute(f'select {lista} from "{tabela}"')
        except sqlite3.DatabaseError:
            return 0, 0

        while True:
            # uma linha por vez: uma página corrompida derruba só a linha
            # dela, e não a tabela inteira
            try:
                linha = cursor.fetchone()
            except sqlite3.DatabaseError:
                perdidas += 1
                continue
            if linha is None:
                break

            if dry_run:
                ok += 1
                continue

            try:
                with connection.cursor() as cur:
                    cur.execute(
                        f'insert or ignore into "{tabela}" ({lista}) values ({marcadores})',
                        list(linha),
                    )
                ok += 1
            except Exception:
                # chave estrangeira apontando pra linha que se perdeu, por
                # exemplo: melhor deixar essa pra trás do que abortar tudo
                perdidas += 1

        return ok, perdidas

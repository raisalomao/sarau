"""Teste de carga: difusão do seek e entrada de N convidados numa sala (camada em memória, sem rede).
Fora da suíte normal: CARGA=1 python manage.py test rooms.tests.test_carga -v 2"""
import asyncio
import json
import os
import statistics
import time
import unittest
from pathlib import Path

from channels.testing import WebsocketCommunicator
from django.conf import settings
from django.contrib.auth import get_user_model
from django.test import TransactionTestCase

from rooms.models import PlaybackState, Room, RoomMembership, RoomTrack
from sarau_project.asgi import application
from tracks.models import Track

User = get_user_model()

TAMANHOS = [10, 25, 50, 100, 150, 200]
REPETICOES = 30
ORCAMENTO_MS = 60


@unittest.skipUnless(os.environ.get('CARGA'), 'teste de carga: rode com CARGA=1')
class CargaDaSalaTests(TransactionTestCase):

    def _prepara_sala(self, n):
        host = User.objects.create_user(f'host{n}', password='x')
        room = Room.objects.create(name=f'Sala {n}', host=host, guest_limit=max(n, 1))
        RoomMembership.objects.create(room=room, user=host, is_host=True)
        convidados = [User.objects.create_user(f'c{n}_{i}', password='x') for i in range(n)]
        RoomMembership.objects.bulk_create(
            [RoomMembership(room=room, user=u) for u in convidados])
        track = Track.objects.create(uploader=host, file='tracks/1/a.wav', title='Faixa',
                                     duration_ms=180000, status=Track.Status.READY)
        RoomTrack.objects.create(room=room, track=track, added_by=host, position=0)
        PlaybackState.objects.create(room=room, track=track)
        return room, host, convidados

    def _comm(self, room, user):
        comm = WebsocketCommunicator(application, f'/ws/rooms/{room.id}/')
        comm.scope['user'] = user
        comm.scope['url_route'] = {'kwargs': {'room_id': str(room.id)}}
        return comm

    async def _espera(self, comm, tipo, timeout=30):
        while True:
            msg = await comm.receive_json_from(timeout=timeout)
            if msg['type'] == tipo:
                return msg

    async def _esvazia(self, comm):
        while not await comm.receive_nothing(timeout=0.05):
            await comm.receive_json_from(timeout=30)

    async def _mede(self, room, host, convidados):
        inicio = time.perf_counter()
        comm_host = self._comm(room, host)
        await comm_host.connect()
        await self._espera(comm_host, 'playback.snapshot')
        comms = []
        for u in convidados:
            c = self._comm(room, u)
            await c.connect()
            await self._espera(c, 'playback.snapshot')
            comms.append(c)
        entrada_s = time.perf_counter() - inicio

        # tira da frente os avisos de presença que a entrada gerou
        await asyncio.gather(self._esvazia(comm_host), *(self._esvazia(c) for c in comms))

        difusoes = []
        for i in range(REPETICOES):
            t0 = time.perf_counter()
            await comm_host.send_json_to({'action': 'seek', 'position_ms': 1000 * (i + 1)})
            chegadas = await asyncio.gather(*(self._chegada(c, t0) for c in comms))
            difusoes.append(max(chegadas))
            await asyncio.gather(self._esvazia(comm_host), *(self._esvazia(c) for c in comms))

        for c in [comm_host, *comms]:
            await c.disconnect()
        return entrada_s, difusoes

    async def _chegada(self, comm, t0):
        await self._espera(comm, 'playback.update')
        return (time.perf_counter() - t0) * 1000

    async def test_custo_da_difusao_por_tamanho_de_sala(self):
        from asgiref.sync import sync_to_async

        resultados = []
        for n in TAMANHOS:
            room, host, convidados = await sync_to_async(self._prepara_sala)(n)
            entrada_s, difusoes = await self._mede(room, host, convidados)
            linha = {
                'convidados': n,
                'entrada_s': round(entrada_s, 2),
                'difusao_mediana_ms': round(statistics.median(difusoes), 1),
                # p90: o pior caso típico, sem deixar um pico isolado decidir
                'difusao_p90_ms': round(statistics.quantiles(difusoes, n=10)[-1], 1),
                'difusao_max_ms': round(max(difusoes), 1),
            }
            resultados.append(linha)
            print(f"\n  {n:>4} convidados | entrada {linha['entrada_s']:>6.2f} s | "
                  f"difusão mediana {linha['difusao_mediana_ms']:>7.1f} ms | "
                  f"p90 {linha['difusao_p90_ms']:>7.1f} ms | "
                  f"máx {linha['difusao_max_ms']:>7.1f} ms", flush=True)

        saida = Path(settings.BASE_DIR) / 'test-results' / 'carga_sala.json'
        saida.parent.mkdir(exist_ok=True)
        saida.write_text(json.dumps({'orcamento_ms': ORCAMENTO_MS, 'resultados': resultados},
                                    indent=2, ensure_ascii=False), encoding='utf-8')

        por_tamanho = {r['convidados']: r for r in resultados}

        # a difusão cresce com a sala: se não crescesse, a medição não
        # estaria medindo o que diz medir
        self.assertGreater(por_tamanho[200]['difusao_mediana_ms'],
                           por_tamanho[10]['difusao_mediana_ms'])

        # até o teto de 100 convidados, o pior caso típico cabe na
        # tolerância do player; com o dobro, não cabe mais
        self.assertLessEqual(por_tamanho[100]['difusao_p90_ms'], ORCAMENTO_MS)
        self.assertGreater(por_tamanho[200]['difusao_p90_ms'], ORCAMENTO_MS)

        # cada entrada avisa todos os que já estão na sala: dobrar a sala
        # mais que dobra o tempo de entrada (crescimento quadrático)
        self.assertGreater(por_tamanho[200]['entrada_s'],
                           3 * por_tamanho[100]['entrada_s'])

"""Regras do protocolo que sustentam a sincronização: relógio de Cristian, limite de mensagens,
valores limitados no servidor e posição congelada com a velocidade da sala."""
import time
from datetime import timedelta

from channels.testing import WebsocketCommunicator
from django.contrib.auth import get_user_model
from django.test import TestCase, TransactionTestCase
from django.utils import timezone

from rooms.consumers import RATE_LIMIT_MAX_MESSAGES
from rooms.models import PlaybackState, Room, RoomMembership, RoomTrack
from sarau_project.asgi import application
from tracks.models import Track

User = get_user_model()


class ProtocoloDaSalaTests(TransactionTestCase):
    def setUp(self):
        self.host = User.objects.create_user('host', password='x')
        self.guest = User.objects.create_user('guest', password='x')

        self.room = Room.objects.create(name='Sala', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        RoomMembership.objects.create(room=self.room, user=self.guest)

        self.track = Track.objects.create(
            uploader=self.host, file='tracks/1/a.wav', title='Faixa A',
            duration_ms=180000, status=Track.Status.READY,
        )
        RoomTrack.objects.create(room=self.room, track=self.track,
                                 added_by=self.host, position=0)
        PlaybackState.objects.create(room=self.room, track=self.track)

    def _comm(self, user):
        comm = WebsocketCommunicator(application, f'/ws/rooms/{self.room.id}/')
        comm.scope['user'] = user
        comm.scope['url_route'] = {'kwargs': {'room_id': str(self.room.id)}}
        return comm

    async def _connect(self, user):
        comm = self._comm(user)
        connected, _ = await comm.connect()
        self.assertTrue(connected)
        await self._await_type(comm, 'playback.snapshot')
        return comm

    async def _await_type(self, comm, expected, limit=10):
        for _ in range(limit):
            msg = await comm.receive_json_from(timeout=3)
            if msg['type'] == expected:
                return msg
        raise AssertionError(f'não chegou nenhuma mensagem do tipo {expected}')

    async def _drain(self, comm, quiet=0.5):
        """Tudo o que chegar até o canal ficar quieto (usa `receive_nothing` para não encerrar a aplicação)."""
        recebidas = []
        while not await comm.receive_nothing(timeout=quiet):
            recebidas.append(await comm.receive_json_from(timeout=3))
        return recebidas

    # --- relógio (algoritmo de Cristian) ---------------------------------

    async def test_ping_devolve_o_instante_do_cliente_e_a_hora_do_servidor(self):
        """O cliente calcula o RTT com o PRÓPRIO relógio: o servidor só
        precisa devolver o instante que recebeu e somar a hora dele."""
        comm = await self._connect(self.guest)

        antes = time.time()
        await comm.send_json_to({'action': 'ping', 'client_send_time': 1234.5})
        pong = await self._await_type(comm, 'pong')
        depois = time.time()

        self.assertEqual(pong['client_send_time'], 1234.5)
        self.assertGreaterEqual(pong['server_time'], antes)
        self.assertLessEqual(pong['server_time'], depois)
        await comm.disconnect()

    async def test_ping_continua_respondido_com_o_limite_estourado(self):
        """Calibrar o relógio não pode depender de sobrar cota de
        mensagens: o ping fica fora do limite."""
        comm = await self._connect(self.host)
        for _ in range(RATE_LIMIT_MAX_MESSAGES + 5):
            await comm.send_json_to({'action': 'acao_que_nao_existe'})
        await self._drain(comm)

        await comm.send_json_to({'action': 'ping', 'client_send_time': 1.0})
        pong = await self._await_type(comm, 'pong')
        self.assertEqual(pong['client_send_time'], 1.0)
        await comm.disconnect()

    # --- proteção do canal -------------------------------------------------

    async def test_rajada_acima_do_limite_e_descartada_sem_derrubar_a_conexao(self):
        """Acima de 45 mensagens por segundo, o excesso some em silêncio; a
        conexão continua aberta e atendendo."""
        comm = await self._connect(self.host)
        for _ in range(RATE_LIMIT_MAX_MESSAGES + 10):
            await comm.send_json_to({'action': 'acao_que_nao_existe'})

        respostas = [m for m in await self._drain(comm) if m['type'] == 'error']
        self.assertEqual(len(respostas), RATE_LIMIT_MAX_MESSAGES)

        await comm.send_json_to({'action': 'ping', 'client_send_time': 2.0})
        await self._await_type(comm, 'pong')
        await comm.disconnect()

    async def test_acao_desconhecida_e_recusada(self):
        """Só as ações da lista fechada chegam aos handlers. A antiga
        `play_effect`, removida do sistema, também é recusada."""
        comm = await self._connect(self.host)
        await comm.send_json_to({'action': 'play_effect', 'effect': 'palmas'})
        erro = await self._await_type(comm, 'error')
        self.assertIn('ação inválida', erro['detail'])
        await comm.disconnect()

    async def test_valores_fora_da_faixa_sao_limitados(self):
        """O servidor não confia no slider: seek negativo vira zero, e
        velocidade e tom ficam dentro da faixa aceita."""
        comm = await self._connect(self.host)

        await comm.send_json_to({'action': 'seek', 'position_ms': -5000})
        estado = (await self._await_type(comm, 'playback.update'))['state']
        self.assertEqual(estado['position_ms'], 0)

        await comm.send_json_to({'action': 'set_speed', 'value': 5.0})
        estado = (await self._await_type(comm, 'playback.update'))['state']
        self.assertEqual(estado['speed'], 2.0)

        await comm.send_json_to({'action': 'set_pitch', 'value': 30})
        estado = (await self._await_type(comm, 'playback.update'))['state']
        self.assertEqual(estado['pitch_semitones'], 12.0)

        await comm.disconnect()


class PosicaoCongeladaTests(TestCase):
    """`freeze_position()` é o que impede a faixa de 'voltar no tempo'
    quando alguém pausa ou muda a velocidade."""

    def setUp(self):
        host = User.objects.create_user('host', password='x')
        room = Room.objects.create(name='Sala', host=host)
        self.state = PlaybackState.objects.create(room=room)

    def test_pausar_crava_a_posicao_considerando_a_velocidade(self):
        # tocando havia 2 s, a 1,5x, a partir de 10 s: a faixa andou 3 s
        self.state.is_playing = True
        self.state.position_ms = 10_000
        self.state.speed = 1.5
        self.state.server_timestamp = timezone.now() - timedelta(seconds=2)

        self.state.freeze_position()

        self.assertAlmostEqual(self.state.position_ms, 13_000, delta=150)

    def test_pausada_a_posicao_nao_anda(self):
        self.state.is_playing = False
        self.state.position_ms = 10_000
        self.state.server_timestamp = timezone.now() - timedelta(seconds=30)

        self.state.freeze_position()

        self.assertEqual(self.state.position_ms, 10_000)

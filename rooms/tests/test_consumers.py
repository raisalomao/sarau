"""
Testes de integração do canal da sala.

Cobrem exatamente o comportamento pedido: convidado entra e já recebe o
que está tocando, configurações de som não sobrevivem à sala esvaziar, e
as permissões que faltavam.
"""
from channels.db import database_sync_to_async
from channels.testing import WebsocketCommunicator
from django.contrib.auth import get_user_model
from django.test import TransactionTestCase

from sarau_project.asgi import application
from rooms.models import PlaybackState, Room, RoomMembership, RoomTrack
from tracks.models import Track

User = get_user_model()


class RoomConsumerTests(TransactionTestCase):
    def setUp(self):
        self.host = User.objects.create_user('host', password='x')
        self.guest = User.objects.create_user('guest', password='x')
        self.stranger = User.objects.create_user('stranger', password='x')

        self.room = Room.objects.create(name='Sala teste', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        RoomMembership.objects.create(room=self.room, user=self.guest)
        PlaybackState.objects.create(room=self.room)

        self.track = Track.objects.create(
            uploader=self.host, file='tracks/1/a.wav', title='Faixa A',
            duration_ms=180000, status=Track.Status.READY,
        )
        self.room_track = RoomTrack.objects.create(
            room=self.room, track=self.track, added_by=self.host, position=0
        )

    def _communicator(self, user):
        comm = WebsocketCommunicator(application, f'/ws/rooms/{self.room.id}/')
        comm.scope['user'] = user
        comm.scope['url_route'] = {'kwargs': {'room_id': str(self.room.id)}}
        return comm

    async def _await_type(self, comm, expected, limit=8):
        """Consome mensagens até achar a do tipo esperado.

        Conectar gera snapshot + members.update, então testar contando
        mensagens uma a uma é frágil.
        """
        for _ in range(limit):
            msg = await comm.receive_json_from(timeout=3)
            if msg['type'] == expected:
                return msg
        raise AssertionError(f'não chegou nenhuma mensagem do tipo {expected}')

    async def _connect(self, user):
        comm = self._communicator(user)
        connected, _ = await comm.connect()
        self.assertTrue(connected)
        snapshot = await self._await_type(comm, 'playback.snapshot')
        return comm, snapshot

    @database_sync_to_async
    def _state(self):
        return PlaybackState.objects.get(room=self.room)

    # -- requisito 3 ---------------------------------------------------

    async def test_convidado_recebe_a_musica_que_ja_esta_tocando(self):
        host, _ = await self._connect(self.host)

        await host.send_json_to({'action': 'change_track', 'track_id': self.track.id})
        await self._await_type(host, 'playback.update')

        guest, snapshot = await self._connect(self.guest)
        self.assertEqual(snapshot['state']['track_id'], self.track.id)
        self.assertTrue(snapshot['state']['is_playing'])
        # o snapshot também traz a fila e os membros: o convidado consegue
        # tocar a faixa sem depender do HTML renderizado
        self.assertEqual(len(snapshot['queue']), 1)
        self.assertEqual(snapshot['queue'][0]['added_by_username'], 'host')
        self.assertEqual(snapshot['queue'][0]['added_by_initials'], 'HO')
        self.assertEqual(len(snapshot['members']), 2)

        await guest.disconnect()
        await host.disconnect()

    # -- requisito 2 ---------------------------------------------------

    async def test_configuracoes_de_som_somem_quando_a_sala_esvazia(self):
        host, _ = await self._connect(self.host)

        await host.send_json_to({'action': 'play'})
        await self._await_type(host, 'playback.update')
        await host.send_json_to({'action': 'set_speed', 'value': 1.75})
        await self._await_type(host, 'playback.update')

        state = await self._state()
        self.assertAlmostEqual(state.speed, 1.75)

        await host.disconnect()

        state = await self._state()
        self.assertEqual(state.active_connections, 0)
        self.assertFalse(state.is_playing)
        self.assertAlmostEqual(state.speed, PlaybackState.DEFAULT_SPEED)
        self.assertAlmostEqual(state.pitch_semitones, PlaybackState.DEFAULT_PITCH)

    async def test_sala_que_estava_vazia_comeca_limpa(self):
        await database_sync_to_async(
            PlaybackState.objects.filter(room=self.room).update
        )(speed=1.5, is_playing=True, active_connections=0)

        host, snapshot = await self._connect(self.host)

        self.assertFalse(snapshot['state']['is_playing'])
        self.assertAlmostEqual(snapshot['state']['speed'], 1.0)
        await host.disconnect()

    # -- permissões ----------------------------------------------------

    async def test_quem_nao_e_membro_nao_conecta(self):
        comm = self._communicator(self.stranger)
        connected, code = await comm.connect()
        self.assertFalse(connected)
        self.assertEqual(code, 4003)

    async def test_convidado_nao_controla_a_reproducao(self):
        guest, _ = await self._connect(self.guest)

        await guest.send_json_to({'action': 'set_speed', 'value': 2.0})
        await self._await_type(guest, 'error')

        state = await self._state()
        self.assertAlmostEqual(state.speed, 1.0)
        await guest.disconnect()

    async def test_controller_ganha_permissao_de_transporte(self):
        host, _ = await self._connect(self.host)
        guest, _ = await self._connect(self.guest)

        await host.send_json_to({'action': 'grant_control', 'user_id': self.guest.id})
        granted = await self._await_type(guest, 'playback.update')
        self.assertEqual(granted['state']['controller_id'], self.guest.id)

        await guest.send_json_to({'action': 'play'})
        msg = await self._await_type(guest, 'playback.update')
        self.assertTrue(msg['state']['is_playing'])

        await guest.disconnect()
        await host.disconnect()

    async def test_nao_da_pra_tocar_faixa_de_fora_da_fila(self):
        outra = await database_sync_to_async(Track.objects.create)(
            uploader=self.stranger, file='tracks/9/x.wav', title='Alheia',
        )
        host, _ = await self._connect(self.host)

        await host.send_json_to({'action': 'change_track', 'track_id': outra.id})
        await self._await_type(host, 'error')
        await host.disconnect()

    # -- fila ----------------------------------------------------------

    async def test_remover_a_faixa_que_toca_limpa_o_estado(self):
        host, _ = await self._connect(self.host)

        await host.send_json_to({'action': 'change_track', 'track_id': self.track.id})
        await self._await_type(host, 'playback.update')

        await host.send_json_to({'action': 'remove_track', 'room_track_id': self.room_track.id})
        queue_msg = await self._await_type(host, 'queue.update')
        self.assertEqual(queue_msg['queue'], [])

        state_msg = await self._await_type(host, 'playback.update')
        self.assertIsNone(state_msg['state']['track_id'])
        self.assertFalse(state_msg['state']['is_playing'])
        await host.disconnect()

    async def test_convidado_nao_remove_faixa_dos_outros(self):
        guest, _ = await self._connect(self.guest)

        await guest.send_json_to({'action': 'remove_track', 'room_track_id': self.room_track.id})
        await self._await_type(guest, 'error')

        still_there = await database_sync_to_async(
            RoomTrack.objects.filter(id=self.room_track.id).exists
        )()
        self.assertTrue(still_there)
        await guest.disconnect()


    async def test_varispeed_chega_no_snapshot_e_reseta_ao_esvaziar(self):
        # o varispeed vem LIGADO por padrão; o teste desliga e confere que a
        # escolha chega a quem entra e some quando a sala esvazia
        host, _ = await self._connect(self.host)
        self.assertTrue((await self._state()).varispeed)
        await host.send_json_to({'action': 'set_varispeed', 'value': False})
        self.assertFalse((await self._await_type(host, 'playback.update'))['state']['varispeed'])
        await host.send_json_to({'action': 'set_speed', 'value': 1.5})
        await self._await_type(host, 'playback.update')
        guest, snapshot = await self._connect(self.guest)
        self.assertFalse(snapshot['state']['varispeed'])
        self.assertEqual(snapshot['state']['speed'], 1.5)
        self.assertFalse(snapshot['room']['guests_can_delete_tracks'])
        self.assertFalse(snapshot['room']['guests_can_adjust_sync'])
        await guest.send_json_to({'action': 'set_varispeed', 'value': True})
        await self._await_type(guest, 'error')
        self.assertFalse((await self._state()).varispeed)
        await guest.disconnect()
        await host.disconnect()
        self.assertTrue((await self._state()).varispeed)

    async def test_recusa_chega_ao_solicitante_e_preserva_faixa(self):
        host, _ = await self._connect(self.host)
        guest, _ = await self._connect(self.guest)
        await guest.send_json_to({'action': 'request_remove_track', 'room_track_id': self.room_track.id})
        request = await self._await_type(host, 'track.removal_request')
        await host.send_json_to({'action': 'respond_remove_track',
                                 'request_token': request['request_token'], 'accepted': False})
        result = await self._await_type(guest, 'track.removal_result')
        self.assertFalse(result['accepted'])
        self.assertEqual(result['track_title'], self.track.title)
        self.assertEqual(result['requester_id'], self.guest.id)
        self.assertTrue(await database_sync_to_async(RoomTrack.objects.filter(pk=self.room_track.pk).exists)())
        await guest.disconnect()
        await host.disconnect()

    async def test_aceite_remove_e_avisa_solicitante(self):
        host, _ = await self._connect(self.host)
        guest, _ = await self._connect(self.guest)
        await guest.send_json_to({'action': 'request_remove_track', 'room_track_id': self.room_track.id})
        request = await self._await_type(host, 'track.removal_request')
        await host.send_json_to({'action': 'respond_remove_track',
                                 'request_token': request['request_token'], 'accepted': True})
        self.assertTrue((await self._await_type(guest, 'track.removal_result'))['accepted'])
        self.assertEqual((await self._await_type(guest, 'queue.update'))['queue'], [])
        await guest.disconnect()
        await host.disconnect()

    async def test_solicitante_nao_pode_forjar_resposta(self):
        host, _ = await self._connect(self.host)
        guest, _ = await self._connect(self.guest)
        await guest.send_json_to({'action': 'request_remove_track', 'room_track_id': self.room_track.id})
        request = await self._await_type(host, 'track.removal_request')
        for token in (request['request_token'], 'token adulterado'):
            await guest.send_json_to({'action': 'respond_remove_track', 'request_token': token, 'accepted': True})
            await self._await_type(guest, 'error')
        self.assertTrue(await database_sync_to_async(RoomTrack.objects.filter(pk=self.room_track.pk).exists)())
        await guest.disconnect()
        await host.disconnect()

    async def test_permissao_de_exclusao_muda_sem_reconectar(self):
        guest, _ = await self._connect(self.guest)
        await guest.send_json_to({'action': 'remove_track', 'room_track_id': self.room_track.id})
        await self._await_type(guest, 'error')
        await database_sync_to_async(Room.objects.filter(pk=self.room.pk).update)(guests_can_delete_tracks=True)
        await guest.send_json_to({'action': 'remove_track', 'room_track_id': self.room_track.id})
        self.assertEqual((await self._await_type(guest, 'queue.update'))['queue'], [])
        await guest.disconnect()

    async def test_conceder_controle_nao_rebobina_relogio(self):
        from datetime import timedelta
        from django.utils import timezone
        host, _ = await self._connect(self.host)
        await database_sync_to_async(PlaybackState.objects.filter(room=self.room).update)(
            track=self.track, is_playing=True, position_ms=10000,
            server_timestamp=timezone.now() - timedelta(seconds=5))
        await host.send_json_to({'action': 'grant_control', 'user_id': self.guest.id})
        state = (await self._await_type(host, 'playback.update'))['state']
        self.assertGreaterEqual(state['position_ms'], 15000)
        self.assertLess(state['position_ms'], 17000)
        await host.disconnect()


class FilaASeguirTests(TransactionTestCase):
    """A fila "a seguir" é uma lista à parte da biblioteca da sala.

    O ponto todo é que enfileirar NÃO pode mexer na ordem das faixas da
    sala — antes mexia, e escolher a próxima música reordenava a lista pra
    todo mundo.
    """

    def setUp(self):
        self.host = User.objects.create_user('host', password='x')
        self.guest = User.objects.create_user('guest', password='x')

        self.room = Room.objects.create(name='Sala', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        RoomMembership.objects.create(room=self.room, user=self.guest)
        PlaybackState.objects.create(room=self.room)

        self.faixas = []
        for i, titulo in enumerate(['Primeira', 'Segunda', 'Terceira']):
            track = Track.objects.create(
                uploader=self.host, file=f'tracks/1/{i}.wav', title=titulo,
                duration_ms=100000, status=Track.Status.READY,
            )
            self.faixas.append(RoomTrack.objects.create(
                room=self.room, track=track, added_by=self.host, position=i))

    def _comm(self, user):
        comm = WebsocketCommunicator(application, f'/ws/rooms/{self.room.id}/')
        comm.scope['user'] = user
        comm.scope['url_route'] = {'kwargs': {'room_id': str(self.room.id)}}
        return comm

    async def _await_type(self, comm, expected, limit=10):
        for _ in range(limit):
            msg = await comm.receive_json_from(timeout=3)
            if msg['type'] == expected:
                return msg
        raise AssertionError(f'não chegou {expected}')

    @database_sync_to_async
    def _ordem_da_sala(self):
        return list(RoomTrack.objects.filter(room=self.room)
                    .order_by('position').values_list('track__title', flat=True))

    async def test_enfileirar_nao_mexe_na_ordem_da_sala(self):
        comm = self._comm(self.host)
        ok, _ = await comm.connect()
        self.assertTrue(ok)
        await self._await_type(comm, 'playback.snapshot')

        antes = await self._ordem_da_sala()

        # enfileira a ÚLTIMA faixa: se fosse reordenar, ela subiria
        await comm.send_json_to({'action': 'up_next_add',
                                 'room_track_id': self.faixas[2].id})
        msg = await self._await_type(comm, 'upnext.update')

        self.assertEqual([e['title'] for e in msg['up_next']], ['Terceira'])
        self.assertEqual(await self._ordem_da_sala(), antes,
                         'enfileirar reordenou a biblioteca da sala')
        await comm.disconnect()

    async def test_o_convidado_tambem_pode_enfileirar(self):
        """Enfileirar é a forma menos invasiva de participar da seleção:
        não interrompe o que está tocando nem mexe na lista."""
        comm = self._comm(self.guest)
        await comm.connect()
        await self._await_type(comm, 'playback.snapshot')

        await comm.send_json_to({'action': 'up_next_add',
                                 'room_track_id': self.faixas[0].id})
        msg = await self._await_type(comm, 'upnext.update')
        self.assertEqual(len(msg['up_next']), 1)
        self.assertEqual(msg['up_next'][0]['added_by_username'], 'guest')
        await comm.disconnect()

    async def test_todo_mundo_na_sala_ve_a_mesma_fila(self):
        """Se a fila fosse só do navegador, cada pessoa ouviria uma próxima
        faixa diferente."""
        anfitriao = self._comm(self.host)
        convidado = self._comm(self.guest)
        await anfitriao.connect()
        await convidado.connect()
        await self._await_type(anfitriao, 'playback.snapshot')
        await self._await_type(convidado, 'playback.snapshot')

        await anfitriao.send_json_to({'action': 'up_next_add',
                                      'room_track_id': self.faixas[1].id})

        recebido = await self._await_type(convidado, 'upnext.update')
        self.assertEqual([e['title'] for e in recebido['up_next']], ['Segunda'])
        await anfitriao.disconnect()
        await convidado.disconnect()

    async def test_a_mesma_faixa_pode_entrar_duas_vezes(self):
        comm = self._comm(self.host)
        await comm.connect()
        await self._await_type(comm, 'playback.snapshot')

        for _ in range(2):
            await comm.send_json_to({'action': 'up_next_add',
                                     'room_track_id': self.faixas[0].id})
            msg = await self._await_type(comm, 'upnext.update')

        self.assertEqual(len(msg['up_next']), 2)
        # ...e tirar uma tira só ELA, não as duas
        await comm.send_json_to({'action': 'up_next_remove',
                                 'entry_id': msg['up_next'][0]['entry_id']})
        depois = await self._await_type(comm, 'upnext.update')
        self.assertEqual(len(depois['up_next']), 1)
        await comm.disconnect()

    async def test_a_ordem_de_chegada_e_respeitada(self):
        comm = self._comm(self.host)
        await comm.connect()
        await self._await_type(comm, 'playback.snapshot')

        for rt in (self.faixas[2], self.faixas[0], self.faixas[1]):
            await comm.send_json_to({'action': 'up_next_add', 'room_track_id': rt.id})
            msg = await self._await_type(comm, 'upnext.update')

        self.assertEqual([e['title'] for e in msg['up_next']],
                         ['Terceira', 'Primeira', 'Segunda'])
        await comm.disconnect()

    async def test_limpar_esvazia_a_fila_sem_tocar_na_sala(self):
        comm = self._comm(self.host)
        await comm.connect()
        await self._await_type(comm, 'playback.snapshot')

        for rt in self.faixas:
            await comm.send_json_to({'action': 'up_next_add', 'room_track_id': rt.id})
            await self._await_type(comm, 'upnext.update')

        await comm.send_json_to({'action': 'up_next_clear'})
        msg = await self._await_type(comm, 'upnext.update')

        self.assertEqual(msg['up_next'], [])
        self.assertEqual(len(await self._ordem_da_sala()), 3, 'limpar a fila apagou faixas da sala')
        await comm.disconnect()

    async def test_faixa_de_outra_sala_e_recusada(self):
        outra = await database_sync_to_async(Room.objects.create)(
            name='Outra', host=self.host)
        track = await database_sync_to_async(Track.objects.create)(
            uploader=self.host, file='tracks/1/x.wav', title='X',
            duration_ms=1000, status=Track.Status.READY)
        rt = await database_sync_to_async(RoomTrack.objects.create)(
            room=outra, track=track, added_by=self.host, position=0)

        comm = self._comm(self.host)
        await comm.connect()
        await self._await_type(comm, 'playback.snapshot')

        await comm.send_json_to({'action': 'up_next_add', 'room_track_id': rt.id})
        msg = await self._await_type(comm, 'error')
        self.assertIn('não encontrada', msg['detail'])
        await comm.disconnect()

    async def test_a_fila_chega_junto_no_snapshot(self):
        """Quem entra depois precisa ver o que já está enfileirado."""
        comm = self._comm(self.host)
        await comm.connect()
        await self._await_type(comm, 'playback.snapshot')
        await comm.send_json_to({'action': 'up_next_add',
                                 'room_track_id': self.faixas[1].id})
        await self._await_type(comm, 'upnext.update')

        recem_chegado = self._comm(self.guest)
        await recem_chegado.connect()
        snapshot = await self._await_type(recem_chegado, 'playback.snapshot')

        self.assertEqual([e['title'] for e in snapshot['up_next']], ['Segunda'])
        await comm.disconnect()
        await recem_chegado.disconnect()


class EfeitosNaSalaTests(TransactionTestCase):
    """Efeito do host sai na caixa de todo mundo; de convidado, não sai da
    máquina dele.

    A regra é do SERVIDOR, não do botão: esconder o caminho na interface
    não é o mesmo que fechá-lo.
    """

    def setUp(self):
        self.host = User.objects.create_user('host', password='x')
        self.guest = User.objects.create_user('guest', password='x')

        self.room = Room.objects.create(name='Sala', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        RoomMembership.objects.create(room=self.room, user=self.guest)
        PlaybackState.objects.create(room=self.room)

    def _comm(self, user):
        comm = WebsocketCommunicator(application, f'/ws/rooms/{self.room.id}/')
        comm.scope['user'] = user
        comm.scope['url_route'] = {'kwargs': {'room_id': str(self.room.id)}}
        return comm

    async def _await_type(self, comm, expected, limit=10):
        for _ in range(limit):
            msg = await comm.receive_json_from(timeout=3)
            if msg['type'] == expected:
                return msg
        raise AssertionError(f'não chegou {expected}')

    async def test_o_efeito_do_host_chega_em_todo_mundo(self):
        anfitriao = self._comm(self.host)
        convidado = self._comm(self.guest)
        await anfitriao.connect()
        await convidado.connect()
        await self._await_type(anfitriao, 'playback.snapshot')
        await self._await_type(convidado, 'playback.snapshot')

        await anfitriao.send_json_to({'action': 'play_effect', 'effect': 'palmas'})

        recebido = await self._await_type(convidado, 'effect.play')
        self.assertEqual(recebido['effect'], 'palmas')
        self.assertEqual(recebido['by_name'], 'host')

        # o host também recebe pelo broadcast: assim ele não ouve duas vezes
        proprio = await self._await_type(anfitriao, 'effect.play')
        self.assertEqual(proprio['effect'], 'palmas')

        await anfitriao.disconnect()
        await convidado.disconnect()

    async def test_convidado_nao_espalha_efeito_pela_sala(self):
        """O botão dele nem manda a mensagem — mas se mandar na mão, o
        servidor recusa."""
        convidado = self._comm(self.guest)
        await convidado.connect()
        await self._await_type(convidado, 'playback.snapshot')

        await convidado.send_json_to({'action': 'play_effect', 'effect': 'airhorn'})
        erro = await self._await_type(convidado, 'error')
        self.assertIn('só o host', erro['detail'])
        await convidado.disconnect()

    async def test_efeito_desconhecido_e_recusado(self):
        """O que chega pelo socket vira som na máquina dos outros: a lista
        é fechada de propósito."""
        anfitriao = self._comm(self.host)
        await anfitriao.connect()
        await self._await_type(anfitriao, 'playback.snapshot')

        await anfitriao.send_json_to({'action': 'play_effect', 'effect': 'nao-existe'})
        erro = await self._await_type(anfitriao, 'error')
        self.assertIn('desconhecido', erro['detail'])
        await anfitriao.disconnect()

    async def test_a_lista_do_servidor_bate_com_a_do_navegador(self):
        """Duas listas dos mesmos efeitos: se saírem de sincronia, um botão
        existente na tela passa a ser recusado pelo servidor."""
        import re
        from pathlib import Path as P

        from django.conf import settings

        from rooms.consumers import VALID_EFFECTS

        js = (P(settings.BASE_DIR) / 'static/js/audio/effects.js').read_text(encoding='utf-8')
        no_js = set(re.findall(r"\{ id: '([a-z]+)'", js))

        self.assertEqual(no_js, set(VALID_EFFECTS),
                         'a lista de efeitos do JS e a do consumer divergiram')


class PresencaTests(TransactionTestCase):
    """Quem está com a sala ABERTA agora.

    É outra pergunta que `RoomMembership` (quem já entrou alguma vez) e que
    `active_connections` (quantos sockets há — duas abas da mesma pessoa
    contavam dois).
    """

    def setUp(self):
        self.host = User.objects.create_user('host', password='x')
        self.guest = User.objects.create_user('guest', password='x')

        self.room = Room.objects.create(name='Sala', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        RoomMembership.objects.create(room=self.room, user=self.guest)
        PlaybackState.objects.create(room=self.room)

    def _comm(self, user):
        comm = WebsocketCommunicator(application, f'/ws/rooms/{self.room.id}/')
        comm.scope['user'] = user
        comm.scope['url_route'] = {'kwargs': {'room_id': str(self.room.id)}}
        return comm

    async def _await_type(self, comm, expected, limit=12):
        for _ in range(limit):
            msg = await comm.receive_json_from(timeout=3)
            if msg['type'] == expected:
                return msg
        raise AssertionError(f'não chegou {expected}')

    async def test_o_snapshot_ja_traz_quem_esta_na_sala(self):
        comm = self._comm(self.host)
        await comm.connect()
        snapshot = await self._await_type(comm, 'playback.snapshot')

        self.assertEqual(snapshot['presence']['count'], 1)
        # sozinho, o host não tem convidado: o contador não aparece na tela
        self.assertEqual(snapshot['presence']['guests'], 0)
        await comm.disconnect()

    async def test_convidado_entrando_conta_como_convidado(self):
        anfitriao = self._comm(self.host)
        await anfitriao.connect()
        await self._await_type(anfitriao, 'playback.snapshot')
        # a própria entrada do host também gera um aviso: consome antes,
        # senão o teste leria esse no lugar do que interessa
        await self._await_type(anfitriao, 'presence.update')

        convidado = self._comm(self.guest)
        await convidado.connect()

        aviso = await self._await_type(anfitriao, 'presence.update')
        self.assertEqual(aviso['presence']['count'], 2)
        self.assertEqual(aviso['presence']['guests'], 1)

        await convidado.disconnect()
        await anfitriao.disconnect()

    async def test_duas_abas_da_mesma_pessoa_contam_uma(self):
        """É a diferença entre contar conexões e contar gente."""
        aba1 = self._comm(self.guest)
        aba2 = self._comm(self.guest)
        await aba1.connect()
        await self._await_type(aba1, 'playback.snapshot')
        await self._await_type(aba1, 'presence.update')   # a própria entrada
        await aba2.connect()

        aviso = await self._await_type(aba1, 'presence.update')
        self.assertEqual(aviso['presence']['count'], 1)

        await aba1.disconnect()
        await aba2.disconnect()

    async def test_sair_tira_da_contagem(self):
        anfitriao = self._comm(self.host)
        convidado = self._comm(self.guest)
        await anfitriao.connect()
        await self._await_type(anfitriao, 'playback.snapshot')
        await self._await_type(anfitriao, 'presence.update')   # a própria entrada
        await convidado.connect()
        await self._await_type(anfitriao, 'presence.update')   # a entrada do convidado

        await convidado.disconnect()

        aviso = await self._await_type(anfitriao, 'presence.update')
        self.assertEqual(aviso['presence']['count'], 1)
        self.assertEqual(aviso['presence']['guests'], 0)
        await anfitriao.disconnect()

    async def test_nao_sobra_presenca_depois_que_todos_saem(self):
        from rooms.models import RoomPresence

        comm = self._comm(self.host)
        await comm.connect()
        await self._await_type(comm, 'playback.snapshot')
        await comm.disconnect()

        sobraram = await database_sync_to_async(
            RoomPresence.objects.filter(room=self.room).count)()
        self.assertEqual(sobraram, 0)

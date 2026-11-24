"""Gravar pelo Adicionar: o item no menu, o gravador e a lista de salas para salvar."""
from django.contrib.auth import get_user_model
from django.test import TestCase
from rooms.models import PlaybackState, Room, RoomMembership, RoomTrack
from tracks.models import Track

User = get_user_model()


class GravadorDoHomeTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user('anderson', password='segredo123')
        self.outro = User.objects.create_user('bia', password='segredo123')
        self.minha = Room.objects.create(name='Estúdio da Praça', host=self.user)
        RoomMembership.objects.create(room=self.minha, user=self.user, is_host=True)
        self.cheia = Room.objects.create(name='Sala Cheia', host=self.outro, track_limit=1)
        RoomMembership.objects.create(room=self.cheia, user=self.outro, is_host=True)
        RoomMembership.objects.create(room=self.cheia, user=self.user)
        faixa = Track.objects.create(uploader=self.outro, file='tracks/1/a.wav', title='A', status=Track.Status.READY)
        RoomTrack.objects.create(room=self.cheia, track=faixa, added_by=self.outro, position=0)
        self.alheia = Room.objects.create(name='Sala dos Outros', host=self.outro)
        RoomMembership.objects.create(room=self.alheia, user=self.outro, is_host=True)
        for sala in (self.minha, self.cheia, self.alheia):
            PlaybackState.objects.create(room=sala)
        self.client.force_login(self.user)

    def test_o_menu_adicionar_tem_gravacao(self):
        html = self.client.get('/rooms/').content.decode()
        menu = html.split('id="fabMenu"', 1)[1].split('</div>', 1)[0]
        self.assertIn('id="fabRecordBtn"', menu)
        self.assertIn('<span>Gravação</span>', menu)

    def test_o_gravador_e_o_salvar_em_estao_na_pagina(self):
        html = self.client.get('/rooms/').content.decode()
        for id_ in ('recDeviceModal', 'recModal', 'recSaveModal', 'recBpm', 'recMetroBtn', 'recWave'):
            self.assertIn(f'id="{id_}"', html, id_)
        gravador = html.split('id="recModal"', 1)[1].split('id="recSaveModal"', 1)[0]
        self.assertIn('>Gravando<', gravador)
        self.assertNotIn('4 / 4', gravador)
        self.assertIn('value="140"', gravador)
        self.assertIn('audio/Metronome2.wav', gravador.split('id="recMetroBtn"', 1)[1].split('>', 1)[0])
        self.assertIn('js/pages/recorder.js', html)

    def test_salvar_em_lista_so_as_salas_da_pessoa(self):
        html = self.client.get('/rooms/').content.decode()
        lista = html.split('id="recRoomList"', 1)[1].split('</ul>', 1)[0]
        self.assertIn('Criar nova sala', lista)
        self.assertIn(f'data-rec-room="{self.minha.id}"', lista)
        self.assertIn(f'data-rec-room="{self.cheia.id}"', lista)
        self.assertNotIn(str(self.alheia.id), lista)

    def test_sala_cheia_aparece_desligada(self):
        html = self.client.get('/rooms/').content.decode()
        lista = html.split('id="recRoomList"', 1)[1].split('</ul>', 1)[0]
        botao_cheia = lista.split(f'data-rec-room="{self.cheia.id}"', 1)[1].split('</button>', 1)[0]
        self.assertIn('disabled', botao_cheia.split('>', 1)[0])
        self.assertIn('Sala cheia', botao_cheia)
        botao_minha = lista.split(f'data-rec-room="{self.minha.id}"', 1)[1].split('>', 1)[0]
        self.assertNotIn('disabled', botao_minha)

    def test_a_sala_tambem_carrega_o_gravador(self):
        html = self.client.get(f'/rooms/{self.minha.id}/').content.decode()
        self.assertIn('js/pages/recorder.js', html)

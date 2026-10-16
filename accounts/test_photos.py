"""Persistência, validação, limpeza e uso das fotos de perfil."""
from io import BytesIO
from pathlib import Path
import tempfile
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from PIL import Image
from rest_framework.test import APIClient

from accounts.models import Profile
from accounts.photos import MAX_PHOTO_BYTES, photo_url
from rooms.models import PlaybackState, Room, RoomMembership, RoomTrack
from rooms.services.queue import serialize_queue
from tracks.models import Track


class ProfilePhotoTests(TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix='sarau-profile-test-')
        self.addCleanup(self.directory.cleanup)
        self.settings_override = override_settings(MEDIA_ROOT=self.directory.name)
        self.settings_override.enable()
        self.addCleanup(self.settings_override.disable)
        self.user = get_user_model().objects.create_user('maria.silva', password='x')
        self.other = get_user_model().objects.create_user('outra.pessoa', password='x')
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def image(self, color='red', format='PNG'):
        data = BytesIO()
        Image.new('RGB', (90, 60), color).save(data, format=format)
        return SimpleUploadedFile('foto.png', data.getvalue(), content_type='image/png')

    def save_photo(self, **extra):
        with self.captureOnCommitCallbacks(execute=True):
            response = self.client.patch('/api/profile/', {'photo': self.image(), **extra}, format='multipart')
        self.assertEqual(response.status_code, 200, response.data)
        return response

    def test_conta_sem_foto_continua_com_iniciais_sem_criar_perfil(self):
        response = self.client.patch('/api/profile/', {'username': self.user.username}, format='json')
        self.assertEqual(response.data['initials'], 'MS')
        self.assertEqual(response.data['photo_url'], '')
        self.assertFalse(Profile.objects.exists())

    def test_foto_sem_alterar_nome_e_persistida_e_normalizada(self):
        response = self.save_photo()
        profile = Profile.objects.get(user=self.user)
        self.assertEqual(response.data['photo_url'], profile.photo.url)
        self.assertEqual(response.data['username'], 'maria.silva')
        self.assertTrue(profile.photo.name.startswith(f'profiles/{self.user.id}/'))
        with Image.open(profile.photo.path) as image:
            self.assertEqual(image.size, (512, 512))
            self.assertEqual(image.format, 'JPEG')
            self.assertFalse(image.getexif())

    def test_substituir_remove_arquivo_antigo_apos_confirmar(self):
        self.save_photo()
        old = Profile.objects.get(user=self.user).photo.path
        response = self.save_photo(username='maria.sarau')
        self.assertFalse(Path(old).exists())
        self.assertEqual(response.data['initials'], 'MS')
        self.assertEqual(len(list(Path(self.directory.name).rglob('*.jpg'))), 1)

    def test_remover_restaura_iniciais_e_apaga_o_arquivo(self):
        self.save_photo()
        with self.captureOnCommitCallbacks(execute=True):
            response = self.client.patch('/api/profile/', {'remove_photo': True}, format='json')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['photo_url'], '')
        self.assertEqual(response.data['initials'], 'MS')
        self.assertEqual(list(Path(self.directory.name).rglob('*.jpg')), [])

    def test_mudar_nome_preserva_foto(self):
        photo = self.save_photo().data['photo_url']
        response = self.client.patch('/api/profile/', {'username': 'maria.sarau'}, format='json')
        self.assertEqual(response.data['photo_url'], photo)

    def test_conta_com_nome_antigo_pode_trocar_foto_sem_renomear(self):
        self.user.username = 'maria@example.com'
        self.user.save(update_fields=['username'])
        response = self.save_photo()
        self.assertEqual(response.data['username'], 'maria@example.com')
        self.assertTrue(response.data['photo_url'])

    def test_nome_invalido_nao_salva_foto(self):
        response = self.client.patch('/api/profile/', {'username': 'x', 'photo': self.image()}, format='multipart')
        self.assertEqual(response.status_code, 400)
        self.assertFalse(Profile.objects.exists())
        self.assertEqual(list(Path(self.directory.name).rglob('*.jpg')), [])

    def test_arquivo_invalido_ou_grande_nao_altera_foto_atual(self):
        previous = self.save_photo().data['photo_url']
        for upload in [SimpleUploadedFile('fake.jpg', b'not an image'),
                       SimpleUploadedFile('large.jpg', b'x' * (MAX_PHOTO_BYTES + 1))]:
            response = self.client.patch('/api/profile/', {'photo': upload}, format='multipart')
            self.assertEqual(response.status_code, 400)
            self.assertEqual(photo_url(get_user_model().objects.get(pk=self.user.pk)), previous)

    def test_foto_e_remocao_simultaneas_sao_recusadas(self):
        response = self.client.patch('/api/profile/', {'photo': self.image(), 'remove_photo': 'true'}, format='multipart')
        self.assertEqual(response.status_code, 400)
        self.assertFalse(Profile.objects.exists())

    def test_somente_o_usuario_autenticado_pode_alterar_sua_foto(self):
        self.save_photo(user_id=self.other.pk)
        self.assertFalse(Profile.objects.filter(user=self.other).exists())
        self.client.force_authenticate(None)
        response = self.client.patch('/api/profile/', {'photo': self.image()}, format='multipart')
        self.assertIn(response.status_code, (401, 403))
        self.assertEqual(Profile.objects.count(), 1)

    def test_excluir_conta_limpa_a_foto(self):
        self.save_photo()
        with self.captureOnCommitCallbacks(execute=True):
            self.user.delete()
        self.assertEqual(list(Path(self.directory.name).rglob('*.jpg')), [])

    def test_erro_ao_salvar_nao_deixa_arquivo_orfao(self):
        previous = self.save_photo().data['photo_url']
        with patch.object(Profile, 'save', side_effect=RuntimeError('storage transaction failed')):
            with self.assertRaises(RuntimeError):
                self.client.patch('/api/profile/', {'photo': self.image()}, format='multipart')
        self.assertEqual(len(list(Path(self.directory.name).rglob('*.jpg'))), 1)
        self.assertEqual(photo_url(get_user_model().objects.get(pk=self.user.pk)), previous)

    def test_foto_aparece_nas_paginas_e_na_fila_sem_queries_por_faixa(self):
        room = Room.objects.create(name='Sala', host=self.user)
        RoomMembership.objects.create(room=room, user=self.user)
        PlaybackState.objects.create(room=room)
        track = Track.objects.create(uploader=self.user, file='test.wav', title='Teste', duration_ms=1000, status='ready')
        RoomTrack.objects.create(room=room, track=track, added_by=self.user, position=0)
        with patch('rooms.services.events._broadcast') as broadcast:
            url = self.save_photo().data['photo_url']
        queue_event = next(call.args[1] for call in broadcast.call_args_list if call.args[1]['type'] == 'queue.update')
        self.assertEqual(queue_event['queue'][0]['added_by_photo_url'], url)
        with self.assertNumQueries(1):
            self.assertEqual(serialize_queue(room.id)[0]['added_by_photo_url'], url)
        self.client.force_login(self.user)
        for page in ['/', f'/rooms/{room.id}/']:
            response = self.client.get(page)
            self.assertContains(response, f'src="{url}"')

"""Dados opcionais do perfil, sem substituir o usuário do Django."""
import uuid

from django.conf import settings
from django.db import models


def profile_photo_path(instance, filename):
    return f'profiles/{instance.user_id}/{uuid.uuid4().hex}.jpg'


class Profile(models.Model):
    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE,
                               related_name='profile')
    photo = models.ImageField(upload_to=profile_photo_path, blank=True)

    def __str__(self):
        return self.user.get_username()

"""Limpeza da mídia quando a conta/perfil deixa de existir."""
from django.db import transaction
from django.db.models.signals import post_delete
from django.dispatch import receiver

from .models import Profile
from .photos import delete_photo


@receiver(post_delete, sender=Profile)
def delete_profile_photo(sender, instance, **kwargs):
    storage, name = instance.photo.storage, instance.photo.name
    transaction.on_commit(lambda: delete_photo(storage, name))

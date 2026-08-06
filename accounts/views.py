"""Atualização do nome e da foto da conta autenticada."""
import re

from django.contrib.auth import get_user_model
from django.db import transaction
from rest_framework import status
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from rooms.services.queue import _avatar_hue, _initials

from .models import Profile
from .photos import delete_photo, photo_url, prepare_photo

User = get_user_model()

MIN_TAMANHO = 3
MAX_TAMANHO = 30

# letras, números, ponto, hífen e sublinhado. Sem espaço: o nome aparece em
# lugares apertados (avatar, "adicionada por") e é usado como identificação.
NOME_VALIDO = re.compile(r'^[\w.-]+$')


def _perfil(user):
    return {
        'user_id': user.id,
        'username': user.username,
        'initials': _initials(user.username),
        'hue': _avatar_hue(user.id),
        'photo_url': photo_url(user),
    }


def _erro(mensagem):
    return Response({'detail': mensagem}, status=status.HTTP_400_BAD_REQUEST)


def _publish_profile(user_id):
    """Atualiza os avatares nas salas abertas usando o protocolo existente."""
    from rooms.models import RoomTrack
    from rooms.services.events import _broadcast
    from rooms.services.queue import serialize_queue, serialize_up_next

    room_ids = RoomTrack.objects.filter(added_by_id=user_id).values_list('room_id', flat=True).distinct()
    for room_id in room_ids:
        _broadcast(room_id, {'type': 'queue.update', 'queue': serialize_queue(room_id)})
        _broadcast(room_id, {'type': 'upnext.update', 'up_next': serialize_up_next(room_id)})


@api_view(['PATCH'])
@permission_classes([IsAuthenticated])
def update_profile(request):
    """Salva nome e foto juntos; campos omitidos preservam o valor atual."""
    upload = request.FILES.get('photo')
    remove_photo = request.data.get('remove_photo') in (True, 'true', '1', 1)
    if upload and remove_photo:
        return _erro('Escolha uma foto ou remova a atual, uma ação de cada vez.')
    if 'photo' in request.data and upload is None:
        return _erro('Selecione um arquivo de imagem.')
    if not any(key in request.data for key in ('username', 'photo', 'remove_photo')):
        return _erro('Informe o que deseja alterar no perfil.')

    nome = str(request.data.get('username', request.user.username) or '').strip()

    if 'username' in request.data:
        if not nome:
            return _erro('Digite um nome de usuário.')
        if len(nome) < MIN_TAMANHO or len(nome) > MAX_TAMANHO:
            return _erro(f'O nome precisa ter de {MIN_TAMANHO} a {MAX_TAMANHO} caracteres.')
        if not NOME_VALIDO.match(nome):
            return _erro('Use apenas letras, números, ponto, hífen e sublinhado.')

        # A validação de um nome novo não impede contas antigas de trocar a foto.
        tomado = User.objects.filter(username__iexact=nome).exclude(pk=request.user.pk).exists()
        if tomado:
            return _erro('Esse nome já está em uso.')

    photo = prepare_photo(upload) if upload else None
    stored = None
    try:
        with transaction.atomic():
            user = User.objects.select_for_update().get(pk=request.user.pk)
            # Uma atualização só de foto não deve reverter um nome recém-salvo.
            if 'username' in request.data:
                user.username = nome
                user.save(update_fields=['username'])
            if photo is not None or remove_photo:
                profile, _ = Profile.objects.get_or_create(user=user)
                previous = profile.photo.name
                storage = profile.photo.storage
                if photo is not None:
                    profile.photo.save('photo.jpg', photo, save=False)
                    stored = (storage, profile.photo.name)
                else:
                    profile.photo = ''
                profile.save(update_fields=['photo'])
                if previous:
                    transaction.on_commit(lambda: delete_photo(storage, previous))
            result = _perfil(user)
            transaction.on_commit(lambda: _publish_profile(user.id), robust=True)
    except Exception:
        if stored:
            delete_photo(*stored)
        raise
    return Response(result)


# --- cadastro local ----------------------------------------------------

def signup(request):
    """Cria a conta com usuário e senha e já entra na lista de salas.

    O formulário mora no modal "Criar conta" da tela de login. Com erro
    (usuário repetido, senhas diferentes, senha fraca), a própria tela de
    login volta com o modal aberto e a primeira mensagem do Django.
    """
    from django.contrib.auth import login as auth_login
    from django.contrib.auth.forms import UserCreationForm
    from django.shortcuts import redirect, render

    if request.user.is_authenticated:
        return redirect('home')
    if request.method != 'POST':
        return redirect('login')

    form = UserCreationForm(request.POST)
    if form.is_valid():
        user = form.save()
        auth_login(request, user, backend='django.contrib.auth.backends.ModelBackend')
        return redirect('home')

    erros = [msg for field_errors in form.errors.values() for msg in field_errors]
    return render(request, 'registration/login.html', {
        'signup_error': erros[0] if erros else 'Não foi possível criar a conta.',
        'signup_username': request.POST.get('username', ''),
        'google_configured': False,
        'apple_configured': False,
    }, status=400)

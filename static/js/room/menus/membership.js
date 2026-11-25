roomMenu.querySelector('[data-action="pin"]')?.addEventListener('click', async (e) => {
  const button = e.currentTarget;
  if (button.disabled) return;
  const fixar = !roomIsPinned;
  closeRoomMenu();
  button.disabled = true;
  try {
    const { ok, data } = await apiRequest(`/api/rooms/${ROOM_ID}/`, 'PATCH', { is_pinned: fixar });
    if (!ok) throw new Error('Falha ao atualizar a sala.');
    roomIsPinned = data?.is_pinned ?? fixar;
    pinLabel.textContent = roomIsPinned ? 'Desfixar' : 'Fixar';
    showToast(roomIsPinned ? 'Sala fixada.' : 'Sala desfixada.');
  } catch {
    showToast('Erro ao atualizar a sala.');
  } finally {
    button.disabled = false;
  }
});

roomMenu.querySelector('[data-action="leave-room"]')?.addEventListener('click', async () => {
  closeRoomMenu();
  const confirmed = await askConfirm({
    title: 'Sair da sala?',
    message: `Você sai de "${lastSavedName}" e vai precisar do código pra entrar de novo.`,
    confirmLabel: 'Sair da sala',
  });
  if (!confirmed) return;
  const { ok } = await apiRequest(`/api/rooms/${ROOM_ID}/leave/`, 'POST');
  if (ok) {
    resetSoundSettings();
    window.SarauNavigation.release();
    window.SarauUI.navigate(CTX.homeUrl);
  } else {
    showToast('Erro ao sair da sala.');
  }
});

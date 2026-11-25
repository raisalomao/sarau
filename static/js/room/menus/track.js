const trackMenu = document.getElementById('trackMenu');
const trackMenuRemove = document.getElementById('trackMenuRemove');
const trackMenuRemoveLabel = document.getElementById('trackMenuRemoveLabel');
let activeTrackMenuRoomTrackId = null;
let activeTrackMenuCanRemove = false;
let activeTrackMenuAddedBy = null;

function refreshTrackRemovalPermission() {
  activeTrackMenuCanRemove = IS_HOST || GUESTS_CAN_DELETE || activeTrackMenuAddedBy === CURRENT_USER_ID;
  trackMenuRemoveLabel.textContent = activeTrackMenuCanRemove ? 'Deletar' : 'Pedir remoção';
}

function openTrackMenu(btn, item) {
  const addedBy = item.dataset.addedBy;
  activeTrackMenuAddedBy = addedBy === '' ? null : parseInt(addedBy, 10);
  refreshTrackRemovalPermission();
  activeTrackMenuRoomTrackId = parseInt(item.dataset.roomTrackId, 10);
  openMenu(trackMenu, btn);
}

function closeTrackMenu() {
  closeMenu(trackMenu);
}

document.getElementById('trackMenuQueueNext').addEventListener('click', () => {
  const roomTrackId = activeTrackMenuRoomTrackId;
  closeTrackMenu();
  if (!roomTrackId) return;

  const faixa = QUEUE.find((item) => item.room_track_id === roomTrackId);
  player.upNextAdd(roomTrackId);
});

document.getElementById('trackMenuRename')?.addEventListener('click', () => {
  const roomTrackId = activeTrackMenuRoomTrackId;
  closeTrackMenu();
  const item = QUEUE.find((q) => q.room_track_id === roomTrackId);
  if (item) openRenomearFaixa(item.track_id);
});

document.getElementById('trackMenuExport')?.addEventListener('click', () => {
  const roomTrackId = activeTrackMenuRoomTrackId;
  closeTrackMenu();
  const item = QUEUE.find((q) => q.room_track_id === roomTrackId);
  if (item) exportaFaixa(item.track_id);
});

function exportaFaixa(trackId) {
  const item = QUEUE.find((q) => q.track_id === trackId);
  baixaComAviso(`/api/rooms/${ROOM_ID}/export-track/?track=${trackId}`);
}

document.getElementById('trackMenuStudio')?.addEventListener('click', () => {
  const roomTrackId = activeTrackMenuRoomTrackId;
  closeTrackMenu();
  const item = QUEUE.find((q) => q.room_track_id === roomTrackId);
  if (item) abreStudio(item.track_id);
});

trackMenuRemove.addEventListener('click', async () => {
  const roomTrackId = activeTrackMenuRoomTrackId;
  const canRemove = activeTrackMenuCanRemove;
  closeTrackMenu();
  if (!roomTrackId) return;

  if (!canRemove) {
    player.requestRemoveTrack(roomTrackId);
    aguardaRespostaDaRemocao(roomTrackId);
    showToast('Pedido enviado.');
    return;
  }

  const faixa = QUEUE.find((item) => item.room_track_id === roomTrackId);
  const nome = faixa && faixa.title ? `"${faixa.title}"` : 'Esta faixa';

  const confirmado = await askConfirm({
    title: 'Remover da sala?',
    message: `${nome} será removida da sala.`,
    confirmLabel: 'Remover',
  });
  if (confirmado) player.removeTrack(roomTrackId);
});

const queueTrackMenu = document.getElementById('queueTrackMenu');
const queueTrackGoToRoom = document.getElementById('queueTrackGoToRoom');
const queueTrackSep = document.getElementById('queueTrackSep');
const queueTrackQueueNext = document.getElementById('queueTrackQueueNext');
const queueTrackRemove = document.getElementById('queueTrackRemove');

let filaMenuRoomTrackId = null;
let filaMenuEntradaId = null;
let filaMenuChave = '';

window.SarauUI.register(queueTrackMenu);

function filaMenuAberto() {
  return window.SarauUI.isOpen(queueTrackMenu);
}

function abreMenuDaFaixaNaFila(botao, item) {
  const roomTrackId = parseInt(item.dataset.roomTrackId, 10);
  const entradaId = item.dataset.entryId ? parseInt(item.dataset.entryId, 10) : null;
  const chave = `${roomTrackId}:${entradaId ?? ''}`;
  if (filaMenuAberto() && filaMenuChave === chave) {
    fechaMenuDaFaixaNaFila();
    return;
  }
  filaMenuRoomTrackId = roomTrackId;
  filaMenuEntradaId = entradaId;
  filaMenuChave = chave;
  queueTrackRemove.hidden = entradaId === null;
  queueTrackGoToRoom.hidden = !window.SarauNavigation?.isHome;
  queueTrackSep.hidden = queueTrackGoToRoom.hidden;
  window.SarauUI.open(queueTrackMenu, botao, { align: 'end', prefer: 'above' });
}

function fechaMenuDaFaixaNaFila() {
  window.SarauUI.close(queueTrackMenu);
}

queueTrackGoToRoom.addEventListener('click', () => {
  fechaMenuDaFaixaNaFila();
  queueListModal.hidden = true;
  if (!window.SarauNavigation?.navigate(`/rooms/${ROOM_ID}/`)) location.href = `/rooms/${ROOM_ID}/`;
});

queueTrackQueueNext.addEventListener('click', () => {
  const roomTrackId = filaMenuRoomTrackId;
  fechaMenuDaFaixaNaFila();
  if (!roomTrackId) return;
  player.upNextAdd(roomTrackId);
});

queueTrackRemove.addEventListener('click', () => {
  const entradaId = filaMenuEntradaId;
  fechaMenuDaFaixaNaFila();
  if (entradaId !== null) player.upNextRemove(entradaId);
});

document.addEventListener('click', (e) => {
  if (!filaMenuAberto()) return;
  if (queueTrackMenu.contains(e.target) || e.target.closest?.('.queue-track-kebab')) return;
  fechaMenuDaFaixaNaFila();
});

queueListContainer.addEventListener('scroll', () => {
  if (filaMenuAberto()) fechaMenuDaFaixaNaFila();
}, { passive: true });

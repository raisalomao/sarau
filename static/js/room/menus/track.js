/* Ações do menu de cada faixa.
 * Ordem de carga: rooms/partials/room/_scripts.html. */

// --- menu por faixa ---
const trackMenu = document.getElementById('trackMenu');
const trackMenuRemove = document.getElementById('trackMenuRemove');
const trackMenuRemoveLabel = document.getElementById('trackMenuRemoveLabel');
let activeTrackMenuRoomTrackId = null;
let activeTrackMenuCanRemove = false;
let activeTrackMenuAddedBy = null;

function refreshTrackRemovalPermission() {
  activeTrackMenuCanRemove = IS_HOST || GUESTS_CAN_DELETE || activeTrackMenuAddedBy === CURRENT_USER_ID;
  trackMenuRemoveLabel.textContent = activeTrackMenuCanRemove ? 'Remover' : 'Pedir remoção';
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

// --- adicionar à fila (tocar a seguir) --------------------------------
//
// "Adicionar à fila" move a faixa pra logo depois da que está tocando, em
// vez de empurrar pro fim: é o que se espera ao escolher a próxima música
// no meio de uma sessão. A ordem é enviada com o mesmo `reorder_tracks` do
// arraste, então não precisou de endpoint novo.
document.getElementById('trackMenuQueueNext').addEventListener('click', () => {
  const roomTrackId = activeTrackMenuRoomTrackId;
  closeTrackMenu();
  if (!roomTrackId) return;

  // Enfileira e pronto: a ordem da lista principal NÃO muda. Antes isto
  // movia a faixa pra logo depois da atual, o que bagunçava a biblioteca
  // da sala inteira pra todo mundo só pra escolher a próxima música.
  const faixa = QUEUE.find((item) => item.room_track_id === roomTrackId);
  player.upNextAdd(roomTrackId);
  showToast('Adicionada à fila.');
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

/** Baixa o arquivo da faixa.
 *
 *  O link aponta pro endpoint da sala, e não pra URL da mídia, por dois
 *  motivos: é lá que a permissão é conferida de verdade, e é de lá que vem
 *  o nome do arquivo — no disco a faixa pode se chamar `a1b2c3.wav`, e
 *  "meu último semestre.wav" é o que a pessoa espera ver na pasta. */
function exportaFaixa(trackId) {
  const item = QUEUE.find((q) => q.track_id === trackId);
  const link = document.createElement('a');
  link.href = `/api/rooms/${ROOM_ID}/export-track/?track=${trackId}`;
  link.download = '';        // o nome vem do servidor (Content-Disposition)
  document.body.appendChild(link);
  link.click();
  link.remove();
  showToast('Baixando…');
}

// --- studio -----------------------------------------------------------
//
// Tomou o lugar de "Mais informações" no menu: editar a faixa é sobre ESTA
// faixa, e a ficha técnica (tom, BPM, formato) passou a aparecer no
// cabeçalho do próprio Studio, então nada se perdeu no caminho.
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

  // Pedir remoção não precisa de confirmação: quem decide é a outra
  // pessoa, e o pior caso é um pedido a mais. Remover de verdade some com
  // a faixa pra sala inteira, e isso não tem desfazer.
  if (!canRemove) {
    player.requestRemoveTrack(roomTrackId);
    showToast('Pedido enviado.');
    return;
  }

  const faixa = QUEUE.find((item) => item.room_track_id === roomTrackId);
  const nome = faixa && faixa.title ? `"${faixa.title}"` : 'esta faixa';

  const confirmado = await askConfirm({
    title: 'Remover da sala?',
    message: `${nome} sai da fila pra todo mundo. O arquivo continua com quem `
      + 'subiu, mas pra recolocar aqui vai ser preciso enviar de novo.',
    confirmLabel: 'Remover',
  });
  if (confirmado) player.removeTrack(roomTrackId);
});



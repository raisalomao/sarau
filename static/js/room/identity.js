/* =========================================================================
 * Identidade da sala: edição do nome e atualizações recebidas pelo player.
 *
 * Parte da sala (static/js/room/). Os arquivos compartilham escopo e são
 * carregados na ordem definida em rooms/partials/room/_scripts.html — a
 * ordem importa: cada um usa o que os anteriores declararam.
 * ====================================================================== */

// ---------------------------------------------------------------------
// título editável
// ---------------------------------------------------------------------

const roomNameEl = document.getElementById('roomNameEditable');
const MAX_LENGTH = 40;

roomNameEl.addEventListener('keydown', function (e) {
  if (e.key === 'Enter') {
    e.preventDefault();
    this.blur();
    return;
  }
  const allowedKeys = ['Backspace', 'Delete', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Tab'];
  if (this.textContent.length >= MAX_LENGTH && !allowedKeys.includes(e.key) && !e.ctrlKey && !e.metaKey) {
    e.preventDefault();
  }
});

roomNameEl.addEventListener('paste', function (e) {
  e.preventDefault();
  const text = (e.clipboardData || window.clipboardData).getData('text/plain');
  const selection = window.getSelection();
  if (!selection.rangeCount) return;
  selection.deleteFromDocument();
  const remainingSpace = MAX_LENGTH - this.textContent.length;
  if (remainingSpace > 0) {
    const textNode = document.createTextNode(text.slice(0, remainingSpace));
    selection.getRangeAt(0).insertNode(textNode);
    selection.collapseToEnd();
  }
});

let lastSavedName = roomNameEl.textContent.trim();

/** Ponto único de "o nome da sala mudou".
 *
 *  Renomear não recarrega mais a página, então tudo que exibe o nome
 *  precisa ser repintado aqui — inclusive o título da aba do navegador,
 *  que antes só mudava no próximo F5. Vale pra quem renomeou E pra quem
 *  recebeu a mudança pelo WebSocket. */
function setRoomName(name) {
  const clean = String(name || '').trim();
  if (!clean) return;

  lastSavedName = clean;
  if (roomNameEl.textContent.trim() !== clean) roomNameEl.textContent = clean;

  if (!window.SarauNavigation?.isHome) document.title = `[${clean} — sarau]`;

  const floatingSub = document.querySelector('.floating-player-sub');
  if (floatingSub) floatingSub.textContent = clean;
  document.querySelector('a.floating-player-info')?.setAttribute('aria-label', `Voltar para a sala ${clean}`);

  // o popover da fila usa o nome da sala como legenda de cada faixa
  if (typeof queueListModal !== 'undefined' && queueListModal && !queueListModal.hidden) {
    renderQueueModal();
  }

  // o Studio mostra "projeto · quem subiu · duração" embaixo do nome da
  // faixa, e o projeto É a sala: renomear lá em cima tem de chegar aqui
  if (typeof studioAberto !== 'undefined' && studioAberto) studioPinta();
}

/** Salva o novo nome. Devolve true/false pra quem chamou decidir o que
 *  fazer com o erro (toast no inline, mensagem dentro do modal). */
async function saveRoomName(newName) {
  const clean = String(newName || '').trim();
  if (!clean || clean === lastSavedName) return true;
  if (!IS_HOST) return false;

  const { ok } = await apiRequest(`/api/rooms/${ROOM_ID}/`, 'PATCH', { name: clean });
  if (ok) setRoomName(clean);
  return ok;
}

roomNameEl.addEventListener('blur', async () => {
  const newName = roomNameEl.textContent.trim();
  if (!newName || newName === lastSavedName) {
    roomNameEl.textContent = lastSavedName;
    return;
  }
  if (!IS_HOST) {
    roomNameEl.textContent = lastSavedName;
    showToast('Só o host pode renomear.');
    return;
  }
  const ok = await saveRoomName(newName);
  if (ok) {
    showToast('Sala renomeada.');
  } else {
    roomNameEl.textContent = lastSavedName;
    showToast('Erro ao renomear.');
  }
});

// o host renomeou pelo modal (ou por outro dispositivo): todo mundo na
// sala recebe o evento e atualiza nome e capa sem recarregar
player.onRoomUpdate = (room) => {
  if (!room) return;
  if (room.guests_can_adjust_sync !== undefined) {
    ROOM_SETTINGS.guests_can_adjust_sync = !!room.guests_can_adjust_sync;
    GUESTS_CAN_ADJUST_SYNC = !!room.guests_can_adjust_sync;
    aplicaPermissaoDeSincronia();
  }
  if (room.guests_can_delete_tracks !== undefined) {
    ROOM_SETTINGS.guests_can_delete_tracks = !!room.guests_can_delete_tracks;
    GUESTS_CAN_DELETE = !!room.guests_can_delete_tracks;
    refreshTrackRemovalPermission();
  }
  if (room.name) setRoomName(room.name);
  if (room.is_pinned !== undefined) {
    roomIsPinned = room.is_pinned;
    if (pinLabel) pinLabel.textContent = roomIsPinned ? 'Desfixar sala' : 'Fixar sala';
  }
  // as duas regras que mudam a cara da sala na hora, pra quem mudou e pra
  // quem só estava com a página aberta
  if (room.show_cover !== undefined) {
    ROOM_SETTINGS.show_cover = !!room.show_cover;
    aplicaMostrarCapa(room.show_cover);
  }
  if (room.aura_music_sync !== undefined) {
    ROOM_SETTINGS.aura_music_sync = !!room.aura_music_sync;
    aplicaAuraSync(room.aura_music_sync);
  }
  if (room.show_uploader_avatars !== undefined) {
    ROOM_SETTINGS.show_uploader_avatars = !!room.show_uploader_avatars;
    aplicaMostrarAvatares(room.show_uploader_avatars);
  }
  if (room.guests_can_change_tracks !== undefined) {
    ROOM_SETTINGS.guests_can_change_tracks = !!room.guests_can_change_tracks;
    GUESTS_CAN_CHANGE = !!room.guests_can_change_tracks;
    pintaTrocaDeFaixa();
  }
  if (room.studio_collab_enabled !== undefined) {
    ROOM_SETTINGS.studio_collab_enabled = !!room.studio_collab_enabled;
    STUDIO_COLLAB = !!room.studio_collab_enabled;
    pintaAcessoAoStudio();
  }
  if (room.guests_can_rename_tracks !== undefined
      || room.guests_can_export_tracks !== undefined
      || room.guests_can_replace_tracks !== undefined) {
    ROOM_SETTINGS.guests_can_rename_tracks = !!room.guests_can_rename_tracks;
    ROOM_SETTINGS.guests_can_export_tracks = !!room.guests_can_export_tracks;
    ROOM_SETTINGS.guests_can_replace_tracks = !!room.guests_can_replace_tracks;
    GUESTS_CAN_RENAME = !!room.guests_can_rename_tracks;
    GUESTS_CAN_EXPORT = !!room.guests_can_export_tracks;
    GUESTS_CAN_REPLACE = !!room.guests_can_replace_tracks;
    pintaPermissoesDaFaixa();
  }
  if (window.SarauCover) window.SarauCover.applyRoom(room);
};

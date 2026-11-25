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

function setRoomName(name) {
  const clean = String(name || '').trim();
  if (!clean) return;

  lastSavedName = clean;
  if (roomNameEl.textContent.trim() !== clean) roomNameEl.textContent = clean;

  if (!window.SarauNavigation?.isHome) document.title = `[${clean} — sarau]`;

  const floatingSub = document.querySelector('.floating-player-sub');
  if (floatingSub) floatingSub.textContent = clean;
  document.querySelector('a.floating-player-info')?.setAttribute('aria-label', `Voltar para a sala ${clean}`);

  if (typeof queueListModal !== 'undefined' && queueListModal && !queueListModal.hidden) {
    renderQueueModal();
  }

  if (typeof studioAberto !== 'undefined' && studioAberto) studioPinta();
}

async function saveRoomName(newName) {
  const clean = String(newName || '').trim();
  if (!clean || clean === lastSavedName) return true;
  if (!IS_HOST) return false;

  const { ok } = await apiRequest(`/api/rooms/${ROOM_ID}/`, 'PATCH', { name: clean });
  if (ok) setRoomName(clean);
  return ok;
}

roomNameEl.addEventListener('blur', async () => {
  roomNameEl.scrollLeft = 0;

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

player.onRoomUpdate = (room) => {
  if (!room) return;
  if (room.guests_can_delete_tracks !== undefined) {
    ROOM_SETTINGS.guests_can_delete_tracks = !!room.guests_can_delete_tracks;
    GUESTS_CAN_DELETE = !!room.guests_can_delete_tracks;
    refreshTrackRemovalPermission();
  }
  if (room.name) setRoomName(room.name);
  if (room.is_pinned !== undefined) {
    roomIsPinned = room.is_pinned;
    if (pinLabel) pinLabel.textContent = roomIsPinned ? 'Desfixar' : 'Fixar';
  }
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

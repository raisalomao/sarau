const roomSettingsModal = document.getElementById('roomSettingsModal');
const settingsSaveBtn = document.getElementById('settingsSaveBtn');
const settingsGuestLimit = document.getElementById('settingsGuestLimit');
const settingsGuestLimitVal = document.getElementById('settingsGuestLimitVal');
const settingsGuestHint = document.getElementById('settingsGuestHint');
const settingsTrackLimit = document.getElementById('settingsTrackLimit');
const settingsTrackLimitBtn = document.getElementById('settingsTrackLimitBtn');
const settingsGuestDelete = document.getElementById('settingsGuestDelete');
const settingsStudioCollab = document.getElementById('settingsStudioCollab');
const settingsShowCover = document.getElementById('settingsShowCover');
const settingsGuestRename = document.getElementById('settingsGuestRename');
const settingsGuestReplace = document.getElementById('settingsGuestReplace');
const settingsGuestExport = document.getElementById('settingsGuestExport');
const settingsAuraSync = document.getElementById('settingsAuraSync');
const settingsShowAvatars = document.getElementById('settingsShowAvatars');
const settingsGuestChange = document.getElementById('settingsGuestChange');
const settingsError = document.getElementById('settingsError');

let ROOM_SETTINGS = {
  guest_limit: CTX.guestLimit != null ? CTX.guestLimit : 100,
  track_limit: CTX.trackLimit != null ? CTX.trackLimit : null,
  guests_can_delete_tracks: !!CTX.guestsCanDeleteTracks,
  studio_collab_enabled: !!CTX.studioCollabEnabled,
  show_cover: CTX.showCover !== false,
  aura_music_sync: CTX.auraMusicSync !== false,
  guests_can_rename_tracks: !!CTX.guestsCanRenameTracks,
  guests_can_replace_tracks: !!CTX.guestsCanReplaceTracks,
  guests_can_export_tracks: !!CTX.guestsCanExportTracks,
  guests_can_change_tracks: CTX.guestsCanChangeTracks !== false,
  show_uploader_avatars: CTX.showUploaderAvatars !== false,
};

document.querySelectorAll('.room-settings-tab').forEach((botao) => {
  botao.addEventListener('click', () => {
    const nome = botao.dataset.settingsTab;
    document.querySelectorAll('.room-settings-tab').forEach((b) => {
      b.classList.toggle('active', b === botao);
    });
    document.querySelectorAll('.room-settings-pane').forEach((pane) => {
      pane.classList.toggle('active', pane.id === `settings-pane-${nome}`);
    });
    ajustaAlturaDasListas();
  });
});

function ajustaAlturaDasListas() {
  document.querySelectorAll('#roomSettingsModal .room-settings-list').forEach((lista) => {
    const linhas = lista.querySelectorAll('.room-settings-switch-row');
    const visiveis = Number(lista.dataset.visibleOptions) || 2;
    if (!lista.offsetParent || linhas.length < visiveis) return;
    for (let i = 0; i < 2; i += 1) {
      const bordas = lista.offsetHeight - lista.clientHeight;
      const ultima = linhas[visiveis - 1];
      lista.style.maxHeight = `${ultima.offsetTop + ultima.offsetHeight + bordas}px`;
    }
  });
}

window.addEventListener('resize', ajustaAlturaDasListas);

function pintaInterruptor(botao, ligado) {
  if (!botao) return;
  botao.classList.toggle('is-on', !!ligado);
  botao.setAttribute('aria-checked', String(!!ligado));
}

function pintaConfiguracoes() {
  if (!roomSettingsModal) return;

  settingsGuestLimit.value = ROOM_SETTINGS.guest_limit;
  if (settingsGuestLimitVal) settingsGuestLimitVal.textContent = ROOM_SETTINGS.guest_limit;
  settingsTrackLimit.value = ROOM_SETTINGS.track_limit == null ? '' : ROOM_SETTINGS.track_limit;

  pintaInterruptor(settingsGuestDelete, ROOM_SETTINGS.guests_can_delete_tracks);
  pintaInterruptor(settingsGuestRename, ROOM_SETTINGS.guests_can_rename_tracks);
  pintaInterruptor(settingsGuestReplace, ROOM_SETTINGS.guests_can_replace_tracks);
  pintaInterruptor(settingsGuestExport, ROOM_SETTINGS.guests_can_export_tracks);
  pintaInterruptor(settingsStudioCollab, ROOM_SETTINGS.studio_collab_enabled);
  pintaInterruptor(settingsShowCover, ROOM_SETTINGS.show_cover);
  pintaInterruptor(settingsShowAvatars, ROOM_SETTINGS.show_uploader_avatars);
  pintaInterruptor(settingsGuestChange, ROOM_SETTINGS.guests_can_change_tracks);
  auraDesejada = ROOM_SETTINGS.aura_music_sync;
  pintaDependenciaDaAura();

  settingsError.textContent = '';
}

function aplicaMostrarCapa(mostrar) {
  SHOW_COVER = mostrar !== false;
  document.getElementById('roomSidebar')?.classList.toggle('is-hidden', !SHOW_COVER);

  aplicaAuraSync(ROOM_SETTINGS.aura_music_sync);
}

async function salvaConfiguracao(dados) {
  settingsError.textContent = '';
  const { ok, data } = await apiRequest(`/api/rooms/${ROOM_ID}/`, 'PATCH', dados);
  if (ok) {
    Object.assign(ROOM_SETTINGS, dados);
    return null;
  }

  const primeiro = data && typeof data === 'object'
    ? Object.values(data).flat()[0] : null;
  const mensagem = primeiro || 'Não foi possível salvar (só quem criou a sala pode).';
  settingsError.textContent = mensagem;
  return mensagem;
}

if (roomSettingsModal) {
  document.getElementById('roomSettingsBtn')?.addEventListener('click', () => {
    closeRoomMenu();
    pintaConfiguracoes();
    openModal(roomSettingsModal, settingsGuestLimit);
    ajustaAlturaDasListas();
  });

  settingsGuestLimit.addEventListener('input', () => {
    const novo = parseInt(settingsGuestLimit.value, 10);
    if (settingsGuestLimitVal) settingsGuestLimitVal.textContent = novo;
    if (settingsGuestHint) settingsGuestHint.textContent = `Até ${novo} convidado${novo === 1 ? '' : 's'}. `
      + 'Quem criou a sala não ocupa vaga.';
  });

  [settingsGuestDelete, settingsGuestRename, settingsGuestReplace, settingsGuestExport,
   settingsGuestChange, settingsStudioCollab, settingsShowCover, settingsAuraSync,
   settingsShowAvatars].forEach((botao) => {
    botao?.addEventListener('click', () => {
      if (botao.disabled) return;
      pintaInterruptor(botao, !botao.classList.contains('is-on'));
      if (botao === settingsAuraSync) auraDesejada = botao.classList.contains('is-on');
      if (botao === settingsShowCover) { pintaDependenciaDaAura(); ajustaAlturaDasListas(); }
    });
  });

  settingsSaveBtn.addEventListener('click', async () => {
    const bruto = settingsTrackLimit.value.trim();
    const teto = bruto === '' ? null : parseInt(bruto, 10);
    if (teto !== null && (!isFinite(teto) || teto < 1)) {
      settingsError.textContent = 'O limite de faixas precisa ser pelo menos 1 '
        + '(ou vazio para não limitar).';
      return;
    }

    settingsSaveBtn.disabled = true;
    const erro = await salvaConfiguracao({
      guest_limit: parseInt(settingsGuestLimit.value, 10),
      track_limit: teto,
      guests_can_delete_tracks: settingsGuestDelete.classList.contains('is-on'),
      guests_can_rename_tracks: settingsGuestRename.classList.contains('is-on'),
      guests_can_replace_tracks: settingsGuestReplace.classList.contains('is-on'),
      guests_can_export_tracks: settingsGuestExport.classList.contains('is-on'),
      guests_can_change_tracks: settingsGuestChange.classList.contains('is-on'),
      studio_collab_enabled: settingsStudioCollab.classList.contains('is-on'),
      show_cover: settingsShowCover.classList.contains('is-on'),
      show_uploader_avatars: settingsShowAvatars.classList.contains('is-on'),
      aura_music_sync: auraDesejada,
    });
    settingsSaveBtn.disabled = false;

    if (erro) {
      pintaConfiguracoes();
      settingsError.textContent = erro;
      return;
    }
    showToast('Configurações salvas.');
    closeModal(roomSettingsModal);
  });

  document.getElementById('settingsDeleteRoomBtn').addEventListener('click', async () => {
    const confirmed = await askConfirm({
      title: 'Deletar sala?',
      message: `"${lastSavedName}" e todas as faixas dela somem pra todo mundo. Essa ação não pode ser desfeita.`,
      confirmLabel: 'Deletar',
    });
    if (!confirmed) return;

    const { ok } = await apiRequest(`/api/rooms/${ROOM_ID}/`, 'DELETE');
    if (ok) {
      resetSoundSettings();
      window.SarauNavigation.release();
      window.SarauUI.navigate(CTX.homeUrl);
    } else {
      settingsError.textContent = 'Não foi possível deletar a sala.';
    }
  });
}

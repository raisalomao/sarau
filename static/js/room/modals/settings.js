/* Configurações e permissões da sala.
 * Ordem de carga: rooms/partials/room/_scripts.html. */

// =====================================================================
// Configurações da sala
// =====================================================================
//
// Renomear e deletar moraram no menu dos três pontinhos até aqui. Viraram
// parte deste modal porque são regras da sala, e não atalhos: ficam ao lado
// do limite de convidados, do teto de faixas e da permissão de exclusão.
//
// Um botão "Salvar" só, no rodapé: os três ajustes costumam ser revistos
// juntos, e um botão por campo fazia parecer que cada um era uma operação
// separada. Renomear saiu daqui — o nome se edita no título da sala.

const roomSettingsModal = document.getElementById('roomSettingsModal');
const settingsSaveBtn = document.getElementById('settingsSaveBtn');
const settingsGuestLimit = document.getElementById('settingsGuestLimit');
const settingsGuestLimitVal = document.getElementById('settingsGuestLimitVal');
const settingsGuestHint = document.getElementById('settingsGuestHint');
const settingsTrackLimit = document.getElementById('settingsTrackLimit');
const settingsTrackLimitBtn = document.getElementById('settingsTrackLimitBtn');
const settingsGuestDelete = document.getElementById('settingsGuestDelete');
const settingsGuestSync = document.getElementById('settingsGuestSync');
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
  guests_can_adjust_sync: !!CTX.guestsCanAdjustSync,
  studio_collab_enabled: !!CTX.studioCollabEnabled,
  show_cover: CTX.showCover !== false,
  aura_music_sync: CTX.auraMusicSync !== false,
  guests_can_rename_tracks: !!CTX.guestsCanRenameTracks,
  guests_can_replace_tracks: !!CTX.guestsCanReplaceTracks,
  guests_can_export_tracks: !!CTX.guestsCanExportTracks,
  guests_can_change_tracks: CTX.guestsCanChangeTracks !== false,
  show_uploader_avatars: CTX.showUploaderAvatars !== false,
};

// Abas do modal: aparência da sala e permissões dos convidados.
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

/** Mede as opções visíveis; duas passadas acomodam a barra de rolagem. */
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

/** Desenha um dos interruptores do modal. Vira na hora do clique; o que
 *  vale é o estado dele quando se aperta "Salvar". */
function pintaInterruptor(botao, ligado) {
  if (!botao) return;
  botao.classList.toggle('is-on', !!ligado);
  botao.setAttribute('aria-checked', String(!!ligado));
}

function pintaConfiguracoes() {
  if (!roomSettingsModal) return;

  // O número ao lado do campo e a frase de apoio são ENFEITE: dá pra
  // comentá-los no template sem que nada deixe de funcionar. Sem estas
  // guardas não dava — escrever num elemento que não existe estourava aqui
  // dentro, e como `pintaConfiguracoes` roda ANTES de abrir, o modal
  // inteiro parava de abrir por causa de um `<span>` comentado.
  settingsGuestLimit.value = ROOM_SETTINGS.guest_limit;
  if (settingsGuestLimitVal) settingsGuestLimitVal.textContent = ROOM_SETTINGS.guest_limit;
  settingsTrackLimit.value = ROOM_SETTINGS.track_limit == null ? '' : ROOM_SETTINGS.track_limit;

  pintaInterruptor(settingsGuestDelete, ROOM_SETTINGS.guests_can_delete_tracks);
  pintaInterruptor(settingsGuestSync, ROOM_SETTINGS.guests_can_adjust_sync);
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

/** Liga e desliga a capa grande da sala.
 *
 *  Some com a COLUNA inteira, não só com a foto: o quadro vazio com o
 *  gradiente continuaria comendo 400px de tela. A primeira pintura vem do
 *  servidor (ver `_room_cover.html`), então isto aqui só existe pro caso
 *  ao vivo — o host virando o interruptor com a sala cheia. */
function aplicaMostrarCapa(mostrar) {
  SHOW_COVER = mostrar !== false;
  document.getElementById('roomSidebar')?.classList.toggle('is-hidden', !SHOW_COVER);

  // A auréola vai junto: é a luz de trás da capa, e um efeito invisível
  // lendo o analisador a cada 120 ms é o custo que quem desligou a capa
  // não pediu pra pagar. O valor guardado dela não é tocado — religar a
  // capa devolve o fundo como estava (ver `aplicaAuraSync`).
  aplicaAuraSync(ROOM_SETTINGS.aura_music_sync);
}

/** Salva os campos e devolve o erro do servidor, se houver — quem chamou
 *  decide se mostra ou desfaz. */
async function salvaConfiguracao(dados) {
  settingsError.textContent = '';
  const { ok, data } = await apiRequest(`/api/rooms/${ROOM_ID}/`, 'PATCH', dados);
  if (ok) {
    Object.assign(ROOM_SETTINGS, dados);
    return null;
  }

  // o serializer devolve {campo: [mensagem]}; a primeira já explica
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

  // --- limite de convidados ---
  // o número acompanha o dedo; o servidor só é avisado quando solta, senão
  // seria um PATCH por pixel arrastado
  settingsGuestLimit.addEventListener('input', () => {
    const novo = parseInt(settingsGuestLimit.value, 10);
    if (settingsGuestLimitVal) settingsGuestLimitVal.textContent = novo;
    if (settingsGuestHint) settingsGuestHint.textContent = `Até ${novo} convidado${novo === 1 ? '' : 's'}. `
      + 'Quem criou a sala não ocupa vaga.';
  });

  // --- interruptores ---
  // viram na hora; o que vale é o estado deles quando se aperta "Salvar"
  [settingsGuestDelete, settingsGuestSync, settingsGuestRename, settingsGuestReplace, settingsGuestExport,
   settingsGuestChange, settingsStudioCollab, settingsShowCover, settingsAuraSync,
   settingsShowAvatars].forEach((botao) => {
    botao?.addEventListener('click', () => {
      if (botao.disabled) return;
      pintaInterruptor(botao, !botao.classList.contains('is-on'));
      // capa e auréola andam juntas: virar a de cima apaga (ou acende) a
      // de baixo na hora, sem esperar o "Salvar"
      if (botao === settingsAuraSync) auraDesejada = botao.classList.contains('is-on');
      // o aviso de dependência da auréola muda a altura da linha dela
      if (botao === settingsShowCover) { pintaDependenciaDaAura(); ajustaAlturaDasListas(); }
    });
  });

  // --- salvar ---
  settingsSaveBtn.addEventListener('click', async () => {
    const bruto = settingsTrackLimit.value.trim();
    // vazio é "sem teto"; zero seria "nenhuma faixa", que é outra coisa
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
      guests_can_adjust_sync: settingsGuestSync.classList.contains('is-on'),
      guests_can_rename_tracks: settingsGuestRename.classList.contains('is-on'),
      guests_can_replace_tracks: settingsGuestReplace.classList.contains('is-on'),
      guests_can_export_tracks: settingsGuestExport.classList.contains('is-on'),
      guests_can_change_tracks: settingsGuestChange.classList.contains('is-on'),
      studio_collab_enabled: settingsStudioCollab.classList.contains('is-on'),
      show_cover: settingsShowCover.classList.contains('is-on'),
      show_uploader_avatars: settingsShowAvatars.classList.contains('is-on'),
      // o DESEJO, não o interruptor: apagado por dependência, ele gravaria
      // um "off" que apagaria a escolha pra quando a capa voltar
      aura_music_sync: auraDesejada,
    });
    settingsSaveBtn.disabled = false;

    if (erro) {
      // o servidor recusou (a sala já tem mais gente ou mais faixas que
      // isso): os controles voltam pro valor real em vez de mentir
      pintaConfiguracoes();
      settingsError.textContent = erro;
      return;
    }
    showToast('Configurações salvas.');
    closeModal(roomSettingsModal);
  });

  // --- deletar ---
  document.getElementById('settingsDeleteRoomBtn').addEventListener('click', async () => {
    const confirmed = await askConfirm({
      title: 'Deletar sala?',
      message: `"${lastSavedName}" e todas as faixas dela somem pra todo mundo. Essa ação não pode ser desfeita.`,
      confirmLabel: 'Deletar sala',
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

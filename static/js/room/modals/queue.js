const floatingQueueBtn = document.getElementById('floatingQueueBtn');
const queueListModal = document.getElementById('queueListModal');
const queueListContainer = document.getElementById('queueListContainer');
const closeQueueBtn = document.getElementById('closeQueueBtn');
const queueClearBtn = document.getElementById('queueClearBtn');

const arrasteDaFila = ligaArrasteDeLista({
  raiz: queueListContainer,
  seletor: '.queue-track-item',
  rolavel: queueListContainer,
  aoReordenar: (raiz) => {
    const ordem = ordemDaLista(raiz, '.queue-track-item');
    if (ordem.length) player.reorderTracks(ordem);
  },
});

function attachQueueDragHandlers(item) {
  arrasteDaFila.anexa(item);
}

function secaoDaFila(titulo, acao) {
  const cabecalho = document.createElement('div');
  cabecalho.className = 'queue-section';

  const rotulo = document.createElement('span');
  rotulo.textContent = titulo;
  cabecalho.appendChild(rotulo);

  if (acao) {
    const botao = document.createElement('button');
    botao.type = 'button';
    botao.className = 'queue-section-action';
    botao.textContent = acao.rotulo;
    botao.addEventListener('click', acao.aoClicar);
    cabecalho.appendChild(botao);
  }
  return cabecalho;
}

function renderUpNext(roomName) {
  if (!UP_NEXT.length) return;

  queueListContainer.appendChild(secaoDaFila('A seguir'));

  UP_NEXT.forEach((item) => {
    const el = document.createElement('div');
    el.className = 'queue-track-item is-up-next';
    el.dataset.trackId = item.track_id;
    el.dataset.entryId = item.entry_id;
    el.dataset.roomTrackId = item.room_track_id;

    const coverStyle = ROOM_COVER_URL
      ? `background-image: url('${encodeURI(ROOM_COVER_URL)}'); background-size: cover; background-position: center;`
      : `background: linear-gradient(145deg, hsl(${ROOM_COVER_HUE} 45% 24%), hsl(${ROOM_COVER_HUE} 25% 9%));`;

    el.innerHTML = `
      <div class="queue-track-cover" style="${coverStyle}"></div>
      <div class="queue-track-info">
        <span class="queue-track-title">${escapeHtml(item.title || 'Sem título')}</span>
        <span class="queue-track-sub">${escapeHtml(roomName)}</span>
      </div>
      <button class="queue-track-kebab" aria-label="Opções da faixa">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"></circle><circle cx="12" cy="12" r="2"></circle><circle cx="19" cy="12" r="2"></circle></svg>
      </button>
    `;

    el.addEventListener('click', (e) => {
      if (e.target.closest('.queue-track-kebab')) return;
      if (!canSkipTracks()) {
        showToast(AVISO_SEM_TROCA_DE_FAIXA);
        return;
      }
      consomeDaFila(item.track_id);
      playTrackId(item.track_id);
    });

    const kebab = el.querySelector('.queue-track-kebab');
    kebab.addEventListener('click', (e) => {
      e.stopPropagation();
      abreMenuDaFaixaNaFila(kebab, el);
    });

    queueListContainer.appendChild(el);
  });
}

function renderQueueModal() {
  queueListContainer.innerHTML = '';
  if (queueClearBtn) queueClearBtn.hidden = UP_NEXT.length === 0;

  if (QUEUE.length === 0 && UP_NEXT.length === 0) {
    queueListContainer.innerHTML = '<p class="notif-empty" style="text-align: center; margin-top: 20px;">A fila está vazia.</p>';
    return;
  }

  const roomName = document.getElementById('roomNameEditable').textContent.trim();

  renderUpNext(roomName);
  if (UP_NEXT.length && QUEUE.length) {
    queueListContainer.appendChild(secaoDaFila('Na sala'));
  }

  QUEUE.forEach((item) => {
    const isPlaying = CURRENT_TRACK_ID === item.track_id;
    const hue = ROOM_COVER_HUE;

    const el = document.createElement('div');
    el.className = `queue-track-item ${isPlaying ? 'is-playing' : ''}`;
    el.dataset.trackId = item.track_id;
    el.dataset.roomTrackId = item.room_track_id;
    el.dataset.addedBy = item.added_by_id != null ? item.added_by_id : '';

    const coverStyle = ROOM_COVER_URL
      ? `background-image: url('${encodeURI(ROOM_COVER_URL)}'); background-size: cover; background-position: center;`
      : `background: linear-gradient(145deg, hsl(${hue} 45% 24%), hsl(${hue} 25% 9%));`;

    el.innerHTML = `
      <div class="queue-track-cover" style="${coverStyle}"></div>
      <div class="queue-track-info">
        <span class="queue-track-title" style="${isPlaying ? 'color: #ffffff;' : ''}">${escapeHtml(item.title || 'Sem título')}</span>
        <span class="queue-track-sub">${escapeHtml(roomName)}</span>
      </div>
      <button class="queue-track-kebab" aria-label="Opções da faixa">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"></circle><circle cx="12" cy="12" r="2"></circle><circle cx="19" cy="12" r="2"></circle></svg>
      </button>
    `;

    el.addEventListener('click', (e) => {
      if (e.target.closest('.queue-track-kebab')) return;

      if (!canSkipTracks()) {
        showToast(AVISO_SEM_TROCA_DE_FAIXA);
        return;
      }
      playTrackId(item.track_id);
    });

    const kebab = el.querySelector('.queue-track-kebab');
    kebab.addEventListener('click', (e) => {
      e.stopPropagation();
      abreMenuDaFaixaNaFila(kebab, el);
    });

    attachQueueDragHandlers(el);
    queueListContainer.appendChild(el);
  });
}

floatingQueueBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  if (queueListModal.hidden) {
    renderQueueModal();
    window.SarauUI.closeAll();
    queueListModal.hidden = false;
  } else {
    queueListModal.hidden = true;
  }
});

closeQueueBtn.addEventListener('click', () => { queueListModal.hidden = true; });

queueClearBtn?.addEventListener('click', () => player.upNextClear());

let gestureFromPlayer = false;
let gestureFromQueue = false;

document.addEventListener('pointerdown', (e) => {
  const el = e.target;
  const closest = (sel) => !!(el && el.closest && el.closest(sel));
  gestureFromPlayer = closest('#floatingPlayer');
  gestureFromQueue = closest('#queueListModal') || closest('#queueTrackMenu');
}, true);

document.addEventListener('click', (e) => {
  if (queueListModal.hidden) return;

  const doTeclado = e.detail === 0;
  const dentroDoPlayer = doTeclado ? !!e.target.closest('#floatingPlayer') : gestureFromPlayer;
  const dentroDaFila = doTeclado ? !!e.target.closest('#queueListModal, #queueTrackMenu') : gestureFromQueue;

  if (dentroDoPlayer || dentroDaFila) return;
  queueListModal.hidden = true;
});

const queueMenuBtn = document.getElementById('queueMenuBtn');
const queueMenu = document.getElementById('queueMenu');
const clearQueueBtn = document.getElementById('clearQueueBtn');
const clearQueueLabel = document.getElementById('clearQueueLabel');

if (queueMenuBtn) {
  queueMenuBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    clearQueueLabel.textContent = IS_HOST ? 'Limpar fila' : 'Limpar minhas faixas da fila';
    toggleMenu(queueMenu, queueMenuBtn);
  });
}

if (clearQueueBtn) {
  clearQueueBtn.addEventListener('click', async () => {
    closeMenu(queueMenu);
    const confirmed = await askConfirm({
      title: IS_HOST ? 'Limpar a fila?' : 'Limpar suas faixas?',
      message: IS_HOST
        ? 'Todas as faixas saem da fila da sala. Essa ação não pode ser desfeita.'
        : 'Todas as faixas que você adicionou saem da fila.',
      confirmLabel: 'Limpar',
    });
    if (confirmed) player.clearQueue();
  });
}

function allPopovers() {
  return [roomMenu, shareMenu, trackMenu, queueMenu, volumePopover, notificationsPanel]
    .filter(Boolean);
}

function popoverAnchors() {
  return [roomOptionsBtn, shareBtn, queueMenuBtn, volumeBtn, notificationsBtn].filter(Boolean);
}

document.addEventListener('click', (e) => {
  if (popoverAnchors().some((btn) => btn.contains(e.target))) return;
  allPopovers().forEach((el) => {
    if (window.SarauUI.isOpen(el) && !el.contains(e.target)) window.SarauUI.close(el);
  });
});

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;

  const menuAberto = Array.from(document.querySelectorAll('.room-menu, .volume-popover'))
    .some((el) => window.SarauUI.isOpen(el));

  window.SarauUI.closeAll();
  if (menuAberto) return;

  document.querySelectorAll('.modal-overlay:not([hidden]):not([data-modal-proprio])').forEach(closeModal);
});

function openModal(overlay, focusEl) {
  window.SarauUI.closeAll();
  overlay.classList.remove('is-closing');
  overlay.hidden = false;
  requestAnimationFrame(() => focusEl && focusEl.focus());
}

function closeModal(overlay) {
  window.SarauUI.close(overlay);
  overlay.querySelectorAll('.modal-error').forEach((el) => (el.textContent = ''));
}

document.querySelectorAll('.modal-overlay:not([data-modal-proprio])').forEach((overlay) => {
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeModal(overlay); });
  overlay.querySelectorAll('[data-close-modal]').forEach((btn) => btn.addEventListener('click', () => closeModal(overlay)));
});

const confirmModal = document.getElementById('confirmModal');
const confirmModalTitle = document.getElementById('confirmModalTitle');
const confirmModalSub = document.getElementById('confirmModalSub');
const confirmModalOk = document.getElementById('confirmModalOk');
const confirmModalCancel = document.getElementById('confirmModalCancel');
const confirmModalTocando = document.getElementById('confirmModalTocando');
let confirmResolver = null;

function settleConfirm(result) {
  const resolve = confirmResolver;
  confirmResolver = null;
  if (resolve) resolve(result);
}

function pintaFaixaDoConfirm(tocando) {
  if (!confirmModalTocando) return;
  confirmModalTocando.hidden = !tocando;
  if (!tocando) return;
  document.getElementById('confirmModalTocandoTitulo').textContent = tocando.titulo || 'Sem título';
  document.getElementById('confirmModalTocandoSub').textContent = tocando.sub || '';
  const capa = document.getElementById('confirmModalTocandoCapa');
  const tom = Number(tocando.tom) || 0;
  capa.style.background = tocando.capa
    ? `center / cover no-repeat url('${encodeURI(tocando.capa)}')`
    : `linear-gradient(145deg, hsl(${tom} 45% 24%), hsl(${tom} 25% 9%))`;
}

function askConfirm({ title, message, confirmLabel = 'Confirmar', cancelLabel = 'Cancelar', danger = true, tocando = null } = {}) {
  settleConfirm(false);

  confirmModalTitle.textContent = title || 'Tem certeza?';
  confirmModalSub.textContent = message || '';
  confirmModalOk.textContent = confirmLabel;
  if (confirmModalCancel) confirmModalCancel.textContent = cancelLabel;
  pintaFaixaDoConfirm(tocando);
  confirmModalOk.classList.toggle('is-red', danger);
  confirmModalOk.classList.toggle('is-secondary', !danger);

  openModal(confirmModal, confirmModalOk);
  return new Promise((resolve) => { confirmResolver = resolve; });
}

confirmModalOk.addEventListener('click', () => {
  closeModal(confirmModal);
  settleConfirm(true);
});

confirmModal.addEventListener('click', (e) => { if (e.target === confirmModal) settleConfirm(false); });
confirmModal.querySelectorAll('[data-close-modal]').forEach((btn) => {
  btn.addEventListener('click', () => settleConfirm(false));
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') settleConfirm(false);
});

/* =========================================================================
 * Popover da fila.
 * 
 * Mostra duas listas: "A seguir" (o que foi enfileirado à mão) e "Na sala" (a
 * biblioteca). São coisas diferentes, e misturá-las era o problema de antes —
 * enfileirar reordenava a sala inteira.
 *
 * Parte da sala (static/js/room/). Os arquivos compartilham escopo e são
 * carregados na ordem definida em rooms/partials/room/_scripts.html — a
 * ordem importa: cada um usa o que os anteriores declararam.
 * ====================================================================== */

// =====================================================================
// Funcionalidade do Popover de Queue (Fila)
// =====================================================================
const floatingQueueBtn = document.getElementById('floatingQueueBtn');
const queueListModal = document.getElementById('queueListModal');
const queueListContainer = document.getElementById('queueListContainer');
const closeQueueBtn = document.getElementById('closeQueueBtn');

// O MESMO arraste da lista de faixas (ver room/tracks/drag.js e room/tracks/actions.js):
// eventos de ponteiro, roda do mouse funcionando e auto-rolagem na borda —
// que aqui pesa ainda mais, porque quem rola é o próprio modal e a lista
// costuma ser mais alta que ele.
//
// Sem "soltar em cima": aqui se decide ORDEM DE TOCAR, não conteúdo. Uma
// faixa por cima da outra na fila não quer dizer nada.
const arrasteDaFila = ligaArrasteDeLista({
  raiz: queueListContainer,
  seletor: '.queue-track-item',
  // o contêiner É a área que rola (`.queue-scroll-area`), então a borda de
  // auto-rolagem é a dele, e não a da janela
  rolavel: queueListContainer,
  aoReordenar: (raiz) => {
    const ordem = ordemDaLista(raiz, '.queue-track-item');
    if (ordem.length) player.reorderTracks(ordem);
  },
});

function attachQueueDragHandlers(item) {
  arrasteDaFila.anexa(item);
}

/** Cabeçalho de seção dentro do modal da fila. */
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

/** As faixas enfileiradas à mão, em cima da lista da sala.
 *
 *  Elas NÃO são arrastáveis nem numeradas junto com a biblioteca: são
 *  outra coisa. E cada uma tem seu X, porque tirar da fila não é o mesmo
 *  que remover a faixa da sala. */
function renderUpNext(roomName) {
  if (!UP_NEXT.length) return;

  queueListContainer.appendChild(secaoDaFila('A seguir', {
    rotulo: 'Limpar',
    aoClicar: () => player.upNextClear(),
  }));

  UP_NEXT.forEach((item) => {
    const el = document.createElement('div');
    el.className = 'queue-track-item is-up-next';
    el.dataset.trackId = item.track_id;
    el.dataset.entryId = item.entry_id;

    const coverStyle = ROOM_COVER_URL
      ? `background-image: url('${encodeURI(ROOM_COVER_URL)}'); background-size: cover; background-position: center;`
      : `background: linear-gradient(145deg, hsl(${ROOM_COVER_HUE} 45% 24%), hsl(${ROOM_COVER_HUE} 25% 9%));`;

    el.innerHTML = `
      <div class="queue-track-cover" style="${coverStyle}"></div>
      <div class="queue-track-info">
        <span class="queue-track-title">${escapeHtml(item.title || 'Sem título')}</span>
        <span class="queue-track-sub">${escapeHtml(roomName)}</span>
      </div>
      <button class="queue-track-kebab" aria-label="Tirar da fila" title="Tirar da fila">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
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

    el.querySelector('.queue-track-kebab').addEventListener('click', (e) => {
      e.stopPropagation();
      player.upNextRemove(item.entry_id);
    });

    queueListContainer.appendChild(el);
  });
}

function renderQueueModal() {
  queueListContainer.innerHTML = '';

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

    // com capa enviada, a miniatura da fila mostra a imagem; sem ela,
    // continua o gradiente derivado do id da sala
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
      // REMOVIDA: linha que fechava o popover foi excluída
    });

    const kebab = el.querySelector('.queue-track-kebab');
    kebab.addEventListener('click', (e) => {
      e.stopPropagation();

      const isAlreadyOpen = window.SarauUI.isOpen(trackMenu) && activeTrackMenuRoomTrackId === parseInt(el.dataset.roomTrackId, 10);
      
      if (isAlreadyOpen) {
        closeTrackMenu();
      } else {
        openTrackMenu(kebab, el);
      }
    });



    attachQueueDragHandlers(el); // ATIVA OS EVENTOS DE DRAG & DROP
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

/* Mexer no tocador flutuante NÃO fecha a fila: quem aperta voltar, tocar,
 * avançar, aleatório, volume ou arrasta a waveform está justamente
 * acompanhando a lista enquanto controla a música.
 *
 * A decisão é tomada no `pointerdown`, e o que fica guardado é um booleano
 * — não o elemento. São dois motivos, cada um responsável por um bug:
 *
 *  1. `updatePlayIcon()` reescreve o `innerHTML` do botão de play. O ícone
 *     que recebeu o pointerdown deixa de existir antes do `click` chegar
 *     aqui, e um nó solto do documento faz `closest()` devolver null — o
 *     clique parecia vir "de fora" e fechava a fila. (Vale pro shuffle
 *     também, que repinta o ícone quando o estado volta do servidor.)
 *  2. Arrastar a waveform e soltar longe dela faz o navegador disparar o
 *     `click` no ancestral comum dos dois pontos, normalmente o <body>.
 *
 * O listener é de captura pra chegar mesmo quando alguém dá
 * stopPropagation no meio do caminho. */
let gestureFromPlayer = false;
let gestureFromQueue = false;

document.addEventListener('pointerdown', (e) => {
  const el = e.target;
  const closest = (sel) => !!(el && el.closest && el.closest(sel));
  gestureFromPlayer = closest('#floatingPlayer');
  gestureFromQueue = closest('#queueListModal');
}, true);

document.addEventListener('click', (e) => {
  if (queueListModal.hidden) return;

  // clique de teclado (Enter/Espaço num botão) não passa por pointerdown:
  // `detail === 0` denuncia isso, e aí o alvo do próprio clique serve
  const doTeclado = e.detail === 0;
  const dentroDoPlayer = doTeclado ? !!e.target.closest('#floatingPlayer') : gestureFromPlayer;
  const dentroDaFila = doTeclado ? !!e.target.closest('#queueListModal') : gestureFromQueue;

  if (dentroDoPlayer || dentroDaFila) return;
  queueListModal.hidden = true;
});

queueListContainer.addEventListener('scroll', () => {
  if (window.SarauUI.isOpen(trackMenu)) {
    closeTrackMenu();
  }
}, { passive: true });

// --- menu da fila ---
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

/* Todo popover da página numa lista só. É uma função (e não uma const)
 * porque `volumePopover` e `notificationsPanel` só são declarados mais
 * abaixo no arquivo — avaliar a lista aqui cairia na zona morta do `const`. */
function allPopovers() {
  return [roomMenu, shareMenu, trackMenu, queueMenu, volumePopover, notificationsPanel]
    .filter(Boolean);
}

function popoverAnchors() {
  return [roomOptionsBtn, shareBtn, queueMenuBtn, volumeBtn, notificationsBtn].filter(Boolean);
}

// fecha tudo com um clique fora / Esc — um listener só em vez de quatro
document.addEventListener('click', (e) => {
  if (popoverAnchors().some((btn) => btn.contains(e.target))) return;
  allPopovers().forEach((el) => {
    if (window.SarauUI.isOpen(el) && !el.contains(e.target)) window.SarauUI.close(el);
  });
});

/* Esc fecha uma camada por vez: primeiro o menu que estiver aberto (o
 * "Opções" da capa vive por cima do modal dela), e só quando não há mais
 * menu é que o modal se fecha. Antes, um Esc levava os dois embora. */
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;

  const menuAberto = Array.from(document.querySelectorAll('.room-menu, .volume-popover'))
    .some((el) => window.SarauUI.isOpen(el));

  window.SarauUI.closeAll();
  if (menuAberto) return;

  document.querySelectorAll('.modal-overlay:not([hidden])').forEach(closeModal);
});

// --- modais ---
function openModal(overlay, focusEl) {
  window.SarauUI.closeAll();
  overlay.classList.remove('is-closing');
  overlay.hidden = false;
  requestAnimationFrame(() => focusEl && focusEl.focus());
}

function closeModal(overlay) {
  // o fechamento é animado: o SarauUI espera a animação terminar pra só
  // então marcar `hidden` (um elemento `[hidden]` não anima)
  window.SarauUI.close(overlay);
  overlay.querySelectorAll('.modal-error').forEach((el) => (el.textContent = ''));
}

document.querySelectorAll('.modal-overlay').forEach((overlay) => {
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeModal(overlay); });
  overlay.querySelectorAll('[data-close-modal]').forEach((btn) => btn.addEventListener('click', () => closeModal(overlay)));
});

/* Confirmação no padrão do modal de deletar, no lugar do `confirm()` do
 * navegador — que ignora o tema da página, trava a aba inteira enquanto
 * está aberto e não dá pra rotular os botões. É uma promessa: quem chama
 * usa `await askConfirm({...})` e segue a vida. */
const confirmModal = document.getElementById('confirmModal');
const confirmModalTitle = document.getElementById('confirmModalTitle');
const confirmModalSub = document.getElementById('confirmModalSub');
const confirmModalOk = document.getElementById('confirmModalOk');
let confirmResolver = null;

function settleConfirm(result) {
  const resolve = confirmResolver;
  confirmResolver = null;
  if (resolve) resolve(result);
}

function askConfirm({ title, message, confirmLabel = 'Confirmar', danger = true } = {}) {
  // uma confirmação por vez: se já havia uma aberta, ela é respondida
  // com "não" antes da nova entrar
  settleConfirm(false);

  confirmModalTitle.textContent = title || 'Tem certeza?';
  confirmModalSub.textContent = message || '';
  confirmModalOk.textContent = confirmLabel;
  confirmModalOk.classList.toggle('is-red', danger);
  confirmModalOk.classList.toggle('is-secondary', !danger);

  openModal(confirmModal, confirmModalOk);
  return new Promise((resolve) => { confirmResolver = resolve; });
}

confirmModalOk.addEventListener('click', () => {
  closeModal(confirmModal);
  settleConfirm(true);
});

// fechar por fora (clique no overlay, Cancelar ou Esc) = "não"
confirmModal.addEventListener('click', (e) => { if (e.target === confirmModal) settleConfirm(false); });
confirmModal.querySelectorAll('[data-close-modal]').forEach((btn) => {
  btn.addEventListener('click', () => settleConfirm(false));
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') settleConfirm(false);
});

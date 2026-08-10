/* =========================================================================
 * A lista de faixas da sala.
 * 
 * `trackRowTemplate` é a ÚNICA fonte da marcação de uma linha — a fila do
 * WebSocket e o upload recém-terminado passam os dois por ela, senão uma das
 * pontas esquece um pedaço (foi assim que a animação de "tocando" sumia
 * depois de subir uma faixa).
 *
 * Parte da sala (static/js/room/). Os arquivos compartilham escopo e são
 * carregados na ordem definida em rooms/partials/room/_scripts.html — a
 * ordem importa: cada um usa o que os anteriores declararam.
 * ====================================================================== */

// ---------------------------------------------------------------------
// fila
// ---------------------------------------------------------------------

const trackList = document.getElementById('trackList');

function trackOrder() {
  return QUEUE.map((q) => q.track_id);
}

function queueItem(trackId) {
  return QUEUE.find((q) => q.track_id === trackId) || null;
}

// Fila "a seguir": o que foi enfileirado à mão, separado da biblioteca.
// Vive no servidor (modelo QueuedTrack) e chega por WebSocket, então todo
// mundo na sala vê a mesma coisa — se fosse só do navegador, cada pessoa
// ouviria uma próxima faixa diferente.
let UP_NEXT = [];

function pickNextTrackId() {
  // o que alguém escolheu a dedo vem antes de qualquer ordem automática,
  // inclusive do aleatório: enfileirar é um pedido explícito
  if (UP_NEXT.length) return UP_NEXT[0].track_id;

  const order = trackOrder();
  if (order.length === 0) return null;
  if (player.state.shuffle && order.length > 1) {
    const others = order.filter((id) => id !== CURRENT_TRACK_ID);
    return others[Math.floor(Math.random() * others.length)];
  }
  const currentIndex = order.indexOf(CURRENT_TRACK_ID);
  if (currentIndex === order.length - 1) return null; // última: não repete
  return order[currentIndex === -1 ? 0 : currentIndex + 1];
}

function trackRowTemplate(item) {
  const hue = item.added_by_hue != null ? item.added_by_hue : 220;
  const isMine = item.added_by_id === CURRENT_USER_ID;
  const uploader = item.added_by_username || 'desconhecido';
  return `
    <span class="track-num">
      <span class="track-num-digit"></span>
      <span class="track-num-playing" aria-label="Tocando"><i></i><i></i><i></i><i></i><i></i></span>
      <svg class="track-num-play" viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20"></polygon></svg>
    </span>
    <div class="track-info">
      <span class="track-title">${escapeHtml(item.title || 'Sem título')}</span>
      <span class="track-date">${escapeHtml(item.subtitle || 'Adicionada agora')}</span>
    </div>
    <span class="track-uploader ${isMine ? 'is-mine' : ''}" style="--avatar-hue: ${Number(hue)}"
          title="Adicionada por ${escapeHtml(uploader)}"
          aria-label="Adicionada por ${escapeHtml(uploader)}">${window.SarauAvatar.markup(item.added_by_initials, item.added_by_photo_url)}</span>
    <button class="track-action" aria-label="Opções da faixa">
      <svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="1"></circle><circle cx="19" cy="12" r="1"></circle><circle cx="5" cy="12" r="1"></circle></svg>
    </button>
  `;
}

function createTrackRow(item) {
  const el = document.createElement('div');
  el.className = 'track-item';
  el.dataset.trackId = item.track_id;
  el.dataset.roomTrackId = item.room_track_id;
  el.dataset.addedBy = item.added_by_id != null ? item.added_by_id : '';
  el.innerHTML = trackRowTemplate(item);
  attachTrackItemHandlers(el);
  return el;
}

/** Traz uma linha que já está na tela para o estado que o servidor manda.
 *  É a rede de segurança do caminho de upload: mesmo que uma linha nasça
 *  com dado local (chute de título, avatar), o primeiro `queue.update`
 *  corrige. */
function reconcileTrackRow(el, item) {
  const titleEl = el.querySelector('.track-title');
  if (titleEl && item.title && titleEl.textContent !== item.title) {
    titleEl.textContent = item.title;
  }

  const avatar = el.querySelector('.track-uploader');
  if (avatar) {
    const hue = item.added_by_hue != null ? item.added_by_hue : 220;
    const uploader = item.added_by_username || 'desconhecido';
    avatar.style.setProperty('--avatar-hue', String(Number(hue)));
    avatar.classList.toggle('is-mine', item.added_by_id === CURRENT_USER_ID);
    window.SarauAvatar.render(avatar, item.added_by_initials, item.added_by_photo_url);
    avatar.setAttribute('aria-label', `Adicionada por ${uploader}`);
    // o SarauUI troca `title` por `data-sarau-tip` assim que vê o nó; escrever
    // no atributo errado deixaria o balão com o texto velho
    const tipAttr = avatar.hasAttribute('data-sarau-tip') ? 'data-sarau-tip' : 'title';
    avatar.setAttribute(tipAttr, `Adicionada por ${uploader}`);
  }

  // a animação de "tocando" mora aqui: sem estas barrinhas o destaque da
  // faixa atual simplesmente não tem o que animar
  const num = el.querySelector('.track-num');
  if (num && !num.querySelector('.track-num-play')) {
    // ícone que substitui o número no hover
    const play = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    play.setAttribute('class', 'track-num-play');
    play.setAttribute('viewBox', '0 0 24 24');
    play.setAttribute('fill', 'currentColor');
    play.setAttribute('aria-hidden', 'true');
    play.innerHTML = '<polygon points="6 4 20 12 6 20"></polygon>';
    num.appendChild(play);
  }
  if (num && !num.querySelector('.track-num-playing')) {
    const ondas = document.createElement('span');
    ondas.className = 'track-num-playing';
    ondas.setAttribute('aria-label', 'Tocando');
    ondas.innerHTML = '<i></i><i></i><i></i><i></i><i></i>';
    num.appendChild(ondas);
  }
}

function renumberTracks() {
  trackList.querySelectorAll('.track-item .track-num-digit').forEach((el, i) => {
    el.textContent = i + 1;
  });
}

function updateHeaderCounters(queue) {
  const count = queue.length;
  totalDurationMs = queue.reduce((sum, q) => sum + (q.duration_ms || 0), 0);
  const trackCountLabel = document.getElementById('trackCountLabel');
  const totalDurationLabel = document.getElementById('totalDurationLabel');
  if (trackCountLabel) trackCountLabel.textContent = `${count} faixa${count === 1 ? '' : 's'}`;
  if (totalDurationLabel) totalDurationLabel.textContent = formatDurationLabel(totalDurationMs);
}

function ensureEmptyState(queue) {
  const existing = document.getElementById('emptyQueueState');
  if (queue.length > 0) {
    if (existing) existing.remove();
    return;
  }
  if (!existing && !document.querySelector('.track-item')) {
    const empty = document.createElement('div');
    // mesma marcação do `{% empty %}` em partials/room/_main.html
    empty.className = 'empty-state queue-dropzone';
    empty.id = 'emptyQueueState';
    empty.innerHTML = '<svg class="queue-dropzone-icon" viewBox="0 0 35 23" fill="currentColor" aria-hidden="true"><path d="M0.844727 16.1211C0.844727 19.8262 3.62012 22.4512 7.74902 22.4512H16.2956C16.2928 22.4226 16.2913 22.3933 16.2913 22.3633V14.2773L16.3434 12.8711L14.6247 14.7917L13.1468 16.25C13.0231 16.3737 12.8408 16.4583 12.6455 16.4583C12.2549 16.4583 11.9619 16.1589 11.9619 15.7617C11.9619 15.5729 12.0335 15.4036 12.1833 15.2474L16.4736 10.9505C16.6169 10.8073 16.8057 10.7227 17.001 10.7227C17.1963 10.7227 17.3851 10.8073 17.5283 10.9505L21.8187 15.2474C21.9684 15.4036 22.04 15.5729 22.04 15.7617C22.04 16.1589 21.7536 16.4583 21.363 16.4583C21.1611 16.4583 20.9854 16.3737 20.8551 16.25L19.3773 14.7917L17.6585 12.8776L17.7106 14.2773V22.3633C17.7106 22.3933 17.7092 22.4226 17.7065 22.4512H25.7002C30.417 22.4512 34.0537 18.8965 34.0537 14.3027C34.0537 9.6543 30.335 6.18164 25.3311 6.19531C23.499 2.54492 20.1357 0.371094 15.9795 0.371094C10.5518 0.371094 6.05371 4.52734 5.52051 9.96875C2.71777 10.8027 0.844727 13.1816 0.844727 16.1211Z"></path></svg><p>Envie ou solte arquivos de áudio</p><button type="button" class="add-track-btn queue-dropzone-btn" data-add-tracks><svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>Adicionar faixas</button>';
    trackList.appendChild(empty);
  }
}

let deferredQueue = null;

function renderQueue(queue) {
  // faixa nova na fila = waveform nova pra deixar pronta antes do clique.
  // O debounce de `scheduleWarmUp` absorve as várias renderizações que um
  // upload dispara em sequência.
  scheduleWarmUp();

  QUEUE = queue;

  const byId = new Map();
  trackList.querySelectorAll('.track-item').forEach((el) => {
    if (el.dataset.roomTrackId) byId.set(el.dataset.roomTrackId, el);
  });

  // some com o que saiu da fila (linhas de upload em andamento ficam)
  byId.forEach((el, rtId) => {
    if (!queue.find((q) => String(q.room_track_id) === rtId)) el.remove();
  });

  ensureEmptyState(queue);

  queue.forEach((q) => {
    let el = byId.get(String(q.room_track_id));
    if (!el) {
      el = createTrackRow(q);
    } else {
      // mantém título/avatar em dia sem recriar o nó (evita perder o
      // destaque de "tocando agora" e os event listeners)
      reconcileTrackRow(el, q);
    }
    if (q.file_url) player.trackUrls[q.track_id] = q.file_url;
    trackList.appendChild(el);
  });

  renumberTracks();
  updateHeaderCounters(queue);
  highlightCurrentTrack(CURRENT_TRACK_ID, playing);
  
  if (typeof queueListModal !== 'undefined' && !queueListModal.hidden) {
    renderQueueModal();
  }

  // o Studio mostra o nome da faixa no cabeçalho: renomear (aqui ou na
  // mão de outra pessoa) tem de chegar nele também
  if (typeof studioAberto !== 'undefined' && studioAberto) studioPinta();
}

player.onQueueUpdate = (queue) => {
  // enquanto há upload rolando, guarda a fila e aplica depois: renderizar
  // no meio do upload duplicava a linha (a linha temporária ainda não tem
  // room_track_id, então não casava com nenhum item da fila do servidor)
  if (pendingUploads > 0) {
    deferredQueue = queue;
    return;
  }
  renderQueue(queue);
};

player.onUpNextUpdate = (upNext) => {
  UP_NEXT = Array.isArray(upNext) ? upNext : [];
  atualizaContadorDaFila();
  if (queueListModal && !queueListModal.hidden) renderQueueModal();
};

/** Selo com quantas faixas estão enfileiradas, no botão de fila do
 *  tocador. Sem ele, a fila só existiria pra quem abre o modal. */
function atualizaContadorDaFila() {
  const botao = document.getElementById('floatingQueueBtn');
  if (!botao) return;

  let selo = botao.querySelector('.queue-count');
  if (!UP_NEXT.length) {
    if (selo) selo.remove();
    return;
  }
  if (!selo) {
    selo = document.createElement('span');
    selo.className = 'queue-count';
    botao.appendChild(selo);
  }
  selo.textContent = UP_NEXT.length > 9 ? '9+' : String(UP_NEXT.length);
}

/** Mostra ou esconde o avatar de quem subiu cada faixa. É uma classe na
 *  lista (ver `_main.html`), então vale também pras linhas que nascerem
 *  depois — upload novo, `queue.update` — sem ninguém repetir a regra. */
function aplicaMostrarAvatares(mostrar) {
  SHOW_AVATARS = mostrar !== false;
  document.getElementById('trackList')?.classList.toggle('hide-uploaders', !SHOW_AVATARS);
}

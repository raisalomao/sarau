const CTX = window.JAM_CONTEXT;
const CSRF_TOKEN = CTX.csrfToken;
const ROOM_ID = CTX.roomId;
const IS_HOST = CTX.isHost;
const CURRENT_USER_ID = CTX.currentUserId;
const ROOM_COVER_HUE = CTX.roomCoverHue;
let CURRENT_TRACK_ID = CTX.currentTrackId;

const wsProtocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
const TRACK_URLS = CTX.trackUrls;
let QUEUE = CTX.queue;
let totalDurationMs = CTX.totalDurationMs;

const player = new JamPlayer({
  wsUrl: `${wsProtocol}://${window.location.host}/ws/rooms/${ROOM_ID}/`,
  trackUrls: TRACK_URLS,
});

// HACK PARA O EQUALIZADOR: Remove a trava de CORS do áudio quando estamos rodando localmente
// Isso permite que o Web Audio API processe os graves, médios e agudos e mostre o visualizador.
if (player.audioEl) {
  player.audioEl.removeAttribute('crossorigin');
}

function trackOrder() {
  return QUEUE.map((q) => q.track_id);
}

function pickNextTrackId() {
  const order = trackOrder();
  if (order.length === 0) return null;
  if (player.state.shuffle && order.length > 1) {
    const others = order.filter((id) => id !== CURRENT_TRACK_ID);
    return others[Math.floor(Math.random() * others.length)];
  }
  const currentIndex = order.indexOf(CURRENT_TRACK_ID);
  const nextIndex = currentIndex === -1 ? 0 : (currentIndex + 1) % order.length;
  return order[nextIndex];
}

function playTrackId(trackId) {
  // A MÁGICA DO EQUALIZADOR: Acorda o Web Audio API no momento da ação
  if (player.audioContext.state === 'suspended') {
    player.audioContext.resume();
  }

  CURRENT_TRACK_ID = trackId;
  playing = true;
  updatePlayIcon(true);
  player.playTrackNow(trackId);
  player.changeTrack(trackId);
  highlightCurrentTrack(trackId, true);
  updateNowPlaying();
}

player.audioEl.addEventListener('ended', () => {
  if (!canControl(player.state)) return;
  const nextTrackId = pickNextTrackId();
  if (nextTrackId !== null) playTrackId(nextTrackId);
});

document.body.addEventListener('click', () => {
  if (player.audioContext.state === 'suspended') player.audioContext.resume();
}, { once: true });

function canControl(state) {
  return IS_HOST;
}

function updateControlUI(state) {
  const allowed = canControl(state);
  document.getElementById('speedGroup').classList.toggle('is-disabled', !allowed);
  document.getElementById('pitchGroup').classList.toggle('is-disabled', !allowed);
  const playBtn = document.getElementById('playPause');
  playBtn.style.opacity = allowed ? '1' : '0.4';
  playBtn.style.cursor = allowed ? 'pointer' : 'default';
}

function highlightCurrentTrack(trackId, isPlaying) {
  document.querySelectorAll('.track-item').forEach((el) => {
    const isThis = String(trackId) === el.dataset.trackId;
    el.classList.toggle('is-current', isThis);
    el.classList.toggle('is-paused', isThis && !isPlaying);
  });
}

player.onStateChange = (state) => {
  CURRENT_TRACK_ID = state.track_id;
  updateControlUI(state);
  highlightCurrentTrack(state.track_id, state.is_playing);
  playing = state.is_playing;
  updatePlayIcon(playing);
  document.getElementById('shuffleBtn').classList.toggle('active', !!state.shuffle);
  floatingShuffleBtn.classList.toggle('active', !!state.shuffle);
  updateNowPlaying();
};

player.onError = (detail) => {
  showToast(detail);
};

player.onConnectionIssue = () => {
  showToast('Conexão em tempo real caiu — tentando reconectar...');
};

function showToast(message) {
  const toast = document.createElement('div');
  toast.className = 'control-toast';
  toast.innerHTML = `<span>${message}</span>`;
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 4000);
}

// Função centralizada para alternar Play/Pause
let playing = false;
const playBtn = document.getElementById('playPause');

function togglePlayPause() {
  if (!canControl(player.state)) {
    showToast('Somente o host pode controlar a reprodução.');
    return;
  }

  if (player.audioContext.state === 'suspended') {
    player.audioContext.resume();
  }

  playing = !playing;
  updatePlayIcon(playing);
  if (playing) {
    player.audioEl.play().catch(() => {});
    player.play();
  } else {
    player.audioEl.pause();
    player.pause();
  }
}

playBtn.addEventListener('click', togglePlayPause);

document.addEventListener('keydown', (e) => {
  const activeTag = document.activeElement.tagName.toLowerCase();
  const isEditable = document.activeElement.isContentEditable;
  if (e.code === 'Space' && activeTag !== 'input' && activeTag !== 'textarea' && !isEditable) {
    e.preventDefault();
    togglePlayPause();
  }
});

// Shuffle
const shuffleBtn = document.getElementById('shuffleBtn');
shuffleBtn.addEventListener('click', () => {
  if (!IS_HOST) {
    showToast('Somente o host desta sala pode ativar o modo aleatório.');
    return;
  }
  player.setShuffle(!player.state.shuffle);
});

// ==========================================
// MODAL UNIFICADO COM ABAS
// ==========================================
const soundSettingsModal = document.getElementById('soundSettingsModal');
const eqBypassBtn = document.getElementById('eqBypassBtn');
let eqBypassed = false;
let visualizerRunning = false;

document.getElementById('soundSettingsBtn').addEventListener('click', () => {
  openModal(soundSettingsModal, null);
  // Se o contexto de áudio estiver dormindo, acordamos ele ao abrir as configs
  if (player.audioContext.state === 'suspended') {
    player.audioContext.resume();
  }
});

// Navegação das Abas
const modalTabs = document.querySelectorAll('.modal-tab');
const modalTabContents = document.querySelectorAll('.modal-tab-content');

modalTabs.forEach(tab => {
  tab.addEventListener('click', () => {
    modalTabs.forEach(t => t.classList.remove('active'));
    modalTabContents.forEach(c => c.classList.remove('active'));
    
    tab.classList.add('active');
    document.getElementById(`tab-${tab.dataset.tab}`).classList.add('active');

    // Inicia o visualizador apenas se a aba do equalizador for aberta
    if (tab.dataset.tab === 'eq') {
      startVisualizer();
    }
  });
});

// Controles Globais
const speedEl = document.getElementById('speed');
const pitchEl = document.getElementById('pitch');

speedEl.addEventListener('input', () => {
  if (!canControl(player.state)) {
    speedEl.value = player.state.speed;
    showToast('Somente o host pode controlar a reprodução.');
    return;
  }
  const value = parseFloat(speedEl.value);
  document.getElementById('speedVal').textContent = `${value.toFixed(2)}x`;
  player._setSpeed(value);   
  player.setSpeed(value);    
});

pitchEl.addEventListener('input', () => {
  if (!canControl(player.state)) {
    pitchEl.value = player.state.pitch_semitones;
    showToast('Somente o host pode controlar a reprodução.');
    return;
  }
  const value = parseFloat(pitchEl.value);
  document.getElementById('pitchVal').textContent = `${pitchEl.value} sem.`;
  player._setPitch(value);
  player.setPitch(value);
});

// Equalizador Local
function setupKnob(knobEl, valueEl, onChange) {
  let value = 0; // dB, -15 a 15
  const MIN = -15, MAX = 15;

  function render() {
    const angle = (value / MAX) * 135; 
    knobEl.style.setProperty('--knob-angle', `${angle}deg`);
    valueEl.textContent = `${value > 0 ? '+' : ''}${value} dB`;
  }

  function setValue(v) {
    value = Math.max(MIN, Math.min(MAX, Math.round(v)));
    render();
    onChange(value);
  }

  let dragging = false;
  let startY = 0;
  let startValue = 0;

  function onPointerDown(e) {
    if (eqBypassed) return;
    dragging = true;
    startY = e.touches ? e.touches[0].clientY : e.clientY;
    startValue = value;
    e.preventDefault();
  }

  function onPointerMove(e) {
    if (!dragging) return;
    const y = e.touches ? e.touches[0].clientY : e.clientY;
    const delta = startY - y; 
    setValue(startValue + delta / 4);
  }

  function onPointerUp() { dragging = false; }

  knobEl.addEventListener('mousedown', onPointerDown);
  knobEl.addEventListener('touchstart', onPointerDown, { passive: false });
  window.addEventListener('mousemove', onPointerMove);
  window.addEventListener('touchmove', onPointerMove, { passive: false });
  window.addEventListener('mouseup', onPointerUp);
  window.addEventListener('touchend', onPointerUp);
  knobEl.addEventListener('dblclick', () => setValue(0)); 

  render();
  return { setValue, get value() { return value; } };
}

const knobLow = setupKnob(document.getElementById('eqKnobLow'), document.getElementById('eqValLow'), (v) => player.setEqLow(v));
const knobMid = setupKnob(document.getElementById('eqKnobMid'), document.getElementById('eqValMid'), (v) => player.setEqMid(v));
const knobHigh = setupKnob(document.getElementById('eqKnobHigh'), document.getElementById('eqValHigh'), (v) => player.setEqHigh(v));

eqBypassBtn.addEventListener('click', () => {
  eqBypassed = !eqBypassed;
  eqBypassBtn.classList.toggle('active', eqBypassed);
  [document.getElementById('eqKnobLow'), document.getElementById('eqKnobMid'), document.getElementById('eqKnobHigh')]
    .forEach((k) => k.classList.toggle('bypassed', eqBypassed));
  player.setEqBypass(eqBypassed);
});

// Visualizador 
function startVisualizer() {
  if (visualizerRunning) return;
  visualizerRunning = true;

  const canvas = document.getElementById('eqVisualizer');
  const ctx2d = canvas.getContext('2d');
  const analyser = player.getAnalyser();
  const data = new Uint8Array(analyser.frequencyBinCount);

  function draw() {
    if (soundSettingsModal.hidden || !document.getElementById('tab-eq').classList.contains('active')) { 
      visualizerRunning = false; 
      return; 
    }
    requestAnimationFrame(draw);
    analyser.getByteFrequencyData(data);

    ctx2d.clearRect(0, 0, canvas.width, canvas.height);
    const barWidth = canvas.width / data.length;
    for (let i = 0; i < data.length; i++) {
      const barHeight = (data[i] / 255) * canvas.height;
      ctx2d.fillStyle = i % 2 === 0 ? '#5fd1ff' : '#3a9fc4';
      ctx2d.fillRect(i * barWidth, canvas.height - barHeight, barWidth - 1, barHeight);
    }
  }
  draw();
}

// Descobrir Stems
const stemsBtn = document.getElementById('stemsBtn');
const stemsBtnLabel = document.getElementById('stemsBtnLabel');

async function pollStemJob(jobId) {
  while (true) {
    await new Promise((r) => setTimeout(r, 3000));
    const resp = await fetch(`/api/stem-jobs/${jobId}/`, { headers: { 'X-CSRFToken': CSRF_TOKEN } });
    if (!resp.ok) break;
    const job = await resp.json();

    if (job.status === 'ready') {
      const a = document.createElement('a');
      a.href = job.zip_url;
      a.download = '';
      document.body.appendChild(a);
      a.click();
      a.remove();
      return true;
    }
    if (job.status === 'failed') {
      alert(job.error_message || 'Não foi possível separar os stems.');
      return false;
    }
  }
}

stemsBtn.addEventListener('click', async () => {
  if (!CURRENT_TRACK_ID) {
    alert('Nenhuma faixa tocando agora.');
    return;
  }
  stemsBtn.classList.add('is-loading');
  stemsBtn.disabled = true;
  stemsBtnLabel.textContent = 'Separando stems...';

  try {
    const { ok, data } = await postJson(`/api/tracks/${CURRENT_TRACK_ID}/stems/`, {});
    if (!ok) {
      alert(data.detail || 'Não foi possível iniciar a separação.');
      return;
    }
    if (data.status === 'failed') {
      alert(data.error_message || 'Não foi possível separar os stems.');
      return;
    }
    await pollStemJob(data.id);
  } finally {
    stemsBtn.classList.remove('is-loading');
    stemsBtn.disabled = false;
    stemsBtnLabel.textContent = 'Descobrir stems da faixa atual';
  }
});
// ==========================================


// --- título editável ---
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

roomNameEl.addEventListener('blur', async () => {
  const newName = roomNameEl.textContent.trim();
  if (!newName || newName === lastSavedName) {
    roomNameEl.textContent = lastSavedName; 
    return;
  }
  const { ok } = await apiRequest(`/api/rooms/${ROOM_ID}/`, 'PATCH', { name: newName });
  if (ok) {
    lastSavedName = newName;
    showToast('Nome da sala atualizado.');
  } else {
    roomNameEl.textContent = lastSavedName;
    showToast('Não foi possível renomear a sala.');
  }
});

// --- menu de opções da sala ---
const roomOptionsBtn = document.getElementById('roomOptionsBtn');
const roomMenu = document.getElementById('roomMenu');
const pinLabel = document.getElementById('pinLabel');
let roomIsPinned = CTX.isPinned;

function openRoomMenu() {
  const rect = roomOptionsBtn.getBoundingClientRect();
  roomMenu.style.top = `${rect.bottom + 8}px`;
  roomMenu.style.right = `${window.innerWidth - rect.right}px`;
  roomMenu.hidden = false;
}

function closeRoomMenu() {
  roomMenu.hidden = true;
}

roomOptionsBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  roomMenu.hidden ? openRoomMenu() : closeRoomMenu();
});

document.addEventListener('click', (e) => {
  if (!roomMenu.hidden && !roomMenu.contains(e.target) && e.target !== roomOptionsBtn) {
    closeRoomMenu();
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeRoomMenu();
});

roomMenu.querySelector('[data-action="rename"]')?.addEventListener('click', () => {
  closeRoomMenu();
  roomNameEl.focus();
  const range = document.createRange();
  range.selectNodeContents(roomNameEl);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
});

roomMenu.querySelector('[data-action="pin"]')?.addEventListener('click', async () => {
  closeRoomMenu();
  const { ok } = await apiRequest(`/api/rooms/${ROOM_ID}/`, 'PATCH', { is_pinned: !roomIsPinned });
  if (ok) {
    roomIsPinned = !roomIsPinned;
    pinLabel.textContent = `${roomIsPinned ? 'Desafixar' : 'Fixar'} sala`;
    showToast(roomIsPinned ? 'Sala fixada.' : 'Sala desafixada.');
  } else {
    showToast('Não foi possível atualizar a sala.');
  }
});

roomMenu.querySelector('[data-action="delete"]')?.addEventListener('click', async () => {
  closeRoomMenu();
  if (!confirm(`Deletar a sala "${lastSavedName}"? Essa ação não pode ser desfeita.`)) return;
  const { ok } = await apiRequest(`/api/rooms/${ROOM_ID}/`, 'DELETE');
  if (ok) {
    window.location.href = CTX.homeUrl;
  } else {
    showToast('Não foi possível deletar a sala.');
  }
});

const leaveRoomMenuItem = roomMenu.querySelector('[data-action="leave-room"]');
if (leaveRoomMenuItem) {
  leaveRoomMenuItem.addEventListener('click', async () => {
    closeRoomMenu();
    if (!confirm(`Sair de "${lastSavedName}"? Você vai precisar do código pra entrar de novo.`)) return;
    const { ok } = await apiRequest(`/api/rooms/${ROOM_ID}/leave/`, 'POST');
    if (ok) {
      window.location.href = CTX.homeUrl;
    } else {
      showToast('Não foi possível sair da sala.');
    }
  });
}

// --- QR code: menu ---
const shareBtn = document.getElementById('shareBtn');
const shareMenu = document.getElementById('shareMenu');
const qrModal = document.getElementById('qrModal');
const qrModalImg = document.getElementById('qrModalImg');
const qrModalLink = document.getElementById('qrModalLink');

shareBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  const rect = shareBtn.getBoundingClientRect();
  shareMenu.style.top = `${rect.bottom + 8}px`;
  shareMenu.style.right = `${window.innerWidth - rect.right}px`;
  shareMenu.hidden = !shareMenu.hidden;
});

document.addEventListener('click', (e) => {
  if (!shareMenu.hidden && !shareMenu.contains(e.target) && e.target !== shareBtn) {
    shareMenu.hidden = true;
  }
});

shareMenu.querySelector('[data-action="copy-code"]').addEventListener('click', () => {
  shareMenu.hidden = true;
  navigator.clipboard.writeText(CTX.roomCode);
  showToast('Código copiado.');
});

shareMenu.querySelector('[data-action="generate-qr"]').addEventListener('click', () => {
  shareMenu.hidden = true;
  const roomUrl = `${window.location.origin}/rooms/${ROOM_ID}/`;
  qrModalImg.src = `/rooms/${ROOM_ID}/qrcode.png`;
  qrModalLink.textContent = roomUrl;
  openModal(qrModal, null);
});

// --- helpers de modal ---
function openModal(overlay, focusEl) {
  overlay.hidden = false;
  requestAnimationFrame(() => focusEl && focusEl.focus());
}

function closeModal(overlay) {
  overlay.hidden = true;
  overlay.querySelectorAll('.modal-error').forEach((el) => (el.textContent = ''));
}

document.querySelectorAll('.modal-overlay').forEach((overlay) => {
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeModal(overlay); });
  overlay.querySelectorAll('[data-close-modal]').forEach((btn) => btn.addEventListener('click', () => closeModal(overlay)));
});

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  document.querySelectorAll('.modal-overlay:not([hidden])').forEach(closeModal);
});

async function apiRequest(url, method, body) {
  const resp = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-CSRFToken': CSRF_TOKEN },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await resp.json().catch(() => ({}));
  return { ok: resp.ok, status: resp.status, data };
}

async function postJson(url, body) {
  return apiRequest(url, 'POST', body);
}

// --- adicionar faixas ---
const addTracksBtn = document.getElementById('addTracksBtn');
const trackFileInput = document.getElementById('trackFileInput');
const trackList = document.getElementById('trackList');

addTracksBtn.addEventListener('click', () => trackFileInput.click());

function cleanFilenameTitle(filename) {
  const noExt = filename.replace(/\.[^/.]+$/, '');
  return noExt.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function formatSpeed(bytesPerSec) {
  if (bytesPerSec > 1024 * 1024) return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
  return `${Math.round(bytesPerSec / 1024)} KB/s`;
}

function uploadTrackWithProgress(file, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const formData = new FormData();
    formData.append('file', file);
    formData.append('room', ROOM_ID);

    const startTime = performance.now();

    xhr.upload.addEventListener('progress', (e) => {
      if (!e.lengthComputable) return;
      const elapsedSec = (performance.now() - startTime) / 1000;
      const speed = elapsedSec > 0.1 ? e.loaded / elapsedSec : 0;
      const pct = Math.round((e.loaded / e.total) * 100);
      onProgress(pct, speed);
    });

    xhr.addEventListener('load', () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(JSON.parse(xhr.responseText));
      } else {
        reject(new Error(`upload falhou (status ${xhr.status})`));
      }
    });
    xhr.addEventListener('error', () => reject(new Error('erro de rede')));

    xhr.open('POST', '/api/tracks/');
    xhr.setRequestHeader('X-CSRFToken', CSRF_TOKEN);
    xhr.send(formData);
  });
}

trackFileInput.addEventListener('change', async () => {
  const files = Array.from(trackFileInput.files);
  if (files.length === 0) return;

  const emptyState = document.getElementById('emptyQueueState');
  if (emptyState) emptyState.remove();

  addTracksBtn.disabled = true;

  for (const file of files) {
    const row = document.createElement('div');
    row.className = 'track-item';
    row.draggable = true;
    row.innerHTML = `
      <span class="track-num"><span class="track-num-digit">${trackList.children.length + 1}</span></span>
      <div class="track-info">
        <span class="track-title">${cleanFilenameTitle(file.name)}</span>
        <span class="track-date is-uploading">
          <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"></path><path d="m5 12 7-7 7 7"></path></svg>
          <span class="upload-pct">0%</span>
        </span>
      </div>
      <button class="track-action" aria-label="Opções da faixa">
        <svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="1"></circle><circle cx="19" cy="12" r="1"></circle><circle cx="5" cy="12" r="1"></circle></svg>
      </button>
    `;
    trackList.appendChild(row);
    const dateEl = row.querySelector('.track-date');
    const pctEl = row.querySelector('.upload-pct');

    try {
      const data = await uploadTrackWithProgress(file, (pct, speed) => {
        pctEl.textContent = speed > 0 ? `${pct}% · ${formatSpeed(speed)}` : `${pct}%`;
      });

      dateEl.remove();
      row.dataset.trackId = data.id;
      row.dataset.roomTrackId = data.room_track_id;
      row.dataset.addedBy = data.added_by_id != null ? data.added_by_id : '';
      row.querySelector('.track-title').textContent = data.title || cleanFilenameTitle(file.name);

      player.trackUrls[data.id] = data.file;
      QUEUE.push({ room_track_id: data.room_track_id, track_id: data.id, added_by_id: data.added_by_id, duration_ms: data.duration_ms || 0 });
      updateHeaderCounters(QUEUE);
      attachTrackItemHandlers(row);
    } catch (err) {
      pctEl.textContent = 'Falhou ao subir';
      dateEl.classList.remove('is-uploading');
      dateEl.classList.add('is-failed');
    }
  }

  addTracksBtn.disabled = false;
  trackFileInput.value = '';
});

// --- volume (local) ---
const volumeBtn = document.getElementById('volumeBtn');
const volumePopover = document.getElementById('volumePopover');
const volumeSlider = document.getElementById('volumeSlider');
const volumeVal = document.getElementById('volumeVal');

volumeBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  volumePopover.hidden = !volumePopover.hidden;
});

document.addEventListener('click', (e) => {
  if (!volumePopover.hidden && !volumePopover.contains(e.target) && e.target !== volumeBtn) {
    volumePopover.hidden = true;
  }
});

volumeSlider.addEventListener('input', () => {
  const pct = parseInt(volumeSlider.value, 10);
  volumeVal.textContent = `${pct}%`;
  player.setVolume(pct / 100);
});

// --- tocador flutuante ---
const floatingPlayer = document.getElementById('floatingPlayer');
const floatingPlayerArt = document.getElementById('floatingPlayerArt');
const floatingPlayerTitle = document.getElementById('floatingPlayerTitle');
const floatingPlayPause = document.getElementById('floatingPlayPause');
const floatingPrevBtn = document.getElementById('floatingPrevBtn');
const floatingNextBtn = document.getElementById('floatingNextBtn');
const floatingShuffleBtn = document.getElementById('floatingShuffleBtn');

floatingPlayerArt.style.background = `linear-gradient(145deg, hsl(${ROOM_COVER_HUE} 45% 30%), hsl(${ROOM_COVER_HUE} 25% 12%))`;

function updateNowPlaying() {
  if (!CURRENT_TRACK_ID) {
    floatingPlayer.hidden = true;
    return;
  }
  floatingPlayer.hidden = false;
  const item = document.querySelector(`.track-item[data-track-id="${CURRENT_TRACK_ID}"]`);
  floatingPlayerTitle.textContent = item ? item.querySelector('.track-title').textContent : '—';
  loadWaveform(CURRENT_TRACK_ID);
}

// --- waveform ---
const waveformCanvas = document.getElementById('floatingWaveform');
const waveformCtx = waveformCanvas.getContext('2d');
let currentWaveformPeaks = null;
let waveformLoadToken = 0;

async function loadWaveform(trackId) {
  const token = ++waveformLoadToken;
  currentWaveformPeaks = null;
  drawWaveform(0);
  try {
    const resp = await fetch(`/api/tracks/${trackId}/`);
    if (!resp.ok || token !== waveformLoadToken) return;
    const data = await resp.json();
    if (token !== waveformLoadToken) return;
    currentWaveformPeaks = Array.isArray(data.waveform_json) && data.waveform_json.length > 0
      ? data.waveform_json
      : null;
    drawWaveform(0);
  } catch (e) {
  }
}

function drawWaveform(progressFraction) {
  const w = waveformCanvas.width;
  const h = waveformCanvas.height;
  waveformCtx.clearRect(0, 0, w, h);

  const barCount = 40;
  const barGap = 1.5;
  const barWidth = w / barCount - barGap;

  const peaks = currentWaveformPeaks;

  for (let i = 0; i < barCount; i++) {
    let peak;
    if (peaks && peaks.length > 0) {
      const idx = Math.floor((i / barCount) * peaks.length);
      peak = peaks[idx] || 0;
    } else {
      peak = 0.25;
    }
    const barHeight = Math.max(2, peak * h);
    const x = i * (barWidth + barGap);
    const y = (h - barHeight) / 2;
    const played = (i / barCount) <= progressFraction;
    waveformCtx.fillStyle = played ? '#ffffff' : 'rgba(255, 255, 255, 0.28)';
    waveformCtx.fillRect(x, y, barWidth, barHeight);
  }
}

function formatTime(seconds) {
  if (!isFinite(seconds) || seconds < 0) seconds = 0;
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

const floatingTimeLabel = document.getElementById('floatingTimeLabel');

player.audioEl.addEventListener('timeupdate', () => {
  const dur = player.audioEl.duration || 0;
  const frac = dur > 0 ? player.audioEl.currentTime / dur : 0;
  drawWaveform(frac);
  floatingTimeLabel.textContent = `${formatTime(player.audioEl.currentTime)} / ${formatTime(dur)}`;
});

function getCurrentTrackDurationMs() {
  if (player.audioEl.duration && isFinite(player.audioEl.duration) && player.audioEl.duration > 0) {
    return player.audioEl.duration * 1000;
  }
  const q = QUEUE.find((item) => item.track_id === CURRENT_TRACK_ID);
  return q ? q.duration_ms || 0 : 0;
}

function seekFromWaveformEvent(e) {
  if (!canControl(player.state)) {
    showToast('Somente o host pode controlar a reprodução.');
    return;
  }
  const rect = waveformCanvas.getBoundingClientRect();
  const frac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
  const durMs = getCurrentTrackDurationMs();
  if (!durMs) {
    showToast('Ainda carregando a faixa, espera um instante.');
    return;
  }
  const targetMs = frac * durMs;
  if (player.audioEl.duration && isFinite(player.audioEl.duration)) {
    player.audioEl.currentTime = targetMs / 1000;
  }
  drawWaveform(frac);
  player.seek(targetMs);
}

let waveformDragging = false;

waveformCanvas.addEventListener('pointerdown', (e) => {
  waveformDragging = true;
  waveformCanvas.setPointerCapture(e.pointerId);
  seekFromWaveformEvent(e);
});
waveformCanvas.addEventListener('pointermove', (e) => {
  if (waveformDragging) seekFromWaveformEvent(e);
});
waveformCanvas.addEventListener('pointerup', (e) => {
  waveformDragging = false;
  waveformCanvas.releasePointerCapture(e.pointerId);
});
waveformCanvas.addEventListener('pointercancel', () => { waveformDragging = false; });

drawWaveform(0);

function updatePlayIcon(isPlaying) {
  const playSvg = '<svg viewBox="0 0 12 14" width="16" height="16" fill="currentColor"><path d="M1.37842 13.1206C1.69336 13.1206 1.95703 13.0107 2.29395 12.8203L10.9219 7.81787C11.5591 7.45166 11.8081 7.17334 11.8081 6.71924C11.8081 6.26514 11.5591 5.98682 10.9219 5.62061L2.29395 0.625488C1.95703 0.427734 1.69336 0.317871 1.37842 0.317871C0.785156 0.317871 0.367676 0.771973 0.367676 1.49707V11.9414C0.367676 12.6665 0.785156 13.1206 1.37842 13.1206Z"></path></svg>';
  
  const pauseSvg = '<svg viewBox="0 0 11 14" width="16" height="16" fill="currentColor"><path d="M1.30371 13.9048H3.24609C4.03467 13.9048 4.43311 13.498 4.43311 12.7178V1.3042C4.43311 0.499023 4.03467 0.125488 3.24609 0.117188H1.30371C0.523438 0.117188 0.116699 0.523926 0.116699 1.3042V12.7178C0.108398 13.498 0.515137 13.9048 1.30371 13.9048ZM7.5874 13.9048H9.52979C10.3101 13.9048 10.7168 13.498 10.7168 12.7178V1.3042C10.7168 0.499023 10.3101 0.117188 9.52979 0.117188H7.5874C6.79883 0.117188 6.40039 0.523926 6.40039 1.3042V12.7178C6.40039 13.498 6.79883 13.9048 7.5874 13.9048Z"></path></svg>';

  playBtn.innerHTML = isPlaying ? pauseSvg : playSvg;
  floatingPlayPause.innerHTML = isPlaying ? pauseSvg : playSvg;
}

function goPrevTrack() {
  if (!canControl(player.state)) { showToast('Somente o host pode controlar a reprodução.'); return; }
  const order = trackOrder();
  if (order.length === 0) return;
  const currentIndex = order.indexOf(CURRENT_TRACK_ID);
  const prevIndex = currentIndex <= 0 ? order.length - 1 : currentIndex - 1;
  playTrackId(order[prevIndex]);
}

function goNextTrack() {
  if (!canControl(player.state)) { showToast('Somente o host pode controlar a reprodução.'); return; }
  const nextTrackId = pickNextTrackId();
  if (nextTrackId !== null) playTrackId(nextTrackId);
}

floatingPrevBtn.addEventListener('click', goPrevTrack);
floatingNextBtn.addEventListener('click', goNextTrack);
floatingPlayPause.addEventListener('click', togglePlayPause);
floatingShuffleBtn.addEventListener('click', () => shuffleBtn.click());

// --- interações de faixas na fila ---
function attachTrackItemHandlers(item) {
  const kebab = item.querySelector('.track-action');
  if (kebab) {
    kebab.addEventListener('click', (e) => {
      e.stopPropagation();
      openTrackMenu(kebab, item);
    });
  }

  item.addEventListener('click', () => {
    if (!canControl(player.state)) {
      showToast('Somente o host pode controlar a reprodução.');
      return;
    }
    playTrackId(parseInt(item.dataset.trackId, 10));
  });

  attachDragHandlers(item);
}

document.querySelectorAll('.track-item').forEach(attachTrackItemHandlers);

let dragSrcEl = null;
function attachDragHandlers(item) {
  item.addEventListener('dragstart', () => {
    dragSrcEl = item;
    item.classList.add('is-dragging');
  });

  item.addEventListener('dragend', () => {
    item.classList.remove('is-dragging');
    document.querySelectorAll('.track-item').forEach((el) => {
      el.classList.remove('drag-over-top', 'drag-over-bottom');
    });
  });

  item.addEventListener('dragover', (e) => {
    e.preventDefault();
    if (!dragSrcEl || item === dragSrcEl) return;
    const rect = item.getBoundingClientRect();
    const isTopHalf = (e.clientY - rect.top) < rect.height / 2;
    item.classList.toggle('drag-over-top', isTopHalf);
    item.classList.toggle('drag-over-bottom', !isTopHalf);
  });

  item.addEventListener('dragleave', () => {
    item.classList.remove('drag-over-top', 'drag-over-bottom');
  });

  item.addEventListener('drop', (e) => {
    e.preventDefault();
    item.classList.remove('drag-over-top', 'drag-over-bottom');
    if (!dragSrcEl || item === dragSrcEl) return;

    const rect = item.getBoundingClientRect();
    const isTopHalf = (e.clientY - rect.top) < rect.height / 2;
    trackList.insertBefore(dragSrcEl, isTopHalf ? item : item.nextSibling);

    const newOrder = Array.from(trackList.querySelectorAll('.track-item'))
      .map((el) => parseInt(el.dataset.roomTrackId, 10));
    player.reorderTracks(newOrder);
  });
}

// --- menu por faixa ---
const trackMenu = document.getElementById('trackMenu');
const trackMenuRemove = document.getElementById('trackMenuRemove');
const trackMenuRemoveLabel = document.getElementById('trackMenuRemoveLabel');
let activeTrackMenuRoomTrackId = null;
let activeTrackMenuCanRemove = false;

function openTrackMenu(btn, item) {
  const addedBy = item.dataset.addedBy;
  activeTrackMenuCanRemove = IS_HOST || (addedBy !== '' && parseInt(addedBy, 10) === CURRENT_USER_ID);
  trackMenuRemoveLabel.textContent = activeTrackMenuCanRemove ? 'Remover da fila' : 'Pedir remoção';
  activeTrackMenuRoomTrackId = parseInt(item.dataset.roomTrackId, 10);

  const rect = btn.getBoundingClientRect();
  trackMenu.style.top = `${rect.bottom + 8}px`;
  trackMenu.style.right = `${window.innerWidth - rect.right}px`;
  trackMenu.hidden = false;
}

function closeTrackMenu() {
  trackMenu.hidden = true;
}

trackMenuRemove.addEventListener('click', () => {
  const roomTrackId = activeTrackMenuRoomTrackId;
  const canRemove = activeTrackMenuCanRemove;
  closeTrackMenu();
  if (canRemove) {
    player.removeTrack(roomTrackId);
  } else {
    player.requestRemoveTrack(roomTrackId);
    showToast('Pedido enviado a quem subiu a faixa. Esperando resposta...');
  }
});

// --- menu da fila ---
const queueMenuBtn = document.getElementById('queueMenuBtn');
const queueMenu = document.getElementById('queueMenu');
const clearQueueBtn = document.getElementById('clearQueueBtn');
const clearQueueLabel = document.getElementById('clearQueueLabel');

if (queueMenuBtn) {
  queueMenuBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    clearQueueLabel.textContent = IS_HOST ? 'Limpar fila' : 'Limpar minhas faixas da fila';
    const rect = queueMenuBtn.getBoundingClientRect();
    queueMenu.style.top = `${rect.bottom + 8}px`;
    queueMenu.style.right = `${window.innerWidth - rect.right}px`;
    queueMenu.hidden = false;
  });
}

if (clearQueueBtn) {
  clearQueueBtn.addEventListener('click', () => {
    queueMenu.hidden = true;
    const msg = IS_HOST
      ? 'Limpar a fila inteira? Essa ação não pode ser desfeita.'
      : 'Remover todas as faixas que VOCÊ adicionou à fila?';
    if (confirm(msg)) player.clearQueue();
  });
}

document.addEventListener('click', (e) => {
  if (!trackMenu.hidden && !trackMenu.contains(e.target)) closeTrackMenu();
  if (queueMenu && !queueMenu.hidden && !queueMenu.contains(e.target) && e.target !== queueMenuBtn) queueMenu.hidden = true;
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { 
    closeTrackMenu(); 
    if(queueMenu) queueMenu.hidden = true; 
  }
});

// --- sincroniza a fila ---
player.onQueueUpdate = (queue) => {
  QUEUE = queue;
  const list = document.getElementById('trackList');
  const byId = {};
  list.querySelectorAll('.track-item').forEach((el) => { byId[el.dataset.roomTrackId] = el; });

  Object.keys(byId).forEach((rtId) => {
    if (!queue.find((q) => String(q.room_track_id) === rtId)) byId[rtId].remove();
  });

  const emptyState = document.getElementById('emptyQueueState');
  if (queue.length > 0 && emptyState) emptyState.remove();

  queue.forEach((q) => {
    let el = byId[String(q.room_track_id)];
    if (!el) {
      el = document.createElement('div');
      el.className = 'track-item';
      el.draggable = true;
      el.dataset.trackId = q.track_id;
      el.dataset.roomTrackId = q.room_track_id;
      el.dataset.addedBy = q.added_by_id != null ? q.added_by_id : '';
      el.innerHTML = `
        <span class="track-num">
          <span class="track-num-digit"></span>
          <span class="track-num-playing" aria-label="Tocando"><i></i><i></i><i></i><i></i><i></i></span>
        </span>
        <div class="track-info">
          <span class="track-title">${q.title}</span>
          <span class="track-date">Hoje</span>
        </div>
        <button class="track-action" aria-label="Opções da faixa">
          <svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="1"></circle><circle cx="19" cy="12" r="1"></circle><circle cx="5" cy="12" r="1"></circle></svg>
        </button>
      `;
      attachTrackItemHandlers(el);
      if (q.file_url) player.trackUrls[q.track_id] = q.file_url;
    }
    list.appendChild(el);
  });

  list.querySelectorAll('.track-item .track-num-digit').forEach((el, i) => { el.textContent = i + 1; });

  if (queue.length === 0 && !document.getElementById('emptyQueueState')) {
    list.innerHTML = '<div class="empty-state" id="emptyQueueState" style="padding: 40px 0;"><p>A fila está vazia. Adicione algumas faixas para começar o jam!</p></div>';
  }

  updateHeaderCounters(queue);
};

function formatDurationLabel(totalMs) {
  const totalSeconds = Math.floor((totalMs || 0) / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours) return `${hours}h ${minutes}m`;
  return `${minutes}m ${seconds}s`;
}

function updateHeaderCounters(queue) {
  const count = queue.length;
  totalDurationMs = queue.reduce((sum, q) => sum + (q.duration_ms || 0), 0);
  const trackCountLabel = document.getElementById('trackCountLabel');
  const totalDurationLabel = document.getElementById('totalDurationLabel');
  if (trackCountLabel) trackCountLabel.textContent = `${count} faixa${count === 1 ? '' : 's'}`;
  if (totalDurationLabel) totalDurationLabel.textContent = formatDurationLabel(totalDurationMs);
}

player.onRemovalRequest = (msg) => {
  if (msg.target_user_id !== CURRENT_USER_ID) return;

  const toast = document.createElement('div');
  toast.className = 'control-toast';
  let secondsLeft = 30;
  toast.innerHTML = `
    <span><strong>${msg.requester_name}</strong> quer remover "<strong>${msg.track_title}</strong>" da fila. Você concorda? <span class="removal-countdown">(${secondsLeft}s)</span></span>
    <div class="toast-actions">
      <button class="accept">Aceitar</button>
      <button class="reject">Recusar</button>
    </div>
  `;
  document.body.appendChild(toast);

  const countdownEl = toast.querySelector('.removal-countdown');
  const interval = setInterval(() => {
    secondsLeft -= 1;
    if (countdownEl) countdownEl.textContent = `(${secondsLeft}s)`;
    if (secondsLeft <= 0) {
      clearInterval(interval);
      toast.remove();
    }
  }, 1000);

  toast.querySelector('.accept').addEventListener('click', () => {
    clearInterval(interval);
    player.removeTrack(msg.room_track_id);
    toast.remove();
  });
  toast.querySelector('.reject').addEventListener('click', () => {
    clearInterval(interval);
    toast.remove();
  });
};

updateControlUI(player.state);
updateNowPlaying();
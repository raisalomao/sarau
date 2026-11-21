const CTX = window.SARAU_CONTEXT;
const CSRF_TOKEN = CTX.csrfToken;
const ROOM_ID = CTX.roomId;
const IS_HOST = CTX.isHost;
const CURRENT_USER_ID = CTX.currentUserId;
const ROOM_COVER_HUE = CTX.roomCoverHue;

let ROOM_COVER_URL = (CTX.room && CTX.room.cover_url) || null;

let STUDIO_COLLAB = !!CTX.studioCollabEnabled;
let SHOW_COVER = CTX.showCover !== false;
let AURA_SYNC = CTX.auraMusicSync !== false;
let GUESTS_CAN_EXPORT = !!CTX.guestsCanExportTracks;
let GUESTS_CAN_DELETE = !!CTX.guestsCanDeleteTracks;
let GUESTS_CAN_RENAME = !!CTX.guestsCanRenameTracks;
let GUESTS_CAN_REPLACE = !!CTX.guestsCanReplaceTracks;
let GUESTS_CAN_CHANGE = CTX.guestsCanChangeTracks !== false;
let SHOW_AVATARS = CTX.showUploaderAvatars !== false;

const UPLOAD_CONCURRENCY = 2;
const CONTROL_THROTTLE_MS = 60;

let CURRENT_TRACK_ID = null;
let QUEUE = CTX.queue || [];
let totalDurationMs = CTX.totalDurationMs || 0;
let playing = false;

const wsProtocol = window.location.protocol === 'https:' ? 'wss' : 'ws';

const player = new SarauPlayer({
  wsUrl: `${wsProtocol}://${window.location.host}/ws/rooms/${ROOM_ID}/`,
  trackUrls: CTX.trackUrls,
  initialTrackId: CTX.currentTrackId,
  autoConnect: false,
  applyInitialSnapshot: true,
  pitchWorkletUrl: CTX.pitchWorkletUrl,
  timeStretchWorkletUrl: CTX.timeStretchWorkletUrl,
});

function velocidadeDoSlider(posicao) {
  return Math.pow(2, Number(posicao) || 0);
}

function sliderDaVelocidade(velocidade) {
  const v = Number(velocidade);
  if (!isFinite(v) || v <= 0) return 0;
  return Math.log2(v);
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(message, { timeout = 4000 } = {}) {
  const toast = document.createElement('div');
  toast.className = 'control-toast';
  toast.setAttribute('role', 'status');
  const span = document.createElement('span');
  span.textContent = message;
  toast.appendChild(span);
  window.SarauUI.mountToast(toast);
  if (timeout > 0) setTimeout(() => toast.remove(), timeout);
  return toast;
}

async function apiRequest(url, method, body) {
  const resp = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-CSRFToken': CSRF_TOKEN },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await resp.json().catch(() => ({}));
  return { ok: resp.ok, status: resp.status, data };
}

function postJson(url, body) {
  return apiRequest(url, 'POST', body);
}

function throttle(fn, wait) {
  let last = 0;
  let timer = null;
  let lastArgs = null;
  return (...args) => {
    lastArgs = args;
    const now = Date.now();
    const remaining = wait - (now - last);
    if (remaining <= 0) {
      last = now;
      fn(...lastArgs);
    } else if (!timer) {
      timer = setTimeout(() => {
        timer = null;
        last = Date.now();
        fn(...lastArgs);
      }, remaining);
    }
  };
}

function formatTime(seconds) {
  if (!isFinite(seconds) || seconds < 0) seconds = 0;
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;

  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function formatDurationLabel(totalMs) {
  const totalSeconds = Math.floor((totalMs || 0) / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours) return `${hours}h ${minutes}m`;
  return `${minutes}m ${seconds}s`;
}

function canControl(state) {
  return IS_HOST || (state && state.controller_id === CURRENT_USER_ID);
}

function canSkipTracks() {
  return GUESTS_CAN_CHANGE || canControl(player.state);
}

function canPlayPause() {
  return GUESTS_CAN_CHANGE || canControl(player.state);
}

const AVISO_SEM_PLAY_PAUSE = 'O host desta sala não deixa pausar nem dar play.';

const AVISO_SEM_TROCA_DE_FAIXA = 'Só o host troca a faixa.';

function podeRenomearFaixa() {
  return IS_HOST || GUESTS_CAN_RENAME;
}

function podeExportarFaixa() {
  return IS_HOST || GUESTS_CAN_EXPORT;
}

function pintaPermissoesDaFaixa() {
  const renomear = document.getElementById('trackMenuRename');
  const exportar = document.getElementById('trackMenuExport');
  const titulo = document.getElementById('studioTrackTitle');
  if (renomear) renomear.hidden = !podeRenomearFaixa();
  if (exportar) exportar.hidden = !podeExportarFaixa();
  const sala = document.getElementById('roomExportBtn');
  if (sala) sala.hidden = !podeExportarFaixa();
  if (titulo) {
    titulo.contentEditable = podeRenomearFaixa() ? 'true' : 'false';
    titulo.classList.toggle('is-editable', podeRenomearFaixa());
  }
}

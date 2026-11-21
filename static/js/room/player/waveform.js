const floatingPlayer = document.getElementById('floatingPlayer');
const floatingPlayerArt = document.getElementById('floatingPlayerArt');
const floatingPlayerTitle = document.getElementById('floatingPlayerTitle');
const floatingPlayPause = document.getElementById('floatingPlayPause');
const floatingPrevBtn = document.getElementById('floatingPrevBtn');
const floatingNextBtn = document.getElementById('floatingNextBtn');
const floatingShuffleBtn = document.getElementById('floatingShuffleBtn');
const floatingTimeLabel = document.getElementById('floatingTimeLabel');

function setRoomCoverUrl(url) {
  ROOM_COVER_URL = url || null;

  const box = document.getElementById('roomCoverLarge');
  const photo = document.getElementById('roomCoverPhoto');
  if (photo) {
    if (ROOM_COVER_URL) {
      photo.src = ROOM_COVER_URL;
      photo.hidden = false;
    } else {
      photo.removeAttribute('src');
      photo.hidden = true;
    }
  }
  if (box) box.classList.toggle('has-photo', !!ROOM_COVER_URL);

  if (ROOM_COVER_URL) {
    floatingPlayerArt.style.backgroundImage = `url('${encodeURI(ROOM_COVER_URL)}')`;
    floatingPlayerArt.style.backgroundSize = 'cover';
    floatingPlayerArt.style.backgroundPosition = 'center';
  } else {
    floatingPlayerArt.style.backgroundImage = '';
    floatingPlayerArt.style.background =
      `linear-gradient(145deg, hsl(${ROOM_COVER_HUE} 45% 30%), hsl(${ROOM_COVER_HUE} 25% 12%))`;
  }

  if (queueListModal && !queueListModal.hidden) renderQueueModal();
}

setRoomCoverUrl(ROOM_COVER_URL);

const waveformContainer = document.getElementById('waveformContainer');
const waveformSvg = document.getElementById('waveformSvg');

const WAVE_W = 166;
const WAVE_H = 44;
const WAVE_BAR_GAP = 2;
const WAVE_BARS = Math.floor(WAVE_W / WAVE_BAR_GAP);
const WAVE_TARGET_PEAKS = 400;

const WAVE_HEAD_HEIGHT = 1;
const WAVE_HEAD_WIDTH = 2;
const WAVE_HEAD_COLOR = '#fde047';
const WAVE_MAX_DECODE_BYTES = 60 * 1024 * 1024;

const waveformCache = new Map();
let currentWaveformPeaks = null;
let waveformLoadToken = 0;
let lastWaveformTrackId = null;
let waveformLoadedTrackId = null;
let waveformScrubbing = false;
let waveformScrubFrac = 0;
let lastPaintedFrac = 0;
let waveformCentered = false;
let waveformBarsGroup = null;
let waveformLines = [];
let waveformHead = null;
let waveformPlayedBars = -1;
let waveformFrame = null;

function animateCenteredWaveform() {
  waveformFrame = null;
  if (!waveformCentered || document.hidden || player.audioEl.paused) return;
  if (!waveformScrubbing) paintWaveform(currentPlayFraction());
  waveformFrame = requestAnimationFrame(animateCenteredWaveform);
}

function refreshWaveformAnimation() {
  if (waveformFrame !== null) cancelAnimationFrame(waveformFrame);
  waveformFrame = null;
  if (waveformCentered && !document.hidden && !player.audioEl.paused) {
    waveformFrame = requestAnimationFrame(animateCenteredWaveform);
  }
}

function setWaveformCentered(centered) {
  waveformCentered = centered;
  paintWaveform(waveformScrubbing ? waveformScrubFrac : currentPlayFraction());
  refreshWaveformAnimation();
}

player.audioEl.addEventListener('play', refreshWaveformAnimation);
player.audioEl.addEventListener('pause', refreshWaveformAnimation);
document.addEventListener('visibilitychange', refreshWaveformAnimation);

const analiseCache = new Map();
const analisePedidos = new Map();

function esqueceAnalise(trackId) {
  analiseCache.delete(trackId);
  analisePedidos.delete(trackId);
}

if (typeof player !== 'undefined') {
  const anterior = player.onTrackReplaced;
  player.onTrackReplaced = (msg) => {
    esqueceAnalise(msg.track_id);
    if (anterior) anterior(msg);
  };
}

function analiseEmCache(trackId) {
  return analiseCache.get(trackId) || null;
}

function analiseDaFaixa(trackId) {
  if (!trackId) return Promise.resolve(null);
  if (analiseCache.has(trackId)) return Promise.resolve(analiseCache.get(trackId));
  if (analisePedidos.has(trackId)) return analisePedidos.get(trackId);

  const pedido = fetch(`/api/tracks/${trackId}/analysis/`)
    .then((resp) => (resp.ok ? resp.json() : null))
    .then((dados) => {
      if (dados) analiseCache.set(trackId, dados);
      return dados;
    })
    .catch(() => null)
    .finally(() => analisePedidos.delete(trackId));

  analisePedidos.set(trackId, pedido);
  return pedido;
}

function guardaAnalise(trackId, resultado) {
  if (!trackId || !resultado) return;
  const atual = analiseCache.get(trackId) || {};
  const versao = resultado.version || 0;
  const corrige = versao > (atual.analysis_version || 0);

  const novo = Object.assign({}, atual, { analysis_version: versao });
  if (resultado.key && (corrige || !atual.key)) novo.key = resultado.key;
  if (resultado.bpm && (corrige || !atual.bpm)) {
    novo.bpm = Math.round(resultado.bpm);
    novo.bpm_exato = resultado.bpm;
    novo.beat_offset_ms = resultado.beat_offset_ms;
  }
  if (resultado.beat_offset_ms != null && (corrige || atual.beat_offset_ms == null)) {
    novo.beat_offset_ms = resultado.beat_offset_ms;
  }
  if (corrige && !resultado.key) delete novo.key;
  if (corrige && !resultado.bpm) { delete novo.bpm; delete novo.bpm_exato; }
  analiseCache.set(trackId, novo);

  postJson(`/api/tracks/${trackId}/analysis/`, resultado).catch(() => {
  });
}

function analiseIncompleta(dados) {
  if (!dados) return true;
  const atual = window.SarauTrackAnalysis ? window.SarauTrackAnalysis.VERSAO : 0;
  if ((dados.analysis_version || 0) < atual) return true;
  return !dados.key || !dados.bpm || dados.beat_offset_ms == null;
}

async function analisaSeFaltar(trackId, audioBuffer) {
  if (!trackId || !audioBuffer || !window.SarauTrackAnalysis) return null;
  if (roomAudioIsBusy()) return analiseEmCache(trackId);

  const dados = await analiseDaFaixa(trackId);
  if (!analiseIncompleta(dados)) return dados;
  if (roomAudioIsBusy()) return dados;

  let resultado = null;
  try {
    resultado = await window.SarauTrackAnalysis.analisarEmFatias(audioBuffer);
  } catch (e) {
    return dados;
  }
  guardaAnalise(trackId, resultado);
  return analiseEmCache(trackId);
}

function sessionPeaksKey(trackId) {
  return `sarau:wave:${trackId}`;
}

function readSessionPeaks(trackId) {
  try {
    const raw = sessionStorage.getItem(sessionPeaksKey(trackId));
    if (!raw) return null;
    const peaks = JSON.parse(raw);
    return Array.isArray(peaks) && peaks.length ? peaks : null;
  } catch (e) {
    return null;
  }
}

function writeSessionPeaks(trackId, peaks) {
  try {
    sessionStorage.setItem(sessionPeaksKey(trackId), JSON.stringify(peaks));
  } catch (e) {  }
}

async function computePeaksInBrowser(trackId, { urgent = false } = {}) {
  const ocupado = () => !urgent && roomAudioIsBusy();
  if (ocupado()) return null;
  const url = player.trackUrls[trackId];
  if (!url || !player.audioContext) return null;

  try {
    const head = await fetch(url, { method: 'HEAD' });
    const size = parseInt(head.headers.get('content-length') || '0', 10);
    if (size && size > WAVE_MAX_DECODE_BYTES) return null;
  } catch (e) {  }

  if (ocupado()) return null;
  const resp = await fetch(url);
  if (!resp.ok) return null;

  const encoded = await resp.arrayBuffer();
  if (ocupado()) return null;
  const audioBuffer = await player.audioContext.decodeAudioData(encoded);
  const data = audioBuffer.getChannelData(0);
  if (!data.length) return null;

  analisaSeFaltar(trackId, audioBuffer);

  const block = Math.max(1, Math.floor(data.length / WAVE_TARGET_PEAKS));
  const step = Math.max(1, Math.floor(block / 220));
  const peaks = new Array(WAVE_TARGET_PEAKS);
  let loudest = 0;

  for (let i = 0; i < WAVE_TARGET_PEAKS; i++) {
    const from = i * block;
    const to = Math.min(from + block, data.length);
    let peak = 0;
    for (let j = from; j < to; j += step) {
      const v = data[j] < 0 ? -data[j] : data[j];
      if (v > peak) peak = v;
    }
    peaks[i] = peak;
    if (peak > loudest) loudest = peak;
  }

  if (loudest <= 0) return null;
  return peaks.map((v) => Math.round((v / loudest) * 10000) / 10000);
}

function persistPeaks(trackId, peaks) {
  postJson(`/api/tracks/${trackId}/waveform/`, { waveform: peaks })
    .catch(() => {  });
}

function renderWaveformSVG() {
  if (!waveformSvg) return;

  while (waveformSvg.firstChild) {
    waveformSvg.removeChild(waveformSvg.firstChild);
  }

  const peaks = currentWaveformPeaks;
  const hasPeaks = Array.isArray(peaks) && peaks.length > 0;
  if (waveformContainer) waveformContainer.classList.toggle('is-empty', !hasPeaks);
  waveformBarsGroup = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  waveformBarsGroup.setAttribute('class', 'wave-bars');
  waveformSvg.appendChild(waveformBarsGroup);
  waveformLines = [];
  waveformPlayedBars = -1;

  for (let i = 0; i < WAVE_BARS; i++) {
    let barHeight;
    if (hasPeaks) {
      const from = Math.floor((i / WAVE_BARS) * peaks.length);
      const to = Math.max(from + 1, Math.floor(((i + 1) / WAVE_BARS) * peaks.length));
      let sum = 0;
      let max = 0;
      for (let j = from; j < to && j < peaks.length; j++) {
        const v = peaks[j] || 0;
        sum += v;
        if (v > max) max = v;
      }
      const avg = sum / Math.max(1, to - from);
      const value = (avg * 0.65) + (max * 0.35);
      barHeight = Math.min(WAVE_H, Math.max(2, Math.pow(value, 0.7) * WAVE_H * 0.92));
    } else {
      barHeight = 3;
    }

    const x = (i * WAVE_BAR_GAP) + 1;
    const y1 = (WAVE_H - barHeight) / 2;

    const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    line.setAttribute('x1', x);
    line.setAttribute('y1', y1);
    line.setAttribute('x2', x);
    line.setAttribute('y2', y1 + barHeight);
    line.setAttribute('stroke', 'currentColor');
    line.setAttribute('stroke-width', '1');
    line.setAttribute('stroke-linecap', 'round');
    line.setAttribute('class', 'wave-line');
    waveformBarsGroup.appendChild(line);
    waveformLines.push(line);
  }

  const head = document.createElementNS('http://www.w3.org/2000/svg', 'line');
  const headHeight = WAVE_H * Math.min(1, Math.max(0.05, WAVE_HEAD_HEIGHT));
  head.setAttribute('class', 'wave-head');
  head.setAttribute('y1', (WAVE_H - headHeight) / 2);
  head.setAttribute('y2', (WAVE_H + headHeight) / 2);
  head.setAttribute('stroke', WAVE_HEAD_COLOR);
  head.setAttribute('stroke-width', WAVE_HEAD_WIDTH);
  head.setAttribute('stroke-linecap', 'round');
  head.setAttribute('vector-effect', 'non-scaling-stroke');
  waveformSvg.appendChild(head);
  waveformHead = head;

  paintWaveform(lastPaintedFrac);
}

function paintWaveform(fraction) {
  if (!waveformSvg) return;
  const frac = Math.min(1, Math.max(0, fraction || 0));
  lastPaintedFrac = frac;

  const lines = waveformLines;
  if (!lines.length) return;

  const tocadas = Math.round(frac * lines.length);
  if (tocadas !== waveformPlayedBars) {
    for (let i = 0; i < lines.length; i++) {
      lines[i].style.opacity = i < tocadas ? '1' : '0.35';
    }
    waveformPlayedBars = tocadas;
  }

  waveformBarsGroup.setAttribute('transform',
    `translate(${waveformCentered ? WAVE_W / 2 - frac * WAVE_W : 0} 0)`);

  const head = waveformHead;
  if (head) {
    const margem = WAVE_HEAD_WIDTH / 2;
    const x = waveformCentered ? WAVE_W / 2
      : Math.min(WAVE_W - margem, Math.max(margem, frac * WAVE_W));
    head.setAttribute('x1', x);
    head.setAttribute('x2', x);
  }

  if (waveformContainer) {
    const durMs = getCurrentTrackDurationMs();
    waveformContainer.setAttribute('aria-valuenow', Math.round(frac * 100));
    waveformContainer.setAttribute('aria-valuetext', formatTime((frac * durMs) / 1000));
  }
}

const waveformRequests = new Map();
const decodeQueue = [];
const decodeWaiters = new Map();
const decodeUrgent = new Set();
let decodeWorking = false;

function scheduleDecode(trackId, { urgent = false } = {}) {
  if (urgent) decodeUrgent.add(trackId);
  const posicao = decodeQueue.indexOf(trackId);
  if (posicao === -1) {
    if (urgent) decodeQueue.unshift(trackId); else decodeQueue.push(trackId);
  } else if (urgent && posicao > 0) {
    decodeQueue.splice(posicao, 1);
    decodeQueue.unshift(trackId);
  }

  const promessa = new Promise((resolve) => {
    const espera = decodeWaiters.get(trackId) || [];
    espera.push(resolve);
    decodeWaiters.set(trackId, espera);
  });

  runDecodeWorker();
  return promessa;
}

async function runDecodeWorker() {
  if (decodeWorking) return;
  decodeWorking = true;

  while (decodeQueue.length) {
    const trackId = decodeQueue.shift();
    const urgent = decodeUrgent.delete(trackId);
    let peaks = null;
    try {
      peaks = await computePeaksInBrowser(trackId, { urgent });
    } catch (e) {
      peaks = null;
    }
    if (peaks) persistPeaks(trackId, peaks);

    const espera = decodeWaiters.get(trackId) || [];
    decodeWaiters.delete(trackId);
    espera.forEach((resolve) => resolve(peaks));

    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  decodeWorking = false;
}

function ensurePeaks(trackId, { urgent = false } = {}) {
  const cached = waveformCache.get(trackId) || readSessionPeaks(trackId);
  if (cached) {
    waveformCache.set(trackId, cached);
    return Promise.resolve(cached);
  }

  if (waveformRequests.has(trackId)) {
    if (urgent && decodeQueue.includes(trackId)) scheduleDecode(trackId, { urgent: true });
    return waveformRequests.get(trackId);
  }

  const pedido = (async () => {
    let peaks = null;
    try {
      const resp = await fetch(`/api/tracks/${trackId}/waveform/`);
      if (resp.ok) {
        const data = await resp.json();
        if (Array.isArray(data.waveform) && data.waveform.length > 0) peaks = data.waveform;
      }
    } catch (e) {  }

    if (!peaks) peaks = await scheduleDecode(trackId, { urgent });

    if (peaks) {
      waveformCache.set(trackId, peaks);
      writeSessionPeaks(trackId, peaks);
    }
    return peaks;
  })();

  const finalizado = pedido
    .catch(() => null)
    .then((peaks) => { waveformRequests.delete(trackId); return peaks; });

  waveformRequests.set(trackId, finalizado);
  return finalizado;
}

async function loadWaveform(trackId) {
  if (trackId === waveformLoadedTrackId && currentWaveformPeaks) {
    paintWaveform(currentPlayFraction());
    return;
  }

  const token = ++waveformLoadToken;

  const cached = waveformCache.get(trackId) || readSessionPeaks(trackId);
  if (cached) {
    waveformCache.set(trackId, cached);
    currentWaveformPeaks = cached;
    waveformLoadedTrackId = trackId;
    lastPaintedFrac = 0;
    renderWaveformSVG();
    paintWaveform(currentPlayFraction());
    return;
  }

  currentWaveformPeaks = null;
  waveformLoadedTrackId = null;
  lastPaintedFrac = 0;
  renderWaveformSVG();

  let peaks = await ensurePeaks(trackId, { urgent: true });
  if (!peaks && token === waveformLoadToken) {
    peaks = await ensurePeaks(trackId, { urgent: true });
  }
  if (token !== waveformLoadToken || !peaks) return;

  currentWaveformPeaks = peaks;
  waveformLoadedTrackId = trackId;
  renderWaveformSVG();
  paintWaveform(currentPlayFraction());
}

let warming = false;

function podeAquecer() {
  const conn = navigator.connection;
  if (!conn) return true;
  if (conn.saveData) return false;
  return !['slow-2g', '2g'].includes(conn.effectiveType);
}

function roomAudioIsBusy() {
  return !!player.state.is_playing && !player.detached;
}

async function warmWaveforms() {
  if (warming || !podeAquecer() || roomAudioIsBusy()) return;
  warming = true;

  try {
    const ids = [];
    if (CURRENT_TRACK_ID) ids.push(CURRENT_TRACK_ID);
    QUEUE.forEach((item) => {
      if (item.track_id && !ids.includes(item.track_id)) ids.push(item.track_id);
    });

    await Promise.all(ids.map((trackId) => analiseDaFaixa(trackId)));

    for (const trackId of ids) {
      if (roomAudioIsBusy()) break;
      if (waveformCache.has(trackId) || readSessionPeaks(trackId)) continue;
      if (!player.trackUrls[trackId]) continue;
      await ensurePeaks(trackId);
    }

    const atual = CURRENT_TRACK_ID;
    if (atual && analiseIncompleta(analiseEmCache(atual)) && player.trackUrls[atual]) {
      await decodificaEAnalisa(atual);
    }
  } finally {
    warming = false;
  }
}

async function decodificaEAnalisa(trackId) {
  if (roomAudioIsBusy()) return;
  const url = player.trackUrls[trackId];
  if (!url || !player.audioContext) return;
  try {
    const resp = await fetch(url);
    if (!resp.ok) return;
    const encoded = await resp.arrayBuffer();
    if (roomAudioIsBusy()) return;
    const buffer = await player.audioContext.decodeAudioData(encoded);
    await analisaSeFaltar(trackId, buffer);
  } catch (e) {  }
}

var warmUpTimer = null;

player.audioEl.addEventListener('pause', () => {
  if (!player.state.is_playing && !player.detached) scheduleWarmUp();
});

function scheduleWarmUp(delay = 1200) {
  clearTimeout(warmUpTimer);
  warmUpTimer = setTimeout(() => {
    if (window.requestIdleCallback) {
      window.requestIdleCallback(() => warmWaveforms(), { timeout: 3000 });
    } else {
      warmWaveforms();
    }
  }, delay);
}

var tocadorRevelado = false;

function revelaTocadorFlutuante() {
  tocadorRevelado = true;
  if (CURRENT_TRACK_ID) floatingPlayer.hidden = false;
}

function updateNowPlaying(trackChanged = true) {
  if (!CURRENT_TRACK_ID) {
    floatingPlayer.hidden = true;
    tocadorRevelado = false;
    lastWaveformTrackId = null;
    return;
  }
  if (playing) tocadorRevelado = true;
  floatingPlayer.hidden = !tocadorRevelado;

  const item = queueItem(CURRENT_TRACK_ID);
  const domItem = document.querySelector(`.track-item[data-track-id="${CURRENT_TRACK_ID}"]`);
  floatingPlayerTitle.textContent = (item && item.title)
    || (domItem ? domItem.querySelector('.track-title').textContent : '—');

  if (trackChanged || lastWaveformTrackId !== CURRENT_TRACK_ID) {
    lastWaveformTrackId = CURRENT_TRACK_ID;
    loadWaveform(CURRENT_TRACK_ID);
    atualizaAmbiente(CURRENT_TRACK_ID);
  }
}

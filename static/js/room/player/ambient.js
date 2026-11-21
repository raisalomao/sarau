const ambienteEl = document.getElementById('roomCoverAmbient');
let ambienteTrackId = null;

function observaCapa() {
  const capa = document.getElementById('roomCoverPhoto');
  if (!capa || capa.dataset.ambienteLigado) return;
  capa.dataset.ambienteLigado = '1';

  capa.addEventListener('load', () => atualizaAmbiente(ambienteTrackId));
  new MutationObserver(() => atualizaAmbiente(ambienteTrackId))
    .observe(capa, { attributes: true, attributeFilter: ['src', 'hidden'] });
}

function auraLigada() {
  return AURA_SYNC && SHOW_COVER;
}

let auraDesejada = ROOM_SETTINGS.aura_music_sync;

function pintaDependenciaDaAura() {
  if (!settingsAuraSync) return;
  const temCapa = !!(settingsShowCover && settingsShowCover.classList.contains('is-on'));

  settingsAuraSync.disabled = !temCapa;
  pintaInterruptor(settingsAuraSync, temCapa && auraDesejada);
  document.getElementById('settingsAuraRow')?.classList.toggle('is-dependente', !temCapa);
  const aviso = document.getElementById('settingsAuraDep');
  if (aviso) aviso.hidden = temCapa;
}

function aplicaAuraSync(ligado) {
  if (ligado !== undefined) AURA_SYNC = ligado !== false;
  if (!ambienteEl) return;

  const rodando = auraLigada();
  ambienteEl.hidden = !rodando;
  if (!window.SarauAmbient) return;

  if (!rodando) {
    window.SarauAmbient.parar();
    return;
  }
  window.SarauAmbient.iniciar(ambienteEl, player.getAnalyser());
  window.SarauAmbient.setTocando(playing);
  atualizaAmbiente(ambienteTrackId != null ? ambienteTrackId : CURRENT_TRACK_ID);
}

async function atualizaAmbiente(trackId) {
  if (!ambienteEl || !window.SarauAmbient) return;
  ambienteTrackId = trackId;
  if (!auraLigada()) return;
  observaCapa();

  const capa = document.getElementById('roomCoverPhoto');
  const base = {
    coverImg: capa && !capa.hidden ? capa : null,
    coverHue: ROOM_COVER_HUE,
  };

  window.SarauAmbient.definirFaixa(base);
  if (!trackId) return;

  const dados = analiseEmCache(trackId) || await analiseDaFaixa(trackId);
  if (!dados || ambienteTrackId !== trackId || !auraLigada()) return;
  window.SarauAmbient.definirFaixa({ ...base, key: dados.key, bpm: dados.bpm });
}

if (ambienteEl && window.SarauAmbient && auraLigada()) {
  window.SarauAmbient.iniciar(ambienteEl, player.getAnalyser());
  atualizaAmbiente(CURRENT_TRACK_ID);
} else if (ambienteEl) {
  ambienteEl.hidden = true;
}

function getCurrentTrackDurationMs() {
  const dur = player.audioEl.duration;
  if (dur && isFinite(dur) && dur > 0) return dur * 1000;
  const q = queueItem(CURRENT_TRACK_ID);
  return q ? q.duration_ms || 0 : 0;
}

function currentPlayFraction() {
  const dur = player.audioEl.duration || 0;
  return dur > 0 ? player.audioEl.currentTime / dur : 0;
}

function paintTimeLabel(seconds, durationSeconds) {
  if (!floatingTimeLabel) return;
  floatingTimeLabel.textContent = `${formatTime(seconds)} / ${formatTime(durationSeconds)}`;
}

player.audioEl.addEventListener('timeupdate', () => {
  if (waveformScrubbing) return;
  const dur = player.audioEl.duration || 0;
  paintWaveform(dur > 0 ? player.audioEl.currentTime / dur : 0);
  paintTimeLabel(player.audioEl.currentTime, dur);
});

const sendSeek = throttle((ms) => player.seek(ms), CONTROL_THROTTLE_MS);

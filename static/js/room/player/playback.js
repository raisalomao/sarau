const playBtn = document.getElementById('playPause');
const shuffleBtn = document.getElementById('shuffleBtn');

player.audioEl.addEventListener('playing', () => {
  window.SarauHome.recordListening(ROOM_ID, Date.now());
  fetch(`/api/rooms/${ROOM_ID}/listened/`, {
    method: 'POST',
    headers: { 'X-CSRFToken': CSRF_TOKEN },
    keepalive: true,
  }).catch(() => {});
});

function updatePlayIcon(isPlaying) {
  const playSvg = '<svg viewBox="0 0 12 14" width="16" height="16" fill="currentColor"><path d="M1.37842 13.1206C1.69336 13.1206 1.95703 13.0107 2.29395 12.8203L10.9219 7.81787C11.5591 7.45166 11.8081 7.17334 11.8081 6.71924C11.8081 6.26514 11.5591 5.98682 10.9219 5.62061L2.29395 0.625488C1.95703 0.427734 1.69336 0.317871 1.37842 0.317871C0.785156 0.317871 0.367676 0.771973 0.367676 1.49707V11.9414C0.367676 12.6665 0.785156 13.1206 1.37842 13.1206Z"></path></svg>';
  const pauseSvg = '<svg viewBox="0 0 11 14" width="16" height="16" fill="currentColor"><path d="M1.30371 13.9048H3.24609C4.03467 13.9048 4.43311 13.498 4.43311 12.7178V1.3042C4.43311 0.499023 4.03467 0.125488 3.24609 0.117188H1.30371C0.523438 0.117188 0.116699 0.523926 0.116699 1.3042V12.7178C0.108398 13.498 0.515137 13.9048 1.30371 13.9048ZM7.5874 13.9048H9.52979C10.3101 13.9048 10.7168 13.498 10.7168 12.7178V1.3042C10.7168 0.499023 10.3101 0.117188 9.52979 0.117188H7.5874C6.79883 0.117188 6.40039 0.523926 6.40039 1.3042V12.7178C6.40039 13.498 6.79883 13.9048 7.5874 13.9048Z"></path></svg>';
  playBtn.innerHTML = isPlaying ? pauseSvg : playSvg;
  floatingPlayPause.innerHTML = isPlaying ? pauseSvg : playSvg;

  if (isPlaying) revelaTocadorFlutuante();

  if (window.SarauAmbient) window.SarauAmbient.setTocando(isPlaying);

  window.dispatchEvent(new CustomEvent('sarau:playback', {
    detail: { roomId: String(ROOM_ID), playing: !!isPlaying },
  }));

  if (floatingPlayerArt) floatingPlayerArt.classList.toggle('is-spinning', isPlaying);
  atualizaGiroDoDisco();
}

function highlightCurrentTrack(trackId, isPlaying) {
  document.querySelectorAll('.track-item').forEach((el) => {
    const isThis = trackId != null && String(trackId) === el.dataset.trackId;
    el.classList.toggle('is-current', isThis);
    el.classList.toggle('is-paused', isThis && !isPlaying);
  });

  document.querySelectorAll('.queue-track-item').forEach((el) => {
    const isThis = trackId != null && String(trackId) === el.dataset.trackId;
    el.classList.toggle('is-playing', isThis);
    const title = el.querySelector('.queue-track-title');
    if (title) title.style.color = isThis ? '#ffffff' : '';
  });
}

function consomeDaFila(trackId) {
  const entrada = UP_NEXT.find((item) => item.track_id === trackId);
  if (entrada) player.upNextRemove(entrada.entry_id);
}

function playTrackId(trackId) {
  player.resumeContext();
  CURRENT_TRACK_ID = trackId;
  playing = true;
  updatePlayIcon(true);
  const pronta = player.faixaPronta(trackId);
  player.playTrackNow(trackId);
  player.changeTrack(trackId, pronta);
  highlightCurrentTrack(trackId, true);
  updateNowPlaying();
}

function togglePlayPause() {
  if (!canPlayPause()) {
    showToast(AVISO_SEM_PLAY_PAUSE);
    return;
  }
  player.resumeContext();

  if (!CURRENT_TRACK_ID && QUEUE.length > 0) {
    playTrackId(QUEUE[0].track_id);
    return;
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
  if (e.code !== 'Space') return;
  const active = document.activeElement;
  const tag = active ? active.tagName.toLowerCase() : '';
  if (['input', 'textarea', 'select', 'button', 'a'].includes(tag)) return;
  if (active && active.isContentEditable) return;
  if (document.querySelector('.modal-overlay:not([hidden])')) return;
  e.preventDefault();
  togglePlayPause();
});

function toggleShuffle() {
  if (!IS_HOST) {
    showToast('Só o host ativa o aleatório.');
    return;
  }
  player.setShuffle(!player.state.shuffle);
}

shuffleBtn.addEventListener('click', toggleShuffle);

const PRE_CARGA_ANTES_S = 30;
player.audioEl.addEventListener('timeupdate', () => {
  const a = player.audioEl;
  if (a.paused || !Number.isFinite(a.duration)) return;
  const velocidade = (player.state && player.state.speed) || 1;
  if ((a.duration - a.currentTime) / velocidade > PRE_CARGA_ANTES_S) return;
  const proxima = pickNextTrackId();
  if (proxima != null && proxima !== CURRENT_TRACK_ID) player.preloadTrack(proxima);
});

player.audioEl.addEventListener('ended', () => {
  if (!canControl(player.state)) return;
  const nextTrackId = pickNextTrackId();
  if (nextTrackId !== null) {
    consomeDaFila(nextTrackId);
    playTrackId(nextTrackId);
  } else {
    playing = false;
    updatePlayIcon(false);
    player.pause();
  }
});

const speedEl = document.getElementById('speed');
const pitchEl = document.getElementById('pitch');
const speedValEl = document.getElementById('speedVal');
const pitchValEl = document.getElementById('pitchVal');

const DISCO_VOLTA_BASE = 6;

function atualizaGiroDoDisco() {
  if (!floatingPlayerArt) return;
  const velocidade = (player.state && player.state.speed) || 1;
  const segundos = DISCO_VOLTA_BASE / Math.max(0.1, velocidade);
  floatingPlayerArt.style.setProperty('--disco-volta', `${segundos.toFixed(2)}s`);
}

function updateControlUI(state) {
  const allowed = canControl(state);
  ['speedGroup', 'pitchGroup', 'varispeedRow'].forEach((id) => {
    document.getElementById(id).hidden = !IS_HOST;
  });
  document.getElementById('speedGroup').classList.toggle('is-disabled', !allowed);
  document.getElementById('pitchGroup').classList.toggle('is-disabled', !allowed);
  speedEl.disabled = !allowed;
  pitchEl.disabled = !allowed;
  playBtn.style.opacity = allowed ? '1' : '0.4';
  playBtn.style.cursor = allowed ? 'pointer' : 'default';
  pintaTrocaDeFaixa();
}

function pintaTrocaDeFaixa() {
  const pode = canSkipTracks();
  ['floatingPrevBtn', 'floatingNextBtn'].forEach((id) => {
    const botao = document.getElementById(id);
    if (!botao) return;
    botao.classList.toggle('is-locked', !pode);
    botao.setAttribute('aria-disabled', String(!pode));
  });
  document.getElementById('trackList')?.classList.toggle('is-change-locked', !pode);
}

function syncSoundControlsFromState(state) {
  pintaVarispeed();
  if (document.activeElement !== speedEl) {
    speedEl.value = sliderDaVelocidade(state.speed);
    speedValEl.textContent = `${Number(state.speed).toFixed(2)}x`;
    atualizaGiroDoDisco();
  }
  if (document.activeElement !== pitchEl) {
    pitchEl.value = state.pitch_semitones;
    pintaPitch();
  }
}

player.onStateChange = (state) => {
  const trackChanged = CURRENT_TRACK_ID !== state.track_id;
  CURRENT_TRACK_ID = state.track_id;
  playing = state.is_playing;

  updateControlUI(state);
  syncSoundControlsFromState(state);
  highlightCurrentTrack(state.track_id, state.is_playing);
  updatePlayIcon(playing);
  shuffleBtn.classList.toggle('active', !!state.shuffle);
  floatingShuffleBtn.classList.toggle('active', !!state.shuffle);
  updateNowPlaying(trackChanged);

  if (state.is_playing && !player.autoplayBlocked) hideSyncPrompt();
};

player.onError = (detail) => showToast(detail);

player.onSeekUnsupported = () => {
  showToast('Este arquivo não permite pular.', { timeout: 6000 });
};

const AVISO_DE_QUEDA_APOS_MS = 4000;
let connectionToast = null;
let avisoDeQuedaTimer = null;
player.onConnectionIssue = (reason) => {
  if (reason === 'sem-acesso') {
    showToast('Sem acesso à sala.', { timeout: 8000 });
    return;
  }
  if (connectionToast || avisoDeQuedaTimer) return;
  avisoDeQuedaTimer = setTimeout(() => {
    avisoDeQuedaTimer = null;
    connectionToast = showToast('Reconectando…', { timeout: 60000 });
  }, AVISO_DE_QUEDA_APOS_MS);
};

player.onConnectionRestored = () => {
  clearTimeout(avisoDeQuedaTimer);
  avisoDeQuedaTimer = null;
  if (!connectionToast) return;
  connectionToast.remove();
  connectionToast = null;
  showToast('Conexão restabelecida.', { timeout: 2500 });
};

const syncPrompt = document.getElementById('syncPrompt');
const syncPromptLabel = document.getElementById('syncPromptLabel');

function showSyncPrompt(trackTitle) {
  syncPromptLabel.textContent = trackTitle
    ? `Tocando "${trackTitle}" — toque para ouvir junto`
    : 'A sala já está tocando — toque para ouvir junto';
  syncPrompt.hidden = false;
}

function hideSyncPrompt() {
  syncPrompt.hidden = true;
}

syncPrompt.addEventListener('click', () => {
  hideSyncPrompt();
  player.unlockAudio();
});

player.onAutoplayBlocked = () => {
  if (!IS_HOST) return;
  const item = queueItem(player.state.track_id);
  showSyncPrompt(item ? item.title : null);
};

function unlockRoomAudio() {
  player.unlockAudio();
  if (player.state.is_playing) hideSyncPrompt();
}
['click', 'touchend', 'keydown'].forEach((event) => {
  document.addEventListener(event, unlockRoomAudio, { capture: true });
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    player._syncClock();
    player.resync();
  }
});

window.addEventListener('pageshow', (e) => { if (e.persisted) window.location.reload(); });
window.addEventListener('pagehide', () => player.destroy());

function resetSoundSettings() {
  if (typeof fechaStudio === 'function') fechaStudio();
  player.resetLocalSound();
  eqZeraGanhos();
  if (eqBypassed) eqAplicaBypass(false);
  volumeAntesDoMudo = null;
  pintaVolume(100);
  speedEl.value = 0;
  speedValEl.textContent = '1.00x';
  pitchEl.value = 0;
  pintaPitch();
}

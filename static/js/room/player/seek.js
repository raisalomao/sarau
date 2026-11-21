let waveDragStartX = 0;
let waveDragStartFrac = 0;

function waveFracFromClientX(clientX) {
  const rect = waveformContainer.getBoundingClientRect();
  if (!rect.width) return 0;
  if (waveformCentered) {
    return Math.min(1, Math.max(0, waveDragStartFrac + (waveDragStartX - clientX) / rect.width));
  }
  return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
}

function seekToFraction(frac, { live = false } = {}) {
  const durMs = getCurrentTrackDurationMs();
  if (!durMs) return false;

  const targetMs = Math.min(durMs, Math.max(0, frac * durMs));
  if (player.audioEl.duration && isFinite(player.audioEl.duration)) {
    player.audioEl.currentTime = targetMs / 1000;
  }
  if (live) sendSeek(targetMs); else player.seek(targetMs);
  return true;
}

function waveformCanSeek() {
  if (!CURRENT_TRACK_ID) return false;
  if (!canControl(player.state)) {
    showToast('Só o host controla a reprodução.');
    paintWaveform(currentPlayFraction());
    return false;
  }
  if (!getCurrentTrackDurationMs()) {
    showToast('Carregando a faixa…');
    return false;
  }
  return true;
}

if (waveformContainer) {
  waveformContainer.addEventListener('pointerdown', (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    if (!waveformCanSeek()) return;

    e.preventDefault();
    waveDragStartX = e.clientX;
    waveDragStartFrac = currentPlayFraction();
    waveformScrubbing = true;
    waveformScrubFrac = waveFracFromClientX(e.clientX);
    waveformContainer.classList.add('is-scrubbing');
    try { waveformContainer.setPointerCapture(e.pointerId); } catch (err) {  }

    paintWaveform(waveformScrubFrac);
    paintTimeLabel((waveformScrubFrac * getCurrentTrackDurationMs()) / 1000, player.audioEl.duration || 0);
  });

  waveformContainer.addEventListener('pointermove', (e) => {
    if (!waveformScrubbing) return;
    e.preventDefault();
    waveformScrubFrac = waveFracFromClientX(e.clientX);

    paintWaveform(waveformScrubFrac);
    paintTimeLabel((waveformScrubFrac * getCurrentTrackDurationMs()) / 1000, player.audioEl.duration || 0);
  });

  const finishScrub = (e, apply) => {
    if (!waveformScrubbing) return;
    waveformScrubbing = false;
    waveformContainer.classList.remove('is-scrubbing');
    try { waveformContainer.releasePointerCapture(e.pointerId); } catch (err) {  }

    if (apply) {
      seekToFraction(waveformScrubFrac);
    } else {
      paintWaveform(currentPlayFraction());
    }
  };

  waveformContainer.addEventListener('pointerup', (e) => finishScrub(e, true));
  waveformContainer.addEventListener('pointercancel', (e) => finishScrub(e, false));

  waveformContainer.addEventListener('keydown', (e) => {
    const durMs = getCurrentTrackDurationMs();
    if (!durMs) return;

    const stepMs = e.shiftKey ? 15000 : 5000;
    let targetMs = null;
    const currentMs = player.audioEl.currentTime * 1000;

    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') targetMs = currentMs + stepMs;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') targetMs = currentMs - stepMs;
    else if (e.key === 'Home') targetMs = 0;
    else if (e.key === 'End') targetMs = durMs - 1000;
    else return;

    e.preventDefault();
    if (!waveformCanSeek()) return;
    const frac = Math.min(1, Math.max(0, targetMs / durMs));
    paintWaveform(frac);
    seekToFraction(frac);
  });
}

const VOLTAR_RECOMECA_APOS_S = 1;

function goPrevTrack() {
  if (!canSkipTracks()) {
    showToast(AVISO_SEM_TROCA_DE_FAIXA);
    return;
  }
  const order = trackOrder();
  if (order.length === 0) return;
  if (player.audioEl.currentTime >= VOLTAR_RECOMECA_APOS_S && CURRENT_TRACK_ID) {
    playTrackId(CURRENT_TRACK_ID);
    return;
  }
  const currentIndex = order.indexOf(CURRENT_TRACK_ID);
  const prevIndex = currentIndex <= 0 ? order.length - 1 : currentIndex - 1;
  playTrackId(order[prevIndex]);
}

function goNextTrack() {
  if (!canSkipTracks()) {
    showToast(AVISO_SEM_TROCA_DE_FAIXA);
    return;
  }
  const nextTrackId = pickNextTrackId();
  if (nextTrackId !== null) {
    consomeDaFila(nextTrackId);
    playTrackId(nextTrackId);
  } else {
    showToast('Última faixa da fila.');
  }
}

floatingPrevBtn.addEventListener('click', goPrevTrack);
floatingNextBtn.addEventListener('click', goNextTrack);
floatingPlayPause.addEventListener('click', togglePlayPause);
floatingShuffleBtn.addEventListener('click', toggleShuffle);

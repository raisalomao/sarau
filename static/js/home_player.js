(function () {
  const CTX = window.JAM_HOME_PLAYER;
  if (!CTX) return; // ninguém tocando agora, não tem o que inicializar

  const floatingPlayer = document.getElementById('floatingPlayer');
  const floatingPlayerArt = document.getElementById('floatingPlayerArt');
  const floatingPlayerTitle = document.getElementById('floatingPlayerTitle');
  const floatingPlayerSub = document.getElementById('floatingPlayerSub');
  const floatingPlayPause = document.getElementById('floatingPlayPause');
  const floatingPrevBtn = document.getElementById('floatingPrevBtn');
  const floatingNextBtn = document.getElementById('floatingNextBtn');
  const floatingShuffleBtn = document.getElementById('floatingShuffleBtn');
  const waveformCanvas = document.getElementById('floatingWaveform');
  const waveformCtx = waveformCanvas.getContext('2d');

  floatingPlayerArt.style.background = `linear-gradient(145deg, hsl(${CTX.coverHue} 45% 30%), hsl(${CTX.coverHue} 25% 12%))`;
  floatingPlayerSub.textContent = CTX.roomName;

  const wsProtocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
  let QUEUE = [];
  let CURRENT_TRACK_ID = CTX.currentTrackId;
  let currentWaveformPeaks = null;
  let waveformLoadToken = 0;

  const player = new JamPlayer({
    wsUrl: `${wsProtocol}://${window.location.host}/ws/rooms/${CTX.roomId}/`,
    trackUrls: {},
  });

  function canControl() {
    return CTX.isHost;
  }

  function showToast(message) {
    const toast = document.createElement('div');
    toast.className = 'control-toast';
    toast.innerHTML = `<span>${message}</span>`;
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), 4000);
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

  function updatePlayIcon(isPlaying) {
    const playSvg = '<svg viewBox="0 0 12 14" width="16" height="16" fill="currentColor"><path d="M1.37842 13.1206C1.69336 13.1206 1.95703 13.0107 2.29395 12.8203L10.9219 7.81787C11.5591 7.45166 11.8081 7.17334 11.8081 6.71924C11.8081 6.26514 11.5591 5.98682 10.9219 5.62061L2.29395 0.625488C1.95703 0.427734 1.69336 0.317871 1.37842 0.317871C0.785156 0.317871 0.367676 0.771973 0.367676 1.49707V11.9414C0.367676 12.6665 0.785156 13.1206 1.37842 13.1206Z"></path></svg>';
    
    const pauseSvg = '<svg viewBox="0 0 11 14" width="16" height="16" fill="currentColor"><path d="M1.30371 13.9048H3.24609C4.03467 13.9048 4.43311 13.498 4.43311 12.7178V1.3042C4.43311 0.499023 4.03467 0.125488 3.24609 0.117188H1.30371C0.523438 0.117188 0.116699 0.523926 0.116699 1.3042V12.7178C0.108398 13.498 0.515137 13.9048 1.30371 13.9048ZM7.5874 13.9048H9.52979C10.3101 13.9048 10.7168 13.498 10.7168 12.7178V1.3042C10.7168 0.499023 10.3101 0.117188 9.52979 0.117188H7.5874C6.79883 0.117188 6.40039 0.523926 6.40039 1.3042V12.7178C6.40039 13.498 6.79883 13.9048 7.5874 13.9048Z"></path></svg>';

    // isPlaying = true significa que a música está rolando, então mostramos o ícone de Pause (despausado).
    floatingPlayPause.innerHTML = isPlaying ? pauseSvg : playSvg;
  }

  function drawWaveform(progressFraction) {
    const w = waveformCanvas.width;
    const h = waveformCanvas.height;
    waveformCtx.clearRect(0, 0, w, h);
    const barCount = 40;
    const barGap = 1.5;
    const barWidth = w / barCount - barGap;
    for (let i = 0; i < barCount; i++) {
      let peak;
      if (currentWaveformPeaks && currentWaveformPeaks.length > 0) {
        const idx = Math.floor((i / barCount) * currentWaveformPeaks.length);
        peak = currentWaveformPeaks[idx] || 0;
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
    } catch (e) { /* fica no placeholder */ }
  }

function updateNowPlaying() {
    const track = QUEUE.find((q) => q.track_id === CURRENT_TRACK_ID);
    
    if (!CURRENT_TRACK_ID || !track) {
      floatingPlayer.hidden = true;
      return;
    }
    
    floatingPlayer.hidden = false;
    floatingPlayerTitle.textContent = track.title;
    player.trackUrls[track.track_id] = track.file_url;
    loadWaveform(CURRENT_TRACK_ID);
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
    if (!canControl()) { showToast('Somente o host pode controlar a reprodução.'); return; }
    const rect = waveformCanvas.getBoundingClientRect();
    const frac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const durMs = getCurrentTrackDurationMs();
    if (!durMs) { showToast('Ainda carregando a faixa, espera um instante.'); return; }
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
  waveformCanvas.addEventListener('pointermove', (e) => { if (waveformDragging) seekFromWaveformEvent(e); });
  waveformCanvas.addEventListener('pointerup', (e) => {
    waveformDragging = false;
    waveformCanvas.releasePointerCapture(e.pointerId);
  });
  waveformCanvas.addEventListener('pointercancel', () => { waveformDragging = false; });

  function playTrackId(trackId) {
    CURRENT_TRACK_ID = trackId;
    updatePlayIcon(true);
    player.playTrackNow(trackId);
    player.changeTrack(trackId);
    updateNowPlaying();
  }

  player.audioEl.addEventListener('ended', () => {
    if (!canControl()) return;
    const nextTrackId = pickNextTrackId();
    if (nextTrackId !== null) playTrackId(nextTrackId);
  });

  document.body.addEventListener('click', () => {
    if (player.audioContext.state === 'suspended') player.audioContext.resume();
  }, { once: true });

  // navegadores bloqueiam áudio automático em qualquer página recém-aberta
  // até você interagir com ela — isso é política de segurança do browser,
  // não tem como contornar de verdade. O melhor que dá pra fazer é tentar
  // retomar sozinho e, se for bloqueado, deixar bem claro que é só clicar.
  let resumeHintShown = false;
  player.audioEl.addEventListener('pause', () => {
    if (player.state.is_playing && !resumeHintShown) {
      resumeHintShown = true;
      updatePlayIcon(false);
      showToast('Clique em play pra continuar ouvindo — o navegador bloqueia som automático ao abrir a página.');
    }
  });

  player.onStateChange = (state) => {
    CURRENT_TRACK_ID = state.track_id;
    updatePlayIcon(state.is_playing);
    floatingShuffleBtn.classList.toggle('active', !!state.shuffle);
    updateNowPlaying();
  };

  player.onError = (detail) => showToast(detail);
  player.onQueueUpdate = (queue) => { QUEUE = queue; updateNowPlaying(); };

  floatingPlayPause.addEventListener('click', () => {
    if (!canControl()) { showToast('Somente o host pode controlar a reprodução.'); return; }
    if (player.audioEl.paused) {
      player.audioEl.play().catch(() => {});
      player.play();
    } else {
      player.audioEl.pause();
      player.pause();
    }
  });

  floatingPrevBtn.addEventListener('click', () => {
    if (!canControl()) { showToast('Somente o host pode controlar a reprodução.'); return; }
    const order = trackOrder();
    if (order.length === 0) return;
    const currentIndex = order.indexOf(CURRENT_TRACK_ID);
    const prevIndex = currentIndex <= 0 ? order.length - 1 : currentIndex - 1;
    playTrackId(order[prevIndex]);
  });

  floatingNextBtn.addEventListener('click', () => {
    if (!canControl()) { showToast('Somente o host pode controlar a reprodução.'); return; }
    const nextTrackId = pickNextTrackId();
    if (nextTrackId !== null) playTrackId(nextTrackId);
  });

  floatingShuffleBtn.addEventListener('click', () => {
    if (!canControl()) { showToast('Somente o host desta sala pode ativar o modo aleatório.'); return; }
    player.setShuffle(!player.state.shuffle);
  });

  // busca a fila (pra saber prev/next) e o estado atual assim que carrega
  fetch(`/api/rooms/${CTX.roomId}/queue/`)
    .then((r) => r.json())
    .then((q) => { QUEUE = q; updateNowPlaying(); })
    .catch(() => {});
})();

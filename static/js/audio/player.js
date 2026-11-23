const SARAU_EQ_BANDAS = [
  { id: 'low', tipo: 'lowshelf', hz: 320, min: 40, max: 900, rotulo: 'Prateleira grave' },
  { id: 'mid', tipo: 'peaking', hz: 1000, q: 0.9, min: 200, max: 6000, rotulo: 'Pico médio' },
  { id: 'high', tipo: 'highshelf', hz: 3200, min: 1500, max: 16000, rotulo: 'Prateleira aguda' },
];

const SARAU_EQ_DB_LIMITE = 15;

function sarauEqBanda(id) {
  return SARAU_EQ_BANDAS.find((b) => b.id === id) || null;
}

const SARAU_SYNC = {
  DRIFT_CHECK_MS: 500,
  DRIFT_TOLERANCE_S: 0.06,
  HARD_SEEK_S: 0.25,
  DRIFT_SAMPLES: 3,
  SETTLE_MS: 1000,
  HARD_SEEK_COOLDOWN_MS: 5000,
  BUFFER_AHEAD_S: 0.5,
  MAX_FAILED_CORRECTIONS: 3,
  SEEK_TOLERANCE_S: 0.06,
  CLOCK_SYNC_MS: 20000,
  CLOCK_SAMPLES: 5,
  RECONNECT_MIN_MS: 1000,
  RECONNECT_MAX_MS: 30000,
  OUTBOX_MAX: 40,
  OUTBOX_TTL_MS: 5000,
  PRE_CARGA_MAX_BYTES: 80 * 1024 * 1024,
};

class SarauPlayer {
  constructor({ wsUrl, audioContext, trackUrls, initialTrackId, nativeOutput, autoConnect = true, allowOutputAdjustment = false, applyInitialSnapshot, skipInitialSnapshot, crossOrigin, pitchWorkletUrl, timeStretchWorkletUrl } = {}) {
    this.wsUrl = wsUrl;
    const nav = window.navigator || {};
    const ehIos = /iPad|iPhone|iPod/.test(nav.userAgent || '')
      || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1);
    const ehCelular = ehIos || /Android|Mobile/i.test(nav.userAgent || '');
    this.audioContext = audioContext || new (window.AudioContext || window.webkitAudioContext)({
      latencyHint: ehCelular ? 'playback' : 'interactive',
    });
    this.trackUrls = trackUrls || {};
    this.crossOrigin = crossOrigin || null;
    this._preferNativeOutput = nativeOutput ?? ehIos;
    this.outputOffsetMs = 0;
    this.allowOutputAdjustment = !!allowOutputAdjustment;

    this.state = {
      track_id: null, position_ms: 0, is_playing: false,
      speed: 1.0, pitch_semitones: 0.0, varispeed: true, shuffle: false,
      controller_id: null, server_timestamp: Date.now() / 1000,
    };

    this.applyInitialSnapshot = applyInitialSnapshot !== undefined
      ? !!applyInitialSnapshot
      : !skipInitialSnapshot;

    this.clockOffsetMs = Date.now() - performance.now();
    this._clockSamples = [];
    this._loadedTrackId = null;
    this._pendingSeekMs = null;
    this._outbox = [];
    this._reconnectDelay = SARAU_SYNC.RECONNECT_MIN_MS;
    this._closedByUs = false;
    this.connected = false;
    this.autoplayBlocked = false;

    this.onStateChange = null;
    this.onSnapshot = null;
    this.onControlRequest = null;
    this.onError = null;
    this.onConnectionIssue = null;
    this.onConnectionRestored = null;
    this.onQueueUpdate = null;
    this.onUpNextUpdate = null;
    this.onPresenceUpdate = null;
    this.onRemovalRequest = null;
    this.onRemovalResult = null;
    this.onMembersUpdate = null;
    this.onRoomUpdate = null;
    this.onStudioUpdate = null;
    this.onStudioAnnotations = null;
    this.onTrackReplaced = null;
    this.onAutoplayBlocked = null;
    this.onSeekUnsupported = null;

    this.seekUnsupported = false;
    this._failedCorrections = 0;

    this.varispeed = true;

    this.detached = false;

    this._preCarga = null;
    this._blobEmUso = null;

    this._buildAudioGraph();
    if (initialTrackId) this._loadTrack(initialTrackId);
    this._loadPitchEngine(pitchWorkletUrl);
    this._loadStretchEngine(timeStretchWorkletUrl);
    if (autoConnect) this.connect();
    this._startDriftMonitor();
  }

  _buildAudioGraph() {
    const ctx = this.audioContext;

    this.audioEl = new Audio();
    if (this.crossOrigin) this.audioEl.crossOrigin = this.crossOrigin;
    this.audioEl.preload = 'auto';

    this.eqFiltros = {};
    SARAU_EQ_BANDAS.forEach((banda) => {
      const filtro = ctx.createBiquadFilter();
      filtro.type = banda.tipo;
      filtro.frequency.value = banda.hz;
      if (banda.q) filtro.Q.value = banda.q;
      this.eqFiltros[banda.id] = filtro;
    });

    this.eqLow = this.eqFiltros.low;
    this.eqMid = this.eqFiltros.mid;
    this.eqHigh = this.eqFiltros.high;

    this.gainNode = ctx.createGain();
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0.75;

    this.pitchIn = ctx.createGain();
    this.pitchOut = ctx.createGain();
    this.pitchIn.connect(this.pitchOut);
    this.pitchOut.connect(this.eqLow);
    this._pitchAtivo = false;
    this.pitchNode = null;

    this.mediaSource = null;
    if (!this._preferNativeOutput) this._ensureProcessedOutput();

    this.eqLow.connect(this.eqMid);
    this.eqMid.connect(this.eqHigh);
    this.eqHigh.connect(this.gainNode);
    this.gainNode.connect(this.analyser);
    this.analyser.connect(ctx.destination);

    this._eqGains = { low: 0, mid: 0, high: 0 };
    this._bypassed = false;

    this.audioEl.addEventListener('loadedmetadata', () => this._applyPendingSeek());
    this.audioEl.addEventListener('canplay', () => this._applyPendingSeek());
    this.audioEl.addEventListener('waiting', () => {
      if (this._buscaIniciadaEm != null) this._buscaEsperouRede = true;
      this._buffering = true;
      this._driftSamples = 0;
    });
    this.audioEl.addEventListener('seeked', () => {
      this._settleUntil = performance.now() + SARAU_SYNC.SETTLE_MS;
      this._medeCustoDaBusca();
    });
    this.audioEl.addEventListener('playing', () => {
      this._medeCustoDaBusca();
      this._buffering = false;
      this._driftSamples = 0;
      this._settleUntil = performance.now() + SARAU_SYNC.SETTLE_MS;
    });
  }

  connectSource(sourceNode) {
    sourceNode.connect(this.pitchIn);
  }

  _ensureProcessedOutput() {
    if (this.mediaSource) return;
    this.mediaSource = this.audioContext.createMediaElementSource(this.audioEl);
    this.connectSource(this.mediaSource);
    this.audioEl.muted = false;
    this.resumeContext();
  }

  get nativeOutput() { return !this.mediaSource; }

  _loadStretchEngine(url) {
    this.stretchPronto = null;
    if (!url || !this.audioContext.audioWorklet) return;
    this.stretchPronto = this.audioContext.audioWorklet.addModule(url)
      .then(() => { this.stretchOk = true; })
      .catch(() => { this.stretchOk = false; });
  }

  async _loadPitchEngine(url) {
    if (!url || !this.audioContext.audioWorklet) return;
    try {
      await this.audioContext.audioWorklet.addModule(url);
      this.pitchNode = new AudioWorkletNode(this.audioContext, 'sarau-pitch-shifter', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      this.pitchNode.onprocessorerror = () => {
        this.pitchNode = null;
        this._routePitch(false);
      };
      if (this._pendingPitch != null) {
        this._setPitch(this._pendingPitch);
        this._pendingPitch = null;
      }
    } catch (e) {
      this.pitchNode = null;
    }
  }

  _routePitch(pelaWorklet) {
    if (this._pitchAtivo === pelaWorklet) return;
    if (pelaWorklet && !this.pitchNode) return;

    this.pitchIn.disconnect();
    if (pelaWorklet) {
      this.pitchIn.connect(this.pitchNode);
      this.pitchNode.connect(this.pitchOut);
    } else {
      if (this.pitchNode) {
        try { this.pitchNode.disconnect(); } catch (e) {  }
      }
      this.pitchIn.connect(this.pitchOut);
    }
    this._pitchAtivo = pelaWorklet;
  }

  getAnalyser() {
    return this.analyser;
  }

  resumeContext() {
    if (this.audioContext.state !== 'running' && this.audioContext.state !== 'closed') {
      return this.audioContext.resume().catch(() => {});
    }
    return Promise.resolve();
  }

  _setEqGain(band, db) {
    this._eqGains[band] = db;
    if (!this._bypassed) {
      if (db !== 0) this._ensureProcessedOutput();
      this.eqFiltros[band].gain.value = db;
    }
  }
  setEqLow(db) { this._setEqGain('low', db); }
  setEqMid(db) { this._setEqGain('mid', db); }
  setEqHigh(db) { this._setEqGain('high', db); }

  eqFiltro(banda) {
    return this.eqFiltros[banda] || null;
  }

  getEqGain(banda) {
    return this._eqGains[banda] || 0;
  }

  setEqFreq(banda, hz) {
    const filtro = this.eqFiltro(banda);
    if (filtro) filtro.frequency.value = hz;
  }

  getEqFreq(banda) {
    const filtro = this.eqFiltro(banda);
    return filtro ? filtro.frequency.value : 0;
  }

  getEqBypass() { return !!this._bypassed; }

  getEqResponse(frequencias) {
    const n = frequencias.length;
    const mag = new Float32Array(n);
    const fase = new Float32Array(n);
    const total = new Float32Array(n).fill(1);

    for (const filtro of [this.eqLow, this.eqMid, this.eqHigh]) {
      filtro.getFrequencyResponse(frequencias, mag, fase);
      for (let i = 0; i < n; i++) total[i] *= mag[i];
    }

    const db = new Float32Array(n);
    for (let i = 0; i < n; i++) db[i] = 20 * Math.log10(Math.max(1e-6, total[i]));
    return db;
  }

  setEqBypass(bypassed) {
    if (!bypassed && Object.values(this._eqGains).some(gain => gain !== 0)) this._ensureProcessedOutput();
    this._bypassed = bypassed;
    this.eqLow.gain.value = bypassed ? 0 : this._eqGains.low;
    this.eqMid.gain.value = bypassed ? 0 : this._eqGains.mid;
    this.eqHigh.gain.value = bypassed ? 0 : this._eqGains.high;
  }

  setVolume(value) {
    const v = Math.max(0, Math.min(1, value));
    if (this.nativeOutput && (v === 0 || v === 1)) {
      this.audioEl.muted = v === 0;
    } else {
      this._ensureProcessedOutput();
    }
    try {
      this.gainNode.gain.setTargetAtTime(v, this.audioContext.currentTime, 0.015);
    } catch (e) {
      this.gainNode.gain.value = v;
    }
  }

  resetLocalSound() {
    this.outputOffsetMs = 0;
    this._eqGains = { low: 0, mid: 0, high: 0 };
    this._bypassed = false;
    SARAU_EQ_BANDAS.forEach((banda) => {
      const filtro = this.eqFiltros[banda.id];
      if (!filtro) return;
      filtro.gain.value = 0;
      filtro.frequency.value = banda.hz;
    });
    this.setVolume(1);
  }

  setOutputOffset(ms) {
    if (!Number.isFinite(Number(ms))) return;
    const offset = Math.max(-2000, Math.min(3000, Number(ms)));
    if (!this.allowOutputAdjustment && offset !== 0) return;
    if (offset === this.outputOffsetMs) return;
    this.outputOffsetMs = offset;
    if (this.state.is_playing && !this.detached) this.resync();
  }

  setOutputAdjustmentAllowed(allowed) {
    this.allowOutputAdjustment = !!allowed;
    if (!this.allowOutputAdjustment) {
      clearTimeout(this._outputRealignTimer);
      this.setOutputOffset(0);
    }
  }

  playbackTargetMs() {
    return this.expectedPositionMs() + (this.state.is_playing
      ? (this.outputOffsetMs || 0) * (this.state.speed || 1) : 0);
  }

  getSyncDiagnostics() {
    return {
      output: this.nativeOutput ? 'native' : 'webaudio',
      roundTripMs: this.roundTripMs ?? null,
      positionErrorMs: this.playbackTargetMs() - this.audioEl.currentTime * 1000,
      localOutputOffsetMs: this.outputOffsetMs,
      contextBaseLatencyMs: Number.isFinite(this.audioContext.baseLatency) ? this.audioContext.baseLatency * 1000 : null,
      contextOutputLatencyMs: Number.isFinite(this.audioContext.outputLatency) ? this.audioContext.outputLatency * 1000 : null,
      startWaitMs: this.startWaitMs ?? null,
      audioContextState: this.audioContext.state,
      readyState: this.audioEl.readyState,
      autoplayBlocked: this.autoplayBlocked,
    };
  }

  unlockAudio() {
    if (this.detached) return;
    const needsResume = this.autoplayBlocked || this.audioEl.paused
      || (!this.nativeOutput && this.audioContext.state !== 'running');
    this.resumeContext();
    if (needsResume && this.state.is_playing) this.resync();
  }

  playTrackNow(trackId) {
    const mesmaFaixa = this._loadedTrackId === trackId;
    this._loadTrack(trackId);
    if (mesmaFaixa && this.audioEl.readyState > 0
        && this.audioEl.currentTime > SARAU_SYNC.SEEK_TOLERANCE_S) {
      try { this.audioEl.currentTime = 0; } catch (e) {  }
    }
    const destrava = this.audioEl.play();
    if (destrava && destrava.catch) destrava.catch(() => {});
    this.audioEl.pause();
  }

  _loadTrack(trackId) {
    const url = this.trackUrls[trackId];
    if (!url) return false;
    if (this._loadedTrackId === trackId) return true;
    this._loadedTrackId = trackId;
    this.seekUnsupported = false;
    this._failedCorrections = 0;
    this._buffering = false;
    this._driftSamples = 0;
    this._settleUntil = 0;
    this._nextAutomaticSeekAt = 0;
    this._lastCorrection = null;
    const pre = this._preCarga;
    let src = url;
    if (pre && pre.trackId === trackId && pre.url === url && pre.blobUrl) {
      src = pre.blobUrl;
      this._preCarga = null;
    }
    const anterior = this._blobEmUso;
    this._blobEmUso = src.startsWith('blob:') ? src : null;
    this.audioEl.src = src;
    this.audioEl.load();
    if (anterior && anterior !== src) URL.revokeObjectURL(anterior);
    return true;
  }

  preloadTrack(trackId) {
    const url = this.trackUrls[trackId];
    if (!url || trackId === this._loadedTrackId) return;
    if (typeof fetch !== 'function' || !window.URL || !URL.createObjectURL) return;
    const pre = this._preCarga;
    if (pre && pre.trackId === trackId && pre.url === url) return;
    this._descartaPreCarga();
    const controle = typeof AbortController === 'function' ? new AbortController() : null;
    const atual = { trackId, url, controle, blobUrl: null, falhou: false };
    this._preCarga = atual;
    fetch(url, { credentials: 'same-origin', signal: controle ? controle.signal : undefined })
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const tamanho = Number(r.headers.get('Content-Length')) || 0;
        if (tamanho > SARAU_SYNC.PRE_CARGA_MAX_BYTES) throw new Error('grande demais');
        return r.blob();
      })
      .then((blob) => {
        if (this._preCarga !== atual) return;
        atual.blobUrl = URL.createObjectURL(blob);
      })
      .catch(() => { atual.falhou = true; });
  }

  _descartaPreCarga() {
    const pre = this._preCarga;
    if (!pre) return;
    this._preCarga = null;
    try { if (pre.controle) pre.controle.abort(); } catch (e) {  }
    if (pre.blobUrl) URL.revokeObjectURL(pre.blobUrl);
  }

  faixaPronta(trackId) {
    if (trackId === this._loadedTrackId) {
      if (this._blobEmUso) return this.audioEl.readyState > 0;
      const b = this.audioEl.buffered;
      return b.length > 0 && b.start(0) <= 0.05 && b.end(0) >= 1;
    }
    const pre = this._preCarga;
    return !!(pre && pre.trackId === trackId && pre.url === this.trackUrls[trackId] && pre.blobUrl);
  }

  connect() {
    if (!this.socket && !this._closedByUs) this._connect();
  }

  _connect() {
    try {
      this.socket = new WebSocket(this.wsUrl);
    } catch (e) {
      this._scheduleReconnect();
      return;
    }

    this.socket.onopen = () => {
      this.connected = true;
      const wasReconnect = this._reconnectDelay > SARAU_SYNC.RECONNECT_MIN_MS;
      this._reconnectDelay = SARAU_SYNC.RECONNECT_MIN_MS;
      this._clockSamples = [];
      this._clockBurstRemaining = SARAU_SYNC.CLOCK_SAMPLES;
      this._syncClock();
      this._startClockLoop();
      this._flushOutbox();
      if (wasReconnect && this.onConnectionRestored) this.onConnectionRestored();
    };

    this.socket.onmessage = (event) => {
      let msg;
      try { msg = JSON.parse(event.data); } catch (e) { return; }
      this._handleMessage(msg);
    };

    this.socket.onerror = () => {
      if (this.onConnectionIssue) this.onConnectionIssue('erro');
    };

    this.socket.onclose = (event) => {
      this.connected = false;
      this._stopClockLoop();
      if (this._closedByUs) return;
      if ([4001, 4003, 4004].includes(event.code)) {
        if (this.onConnectionIssue) this.onConnectionIssue('sem-acesso');
        return;
      }
      if (this.onConnectionIssue) this.onConnectionIssue('fechado');
      this._scheduleReconnect();
    };
  }

  _scheduleReconnect() {
    if (this._closedByUs) return;
    const delay = this._reconnectDelay;
    this._reconnectDelay = Math.min(delay * 2, SARAU_SYNC.RECONNECT_MAX_MS);
    clearTimeout(this._reconnectTimer);
    this._reconnectTimer = setTimeout(() => this._connect(), delay);
  }

  _send(payload) {
    const raw = JSON.stringify(payload);
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      try {
        this.socket.send(raw);
        return true;
      } catch (e) {  }
    }
    this._outbox.push({ raw, at: Date.now() });
    if (this._outbox.length > SARAU_SYNC.OUTBOX_MAX) this._outbox.shift();
    return false;
  }

  _flushOutbox() {
    const now = Date.now();
    const pending = this._outbox.filter((m) => now - m.at < SARAU_SYNC.OUTBOX_TTL_MS);
    this._outbox = [];
    pending.forEach((m) => {
      try { this.socket.send(m.raw); } catch (e) {  }
    });
  }

  _startClockLoop() {
    this._stopClockLoop();
    this._clockTimer = setInterval(() => this._syncClock(), SARAU_SYNC.CLOCK_SYNC_MS);
  }

  _stopClockLoop() {
    clearInterval(this._clockTimer);
    this._clockTimer = null;
  }

  _syncClock() {
    this._send({ action: 'ping', client_send_time: performance.now() });
  }

  _recordClockSample(msg) {
    const now = performance.now();
    const rtt = now - msg.client_send_time;
    if (!isFinite(rtt) || rtt < 0) return;
    const offset = (msg.server_time * 1000 + rtt / 2) - now;

    this._clockSamples.push({ rtt, offset });
    if (this._clockSamples.length > SARAU_SYNC.CLOCK_SAMPLES) this._clockSamples.shift();

    const best = this._clockSamples.reduce((a, b) => (b.rtt < a.rtt ? b : a));
    this.clockOffsetMs = best.offset;
    this.latencyMs = best.rtt / 2;
    this.roundTripMs = best.rtt;
    if (this._clockBurstRemaining > 1) {
      this._clockBurstRemaining -= 1;
      this._syncClock();
    }
  }

  _handleMessage(msg) {
    switch (msg.type) {
      case 'pong':
        this._recordClockSample(msg);
        return;

      case 'control.request':
        if (this.onControlRequest) this.onControlRequest(msg);
        return;

      case 'error':
        if (this.onError) this.onError(msg.detail);
        return;

      case 'presence.update':
        if (this.onPresenceUpdate) this.onPresenceUpdate(msg.presence);
        break;

      case 'upnext.update':
        if (this.onUpNextUpdate) this.onUpNextUpdate(msg.up_next || []);
        break;

      case 'queue.update':
        if (this.onQueueUpdate) this.onQueueUpdate(msg.queue);
        return;

      case 'members.update':
        if (this.onMembersUpdate) this.onMembersUpdate(msg.members);
        return;

      case 'room.update':
        if (this.onRoomUpdate) this.onRoomUpdate(msg.room);
        return;

      case 'track.replaced':
        this.trackUrls[msg.track_id] = msg.file_url;
        if (this._loadedTrackId === msg.track_id) {
          this._loadedTrackId = null;
          this._loadTrack(msg.track_id);
          this._applyState();
        }
        if (this.onTrackReplaced) this.onTrackReplaced(msg);
        return;

      case 'studio.update':
        if (this.onStudioUpdate) this.onStudioUpdate(msg.track_id, msg.studio, msg.by);
        return;

      case 'studio.annotations':
        if (this.onStudioAnnotations) this.onStudioAnnotations(msg.track_id, msg.by);
        return;

      case 'track.removal_request':
        if (this.onRemovalRequest) this.onRemovalRequest(msg);
        return;

      case 'track.removal_result':
        if (this.onRemovalResult) this.onRemovalResult(msg);
        return;

      case 'playback.snapshot': {
        if (!this._clockSamples.length && Number.isFinite(msg.server_time)) {
          this.clockOffsetMs = msg.server_time * 1000 - performance.now();
        }
        this.state = msg.state;
        if (msg.queue && this.onQueueUpdate) this.onQueueUpdate(msg.queue);
        if (msg.up_next && this.onUpNextUpdate) this.onUpNextUpdate(msg.up_next);
        if (msg.presence && this.onPresenceUpdate) this.onPresenceUpdate(msg.presence);
        if (msg.members && this.onMembersUpdate) this.onMembersUpdate(msg.members);
        if (msg.room && this.onRoomUpdate) this.onRoomUpdate(msg.room);
        if (this.onSnapshot) this.onSnapshot(msg);

        if (this.applyInitialSnapshot) this._applyState();
        if (this.onStateChange) this.onStateChange(this.state);
        return;
      }

      case 'playback.update': {
        const previous = this.state;
        const previousPosition = this.expectedPositionMs();
        this.state = msg.state;
        const transportChanged = previous.track_id !== this.state.track_id
          || previous.is_playing !== this.state.is_playing
          || msg.action === 'seek'
          || msg.action === 'change_track'
          || (!msg.action && Math.abs(previousPosition - this.expectedPositionMs()) > SARAU_SYNC.SEEK_TOLERANCE_S * 1000);
        this._applyState(transportChanged);
        if (transportChanged) clearTimeout(this._outputRealignTimer);
        if (!transportChanged && previous.speed !== this.state.speed && this.outputOffsetMs) {
          clearTimeout(this._outputRealignTimer);
          this._outputRealignTimer = setTimeout(() => {
            if (!this.detached && this.state.is_playing && !this.audioEl.paused) {
              this._seekTo(this.playbackTargetMs());
            }
          }, 300);
        }
        if (this.onStateChange) this.onStateChange(this.state);
        return;
      }

      default:
    }
  }

  msAteComecar() {
    const s = this.state;
    if (!s.is_playing) return 0;
    const serverNowMs = performance.now() + this.clockOffsetMs;
    const posicao = s.position_ms + (serverNowMs - s.server_timestamp * 1000) * s.speed;
    return posicao < 0 ? -posicao / (s.speed || 1) : 0;
  }

  expectedPositionMs() {
    const s = this.state;
    if (!s.is_playing) return s.position_ms;
    const serverNowMs = performance.now() + this.clockOffsetMs;
    const elapsed = (serverNowMs - s.server_timestamp * 1000) * s.speed;
    return Math.max(0, s.position_ms + elapsed);
  }

  detachRoom() {
    if (this.detached) return;
    this.detached = true;
    this._pause();
  }

  attachRoom() {
    if (!this.detached) return;
    this.detached = false;
    this._applyState();
  }

  _applyState(seek = true) {
    if (this.detached) return;
    const s = this.state;

    if (s.track_id) {
      this._loadTrack(s.track_id);
    } else {
      this._pause();
    }

    this.varispeed = !!s.varispeed;
    this._setSpeed(s.speed);
    this._setPitch(s.pitch_semitones);

    clearTimeout(this._inicioTimer);
    if (s.is_playing) {
      const espera = this.msAteComecar();
      if (espera > 0) {
        this._pause();
        this._seekTo(0);
        this._inicioTimer = setTimeout(() => {
          if (this.state === s) this._applyState();
        }, espera);
        return;
      }
      if (seek) {
        this._seekTo(this.playbackTargetMs());
        this._armStartCheck();
      }
      this._play();
    } else {
      this._pause();
      this._seekTo(s.position_ms);
    }
  }

  resync() {
    this._applyState();
  }

  setSpeed(value) { this._send({ action: 'set_speed', value }); }
  setPitch(semitones) { this._send({ action: 'set_pitch', value: semitones }); }
  play() { this._send({ action: 'play' }); }
  pause() { this._send({ action: 'pause' }); }
  seek(positionMs) { this._send({ action: 'seek', position_ms: Math.round(positionMs) }); }
  changeTrack(trackId, pronta = false) {
    this._send({ action: 'change_track', track_id: trackId, pronta: !!pronta });
  }
  requestControl() { this._send({ action: 'request_control' }); }
  grantControl(userId) { this._send({ action: 'grant_control', user_id: userId }); }
  releaseControl() { this._send({ action: 'release_control' }); }
  setShuffle(value) { this._send({ action: 'set_shuffle', value }); }
  reorderTracks(roomTrackIds) { this._send({ action: 'reorder_tracks', track_ids: roomTrackIds }); }

  upNextAdd(roomTrackId) { this._send({ action: 'up_next_add', room_track_id: roomTrackId }); }

  upNextRemove(entryId) { this._send({ action: 'up_next_remove', entry_id: entryId }); }

  upNextClear() { this._send({ action: 'up_next_clear' }); }

  removeTrack(roomTrackId) { this._send({ action: 'remove_track', room_track_id: roomTrackId }); }
  requestRemoveTrack(roomTrackId) { this._send({ action: 'request_remove_track', room_track_id: roomTrackId }); }
  respondRemoveTrack(requestToken, accepted) {
    this._send({ action: 'respond_remove_track', request_token: requestToken, accepted });
  }
  clearQueue() { this._send({ action: 'clear_queue' }); }

  setVarispeed(ligado) {
    this._send({ action: 'set_varispeed', value: !!ligado });
  }

  varispeedSemitones() {
    const velocidade = this.state.speed || 1;
    return this.varispeed ? 12 * Math.log2(velocidade) : 0;
  }

  _setSpeed(value) {
    if (!isFinite(value) || value <= 0) return;
    if (Math.abs(this.audioEl.playbackRate - value) > 0.0001) this.audioEl.playbackRate = value;

    const preserva = !this.varispeed;
    if (this.audioEl.preservesPitch !== preserva) this.audioEl.preservesPitch = preserva;
    if (this.audioEl.webkitPreservesPitch !== preserva) this.audioEl.webkitPreservesPitch = preserva;
    if (this.audioEl.mozPreservesPitch !== preserva) this.audioEl.mozPreservesPitch = preserva;
  }

  _setPitch(semitones) {
    const valor = Number(semitones) || 0;

    if (this.varispeed) {
      this._routePitch(false);
      this.pitchApplied = false;
      return;
    }

    if (!this.pitchNode) {
      this._pendingPitch = valor;
      this.pitchApplied = false;
      return;
    }

    const ligado = Math.abs(valor) >= 0.01;
    if (ligado) {
      this._ensureProcessedOutput();
      this.pitchNode.parameters.get('pitchRatio').value = Math.pow(2, valor / 12);
    }
    this._routePitch(ligado);
    this.pitchApplied = ligado;
  }

  _seekTo(ms) {
    const target = Math.max(0, ms / 1000);
    const dur = this.audioEl.duration;

    if (!dur || isNaN(dur)) {
      this._pendingSeekMs = ms;
      return;
    }

    const clamped = Math.min(target, Math.max(0, dur - 0.05));
    if (Math.abs(this.audioEl.currentTime - clamped) > SARAU_SYNC.SEEK_TOLERANCE_S) {
      this._buscaIniciadaEm = performance.now();
      this._buscaEsperouRede = false;
      try { this.audioEl.currentTime = clamped; } catch (e) {  }
      this._settleUntil = performance.now() + SARAU_SYNC.SETTLE_MS;
      this._nextAutomaticSeekAt = performance.now() + SARAU_SYNC.HARD_SEEK_COOLDOWN_MS;
      this._driftSamples = 0;
    }
    this._pendingSeekMs = null;
  }

  _applyPendingSeek() {
    if (this._pendingSeekMs === null || this.detached) return;
    const ms = this.state.is_playing ? this.playbackTargetMs() : this._pendingSeekMs;
    this._pendingSeekMs = null;
    this._seekTo(ms);
    if (this.state.is_playing) this._armStartCheck();
    if (this.state.is_playing && this.msAteComecar() <= 0) this._play();
  }

  _play() {
    this.resumeContext();
    if (!this.audioEl.paused) return;
    const requestedAt = performance.now();
    const promise = this.audioEl.play();
    if (promise && promise.catch) {
      promise.then(() => {
        this.autoplayBlocked = false;
        this.startWaitMs = performance.now() - requestedAt;
      }).catch((err) => {
        if (err && err.name === 'NotAllowedError') {
          if (!this.autoplayBlocked) {
            this.autoplayBlocked = true;
            if (this.onAutoplayBlocked) this.onAutoplayBlocked();
          }
        }
      });
    }
  }

  _pause() {
    if (!this.audioEl.paused) this.audioEl.pause();
  }

  _armStartCheck() {
    this._startCheck = true;
    this._custoDaBuscaMs = 0;
  }

  _medeCustoDaBusca() {
    if (this._buscaIniciadaEm == null) return;
    if (this._buscaEsperouRede) { this._buscaIniciadaEm = null; return; }
    const custo = performance.now() - this._buscaIniciadaEm;
    if (custo > 1000) { this._buscaIniciadaEm = null; return; }
    this._custoDaBuscaMs = Math.max(this._custoDaBuscaMs || 0, custo);
  }

  _hasBufferedAudio(position) {
    const ranges = this.audioEl.buffered;
    const end = Math.min(position + SARAU_SYNC.BUFFER_AHEAD_S, this.audioEl.duration);
    for (let i = 0; i < ranges.length; i++) {
      if (ranges.start(i) <= position && ranges.end(i) >= end) return true;
    }
    return false;
  }

  _startDriftMonitor() {
    this._driftTimer = setInterval(() => {
      const s = this.state;
      if (this.detached) return;
      if (!s.is_playing || this.audioEl.paused || this.audioEl.seeking) return;
      if (this.audioEl.readyState < 3 || this._buffering
          || (!this.nativeOutput && this.audioContext.state !== 'running')
          || performance.now() < (this._settleUntil || 0)) {
        this._driftSamples = 0;
        return;
      }

      const expected = Math.max(0, this.playbackTargetMs() / 1000);
      const dur = this.audioEl.duration;
      if (dur && expected > dur) return;

      const drift = expected - this.audioEl.currentTime;
      this.driftMs = drift * 1000;
      if (Math.abs(drift) <= SARAU_SYNC.DRIFT_TOLERANCE_S) {
        this._failedCorrections = 0;
        this._driftSamples = 0;
        this._startCheck = false;
        return;
      }

      if (!this._hasBufferedAudio(this.audioEl.currentTime)) {
        this._driftSamples = 0;
        return;
      }
      const direction = Math.sign(drift);
      this._driftSamples = this._driftDirection === direction ? (this._driftSamples || 0) + 1 : 1;
      this._driftDirection = direction;
      if (this._driftSamples < SARAU_SYNC.DRIFT_SAMPLES) return;

      if (this._startCheck) {
        this._startCheck = false;
        const custo = this._custoDaBuscaMs || 0;
        if (custo < Math.abs(drift) * 1000 / 2
            && this._hasBufferedAudio(expected) && !this.seekUnsupported) {
          this._lastCorrection = { target: Math.max(0, expected) };
          this._seekTo(this._lastCorrection.target * 1000);
        }
        return;
      }

      const canSeek = Math.abs(drift) >= SARAU_SYNC.HARD_SEEK_S
        && performance.now() >= (this._nextAutomaticSeekAt || 0)
        && this._hasBufferedAudio(expected) && !this.seekUnsupported;
      if (!canSeek) return;

      if (this.seekUnsupported) return;

      const previous = this._lastCorrection;
      const progressed = previous && this.audioEl.currentTime >= previous.target - SARAU_SYNC.SEEK_TOLERANCE_S;
      this._failedCorrections = progressed ? 1 : this._failedCorrections + 1;
      if (this._failedCorrections > SARAU_SYNC.MAX_FAILED_CORRECTIONS) {
        this.seekUnsupported = true;
        if (this.onSeekUnsupported) this.onSeekUnsupported();
        return;
      }

      this._lastCorrection = { target: Math.max(0, expected) };
      this._seekTo(this._lastCorrection.target * 1000);
    }, SARAU_SYNC.DRIFT_CHECK_MS);
  }

  destroy() {
    this._closedByUs = true;
    clearInterval(this._driftTimer);
    clearTimeout(this._reconnectTimer);
    clearTimeout(this._outputRealignTimer);
    clearTimeout(this._inicioTimer);
    this._descartaPreCarga();
    if (this._blobEmUso) { URL.revokeObjectURL(this._blobEmUso); this._blobEmUso = null; }
    this._stopClockLoop();
    try { this.socket && this.socket.close(); } catch (e) {  }
    try { this.audioEl.pause(); } catch (e) {  }
    try {
      if (this.pitchNode) {
        this.pitchNode.port.postMessage('stop');
        this.pitchNode.disconnect();
      }
    } catch (e) {  }
  }
}

if (typeof window !== 'undefined') window.SarauPlayer = SarauPlayer;

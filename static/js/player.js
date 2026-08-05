/**
 * Player do Jam.
 *
 * Toca através de um <audio> real conectado ao grafo de Web Audio (pra
 * poder passar pelo Equalizador/Volume). O controle de velocidade (Speed)
 * já funciona de verdade via `audio.playbackRate`. O controle de tom
 * (Pitch) independente da velocidade ainda é um stub — pra desacoplar tom
 * de velocidade de verdade (tipo um pitch bend de toca-discos) precisa de
 * um motor tipo SoundTouchJS rodando num AudioWorklet, que ainda não está
 * plugado aqui (ver _setPitch()).
 *
 * Grafo:
 *   <audio> -> MediaElementSource -> eqLow -> eqMid -> eqHigh -> gain -> analyser -> saída
 *
 * O EQ/Volume são 100% client-side: cada usuário mexe no seu próprio som,
 * ninguém mais na sala escuta o efeito.
 */

class JamPlayer {
  constructor({ wsUrl, audioContext, trackUrls }) {
    this.audioContext = audioContext || new (window.AudioContext || window.webkitAudioContext)();
    this.socket = new WebSocket(wsUrl);
    this.clockOffsetMs = 0; // estimativa de (relógio do servidor - relógio local)
    this.trackUrls = trackUrls || {}; // { [trackId]: fileUrl }
    this.state = {
      track_id: null, position_ms: 0, is_playing: false, speed: 1.0, pitch_semitones: 0.0, controller_id: null,
    };

    this.onStateChange = null;      // callback(state) definido pela página
    this.onControlRequest = null;   // callback({requester_id, requester_name})
    this.onError = null;            // callback(detail)
    this.onConnectionIssue = null;  // callback(reason) — WS caiu/deu erro
    this.onQueueUpdate = null;      // callback(queue[])
    this.onRemovalRequest = null;   // callback({room_track_id, track_title, target_user_id, requester_id, requester_name})

    this._loadedTrackId = null;

    this._buildAudioGraph();

    this.socket.onopen = () => this._syncClock();
    this.socket.onmessage = (event) => this._handleMessage(JSON.parse(event.data));
    this.socket.onerror = () => { if (this.onConnectionIssue) this.onConnectionIssue('erro'); };
    this.socket.onclose = () => { if (this.onConnectionIssue) this.onConnectionIssue('fechado'); };
  }

  // --- grafo de Web Audio: <audio> real -> EQ (3 bandas) -> volume -> analyser ---
  _buildAudioGraph() {
    const ctx = this.audioContext;

    this.audioEl = new Audio();
    this.audioEl.crossOrigin = 'anonymous';
    this.audioEl.preload = 'auto';

    this.eqLow = ctx.createBiquadFilter();
    this.eqLow.type = 'lowshelf';
    this.eqLow.frequency.value = 320;

    this.eqMid = ctx.createBiquadFilter();
    this.eqMid.type = 'peaking';
    this.eqMid.frequency.value = 1000;
    this.eqMid.Q.value = 0.9;

    this.eqHigh = ctx.createBiquadFilter();
    this.eqHigh.type = 'highshelf';
    this.eqHigh.frequency.value = 3200;

    this.gainNode = ctx.createGain();
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 256;

    // createMediaElementSource só pode ser chamado UMA vez por elemento <audio>
    this.mediaSource = ctx.createMediaElementSource(this.audioEl);
    this.connectSource(this.mediaSource);

    this.eqLow.connect(this.eqMid);
    this.eqMid.connect(this.eqHigh);
    this.eqHigh.connect(this.gainNode);
    this.gainNode.connect(this.analyser);
    this.analyser.connect(ctx.destination);

    this._eqGains = { low: 0, mid: 0, high: 0 };
    this._bypassed = false;
  }

  /** Conecta uma fonte de áudio ao início da cadeia de EQ. */
  connectSource(sourceNode) {
    sourceNode.connect(this.eqLow);
  }

  getAnalyser() {
    return this.analyser;
  }

  // --- equalizador (local, não sincronizado com a sala) ---
  setEqLow(db) { this._eqGains.low = db; if (!this._bypassed) this.eqLow.gain.value = db; }
  setEqMid(db) { this._eqGains.mid = db; if (!this._bypassed) this.eqMid.gain.value = db; }
  setEqHigh(db) { this._eqGains.high = db; if (!this._bypassed) this.eqHigh.gain.value = db; }

  setEqBypass(bypassed) {
    this._bypassed = bypassed;
    this.eqLow.gain.value = bypassed ? 0 : this._eqGains.low;
    this.eqMid.gain.value = bypassed ? 0 : this._eqGains.mid;
    this.eqHigh.gain.value = bypassed ? 0 : this._eqGains.high;
  }

  // --- volume (local) ---
  setVolume(value) {
    // value: 0.0 - 1.0
    this.gainNode.gain.value = Math.max(0, Math.min(1, value));
  }

  // --- carrega e toca uma faixa imediatamente (chamado no clique, dentro
  // do gesto do usuário, pra não ser bloqueado pela política de autoplay) ---
  playTrackNow(trackId) {
    this._loadTrack(trackId);
    this.audioEl.play().catch(() => {});
  }

  _loadTrack(trackId) {
    const url = this.trackUrls[trackId];
    if (!url) return;
    if (this._loadedTrackId === trackId) return;
    this._loadedTrackId = trackId;
    this.audioEl.src = url;
    this.audioEl.load();
  }

  // --- estimativa de offset de relógio (ping/pong simples estilo NTP) ---
  _syncClock() {
    const send = performance.now();
    this.socket.send(JSON.stringify({ action: 'ping', client_send_time: send }));
  }

  _handleMessage(msg) {
    if (msg.type === 'pong') {
      const now = performance.now();
      const rtt = now - msg.client_send_time;
      // assume rede simétrica: metade do RTT é o atraso de ida
      const serverTimeAtReceive = msg.server_time * 1000 + rtt / 2;
      this.clockOffsetMs = serverTimeAtReceive - now;
      return;
    }

    if (msg.type === 'control.request') {
      if (this.onControlRequest) this.onControlRequest(msg);
      return;
    }

    if (msg.type === 'error') {
      console.warn('Jam WS error:', msg.detail);
      if (this.onError) this.onError(msg.detail);
      return;
    }

    if (msg.type === 'queue.update') {
      if (this.onQueueUpdate) this.onQueueUpdate(msg.queue);
      return;
    }

    if (msg.type === 'track.removal_request') {
      if (this.onRemovalRequest) this.onRemovalRequest(msg);
      return;
    }

    if (msg.type === 'playback.update' || msg.type === 'playback.snapshot') {
      this.state = msg.state;
      this._applyState();
      if (this.onStateChange) this.onStateChange(this.state);
    }
  }

  _applyState() {
    if (this.state.track_id) {
      this._loadTrack(this.state.track_id);
    }

    // calcula a posição "agora", compensando o tempo decorrido desde
    // o server_timestamp e o offset de relógio entre client e server
    if (this.state.is_playing) {
      const serverNowMs = performance.now() + this.clockOffsetMs;
      const elapsed = (serverNowMs - this.state.server_timestamp * 1000) * this.state.speed;
      const targetPositionMs = this.state.position_ms + elapsed;
      this._seekTo(targetPositionMs);
      this._play();
    } else {
      this._pause();
    }

    this._setSpeed(this.state.speed);
    this._setPitch(this.state.pitch_semitones);
  }

  // --- ações do usuário (o servidor valida se você está no controle da sala) ---
  setSpeed(value) {
    this.socket.send(JSON.stringify({ action: 'set_speed', value }));
  }

  setPitch(semitones) {
    this.socket.send(JSON.stringify({ action: 'set_pitch', value: semitones }));
  }

  play() {
    this.socket.send(JSON.stringify({ action: 'play' }));
  }

  pause() {
    this.socket.send(JSON.stringify({ action: 'pause' }));
  }

  seek(positionMs) {
    this.socket.send(JSON.stringify({ action: 'seek', position_ms: positionMs }));
  }

  changeTrack(trackId) {
    this.socket.send(JSON.stringify({ action: 'change_track', track_id: trackId }));
  }

  requestControl() {
    this.socket.send(JSON.stringify({ action: 'request_control' }));
  }

  grantControl(userId) {
    this.socket.send(JSON.stringify({ action: 'grant_control', user_id: userId }));
  }

  releaseControl() {
    this.socket.send(JSON.stringify({ action: 'release_control' }));
  }

  // --- shuffle (só o host pode; servidor rejeita se não for) ---
  setShuffle(value) {
    this.socket.send(JSON.stringify({ action: 'set_shuffle', value }));
  }

  // --- fila (queue) ---
  reorderTracks(roomTrackIds) {
    this.socket.send(JSON.stringify({ action: 'reorder_tracks', track_ids: roomTrackIds }));
  }

  removeTrack(roomTrackId) {
    this.socket.send(JSON.stringify({ action: 'remove_track', room_track_id: roomTrackId }));
  }

  requestRemoveTrack(roomTrackId) {
    this.socket.send(JSON.stringify({ action: 'request_remove_track', room_track_id: roomTrackId }));
  }

  clearQueue() {
    this.socket.send(JSON.stringify({ action: 'clear_queue' }));
  }

  // --- aplicação real no <audio> ---
  _setSpeed(value) {
    if (!isFinite(value) || value <= 0) return;
    this.audioEl.playbackRate = value;
    this.audioEl.preservesPitch = true; // tom não some junto com a velocidade
  }

  _setPitch(semitones) {
    // TODO: pitch-shift independente de velocidade requer um motor tipo
    // SoundTouchJS/AudioWorklet — ainda não plugado no grafo de áudio.
  }

  _seekTo(ms) {
    if (!this.audioEl.duration || isNaN(this.audioEl.duration)) return;
    const targetSeconds = Math.max(0, ms / 1000);
    // só corrige se desviou mais que ~400ms, pra não travar a reprodução
    // toda hora com pequenos ajustes de sincronização
    if (Math.abs(this.audioEl.currentTime - targetSeconds) > 0.4) {
      this.audioEl.currentTime = targetSeconds;
    }
  }

  _play() {
    if (this.audioEl.paused) this.audioEl.play().catch(() => {});
  }

  _pause() {
    if (!this.audioEl.paused) this.audioEl.pause();
  }
}

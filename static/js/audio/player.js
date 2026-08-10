/**
 * Player do Sarau.
 *
 * Toca através de um <audio> real. No iOS, a saída começa nativa e só
 * conecta ao Web Audio quando EQ/volume/pitch precisam do grafo.
 * O servidor não reprocessa áudio: ele
 * só guarda e distribui o estado (faixa, posição, play/pause, speed).
 *
 * Grafo:
 *   <audio> -> MediaElementSource -> eqLow -> eqMid -> eqHigh -> gain -> analyser -> saída
 *
 * EQ e volume são 100% locais: cada pessoa mexe no próprio som e nada
 * disso é persistido — sair da sala (ou recarregar) devolve tudo ao padrão.
 *
 * O que mudou nesta versão:
 *   - snapshot inicial é APLICADO (quem entra cai direto na música que
 *     está tocando, na posição certa);
 *   - seek pendente: antes, sincronizar antes de `loadedmetadata` era
 *     ignorado em silêncio e o convidado começava do 0:00;
 *   - reconexão automática com backoff e fila de mensagens (antes, mandar
 *     qualquer comando com o socket fechado estourava InvalidStateError);
 *   - relógio re-sincronizado periodicamente, guardando a melhor amostra;
 *   - monitor de deriva: corrige quem foi ficando pra trás sem esperar
 *     um novo comando do host.
 */

/* As três bandas do equalizador — a definição ÚNICA.
 *
 * Existem dois equalizadores no Sarau (o de "Personalizar", que é o seu fone,
 * e o do Studio, que é da camada e entra no arquivo ao salvar), e eles são
 * o MESMO equalizador: mesmas bandas, mesmos filtros, mesmo desenho. Só os
 * valores é que são de cada um.
 *
 * A tabela mora aqui, e não no painel, porque quem monta filtro a partir
 * dela é o áudio: o `_buildAudioGraph` daqui e o `studioMontaCanal` do
 * Studio. Como `player.js` carrega antes de tudo (sala e home), os dois
 * enxergam a mesma lista — e não há como uma banda mudar num lugar só.
 *
 * `hz` é onde a banda nasce; `min`/`max`, até onde ela pode ser arrastada.
 * As faixas se sobrepõem de propósito (grave e médio se encontram entre 200
 * e 900 Hz, que é onde mora a maior parte das decisões de mistura), mas
 * nunca deixam as três se empilharem no mesmo ponto — isso seria um filtro
 * só com três nomes, e a curva deixaria de explicar cada bolinha.
 *
 * `rotulo` é o nome do FILTRO, não o da faixa de frequência: "prateleira" e
 * "pico" são coisas diferentes e soam diferente — a prateleira levanta tudo
 * a partir dali, o pico levanta um sino em volta de um ponto. Quem está
 * olhando a curva precisa saber qual das duas está arrastando.
 */
const SARAU_EQ_BANDAS = [
  { id: 'low', tipo: 'lowshelf', hz: 320, min: 40, max: 900, rotulo: 'Prateleira grave' },
  { id: 'mid', tipo: 'peaking', hz: 1000, q: 0.9, min: 200, max: 6000, rotulo: 'Pico médio' },
  { id: 'high', tipo: 'highshelf', hz: 3200, min: 1500, max: 16000, rotulo: 'Prateleira aguda' },
];

/** O quanto uma banda pode subir ou cortar, em dB. O mesmo limite dos dois
 *  lados — e o mesmo de `rooms/studio.py::EQ_DB_LIMITE`, que é quem tem a
 *  palavra final sobre o que entra no arquivo. */
const SARAU_EQ_DB_LIMITE = 15;

/** A banda pelo id, com os limites dela. */
function sarauEqBanda(id) {
  return SARAU_EQ_BANDAS.find((b) => b.id === id) || null;
}

const SARAU_SYNC = {
  DRIFT_CHECK_MS: 500,
  DRIFT_TOLERANCE_S: 0.06,
  HARD_SEEK_S: 0.75,
  DRIFT_SAMPLES: 3,
  SETTLE_MS: 1000,
  HARD_SEEK_COOLDOWN_MS: 5000,
  BUFFER_AHEAD_S: 0.5,
  MAX_FAILED_CORRECTIONS: 3, // depois disso, desiste em vez de insistir pra sempre
  SEEK_TOLERANCE_S: 0.06,
  CLOCK_SYNC_MS: 20000,      // re-sincroniza o relógio a cada 20s
  CLOCK_SAMPLES: 5,
  RECONNECT_MIN_MS: 1000,
  RECONNECT_MAX_MS: 30000,
  OUTBOX_MAX: 40,
  OUTBOX_TTL_MS: 5000,
};

class SarauPlayer {
  constructor({ wsUrl, audioContext, trackUrls, initialTrackId, nativeOutput, autoConnect = true, allowOutputAdjustment = false, applyInitialSnapshot, skipInitialSnapshot, crossOrigin, pitchWorkletUrl, timeStretchWorkletUrl } = {}) {
    this.wsUrl = wsUrl;
    this.audioContext = audioContext || new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
    this.trackUrls = trackUrls || {};
    this.crossOrigin = crossOrigin || null;
    // iPadOS pode se identificar como Mac. No iOS, o caminho
    // MediaElementSource tem histórico de fila extra e falhas (WebKit 221334).
    // Mantemos a saída nativa até um ajuste realmente precisar do grafo.
    const nav = window.navigator || {};
    this._preferNativeOutput = nativeOutput ?? (/iPad|iPhone|iPod/.test(nav.userAgent || '')
      || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1));
    this.outputOffsetMs = 0;
    this.allowOutputAdjustment = !!allowOutputAdjustment;

    this.state = {
      track_id: null, position_ms: 0, is_playing: false,
      speed: 1.0, pitch_semitones: 0.0, varispeed: true, shuffle: false,
      controller_id: null, server_timestamp: Date.now() / 1000,
    };

    // `skipInitialSnapshot` continua aceito por compatibilidade, mas o
    // padrão agora é APLICAR o snapshot: é ele que faz um convidado
    // entrar já ouvindo o que a sala está tocando.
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

    // callbacks preenchidos pela página
    this.onStateChange = null;
    this.onSnapshot = null;
    this.onControlRequest = null;
    this.onError = null;
    this.onConnectionIssue = null;
    this.onConnectionRestored = null;
    this.onQueueUpdate = null;
    this.onUpNextUpdate = null;
    this.onEffect = null;
    this.onPresenceUpdate = null;
    this.onRemovalRequest = null;
    this.onRemovalResult = null;
    this.onMembersUpdate = null;
    this.onRoomUpdate = null;
    this.onStudioUpdate = null;
    this.onTrackReplaced = null;
    this.onAutoplayBlocked = null;
    this.onSeekUnsupported = null;

    // quando a mídia é servida sem `Range`, o <audio> não busca: mexer no
    // currentTime devolve o áudio pro 0. Sem esta flag, o monitor de
    // deriva ficava corrigindo, falhando e corrigindo de novo — a faixa
    // reiniciando a cada 4 segundos, pra sempre.
    this.seekUnsupported = false;
    this._failedCorrections = 0;

    // varispeed: o tom acompanha a velocidade (ver setVarispeed)
    this.varispeed = true;

    // fora do sincronismo da sala (ver detachRoom): o Studio edita a
    // faixa, e seguir o transporte da sala no meio disso seria a mão de
    // outra pessoa mandando na sua edição
    this.detached = false;

    this._buildAudioGraph();
    // Baixar metadados em paralelo à conexão, sem esperar o snapshot.
    // A posição e a permissão de tocar continuam vindo do WebSocket.
    if (initialTrackId) this._loadTrack(initialTrackId);
    this._loadPitchEngine(pitchWorkletUrl);
    this._loadStretchEngine(timeStretchWorkletUrl);
    if (autoConnect) this.connect();
    this._startDriftMonitor();
  }

  // --- grafo de áudio ------------------------------------------------

  _buildAudioGraph() {
    const ctx = this.audioContext;

    this.audioEl = new Audio();
    // só define crossOrigin quando a mídia vem mesmo de outra origem;
    // em same-origin isso só atrapalhava o MediaElementSource (era o
    // motivo do "hack de CORS" que a página fazia depois)
    if (this.crossOrigin) this.audioEl.crossOrigin = this.crossOrigin;
    this.audioEl.preload = 'auto';

    // os três filtros saem da MESMA tabela que o Studio usa pra montar os
    // dele (SARAU_EQ_BANDAS, lá em cima): mesmo tipo, mesma frequência, mesmo
    // Q. É o que faz a curva daqui e a de lá quererem dizer a mesma coisa.
    this.eqFiltros = {};
    SARAU_EQ_BANDAS.forEach((banda) => {
      const filtro = ctx.createBiquadFilter();
      filtro.type = banda.tipo;
      filtro.frequency.value = banda.hz;
      if (banda.q) filtro.Q.value = banda.q;
      this.eqFiltros[banda.id] = filtro;
    });

    // nomes antigos, mantidos porque o resto do arquivo (e o grafo abaixo)
    // fala deles por nome próprio
    this.eqLow = this.eqFiltros.low;
    this.eqMid = this.eqFiltros.mid;
    this.eqHigh = this.eqFiltros.high;

    this.gainNode = ctx.createGain();
    this.analyser = ctx.createAnalyser();
    // 2048 -> 1024 raias de ~23 Hz cada. Com os 256 de antes, a primeira
    // raia caía em 187 Hz: TUDO abaixo disso ficava sem dado, e como o eixo
    // do painel é logarítmico, era um terço da largura sempre vazio.
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0.75;

    // O pitch entra ANTES do equalizador: mexer no tom e depois equalizar
    // é a ordem de uma mesa de verdade — o corte de agudo continua caindo
    // na mesma frequência, não na frequência transposta.
    //
    // `pitchIn -> pitchOut` já nasce ligado em curto: enquanto o worklet
    // não carrega (ou com pitch em 0), o áudio passa direto, sem os ~80 ms
    // de atraso da linha de atraso.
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

    // metadados chegaram: aplica um seek que ficou pendente enquanto o
    // arquivo carregava (é isso que põe quem acabou de entrar no ponto
    // certo da música em vez de começar do zero)
    this.audioEl.addEventListener('loadedmetadata', () => this._applyPendingSeek());
    this.audioEl.addEventListener('canplay', () => this._applyPendingSeek());
    this.audioEl.addEventListener('waiting', () => {
      this._buffering = true;
      this._driftSamples = 0;
    });
    this.audioEl.addEventListener('seeked', () => {
      this._settleUntil = performance.now() + SARAU_SYNC.SETTLE_MS;
    });
    this.audioEl.addEventListener('playing', () => {
      this._buffering = false;
      this._driftSamples = 0;
      // Nunca buscar dentro de playing: o próprio seek pode disparar
      // waiting/playing e formar um ciclo de cortes em dispositivos lentos.
      this._settleUntil = performance.now() + SARAU_SYNC.SETTLE_MS;
    });
  }

  connectSource(sourceNode) {
    sourceNode.connect(this.pitchIn);
  }

  _ensureProcessedOutput() {
    if (this.mediaSource) return;
    // Essa associação não pode ser desfeita no mesmo HTMLAudioElement.
    // Criar outro elemento perderia o desbloqueio de autoplay e os listeners.
    this.mediaSource = this.audioContext.createMediaElementSource(this.audioEl);
    this.connectSource(this.mediaSource);
    this.audioEl.muted = false;
    this.resumeContext();
  }

  get nativeOutput() { return !this.mediaSource; }

  // --- pitch -----------------------------------------------------------

  /** Carrega o esticador de tempo (WSOLA) no MESMO contexto.
   *
   *  O tocador da sala não usa: lá a velocidade é do `playbackRate` do
   *  <audio>, e o navegador preserva o tom sozinho. Quem usa é o Studio,
   *  que toca buffers — e buffer não tem `preservesPitch`. O módulo é
   *  carregado aqui porque o contexto de áudio é um só: registrar o
   *  processor duas vezes no mesmo contexto é erro.
   *
   *  `stretchPronto` é a promessa: o Studio espera por ela em vez de
   *  chutar que o módulo já subiu (ver studio.js::studioAplicaTom). */
  _loadStretchEngine(url) {
    this.stretchPronto = null;
    if (!url || !this.audioContext.audioWorklet) return;
    this.stretchPronto = this.audioContext.audioWorklet.addModule(url)
      .then(() => { this.stretchOk = true; })
      .catch(() => { this.stretchOk = false; });   // navegador sem AudioWorklet
  }

  /** Carrega o worklet e, se já houver um pitch pendente, aplica.
   *  É assíncrono, mas o grafo já funciona sem ele: quem chegar antes toca
   *  em tom natural e o efeito entra quando o módulo estiver pronto. */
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
        // se o processor morrer, volta pro caminho direto em vez de mudo
        this.pitchNode = null;
        this._routePitch(false);
      };
      if (this._pendingPitch != null) {
        this._setPitch(this._pendingPitch);
        this._pendingPitch = null;
      }
    } catch (e) {
      this.pitchNode = null;   // navegador sem AudioWorklet: segue sem pitch
    }
  }

  /** Liga/desliga o desvio pelo worklet. Em 0 semitom o áudio NÃO passa
   *  pelo processador: nada de atraso nem de artefato à toa. */
  _routePitch(pelaWorklet) {
    if (this._pitchAtivo === pelaWorklet) return;
    if (pelaWorklet && !this.pitchNode) return;

    this.pitchIn.disconnect();
    if (pelaWorklet) {
      this.pitchIn.connect(this.pitchNode);
      this.pitchNode.connect(this.pitchOut);
    } else {
      if (this.pitchNode) {
        try { this.pitchNode.disconnect(); } catch (e) { /* já solto */ }
      }
      this.pitchIn.connect(this.pitchOut);
    }
    this._pitchAtivo = pelaWorklet;
  }

  getAnalyser() {
    return this.analyser;
  }

  /** Acorda o AudioContext (precisa acontecer dentro de um gesto do usuário). */
  resumeContext() {
    // iOS também usa "interrupted" após troca de saída/ligação/troca de app.
    if (this.audioContext.state !== 'running' && this.audioContext.state !== 'closed') {
      return this.audioContext.resume().catch(() => {});
    }
    return Promise.resolve();
  }

  // --- equalizador e volume (locais, nunca persistidos) ---------------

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

  /** O filtro de uma banda pelo id ('low' | 'mid' | 'high').
   *
   *  Existe pra o painel compartilhado (static/js/room/sound/eq_panel.js) poder
   *  falar com os três da mesma forma que fala com os da camada do Studio,
   *  sem precisar saber que aqui eles têm nome próprio. */
  eqFiltro(banda) {
    return this.eqFiltros[banda] || null;
  }

  /** O ganho GUARDADO da banda, e não o do nó.
   *
   *  Em bypass o nó está zerado, mas o ajuste continua existindo — é o que
   *  volta quando o bypass sai. Ler o nó faria o painel desenhar as três
   *  bolinhas no zero e, pior, perder o ajuste no primeiro arraste. */
  getEqGain(banda) {
    return this._eqGains[banda] || 0;
  }

  /** Move a banda pelo eixo da frequência (o arraste horizontal do painel).
   *
   *  É um ajuste do seu fone, como o ganho: não é persistido, não sai da
   *  máquina e não muda o que as outras pessoas ouvem. */
  setEqFreq(banda, hz) {
    const filtro = this.eqFiltro(banda);
    if (filtro) filtro.frequency.value = hz;
  }

  getEqFreq(banda) {
    const filtro = this.eqFiltro(banda);
    return filtro ? filtro.frequency.value : 0;
  }

  getEqBypass() { return !!this._bypassed; }

  /** Resposta do EQ em dB nas frequências pedidas.
   *
   *  Quem calcula é o próprio navegador (`getFrequencyResponse` de cada
   *  biquad), então a curva desenhada é exatamente a que está sendo
   *  aplicada — nada de redesenhar a fórmula do filtro no front e torcer
   *  pra bater. */
  getEqResponse(frequencias) {
    const n = frequencias.length;
    const mag = new Float32Array(n);
    const fase = new Float32Array(n);
    const total = new Float32Array(n).fill(1);

    for (const filtro of [this.eqLow, this.eqMid, this.eqHigh]) {
      filtro.getFrequencyResponse(frequencias, mag, fase);
      for (let i = 0; i < n; i++) total[i] *= mag[i];   // em série: multiplica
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
    // O volume fracionário do HTMLAudioElement é ignorado no iOS.
    // Mudo/volume cheio não exigem processamento; o slider fracionário sim.
    if (this.nativeOutput && (v === 0 || v === 1)) {
      this.audioEl.muted = v === 0;
    } else {
      this._ensureProcessedOutput();
    }
    // rampa curtinha pra não estalar quando arrasta o slider
    try {
      this.gainNode.gain.setTargetAtTime(v, this.audioContext.currentTime, 0.015);
    } catch (e) {
      this.gainNode.gain.value = v;
    }
  }

  /** Devolve EQ, bypass e volume ao padrão de fábrica.
   *
   *  A frequência volta junto com o ganho: agora que a bolinha passeia pelo
   *  eixo, "zerado" com a banda parada em 900 Hz seria um padrão que
   *  ninguém escolheu. */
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

  /** Ajuste LOCAL de saída, em tempo real (não em segundos da faixa).
   * Positivo antecipa o conteúdo para compensar um fone que toca atrasado.
   * Não altera a posição compartilhada, a velocidade ou o relógio. */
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
      // São estimativas da API, não uma medição acústica do fone.
      contextBaseLatencyMs: Number.isFinite(this.audioContext.baseLatency) ? this.audioContext.baseLatency * 1000 : null,
      contextOutputLatencyMs: Number.isFinite(this.audioContext.outputLatency) ? this.audioContext.outputLatency * 1000 : null,
      startWaitMs: this.startWaitMs ?? null,
      audioContextState: this.audioContext.state,
      readyState: this.audioEl.readyState,
      autoplayBlocked: this.autoplayBlocked,
    };
  }

  /** Deve ser chamado diretamente dentro do gesto, sem await antes do play. */
  unlockAudio() {
    if (this.detached) return;
    const needsResume = this.autoplayBlocked || this.audioEl.paused
      || (!this.nativeOutput && this.audioContext.state !== 'running');
    this.resumeContext();
    if (needsResume && this.state.is_playing) this.resync();
  }

  // --- carga de faixa -------------------------------------------------

  playTrackNow(trackId) {
    this._loadTrack(trackId);
    this.audioEl.play().catch(() => {});
  }

  _loadTrack(trackId) {
    const url = this.trackUrls[trackId];
    if (!url) return false;
    if (this._loadedTrackId === trackId) return true;
    this._loadedTrackId = trackId;
    // faixa nova, veredito novo: o arquivo anterior podia não ser
    // buscável e este ser
    this.seekUnsupported = false;
    this._failedCorrections = 0;
    this._buffering = false;
    this._driftSamples = 0;
    this._settleUntil = 0;
    this._nextAutomaticSeekAt = 0;
    this._lastCorrection = null;
    this.audioEl.src = url;
    this.audioEl.load();
    return true;
  }

  // --- WebSocket ------------------------------------------------------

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
      // 4001 (não autenticado), 4003 (sem acesso) e 4004 (sala não existe)
      // não adianta reconectar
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

  /** Envia com segurança: se o socket não está aberto, guarda e manda depois. */
  _send(payload) {
    const raw = JSON.stringify(payload);
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      try {
        this.socket.send(raw);
        return true;
      } catch (e) { /* cai pro outbox */ }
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
      try { this.socket.send(m.raw); } catch (e) { /* ignora */ }
    });
  }

  // --- relógio --------------------------------------------------------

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

    // fica com a amostra de menor RTT: é a menos contaminada por jitter
    const best = this._clockSamples.reduce((a, b) => (b.rtt < a.rtt ? b : a));
    this.clockOffsetMs = best.offset;
    this.latencyMs = best.rtt / 2;
    this.roundTripMs = best.rtt;
    // Calibrar o relógio não é um comando de seek. O monitor absorve a
    // diferença depois que a reprodução estabilizar.
    if (this._clockBurstRemaining > 1) {
      this._clockBurstRemaining -= 1;
      this._syncClock();
    }
  }

  // --- mensagens ------------------------------------------------------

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

      case 'effect.play':
        if (this.onEffect) this.onEffect(msg.effect, msg);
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

      // nome/capa/alfinete da sala mudaram: a página se atualiza sozinha,
      // sem reload, inclusive pra quem não fez a alteração
      case 'room.update':
        if (this.onRoomUpdate) this.onRoomUpdate(msg.room);
        return;

      // o Studio regravou a faixa: troca a URL e, se for a que está
      // tocando aqui, recarrega o arquivo do ponto em que a sala está
      case 'track.replaced':
        this.trackUrls[msg.track_id] = msg.file_url;
        if (this._loadedTrackId === msg.track_id) {
          this._loadedTrackId = null;
          this._loadTrack(msg.track_id);
          this._applyState();
        }
        if (this.onTrackReplaced) this.onTrackReplaced(msg);
        return;

      // alguém salvou o Studio de uma faixa: quem está com ela aberta
      // recebe a receita nova (é o mesmo evento pra gravação, corte e efeito)
      case 'studio.update':
        if (this.onStudioUpdate) this.onStudioUpdate(msg.track_id, msg.studio, msg.by);
        return;

      case 'track.removal_request':
        if (this.onRemovalRequest) this.onRemovalRequest(msg);
        return;

      case 'track.removal_result':
        if (this.onRemovalResult) this.onRemovalResult(msg);
        return;

      case 'playback.snapshot': {
        // O snapshot chega antes do primeiro pong. Usa seu relógio como
        // estimativa inicial; a sequência de pings refina com RTT real.
        if (!this._clockSamples.length && Number.isFinite(msg.server_time)) {
          this.clockOffsetMs = msg.server_time * 1000 - performance.now();
        }
        this.state = msg.state;
        // a fila vem junto do snapshot: a página já sabe as URLs das
        // faixas antes de tentar tocar qualquer coisa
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
          || (!msg.action && Math.abs(previousPosition - this.expectedPositionMs()) > SARAU_SYNC.SEEK_TOLERANCE_S * 1000);
        this._applyState(transportChanged);
        // A compensação é em tempo de saída; quando o host muda a taxa,
        // seu equivalente em tempo da faixa muda. Reposicionar uma vez,
        // depois do arraste, sem buscar a cada atualização do slider.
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

  /** Onde a faixa deveria estar AGORA, segundo o relógio do servidor. */
  expectedPositionMs() {
    const s = this.state;
    if (!s.is_playing) return s.position_ms;
    const serverNowMs = performance.now() + this.clockOffsetMs;
    const elapsed = (serverNowMs - s.server_timestamp * 1000) * s.speed;
    return Math.max(0, s.position_ms + elapsed);
  }

  /** Sai do sincronismo da sala: pausa o áudio AQUI e para de aplicar o
   *  que chega pelo WebSocket. O estado continua sendo recebido e
   *  guardado — quem volta com `attachRoom()` cai no ponto certo. */
  detachRoom() {
    if (this.detached) return;
    this.detached = true;
    this._pause();
  }

  /** Volta pro sincronismo e pula pro ponto em que a sala está agora. */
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

    if (s.is_playing) {
      if (seek) this._seekTo(this.playbackTargetMs());
      this._play();
    } else {
      this._pause();
      this._seekTo(s.position_ms);
    }
  }

  /** Reaplica o estado atual — usado depois que o usuário libera o autoplay. */
  resync() {
    this._applyState();
  }

  // --- ações (o servidor valida a permissão) ---------------------------

  setSpeed(value) { this._send({ action: 'set_speed', value }); }
  setPitch(semitones) { this._send({ action: 'set_pitch', value: semitones }); }
  play() { this._send({ action: 'play' }); }
  pause() { this._send({ action: 'pause' }); }
  seek(positionMs) { this._send({ action: 'seek', position_ms: Math.round(positionMs) }); }
  changeTrack(trackId) { this._send({ action: 'change_track', track_id: trackId }); }
  requestControl() { this._send({ action: 'request_control' }); }
  grantControl(userId) { this._send({ action: 'grant_control', user_id: userId }); }
  releaseControl() { this._send({ action: 'release_control' }); }
  setShuffle(value) { this._send({ action: 'set_shuffle', value }); }
  reorderTracks(roomTrackIds) { this._send({ action: 'reorder_tracks', track_ids: roomTrackIds }); }

  // --- fila "a seguir" (separada da biblioteca da sala) ---------------
  upNextAdd(roomTrackId) { this._send({ action: 'up_next_add', room_track_id: roomTrackId }); }

  upNextRemove(entryId) { this._send({ action: 'up_next_remove', entry_id: entryId }); }

  upNextClear() { this._send({ action: 'up_next_clear' }); }

  /** Toca um efeito pra sala inteira. Só o host tem permissão — o servidor
   *  recusa de qualquer outro. */
  playEffect(effectId) { this._send({ action: 'play_effect', effect: effectId }); }
  removeTrack(roomTrackId) { this._send({ action: 'remove_track', room_track_id: roomTrackId }); }
  requestRemoveTrack(roomTrackId) { this._send({ action: 'request_remove_track', room_track_id: roomTrackId }); }
  respondRemoveTrack(requestToken, accepted) {
    this._send({ action: 'respond_remove_track', request_token: requestToken, accepted });
  }
  clearQueue() { this._send({ action: 'clear_queue' }); }

  // --- aplicação no <audio> --------------------------------------------

  /** Varispeed: o tom acompanha a velocidade, como numa fita.
   *
   *  Faz parte do estado compartilhado, inclusive no snapshot de entrada.
   *
   *  E é a melhor qualidade possível de propósito: quem faz o
   *  reamostramento é o próprio navegador (`preservesPitch = false`), sem
   *  passar pelo vocoder. Nenhum algoritmo de time-stretch chega perto de
   *  simplesmente tocar mais rápido. */
  setVarispeed(ligado) {
    this._send({ action: 'set_varispeed', value: !!ligado });
  }

  /** Quantos semitons a velocidade atual desloca o tom em varispeed.
   *  Dobrar a velocidade sobe uma oitava. */
  varispeedSemitones() {
    const velocidade = this.state.speed || 1;
    return this.varispeed ? 12 * Math.log2(velocidade) : 0;
  }

  _setSpeed(value) {
    if (!isFinite(value) || value <= 0) return;
    if (Math.abs(this.audioEl.playbackRate - value) > 0.0001) this.audioEl.playbackRate = value;

    // Em varispeed é o contrário do normal: DEIXA o tom subir junto.
    // (nomes com prefixo pro Safari/Firefox antigos)
    const preserva = !this.varispeed;
    if (this.audioEl.preservesPitch !== preserva) this.audioEl.preservesPitch = preserva;
    if (this.audioEl.webkitPreservesPitch !== preserva) this.audioEl.webkitPreservesPitch = preserva;
    if (this.audioEl.mozPreservesPitch !== preserva) this.audioEl.mozPreservesPitch = preserva;
  }

  _setPitch(semitones) {
    const valor = Number(semitones) || 0;

    // Com varispeed ligado o tom já vem da velocidade, pelo caminho do
    // navegador. Empilhar o vocoder por cima seria processar duas vezes o
    // que já está certo — e perder qualidade à toa.
    if (this.varispeed) {
      this._routePitch(false);
      this.pitchApplied = false;
      return;
    }

    // worklet ainda carregando: guarda e aplica quando ficar pronto
    if (!this.pitchNode) {
      this._pendingPitch = valor;
      this.pitchApplied = false;
      return;
    }

    const ligado = Math.abs(valor) >= 0.01;
    if (ligado) {
      this._ensureProcessedOutput();
      // 12 semitons = uma oitava = o dobro da frequência
      this.pitchNode.parameters.get('pitchRatio').value = Math.pow(2, valor / 12);
    }
    this._routePitch(ligado);
    this.pitchApplied = ligado;
  }

  _seekTo(ms) {
    const target = Math.max(0, ms / 1000);
    const dur = this.audioEl.duration;

    if (!dur || isNaN(dur)) {
      // ainda sem metadados: guarda e aplica no loadedmetadata. Antes isso
      // era descartado e quem entrava no meio começava do 0:00.
      this._pendingSeekMs = ms;
      return;
    }

    const clamped = Math.min(target, Math.max(0, dur - 0.05));
    if (Math.abs(this.audioEl.currentTime - clamped) > SARAU_SYNC.SEEK_TOLERANCE_S) {
      try { this.audioEl.currentTime = clamped; } catch (e) { /* ignora */ }
      this._settleUntil = performance.now() + SARAU_SYNC.SETTLE_MS;
      this._nextAutomaticSeekAt = performance.now() + SARAU_SYNC.HARD_SEEK_COOLDOWN_MS;
      this._driftSamples = 0;
    }
    this._pendingSeekMs = null;
  }

  _applyPendingSeek() {
    if (this._pendingSeekMs === null || this.detached) return;
    // recalcula: a faixa continuou "andando" no servidor enquanto carregava
    const ms = this.state.is_playing ? this.playbackTargetMs() : this._pendingSeekMs;
    this._pendingSeekMs = null;
    this._seekTo(ms);
    if (this.state.is_playing) this._play();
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
        // política de autoplay: só um gesto do usuário libera o som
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

  // --- monitor de deriva -----------------------------------------------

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
      // fora do sincronismo, "deriva" não existe: o áudio local está
      // pausado de propósito e corrigi-lo seria voltar a arrastar a faixa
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
      if (dur && expected > dur) return; // faixa já acabou: o 'ended' cuida

      const drift = expected - this.audioEl.currentTime;
      this.driftMs = drift * 1000;
      if (Math.abs(drift) <= SARAU_SYNC.DRIFT_TOLERANCE_S) {
        this._failedCorrections = 0;
        this._driftSamples = 0;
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

      // Nunca usar playbackRate para perseguir o relógio. No Safari/iOS,
      // até pequenas alterações podem interromper o decoder (WebKit 163433).
      // A taxa pertence aos controles do host; o monitor só corrige desvios
      // grandes e persistentes, com buffer e cooldown.
      const canSeek = Math.abs(drift) >= SARAU_SYNC.HARD_SEEK_S
        && performance.now() >= (this._nextAutomaticSeekAt || 0)
        && this._hasBufferedAudio(expected) && !this.seekUnsupported;
      if (!canSeek) return;

      // Corrigir a deriva pressupõe que dá pra buscar. Se a mídia vem sem
      // suporte a `Range`, cada correção joga o áudio de volta pro 0 e a
      // deriva reaparece — o loop que fazia a faixa reiniciar sem parar.
      // Três tentativas seguidas sem sucesso e desistimos, avisando uma vez.
      if (this.seekUnsupported) return;

      // Conta falhas apenas se o seek anterior não convergiu. Uma pausa
      // de buffer ou novo desvio depois de um seek bem-sucedido não é falha.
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

  /** Fecha tudo (usado ao sair da página). */
  destroy() {
    this._closedByUs = true;
    clearInterval(this._driftTimer);
    clearTimeout(this._reconnectTimer);
    clearTimeout(this._outputRealignTimer);
    this._stopClockLoop();
    try { this.socket && this.socket.close(); } catch (e) { /* ignora */ }
    try { this.audioEl.pause(); } catch (e) { /* ignora */ }
    // o processor do pitch roda na thread de áudio e sobreviveria à saída
    // da sala, moendo silêncio até o contexto morrer
    try {
      if (this.pitchNode) {
        this.pitchNode.port.postMessage('stop');
        this.pitchNode.disconnect();
      }
    } catch (e) { /* ignora */ }
  }
}

if (typeof window !== 'undefined') window.SarauPlayer = SarauPlayer;

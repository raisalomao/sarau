const STUDIO_BASE_ID = 'base';
const STUDIO_PEAKS = 420;
const STUDIO_ARRANQUE_S = 0.08;
const STUDIO_LOOP_MINIMO_S = 0.2;

const STUDIO_MAX_CAMADAS = 5;

const studio = {
  trackId: null,
  canEdit: false,
  settings: null,
  layers: [],
  selected: STUDIO_BASE_ID,
  baseBuffer: null,
  basePeaks: null,
  baseDurationMs: 0,

  playing: false,
  position: 0,
  sources: [],
  master: null,
  esticador: null,
  esperandoEsticador: false,
  esticandoAgora: false,
  startCtxTime: 0,
  startAt: 0,
  quadro: null,

  selection: null,

  recording: false,
  recorder: null,
  recordAnalyser: null,
  recordPeaks: [],
  recordOffsetMs: 0,
  recordStartedAt: 0,

  sujo: false,
  salvando: false,
  apagadas: [],
};

const studioBuffers = new Map();
const studioImpulsos = new Map();
const studioCanais = new Map();

async function studioDecodifica(url) {
  if (!url) return null;
  if (studioBuffers.has(url)) return studioBuffers.get(url);

  const pedido = (async () => {
    const resp = await fetch(url, { signal: AbortSignal.timeout(120000) });
    if (!resp.ok) return null;
    return player.audioContext.decodeAudioData(await resp.arrayBuffer());
  })().catch(() => null);

  studioBuffers.set(url, pedido);
  const buffer = await pedido;
  if (buffer) studioBuffers.set(url, buffer); else studioBuffers.delete(url);
  let bytes = 0;
  for (const value of studioBuffers.values()) bytes += (value.length || 0) * (value.numberOfChannels || 0) * 4;
  for (const [key, value] of studioBuffers) {
    if (bytes <= 96 * 1024 * 1024) break;
    if (!value.length) continue;
    studioBuffers.delete(key);
    bytes -= value.length * value.numberOfChannels * 4;
  }
  return buffer;
}

function studioPicos(buffer, quantos = STUDIO_PEAKS) {
  if (!buffer) return null;
  const dados = buffer.getChannelData(0);
  if (!dados.length) return null;

  const bloco = Math.max(1, Math.floor(dados.length / quantos));
  const passo = Math.max(1, Math.floor(bloco / 220));
  const picos = new Array(quantos);
  let maior = 0;

  for (let i = 0; i < quantos; i++) {
    const de = i * bloco;
    const ate = Math.min(de + bloco, dados.length);
    let pico = 0;
    for (let j = de; j < ate; j += passo) {
      const v = dados[j] < 0 ? -dados[j] : dados[j];
      if (v > pico) pico = v;
    }
    picos[i] = pico;
    if (pico > maior) maior = pico;
  }
  if (maior <= 0) return null;
  return picos.map((v) => v / maior);
}

function studioClips() {
  const lista = [{
    id: STUDIO_BASE_ID,
    name: 'Faixa original',
    buffer: studio.baseBuffer,
    peaks: studio.basePeaks,
    offset_ms: 0,
    settings: studio.settings ? studio.settings.base : null,
  }];
  studio.layers.forEach((camada) => lista.push(camada));
  return lista;
}

function studioClip(id) {
  return studioClips().find((c) => String(c.id) === String(id)) || null;
}

function studioSelecionado() {
  return studioClip(studio.selected) || studioClip(STUDIO_BASE_ID);
}

function studioDuracaoDoClip(clip) {
  if (!clip) return 0;
  if (clip.buffer) return clip.buffer.duration * 1000;
  return clip.duration_ms || (clip.id === STUDIO_BASE_ID ? studio.baseDurationMs : 0);
}

function studioTempoEditado(clip, segundos) {
  const dur = studioDuracaoDoClip(clip) / 1000;
  const pos = Math.max(0, Math.min(dur, segundos));
  return pos - (clip.settings?.joined_cuts || []).reduce((total, corte) => {
    const de = Math.max(0, corte.start_ms / 1000);
    const ate = Math.min(dur, corte.end_ms / 1000);
    return total + Math.max(0, Math.min(pos, ate) - de);
  }, 0);
}

function studioDuracaoEditada(clip) {
  return studioTempoEditado(clip, studioDuracaoDoClip(clip) / 1000) * 1000;
}

function studioTempoOriginal(clip, segundos) {
  let pos = Math.max(0, segundos);
  for (const corte of clip.settings?.joined_cuts || []) {
    const de = Math.max(0, corte.start_ms / 1000);
    const ate = Math.min(studioDuracaoDoClip(clip) / 1000, corte.end_ms / 1000);
    if (pos < de) break;
    pos += Math.max(0, ate - de);
  }
  return Math.min(studioDuracaoDoClip(clip) / 1000, pos);
}

function studioPodeJuntar(clip) {
  if (!clip?.settings) return false;
  const unido = studioDuracaoDoClip(clip) - studioDuracaoEditada(clip);
  const dur = studioDuracaoDoClip(clip);
  const cortado = (clip.settings.cuts || []).reduce((total, c) =>
    total + Math.max(0, Math.min(dur, c.end_ms) - Math.max(0, c.start_ms)), 0);
  return cortado > unido + 1;
}

function studioSegmentos(clip) {
  const dur = studioDuracaoDoClip(clip) / 1000;
  if (!dur) return [];

  const cortes = ((clip.settings && clip.settings.cuts) || [])
    .map((c) => [Math.max(0, c.start_ms / 1000), Math.min(dur, c.end_ms / 1000)])
    .filter(([de, ate]) => ate > de)
    .sort((a, b) => a[0] - b[0]);

  const partes = [];
  let cursor = 0;
  cortes.forEach(([de, ate]) => {
    if (de > cursor) partes.push({ de: cursor, ate: Math.min(de, dur) });
    cursor = Math.max(cursor, ate);
  });
  if (cursor < dur) partes.push({ de: cursor, ate: dur });
  return partes.filter((p) => p.ate - p.de > 0.005).map((p) => ({
    ...p, inicio: studioTempoEditado(clip, p.de), fim: studioTempoEditado(clip, p.ate),
  }));
}

function studioDuracao() {
  let fim = 0;
  studioClips().forEach((clip) => {
    fim = Math.max(fim, (clip.offset_ms || 0) / 1000 + studioDuracaoEditada(clip) / 1000);
  });
  if (studio.recording) fim = Math.max(fim, studioPosicao());
  return fim;
}

function studioCorta(clip, deMs, ateMs) {
  if (!clip || !clip.settings) return false;
  const inicio = Math.min(deMs, ateMs) / 1000;
  const final = Math.max(deMs, ateMs) / 1000;
  const trechos = studioSegmentos(clip).filter(p => final > p.inicio && inicio < p.fim);
  if (!trechos.length) return false;
  const primeiro = trechos[0], ultimo = trechos[trechos.length - 1];
  deMs = (primeiro.de + Math.max(0, inicio - primeiro.inicio)) * 1000;
  ateMs = (ultimo.de + Math.min(ultimo.fim - ultimo.inicio, final - ultimo.inicio)) * 1000;
  const dur = studioDuracaoDoClip(clip);
  const de = Math.max(0, Math.min(dur, Math.round(Math.min(deMs, ateMs))));
  const ate = Math.max(0, Math.min(dur, Math.round(Math.max(deMs, ateMs))));
  if (ate - de < 10) return false;

  const cortes = (clip.settings.cuts || []).concat([{ start_ms: de, end_ms: ate }]);
  cortes.sort((a, b) => a.start_ms - b.start_ms);

  const fundidos = [];
  cortes.forEach((corte) => {
    const ultimo = fundidos[fundidos.length - 1];
    if (ultimo && corte.start_ms <= ultimo.end_ms) {
      ultimo.end_ms = Math.max(ultimo.end_ms, corte.end_ms);
    } else {
      fundidos.push({ start_ms: corte.start_ms, end_ms: corte.end_ms });
    }
  });

  clip.settings.cuts = fundidos;
  return true;
}

function studioVelocidade() {
  return (studio.settings && studio.settings.speed) || 1;
}

function studioSemitonsDaVelocidade() {
  return 12 * Math.log2(studioVelocidade() || 1);
}

function studioTom() {
  if (!studio.settings) return 0;
  return studio.settings.varispeed
    ? studioSemitonsDaVelocidade()
    : (studio.settings.pitch_semitones || 0);
}

function studioAplicaTom() {
  const ctx = player.audioContext;
  const master = studioMaster();
  const razao = Math.pow(2, (studio.settings ? studio.settings.pitch_semitones || 0 : 0) / 12)
    / (studio.settings && studio.settings.varispeed ? 1 : studioVelocidade());
  const precisa = Math.abs(razao - 1) > 0.001;

  if (precisa && !studio.esticador) {
    try {
      studio.esticador = new AudioWorkletNode(ctx, 'sarau-time-stretch', {
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
      });
    } catch (e) {
      studio.esticador = null;
      if (player.stretchPronto && player.stretchOk !== false && !studio.esperandoEsticador) {
        studio.esperandoEsticador = true;
        player.stretchPronto.then(() => {
          studio.esperandoEsticador = false;
          if (player.stretchOk) studioAplicaTom();
        });
      }
    }
  }

  master.disconnect();
  const estavaEsticando = studio.esticandoAgora;
  studio.esticandoAgora = !!(precisa && studio.esticador);
  if (precisa && studio.esticador) {
    studio.esticador.parameters.get('pitchRatio').value = razao;
    master.connect(studio.esticador);
    try { studio.esticador.disconnect(); } catch (e) {  }
    studio.esticador.connect(ctx.destination);
  } else {
    if (studio.esticador) {
      try { studio.esticador.disconnect(); } catch (e) {  }
    }
    master.connect(ctx.destination);
  }
  if (estavaEsticando !== studio.esticandoAgora && typeof studioReiniciaMetronomo === 'function') {
    studioReiniciaMetronomo();
  }
}

function studioMudaVelocidade(nova) {
  if (!studio.settings) return;
  const ctx = player.audioContext;
  const agora = studioPosicao();
  studio.settings.speed = nova;

  if (studio.playing) {
    studio.startAt = agora;
    studio.startCtxTime = ctx.currentTime;
    const pendentes = [];
    studio.sources.forEach((item) => {
      if (item.inicioCtx > ctx.currentTime + 0.02) {
        try { item.fonte.stop(); } catch (e) {  }
        pendentes.push(item);
      } else {
        item.fonte.playbackRate.value = nova;
      }
    });
    studio.sources = studio.sources.filter((item) => !pendentes.includes(item));
    pendentes.forEach((item) => studioAgenda(item.clip, item.parte, ctx.currentTime, agora));
  }
  studioAplicaTom();
  if (typeof studioReiniciaMetronomo === 'function') studioReiniciaMetronomo();
}

function studioMaster() {
  if (!studio.master) {
    studio.master = player.audioContext.createGain();
    studio.master.connect(player.audioContext.destination);
  }
  return studio.master;
}

function studioImpulso(tamanho, abafamento, contexto, largura = 100) {
  const ctx = contexto || player.audioContext;
  const abertura = Math.round(Math.max(0, Math.min(100, largura)) / 5) * 5;
  const chave = `${ctx.sampleRate}:${Math.round(tamanho / 5) * 5}:${Math.round(abafamento / 5) * 5}:${abertura}`;
  if (studioImpulsos.has(chave)) return studioImpulsos.get(chave);

  const segundos = 0.25 + (Math.max(0, Math.min(100, tamanho)) / 100) * 3.75;
  const amostras = Math.max(1, Math.floor(ctx.sampleRate * segundos));
  const buffer = ctx.createBuffer(2, amostras, ctx.sampleRate);
  const suavizacao = 0.05 + (Math.max(0, Math.min(100, abafamento)) / 100) * 0.9;

  const proprio = Math.sqrt(abertura / 100);
  const comum = Math.sqrt(1 - abertura / 100);
  const esquerda = buffer.getChannelData(0);
  const direita = buffer.getChannelData(1);
  let anteriorE = 0;
  let anteriorD = 0;
  for (let i = 0; i < amostras; i++) {
    const meio = Math.random() * 2 - 1;
    const ruidoE = comum * meio + proprio * (Math.random() * 2 - 1);
    const ruidoD = comum * meio + proprio * (Math.random() * 2 - 1);
    const queda = Math.pow(1 - i / amostras, 2.4);
    anteriorE += suavizacao * (ruidoE - anteriorE);
    anteriorD += suavizacao * (ruidoD - anteriorD);
    esquerda[i] = anteriorE * queda;
    direita[i] = anteriorD * queda;
  }

  studioImpulsos.set(chave, buffer);
  return buffer;
}

function studioMontaCanal(ctx, destino, ajustes) {
  const canal = {
    entrada: ctx.createGain(),
    saida: ctx.createGain(),
    eq: {},
    delaySend: ctx.createGain(),
    delay: ctx.createDelay(2),
    retorno: ctx.createGain(),
    reverbSend: ctx.createGain(),
    preDelay: ctx.createDelay(1),
    convolver: ctx.createConvolver(),
    analyser: ctx.createAnalyser ? ctx.createAnalyser() : null,
    irChave: null,
  };

  let anterior = canal.entrada;
  SARAU_EQ_BANDAS.forEach((banda) => {
    const filtro = ctx.createBiquadFilter();
    filtro.type = banda.tipo;
    filtro.frequency.value = banda.hz;
    if (banda.q) filtro.Q.value = banda.q;
    anterior.connect(filtro);
    anterior = filtro;
    canal.eq[banda.id] = filtro;
  });
  anterior.connect(canal.saida);

  canal.saida.connect(destino);
  canal.saida.connect(canal.delaySend);
  canal.delaySend.connect(canal.delay);
  canal.delay.connect(canal.retorno);
  canal.retorno.connect(canal.delay);
  canal.delay.connect(destino);
  canal.saida.connect(canal.reverbSend);
  canal.reverbSend.connect(canal.preDelay);
  canal.preDelay.connect(canal.convolver);
  canal.convolver.connect(destino);

  if (canal.analyser) {
    canal.analyser.fftSize = 2048;
    canal.analyser.smoothingTimeConstant = 0.75;
    canal.saida.connect(canal.analyser);
  }

  canal.delaySend.gain.value = 0;
  canal.reverbSend.gain.value = 0;
  studioEscreveCanal(canal, ajustes, ctx, 0);
  return canal;
}

function studioEscreveCanal(canal, ajustes, ctx, rampa) {
  if (!canal || !ajustes) return;
  const agora = ctx.currentTime;
  const escreve = (param, valor) => {
    if (rampa) param.setTargetAtTime(valor, agora, rampa);
    else param.value = valor;
  };

  const fx = ajustes.fx || {};
  const delay = fx.delay || {};
  const reverb = fx.reverb || {};
  const eq = ajustes.eq || {};
  const eqHz = ajustes.eq_hz || {};

  const ganho = ajustes.muted ? 0 : (ajustes.gain == null ? 1 : ajustes.gain);
  escreve(canal.entrada.gain, ganho);

  SARAU_EQ_BANDAS.forEach((banda) => {
    escreve(canal.eq[banda.id].gain, ajustes.eq_bypass ? 0 : (eq[banda.id] || 0));
    escreve(canal.eq[banda.id].frequency, eqHz[banda.id] || banda.hz);
  });

  escreve(canal.delaySend.gain, delay.enabled ? (delay.mix || 0) / 100 : 0);
  escreve(canal.delay.delayTime, Math.min(2, (delay.time_ms || 320) / 1000));
  escreve(canal.retorno.gain, Math.min(0.9, (delay.feedback || 0) / 100));
  escreve(canal.reverbSend.gain, reverb.enabled ? (reverb.mix || 0) / 100 : 0);

  const tamanho = reverb.size == null ? 45 : reverb.size;
  const abafamento = reverb.damping == null ? 50 : reverb.damping;
  const largura = reverb.width == null ? 80 : reverb.width;
  escreve(canal.preDelay.delayTime, Math.min(0.2, (reverb.pre_delay_ms == null ? 20 : reverb.pre_delay_ms) / 1000));
  const chaveIR = `${Math.round(tamanho / 5) * 5}:${Math.round(abafamento / 5) * 5}:${Math.round(largura / 5) * 5}`;
  if (canal.irChave !== chaveIR) {
    canal.irChave = chaveIR;
    canal.convolver.buffer = studioImpulso(tamanho, abafamento, ctx, largura);
  }
}

function studioCanal(clip) {
  const chave = String(clip.id);
  if (studioCanais.has(chave)) return studioCanais.get(chave);

  const canal = studioMontaCanal(player.audioContext, studioMaster(), clip.settings);
  studioCanais.set(chave, canal);
  return canal;
}

function studioAplicaCanal(clip) {
  const canal = studioCanais.get(String(clip.id));
  if (canal) studioEscreveCanal(canal, clip.settings, player.audioContext, 0.02);
}

function studioAplicaCanais() {
  studioClips().forEach((clip) => {
    if (clip.settings) studioCanal(clip);
    studioAplicaCanal(clip);
  });
  studioAplicaTom();
}

function studioDescartaCanais() {
  studioCanais.forEach((canal) => {
    Object.values(canal).forEach((no) => {
      if (no && typeof no.disconnect === 'function') {
        try { no.disconnect(); } catch (e) {  }
      }
    });
    Object.values(canal.eq || {}).forEach((filtro) => {
      try { filtro.disconnect(); } catch (e) {  }
    });
  });
  studioCanais.clear();
}

function studioParaFontes() {
  studio.sources.forEach((item) => {
    try { item.fonte.onended = null; item.fonte.stop(); } catch (e) {  }
  });
  studio.sources = [];
}

function studioPosicao() {
  if (!studio.playing) return studio.position;
  return studio.startAt
    + (player.audioContext.currentTime - studio.startCtxTime) * studioVelocidade();
}

function studioAgenda(clip, parte, t0, inicio) {
  if (!clip.buffer || !clip.settings) return;
  const ctx = player.audioContext;
  const velocidade = studioVelocidade();
  const entra = (clip.offset_ms || 0) / 1000;
  const comeca = entra + parte.inicio;
  const acaba = entra + parte.fim;
  if (inicio >= acaba) return;

  const quando = t0 + Math.max(0, comeca - inicio) / velocidade;
  const dentro = parte.de + Math.max(0, inicio - comeca);
  const duracao = parte.ate - dentro;
  if (duracao <= 0.01) return;

  const fonte = ctx.createBufferSource();
  fonte.buffer = clip.buffer;
  fonte.playbackRate.value = velocidade;
  fonte.connect(studioCanal(clip).entrada);
  try { fonte.start(quando, dentro, duracao); } catch (e) { return; }
  studio.sources.push({ fonte, clip, parte, inicioCtx: quando });
}

function studioTocar(de) {
  if (!studio.settings) return;
  player.resumeContext();
  studioParaFontes();

  const ctx = player.audioContext;
  const total = studioDuracao();
  const inicio = Math.max(0, Math.min(total, de == null ? studio.position : de));
  const t0 = ctx.currentTime + STUDIO_ARRANQUE_S;

  studioAplicaTom();
  studioClips().forEach((clip) => {
    studioSegmentos(clip).forEach((parte) => studioAgenda(clip, parte, t0, inicio));
  });

  studio.playing = true;
  studio.startCtxTime = t0;
  studio.startAt = inicio;
  studio.position = inicio;
  if (typeof studioReiniciaMetronomo === 'function') studioReiniciaMetronomo();
  studioRelogio();
  studioPintaTransporte();
}

function studioPausar() {
  if (!studio.playing) return;
  studio.position = Math.max(0, Math.min(studioDuracao(), studioPosicao()));
  studio.playing = false;
  studioParaFontes();
  cancelAnimationFrame(studio.quadro);
  studio.quadro = null;
  studioPintaTransporte();
  studioDesenha();
}

function studioReagenda() {
  if (studio.playing) studioTocar(studioPosicao());
}

function studioRelogio() {
  cancelAnimationFrame(studio.quadro);
  studio.quadro = requestAnimationFrame(function passo() {
    if (!studio.playing && !studio.recording) return;
    const pos = studioPosicao();
    const total = studioDuracao();

    if (studio.recording) studioColhePico();

    if (studio.playing && pos >= total && !studio.recording) {
      if (total > STUDIO_LOOP_MINIMO_S) {
        studioTocar(0);
        return;
      }
      studio.playing = false;
      studio.position = 0;
      studioParaFontes();
      studioPintaTransporte();
      studioDesenha();
      return;
    }

    studio.position = Math.min(pos, total);
    studioDesenha();
    studio.quadro = requestAnimationFrame(passo);
  });
}

function studioSeek(segundos) {
  const total = studioDuracao();
  const alvo = Math.max(0, Math.min(total, segundos));
  if (studio.playing) {
    studioTocar(alvo);
  } else {
    studio.position = alvo;
    studioDesenha();
  }
}

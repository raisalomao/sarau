/* =========================================================================
 * Studio: gravar por cima da faixa, cortar trechos e aplicar efeitos por
 * camada.
 *
 * O motor: buffers, cortes, o caminho de áudio de cada camada e o
 * transporte. O microfone, o servidor e a mistura final estão em
 * `room/studio/session.js`; o painel, em `room/studio/timeline.js` (onda e transporte),
 * `room/studio/mixer.js` (camadas, efeitos, salvar) e `room/studio/equalizer.js` (o
 * equalizador da camada).
 *
 * Cinco decisões que explicam o resto do arquivo:
 *
 *  1. **O arquivo original só muda quando se salva.** Até lá o que se
 *     edita é uma *receita* (cortes, ganho, EQ, efeitos) sobre a qual as
 *     gravações entram como CAMADAS. "Salvar" mistura tudo e regrava a
 *     faixa da sala (ver `studioRenderiza`).
 *  2. **Cada camada tem o seu próprio caminho de áudio**, montado UMA vez
 *     e vivo enquanto a faixa está aberta. É isso que faz arrastar um
 *     slider mudar o som sem parar a música: o que muda é o valor de um
 *     nó que já está tocando, não o grafo.
 *  3. **Cortar deixa silêncio; juntar remove esse intervalo.** A receita
 *     guarda separadamente os cortes e os espaços unidos de cada camada.
 *  4. **A linha do tempo é musical, não de relógio.** Posições e cortes
 *     estão em segundos do material; a velocidade só aparece na hora de
 *     traduzir isso pro relógio do AudioContext (dividir por `speed`).
 *  5. **Speed e Pitch são da MISTURA**, não da camada: é o que vai pro
 *     arquivo quando se salva. Com varispeed, o tom vem da velocidade;
 *     sem ele, o esticador de tempo (WSOLA, em
 *     `static/js/audio/worklets/time_stretch.js`) desfaz o que a velocidade fez e
 *     aplica o tom pedido. É o mesmo tipo de algoritmo que o navegador usa
 *     no `preservesPitch` do <audio> — daí o Speed daqui soar como o de
 *     "Personalizar", e não metálico como soava com o phase vocoder.
 *
 * Parte da sala (static/js/room/). Os arquivos compartilham escopo e são
 * carregados na ordem definida em rooms/partials/room/_scripts.html — a
 * ordem importa: cada um usa o que os anteriores declararam.
 * ====================================================================== */

const STUDIO_BASE_ID = 'base';        // a faixa original, na lista de camadas
const STUDIO_PEAKS = 420;             // resolução da onda desenhada
const STUDIO_ARRANQUE_S = 0.08;       // folga pra agendar tudo no mesmo instante
const STUDIO_LOOP_MINIMO_S = 0.2;     // abaixo disto o loop viraria um zumbido

// Teto de camadas CONTANDO a faixa original: a base mais quatro gravações.
// É um limite de produto, não técnico: a lista de camadas rola por dentro
// e a mistura continua legível de ouvido.
const STUDIO_MAX_CAMADAS = 5;

// As bandas do equalizador da camada são as MESMAS do equalizador da sala:
// a lista é uma só (`SARAU_EQ_BANDAS`, em static/js/audio/player.js) e os dois lados
// montam os filtros a partir dela. É o que faz a curva daqui e a de lá
// quererem dizer a mesma coisa — e o que impede uma banda de mudar num
// lugar e ficar parada no outro.

const studio = {
  trackId: null,
  canEdit: false,
  settings: null,        // mesmo formato de rooms/studio.py::sanitize_session
  layers: [],            // camadas (as gravadas nesta sessão têm .blob)
  selected: STUDIO_BASE_ID,
  baseBuffer: null,
  basePeaks: null,
  baseDurationMs: 0,

  // transporte (posição em segundos MUSICAIS — ver decisão 4)
  playing: false,
  position: 0,
  sources: [],           // {fonte, clip, parte, inicioCtx}
  master: null,
  // o esticador de tempo (WSOLA) da MISTURA: é ele que devolve o tom que a
  // velocidade subiu, e é o motor do Speed daqui (ver studioAplicaTom)
  esticador: null,
  esperandoEsticador: false,
  // o esticador está NO CAMINHO agora? (ele continua existindo depois de
  // sair do grafo, e quem precisa saber — o metrônomo, que compensa a
  // latência dele — precisa saber do caminho, não do objeto)
  esticandoAgora: false,
  startCtxTime: 0,
  startAt: 0,
  quadro: null,

  // seleção feita com o mouse em cima da onda (em segundos da linha do
  // tempo). É ela que o Delete apaga.
  selection: null,

  // gravação
  recording: false,
  recorder: null,
  recordAnalyser: null,
  recordPeaks: [],       // picos coletados quadro a quadro, pra onda ao vivo
  recordOffsetMs: 0,
  recordStartedAt: 0,

  sujo: false,           // há mudança não salva?
  salvando: false,       // "Salvar" em curso (ver studio_state.js)
  apagadas: [],          // ids de camadas do servidor marcadas pra apagar
};

const studioBuffers = new Map();      // url -> AudioBuffer
const studioImpulsos = new Map();     // 'tamanho:abafamento' -> AudioBuffer
const studioCanais = new Map();       // id da camada -> nós de áudio vivos

// ---------------------------------------------------------------------
// buffers e picos
// ---------------------------------------------------------------------

async function studioDecodifica(url) {
  if (!url) return null;
  if (studioBuffers.has(url)) return studioBuffers.get(url);

  const pedido = (async () => {
    const resp = await fetch(url, { signal: AbortSignal.timeout(120000) });
    if (!resp.ok) return null;
    return player.audioContext.decodeAudioData(await resp.arrayBuffer());
  })().catch(() => null);

  // guarda a PROMESSA: dois pedidos da mesma camada não baixam duas vezes
  studioBuffers.set(url, pedido);
  const buffer = await pedido;
  if (buffer) studioBuffers.set(url, buffer); else studioBuffers.delete(url);
  // Active clips own their buffers. Bound only the reusable cache, so
  // visiting many tracks cannot retain an entire room of decoded PCM.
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

/** Picos normalizados (0..1) de um buffer já decodificado. Mesmo formato
 *  dos picos da fila, pra onda do Studio e a do tocador combinarem. */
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

// ---------------------------------------------------------------------
// camadas, cortes e linha do tempo
// ---------------------------------------------------------------------

/** A base e as camadas na MESMA forma, pra quem toca não precisar saber
 *  qual é qual: id, nome, buffer, onde entra e os ajustes. */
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

/** Converte uma posição do arquivo original para a linha do tempo editada. */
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

/** Inversa à direita: na emenda, o cursor aponta para o próximo trecho. */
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

/** O que SOBRA de um clip depois dos cortes: os intervalos entre eles, em
 *  segundos e já em ordem. É o que o transporte agenda e o que a onda
 *  desenha "cheio" — o resto nem aparece. */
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

/** Quanto tempo a linha do tempo inteira ocupa: a base mais a camada que
 *  termina mais tarde (uma gravação pode passar do fim da faixa). */
function studioDuracao() {
  let fim = 0;
  studioClips().forEach((clip) => {
    fim = Math.max(fim, (clip.offset_ms || 0) / 1000 + studioDuracaoEditada(clip) / 1000);
  });
  if (studio.recording) fim = Math.max(fim, studioPosicao());
  return fim;
}

/** Apaga um trecho da camada (o Delete depois de selecionar com o mouse).
 *  Recebe milissegundos DENTRO do clip, não da linha do tempo. */
function studioCorta(clip, deMs, ateMs) {
  if (!clip || !clip.settings) return false;
  // Os gestos usam a linha editada; os cortes persistidos usam o arquivo.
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

  // funde o que se toca: dois cortes encostados são um corte só, e é assim
  // que o servidor vai guardar de qualquer jeito (ver sanitize_cuts)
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

// ---------------------------------------------------------------------
// velocidade e tom da mistura
// ---------------------------------------------------------------------

function studioVelocidade() {
  return (studio.settings && studio.settings.speed) || 1;
}

/** Quantos semitons a velocidade sozinha desloca. Dobrar a velocidade
 *  sobe uma oitava — é o que uma fita faz. */
function studioSemitonsDaVelocidade() {
  return 12 * Math.log2(studioVelocidade() || 1);
}

/** O tom que se ouve: em varispeed é o da velocidade; fora dele, o que o
 *  slider de Pitch pediu. */
function studioTom() {
  if (!studio.settings) return 0;
  return studio.settings.varispeed
    ? studioSemitonsDaVelocidade()
    : (studio.settings.pitch_semitones || 0);
}

/**
 * Liga (ou tira) o esticador de tempo na saída da mistura.
 *
 * Tocar um buffer mais rápido SEMPRE sobe o tom — é reamostragem. Com
 * varispeed, é justamente o que se quer, e o processador fica fora do
 * caminho. Sem varispeed, alguém tem de desfazer o deslocamento que a
 * velocidade causou e aplicar o tom pedido, tudo numa razão só:
 * 2^(tom/12) / velocidade.
 *
 * Quem faz isso é o WSOLA de `audio/worklets/time_stretch.js`, e NÃO o phase
 * vocoder que a sala usa no Pitch. Era o vocoder aqui que dava o "aspecto
 * metálico" do Speed do Studio: medido, ele erra o timbre em 6 a 15 dB e
 * enche de energia espúria justamente as velocidades que se usam (40% num
 * acorde a 1,1x), além de apagar transientes. O WSOLA é a mesma família de
 * algoritmo que o navegador usa no `preservesPitch` do <audio> — ou seja, é
 * o mesmo motor que faz o Speed de "Personalizar" soar limpo. Os números
 * estão no cabeçalho do worklet.
 */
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
      // O módulo carrega de forma assíncrona (ver player._loadStretchEngine).
      // Abrir o Studio e mexer no Speed no primeiro segundo caía aqui — e,
      // sem a segunda tentativa, o Studio ficava a sessão inteira tocando
      // acelerado COM o tom subido, que é justamente o que o controle
      // promete não fazer.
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
    try { studio.esticador.disconnect(); } catch (e) { /* já solto */ }
    studio.esticador.connect(ctx.destination);
  } else {
    if (studio.esticador) {
      try { studio.esticador.disconnect(); } catch (e) { /* já solto */ }
    }
    master.connect(ctx.destination);
  }
  if (estavaEsticando !== studio.esticandoAgora && typeof studioReiniciaMetronomo === 'function') {
    studioReiniciaMetronomo();
  }
}

/**
 * Velocidade nova SEM parar a música.
 *
 * Três passos: acerta o relógio (a posição de agora vira a nova
 * referência), muda o `playbackRate` do que já está soando, e reagenda só
 * o que AINDA NÃO começou — esse último estava marcado numa hora do
 * relógio calculada com a velocidade velha.
 */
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
        try { item.fonte.stop(); } catch (e) { /* nem começou */ }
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

// ---------------------------------------------------------------------
// caminho de áudio de cada camada (vivo, montado uma vez)
// ---------------------------------------------------------------------
//
//   fonte -> entrada(ganho) -> eq(3 bandas) -> saída -> master
//                                                    -> envio de delay  -> delay -> master
//                                                    -> envio de reverb -> convolver -> master
//
// Delay e reverb são ENVIOS, não série: o "mix" de cada um quer dizer
// "quanto disso se ouve", e ligar o reverb não muda o que o delay faz.
//
// O caminho é montado inteiro de uma vez e fica vivo enquanto a faixa está
// aberta — desligado quer dizer envio em zero, não nó ausente. É essa
// escolha que deixa qualquer slider mudar o som SEM reagendar nada: antes,
// mexer num controle remontava o grafo, e remontar o grafo é parar e
// recomeçar a música.

function studioMaster() {
  if (!studio.master) {
    studio.master = player.audioContext.createGain();
    studio.master.connect(player.audioContext.destination);
  }
  return studio.master;
}

/** Impulso sintético pro reverb: ruído com cauda que decai.
 *
 *  Nenhum arquivo de impulso pra baixar — `size` vira o tempo de cauda e
 *  `damping` faz o agudo morrer antes do grave (um filtro de um polo
 *  aplicado amostra por amostra), que é o que separa "sala pequena" de
 *  "igreja". */
function studioImpulso(tamanho, abafamento, contexto) {
  const ctx = contexto || player.audioContext;
  const chave = `${ctx.sampleRate}:${Math.round(tamanho / 5) * 5}:${Math.round(abafamento / 5) * 5}`;
  if (studioImpulsos.has(chave)) return studioImpulsos.get(chave);

  const segundos = 0.25 + (Math.max(0, Math.min(100, tamanho)) / 100) * 3.75;
  const amostras = Math.max(1, Math.floor(ctx.sampleRate * segundos));
  const buffer = ctx.createBuffer(2, amostras, ctx.sampleRate);
  // 0 = nada abafado (agudo inteiro), 1 = bem abafado
  const suavizacao = 0.05 + (Math.max(0, Math.min(100, abafamento)) / 100) * 0.9;

  for (let canal = 0; canal < 2; canal++) {
    const saida = buffer.getChannelData(canal);
    let anterior = 0;
    for (let i = 0; i < amostras; i++) {
      const ruido = Math.random() * 2 - 1;
      anterior += suavizacao * (ruido - anterior);
      saida[i] = anterior * Math.pow(1 - i / amostras, 2.4);
    }
  }

  studioImpulsos.set(chave, buffer);
  return buffer;
}

/** Monta o caminho de uma camada num contexto qualquer — o que toca aqui e
 *  o que vai pro arquivo na hora de salvar (OfflineAudioContext) usam
 *  ESTA função, pra o que se ouve e o que se grava não poderem divergir. */
function studioMontaCanal(ctx, destino, ajustes) {
  const canal = {
    entrada: ctx.createGain(),
    saida: ctx.createGain(),
    eq: {},
    delaySend: ctx.createGain(),
    delay: ctx.createDelay(2),
    retorno: ctx.createGain(),
    reverbSend: ctx.createGain(),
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
  canal.retorno.connect(canal.delay);     // as repetições
  canal.delay.connect(destino);
  canal.saida.connect(canal.reverbSend);
  canal.reverbSend.connect(canal.convolver);
  canal.convolver.connect(destino);

  if (canal.analyser) {
    // o espectro que o equalizador desenha é o DESTA camada, depois do EQ
    canal.analyser.fftSize = 2048;
    canal.analyser.smoothingTimeConstant = 0.75;
    canal.saida.connect(canal.analyser);
  }

  canal.delaySend.gain.value = 0;
  canal.reverbSend.gain.value = 0;
  studioEscreveCanal(canal, ajustes, ctx, 0);
  return canal;
}

/** Escreve os ajustes nos nós. `tempo`/`rampa` existem porque na prévia a
 *  mudança é suave (senão estala a cada pixel arrastado) e na renderização
 *  o valor precisa valer desde a amostra zero. */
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

  // Em bypass o ganho vai a zero e a curva fica reta, mas o AJUSTE continua
  // guardado — é o que volta quando o bypass sai, e é o que precisa entrar
  // no arquivo se a pessoa salvar com o bypass ligado por engano... ou
  // melhor: se o bypass está ligado, ele vale TAMBÉM na renderização, senão
  // o arquivo sairia diferente do que se estava ouvindo.
  SARAU_EQ_BANDAS.forEach((banda) => {
    escreve(canal.eq[banda.id].gain, ajustes.eq_bypass ? 0 : (eq[banda.id] || 0));
    // a frequência também é ajuste da camada (a bolinha passeia pelo eixo);
    // sem valor guardado, vale a de fábrica — é o que mantém uma camada
    // salva antes disso soando igual ao que soava
    escreve(canal.eq[banda.id].frequency, eqHz[banda.id] || banda.hz);
  });

  escreve(canal.delaySend.gain, delay.enabled ? (delay.mix || 0) / 100 : 0);
  escreve(canal.delay.delayTime, Math.min(2, (delay.time_ms || 320) / 1000));
  escreve(canal.retorno.gain, Math.min(0.9, (delay.feedback || 0) / 100));
  escreve(canal.reverbSend.gain, reverb.enabled ? (reverb.mix || 0) / 100 : 0);

  // o impulso é caro de gerar: só refaz quando o par (tamanho, abafamento)
  // muda de fato, e em passos de 5% — arrastar o slider geraria um buffer
  // de segundos de ruído a cada pixel
  const tamanho = reverb.size == null ? 45 : reverb.size;
  const abafamento = reverb.damping == null ? 50 : reverb.damping;
  const chaveIR = `${Math.round(tamanho / 5) * 5}:${Math.round(abafamento / 5) * 5}`;
  if (canal.irChave !== chaveIR) {
    canal.irChave = chaveIR;
    canal.convolver.buffer = studioImpulso(tamanho, abafamento, ctx);
  }
}

/** Os nós vivos de uma camada. Cria na primeira vez e reusa depois. */
function studioCanal(clip) {
  const chave = String(clip.id);
  if (studioCanais.has(chave)) return studioCanais.get(chave);

  const canal = studioMontaCanal(player.audioContext, studioMaster(), clip.settings);
  studioCanais.set(chave, canal);
  return canal;
}

/** Põe os ajustes da camada nos nós que já estão tocando, por rampa curta:
 *  saltar um ganho no meio de uma onda estala, e arrastar um slider é uma
 *  sucessão de saltos. */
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
        try { no.disconnect(); } catch (e) { /* já solto */ }
      }
    });
    Object.values(canal.eq || {}).forEach((filtro) => {
      try { filtro.disconnect(); } catch (e) { /* já solto */ }
    });
  });
  studioCanais.clear();
}

// ---------------------------------------------------------------------
// transporte
// ---------------------------------------------------------------------

function studioParaFontes() {
  studio.sources.forEach((item) => {
    try { item.fonte.onended = null; item.fonte.stop(); } catch (e) { /* já parou */ }
  });
  studio.sources = [];
}

function studioPosicao() {
  if (!studio.playing) return studio.position;
  return studio.startAt
    + (player.audioContext.currentTime - studio.startCtxTime) * studioVelocidade();
}

/** Agenda UM trecho de UMA camada. `t0` é a hora do relógio em que a
 *  posição `inicio` (musical) acontece; a velocidade é o que traduz uma
 *  na outra. */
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
  // a grade do metrônomo é recontada a partir daqui: depois de um seek, o
  // que já estava agendado é de outro trecho da música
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

/** Reagenda o que está tocando SEM mexer na posição. Só pra mudança que o
 *  grafo vivo não dá conta sozinho — um corte novo, uma camada a mais.
 *  Slider nenhum passa por aqui: esses mudam o nó direto. */
function studioReagenda() {
  if (studio.playing) studioTocar(studioPosicao());
}

/** Um quadro por vez: move o cursor, colhe o pico do microfone enquanto
 *  grava e, no fim, volta pro começo — dentro do Studio a faixa roda em
 *  loop, porque quem está editando ouve o mesmo trecho muitas vezes
 *  seguidas e parar a cada volta só custava um clique a mais. Gravando,
 *  não: o take precisa poder passar do fim pra crescer a faixa. */
function studioRelogio() {
  cancelAnimationFrame(studio.quadro);
  studio.quadro = requestAnimationFrame(function passo() {
    if (!studio.playing && !studio.recording) return;
    const pos = studioPosicao();
    const total = studioDuracao();

    if (studio.recording) studioColhePico();

    if (studio.playing && pos >= total && !studio.recording) {
      if (total > STUDIO_LOOP_MINIMO_S) {
        // `studioTocar` reagenda tudo e chama este relógio de novo
        studioTocar(0);
        return;
      }
      // faixa vazia (ou curta demais pra repetir): para, como antes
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

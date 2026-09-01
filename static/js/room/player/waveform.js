/* =========================================================================
 * Tocador flutuante e a waveform.
 * 
 * Os picos vêm do servidor quando existem; quando não, o navegador calcula,
 * desenha e devolve — sem isso a onda saía idêntica em todas as faixas.
 * Arrastar a barra percorre a música.
 *
 * Parte da sala (static/js/room/). Os arquivos compartilham escopo e são
 * carregados na ordem definida em rooms/partials/room/_scripts.html — a
 * ordem importa: cada um usa o que os anteriores declararam.
 * ====================================================================== */

// ---------------------------------------------------------------------
// tocador flutuante + waveform (ATUALIZADA)
// ---------------------------------------------------------------------

const floatingPlayer = document.getElementById('floatingPlayer');
const floatingPlayerArt = document.getElementById('floatingPlayerArt');
const floatingPlayerTitle = document.getElementById('floatingPlayerTitle');
const floatingPlayPause = document.getElementById('floatingPlayPause');
const floatingPrevBtn = document.getElementById('floatingPrevBtn');
const floatingNextBtn = document.getElementById('floatingNextBtn');
const floatingShuffleBtn = document.getElementById('floatingShuffleBtn');
const floatingTimeLabel = document.getElementById('floatingTimeLabel');

/** Repinta tudo que mostra a capa da sala: a capa grande da lateral, a
 *  miniatura do player flutuante e as miniaturas da fila. Chamado no boot
 *  e a cada `room.update` (inclusive quando quem trocou foi outra pessoa). */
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

const WAVE_W = 166;                  // largura do viewBox do SVG
const WAVE_H = 44;
const WAVE_BAR_GAP = 2;
const WAVE_BARS = Math.floor(WAVE_W / WAVE_BAR_GAP);   // uma barrinha a cada 2px
const WAVE_TARGET_PEAKS = 400;       // resolução dos picos gerados no navegador

// Agulha da posição atual. Ela é uma linha PRÓPRIA, e não uma barrinha da
// onda pintada de amarelo: como barrinha, a altura dela era o pico do
// áudio naquele ponto — num trecho silencioso virava um toco de 2px e num
// refrão ia de ponta a ponta. Agora o tamanho é estes dois números.
const WAVE_HEAD_HEIGHT = 1;          // fração da altura da onda (1 = inteira)
const WAVE_HEAD_WIDTH = 2;           // espessura, em pixels de tela
const WAVE_HEAD_COLOR = '#fde047';
const WAVE_MAX_DECODE_BYTES = 60 * 1024 * 1024;        // acima disso não vale decodificar no client

const waveformCache = new Map();     // trackId -> picos (evita refazer o fetch)
let currentWaveformPeaks = null;
let waveformLoadToken = 0;
let lastWaveformTrackId = null;
let waveformLoadedTrackId = null;    // faixa cujos picos já estão desenhados
let waveformScrubbing = false;       // arrastando a onda agora?
let waveformScrubFrac = 0;
let lastPaintedFrac = 0;
let waveformCentered = false;
let waveformBarsGroup = null;
let waveformLines = [];
let waveformHead = null;
let waveformPlayedBars = -1;
let waveformFrame = null;

// Só a ficha móvel anima entre os eventos timeupdate. Este loop lê o
// relógio do áudio e desloca o SVG; nunca altera o áudio ou envia seeks.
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

// ---------------------------------------------------------------------
// picos: servidor -> cache da sessão -> gerado aqui no navegador
// ---------------------------------------------------------------------
//
// A waveform saía IGUAL em todas as faixas por um motivo simples: quem
// gera os picos é a task `process_track` do Celery e, sem worker de pé (ou
// sem librosa instalada), `waveform_json` fica NULL pra sempre. O desenho
// então caía no valor padrão de 0.25 por barra — ou seja, a mesma linha
// reta pra qualquer música.
//
// Agora, quando o servidor não tem os picos, o próprio navegador decodifica
// o arquivo uma vez, calcula os picos e devolve pro servidor. A partir daí
// todo mundo na sala recebe a waveform pronta.

// ---------------------------------------------------------------------
// ficha técnica da faixa (tom, BPM, formato)
// ---------------------------------------------------------------------
//
// Vive AQUI, junto dos picos, porque é o mesmo assunto: informação por
// faixa que três lugares diferentes querem — o fundo ambiente (cor pelo
// tom e pelo andamento), a ficha do Studio (os chips) e o metrônomo (o
// BPM). Cada um buscando por conta própria dava três requisições pra mesma
// faixa e três respostas chegando em momentos diferentes; com o cache, a
// segunda em diante é síncrona e o painel abre PREENCHIDO em vez de abrir
// com trações e preencher depois.

const analiseCache = new Map();       // trackId -> dados da análise
const analisePedidos = new Map();     // trackId -> Promise (uma por faixa)

/** Joga fora a ficha guardada de uma faixa — o arquivo dela mudou. */
function esqueceAnalise(trackId) {
  analiseCache.delete(trackId);
  analisePedidos.delete(trackId);
}

// quando o arquivo de uma faixa é trocado (Salvar do Studio, arraste de
// faixa, arquivo solto por cima), a ficha em cache era do áudio anterior —
// inclusive pra quem só estava na sala
if (typeof player !== 'undefined') {
  const anterior = player.onTrackReplaced;
  player.onTrackReplaced = (msg) => {
    esqueceAnalise(msg.track_id);
    if (anterior) anterior(msg);
  };
}

/** O que já se sabe da faixa, sem esperar rede. `null` = ainda não veio. */
function analiseEmCache(trackId) {
  return analiseCache.get(trackId) || null;
}

/** Busca (uma vez) a ficha da faixa no servidor. */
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

/** Guarda o que foi calculado aqui no navegador e devolve pro servidor —
 *  a partir daí a faixa abre com tom e BPM prontos pra todo mundo. */
function guardaAnalise(trackId, resultado) {
  if (!trackId || !resultado) return;
  const atual = analiseCache.get(trackId) || {};
  const versao = resultado.version || 0;
  // recalculou por ser mais NOVO: o que este analisador diz vale mais que
  // o que está guardado, inclusive quando ele diz "não sei" (uma faixa só
  // de bateria não tem tonalidade, e insistir numa seria pior)
  const corrige = versao > (atual.analysis_version || 0);

  const novo = Object.assign({}, atual, { analysis_version: versao });
  if (resultado.key && (corrige || !atual.key)) novo.key = resultado.key;
  if (resultado.bpm && (corrige || !atual.bpm)) {
    novo.bpm = Math.round(resultado.bpm);
    // o chip mostra o BPM inteiro; o metrônomo usa o exato, porque
    // arredondar 128,02 pra 128 já desalinha o clique no fim da faixa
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
    /* ficha técnica é informação de apoio: falhar aqui não quebra nada */
  });
}

/**
 * Vale (re)analisar esta faixa?
 *
 * Duas razões, e a segunda é a que importa pra quem já tem faixas na sala:
 *
 *  1. falta tom ou BPM — nunca foi analisada;
 *  2. foi analisada por uma versão ANTERIOR do detector. O que está
 *     guardado é o resultado de uma conta que já foi trocada, e sem este
 *     teste nenhum conserto alcançaria as faixas que o detector velho
 *     errou: o servidor só aceita preencher o que está vazio.
 *
 * Acontece UMA vez por faixa: o POST regrava a versão junto, e da próxima
 * abertura ela já bate com a do navegador.
 */
function analiseIncompleta(dados) {
  if (!dados) return true;
  const atual = window.SarauTrackAnalysis ? window.SarauTrackAnalysis.VERSAO : 0;
  if ((dados.analysis_version || 0) < atual) return true;
  return !dados.key || !dados.bpm || dados.beat_offset_ms == null;
}

/** Calcula tom e BPM de um buffer JÁ decodificado, se o servidor ainda não
 *  tiver os dois. Em fatias: a conta leva mais de um segundo numa faixa
 *  longa, e travar a interface por isso seria pior que não ter a ficha. */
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
  } catch (e) { /* cota cheia / modo privado: seguir sem cache é aceitável */ }
}

/** Decodifica a faixa e reduz a ~400 picos normalizados (0..1).
 *  `urgent` (clicaram na faixa) ignora "sala ocupada": senão o 1º play
 *  desistia do cálculo e a barra ficava vazia até recarregar. */
async function computePeaksInBrowser(trackId, { urgent = false } = {}) {
  const ocupado = () => !urgent && roomAudioIsBusy();
  if (ocupado()) return null;
  const url = player.trackUrls[trackId];
  if (!url || !player.audioContext) return null;

  // arquivo grande demais: decodificar viraria dezenas de MB de Float32 na
  // memória do navegador só pra desenhar 83 barrinhas
  try {
    const head = await fetch(url, { method: 'HEAD' });
    const size = parseInt(head.headers.get('content-length') || '0', 10);
    if (size && size > WAVE_MAX_DECODE_BYTES) return null;
  } catch (e) { /* servidor sem HEAD: segue e tenta mesmo assim */ }

  if (ocupado()) return null;
  const resp = await fetch(url);
  if (!resp.ok) return null;

  const encoded = await resp.arrayBuffer();
  if (ocupado()) return null;
  const audioBuffer = await player.audioContext.decodeAudioData(encoded);
  const data = audioBuffer.getChannelData(0);
  if (!data.length) return null;

  // O buffer já está aqui e já custou o download e a decodificação: tom e
  // BPM saem de carona. É o que faz o Studio abrir com os chips
  // preenchidos em vez de calcular na hora em que alguém está esperando.
  analisaSeFaltar(trackId, audioBuffer);

  const block = Math.max(1, Math.floor(data.length / WAVE_TARGET_PEAKS));
  const step = Math.max(1, Math.floor(block / 220));   // subamostra: pico não precisa de todas as amostras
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

/** Devolve os picos pro servidor pra ninguém mais precisar recalcular.
 *  O endpoint só aceita quando a faixa ainda não tem waveform. */
function persistPeaks(trackId, peaks) {
  postJson(`/api/tracks/${trackId}/waveform/`, { waveform: peaks })
    .catch(() => { /* waveform é enfeite: falhar aqui não quebra nada */ });
}

// ---------------------------------------------------------------------
// desenho
// ---------------------------------------------------------------------

/** Gera as barrinhas (<line>) do SVG UMA VEZ por faixa. */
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
      // média do intervalo que essa barra representa, em vez de um único
      // ponto amostrado: com 400 picos pra 83 barras, pegar só peaks[idx]
      // jogava fora 4 de cada 5 valores e deixava o desenho ruidoso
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
      const value = (avg * 0.65) + (max * 0.35);   // média com um toque do pico: preserva a batida
      barHeight = Math.min(WAVE_H, Math.max(2, Math.pow(value, 0.7) * WAVE_H * 0.92));
    } else {
      barHeight = 3;   // sem dados ainda: linha discreta, sem fingir uma onda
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

  // a agulha vai por último pra ficar por cima das barras
  const head = document.createElementNS('http://www.w3.org/2000/svg', 'line');
  const headHeight = WAVE_H * Math.min(1, Math.max(0.05, WAVE_HEAD_HEIGHT));
  head.setAttribute('class', 'wave-head');
  head.setAttribute('y1', (WAVE_H - headHeight) / 2);
  head.setAttribute('y2', (WAVE_H + headHeight) / 2);
  head.setAttribute('stroke', WAVE_HEAD_COLOR);
  head.setAttribute('stroke-width', WAVE_HEAD_WIDTH);
  head.setAttribute('stroke-linecap', 'round');
  // o SVG estica na horizontal (preserveAspectRatio="none"), o que
  // afinaria a agulha no mobile e a engrossaria em tela larga. Isto
  // trava a espessura em pixels de tela, independente do esticamento.
  head.setAttribute('vector-effect', 'non-scaling-stroke');
  waveformSvg.appendChild(head);
  waveformHead = head;

  paintWaveform(lastPaintedFrac);
}

/** Atualiza as cores e desloca o grupo de barras, sem recriar nós.
 *  Na ficha móvel também roda entre os eventos timeupdate. */
function paintWaveform(fraction) {
  if (!waveformSvg) return;
  const frac = Math.min(1, Math.max(0, fraction || 0));
  lastPaintedFrac = frac;

  const lines = waveformLines;
  if (!lines.length) return;

  // as barras só marcam o que já passou; quem indica a posição exata é a
  // agulha, que não depende mais de qual barrinha calhou de estar ali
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
    // meia espessura de folga nas pontas pra agulha não sair cortada nos
    // extremos da faixa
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

// ---------------------------------------------------------------------
// obtenção dos picos: uma promessa por faixa, decodificação em fila
// ---------------------------------------------------------------------
//
// Duas regras aqui:
//
//  1. **Uma requisição por faixa.** Se a mesma faixa é pedida duas vezes
//     (o aquecimento em segundo plano e o clique do usuário, por exemplo),
//     as duas esperam a MESMA promessa. Antes, cada pedido reiniciava o
//     trabalho do outro.
//  2. **Uma decodificação por vez.** Decodificar é a parte cara: treze
//     faixas em paralelo seriam treze arquivos baixando e treze buffers de
//     áudio na memória ao mesmo tempo. A fila abaixo serializa isso, e um
//     pedido urgente (o usuário clicou naquela faixa) fura a fila.

const waveformRequests = new Map();   // trackId -> Promise<picos|null>
const decodeQueue = [];               // faixas esperando cálculo local
const decodeWaiters = new Map();      // trackId -> [resolve]
const decodeUrgent = new Set();       // faixas que alguém está esperando ver
let decodeWorking = false;

function scheduleDecode(trackId, { urgent = false } = {}) {
  if (urgent) decodeUrgent.add(trackId);
  const posicao = decodeQueue.indexOf(trackId);
  if (posicao === -1) {
    if (urgent) decodeQueue.unshift(trackId); else decodeQueue.push(trackId);
  } else if (urgent && posicao > 0) {
    decodeQueue.splice(posicao, 1);      // fura a fila: o usuário está esperando ESTA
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

    // respiro entre decodificações: não competir com o áudio que está tocando
    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  decodeWorking = false;
}

/** Picos de uma faixa, venham de onde vierem. Nunca duplica trabalho. */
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
      // endpoint enxuto: só os picos, em vez do serializer inteiro da faixa
      const resp = await fetch(`/api/tracks/${trackId}/waveform/`);
      if (resp.ok) {
        const data = await resp.json();
        if (Array.isArray(data.waveform) && data.waveform.length > 0) peaks = data.waveform;
      }
    } catch (e) { /* segue pro plano B */ }

    // plano B: o servidor não tem os picos (worker do Celery fora do ar).
    // Calcula aqui, guarda e devolve pro servidor.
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

  // já aquecida: desenha no mesmo quadro, sem passar por promessa nenhuma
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
  // o aquecimento (sem urgência) desistiu desta faixa quando o play
  // começou e o clique pegou carona nele: tenta de novo, agora urgente
  if (!peaks && token === waveformLoadToken) {
    peaks = await ensurePeaks(trackId, { urgent: true });
  }
  if (token !== waveformLoadToken || !peaks) return;

  currentWaveformPeaks = peaks;
  waveformLoadedTrackId = trackId;
  renderWaveformSVG();
  paintWaveform(currentPlayFraction());
}

// ---------------------------------------------------------------------
// aquecimento: a waveform pronta ANTES do clique
// ---------------------------------------------------------------------
//
// Sem isto, clicar numa faixa mostrava a barra vazia até o cálculo
// terminar. Como o resultado é gravado no servidor, o custo é uma vez só
// por faixa — depois disso qualquer pessoa que entrar na sala já recebe
// tudo pronto.

let warming = false;

/** Em conexão fraca ou com "economia de dados" ligada, aquecer sairia caro:
 *  baixar a fila inteira só pra desenhar barrinhas. */
function podeAquecer() {
  const conn = navigator.connection;
  if (!conn) return true;
  if (conn.saveData) return false;
  return !['slow-2g', '2g'].includes(conn.effectiveType);
}

/** Reprodução tem prioridade sobre downloads e decodificação de enfeites.
 *  O Studio continua podendo analisar os buffers que o usuário está editando. */
function roomAudioIsBusy() {
  return !!player.state.is_playing && !player.detached;
}

async function warmWaveforms() {
  if (warming || !podeAquecer() || roomAudioIsBusy()) return;
  warming = true;

  try {
    // a que está tocando primeiro; depois a fila, na ordem em que
    // provavelmente vai ser ouvida
    const ids = [];
    if (CURRENT_TRACK_ID) ids.push(CURRENT_TRACK_ID);
    QUEUE.forEach((item) => {
      if (item.track_id && !ids.includes(item.track_id)) ids.push(item.track_id);
    });

    // A ficha de TODAS as faixas primeiro: é um JSON curto por faixa, e
    // é o que faz o Studio (e o metrônomo) abrirem preenchidos em vez de
    // preencherem depois. Vem antes das ondas de propósito — é barato e
    // resolve a informação que aparece primeiro na tela.
    await Promise.all(ids.map((trackId) => analiseDaFaixa(trackId)));

    for (const trackId of ids) {
      if (roomAudioIsBusy()) break;
      if (waveformCache.has(trackId) || readSessionPeaks(trackId)) continue;
      if (!player.trackUrls[trackId]) continue;
      await ensurePeaks(trackId);
    }

    // Faixas cujos picos o SERVIDOR já tinha nunca passam por uma
    // decodificação aqui, então a ficha delas continuaria incompleta pra
    // sempre. A que está tocando é a que mais importa (é a que se abre no
    // Studio), e uma decodificação extra é um custo aceitável por sala.
    const atual = CURRENT_TRACK_ID;
    if (atual && analiseIncompleta(analiseEmCache(atual)) && player.trackUrls[atual]) {
      await decodificaEAnalisa(atual);
    }
  } finally {
    warming = false;
  }
}

/** Baixa, decodifica e analisa uma faixa só pra ficha. Usada quando os
 *  picos vieram prontos do servidor e, por isso, ninguém decodificou o
 *  arquivo aqui. */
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
  } catch (e) { /* ficha é apoio: sem ela a sala funciona igual */ }
}

/** Chamado no boot e a cada mudança de fila (faixa nova recém-enviada).
 *  É `function` (e o timer é `var`) de propósito: `renderQueue` chama isto
 *  lá de cima do arquivo, e um `const` aqui embaixo cairia na zona morta
 *  temporal. */
var warmUpTimer = null;   // eslint-disable-line no-var

player.audioEl.addEventListener('pause', () => {
  if (!player.state.is_playing && !player.detached) scheduleWarmUp();
});

function scheduleWarmUp(delay = 1200) {
  clearTimeout(warmUpTimer);
  warmUpTimer = setTimeout(() => {
    // `requestIdleCallback` espera a página parar de trabalhar: o
    // aquecimento não pode atropelar o áudio nem a rolagem da fila
    if (window.requestIdleCallback) {
      window.requestIdleCallback(() => warmWaveforms(), { timeout: 3000 });
    } else {
      warmWaveforms();
    }
  }, delay);
}

/**
 * O tocador flutuante já foi revelado nesta visita?
 *
 * A barra é "o que está tocando". Entrar numa sala PARADA não abre nada:
 * a sala guarda a última faixa escolhida, então ela existe no estado
 * mesmo com tudo pausado, e abrir a barra só por causa disso enchia o
 * rodapé de um tocador que ninguém pediu.
 *
 * Revelada uma vez, ela FICA — pausar não pode esconder o botão de
 * retomar. Quem zera isto é a faixa sair de cena (fila limpa, faixa
 * removida): daí em diante não há mais o que tocar.
 *
 * `var` pelo mesmo motivo do `warmUpTimer` acima: quem chama
 * `revelaTocadorFlutuante` é o `updatePlayIcon` de playback.js, que
 * carrega ANTES deste arquivo — um `let` aqui embaixo cairia na zona
 * morta temporal se o play chegasse cedo demais.
 */
var tocadorRevelado = false;   // eslint-disable-line no-var

/** Chamado por quem começa a tocar (ver `updatePlayIcon`). */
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
  // a sala já estava tocando quando você entrou? então a barra já nasce
  // aberta — é o que está tocando agora, e é o que ela serve pra mostrar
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

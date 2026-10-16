/* =========================================================================
 * Studio: o metrônomo.
 *
 * O clique é um sample (static/audio/Metronome2.wav, ~15 ms), tocado
 * por um AudioBufferSource — agendado na amostra exata, como as camadas.
 * No tempo forte o mesmo sample sai mais agudo e mais alto. Se o arquivo
 * não carregar, um clique sintetizado entra no lugar.
 *
 * As três regras que fazem ele servir pra gravar por cima de uma música:
 *
 *  1. **o andamento é o DA FAIXA** — o mesmo BPM do chip lá em cima, e o
 *     exato (128,02), não o arredondado do chip. Um metrônomo com número
 *     próprio seria mais um controle pra acertar de ouvido;
 *  2. **a fase também é da faixa.** Ele entra na grade medida na análise
 *     (`beat_offset_ms`), e não no instante em que alguém clicou no botão.
 *     Era isto que faltava: com o BPM certo e a fase aleatória, o clique
 *     caía no vão entre as batidas e parecia BPM errado;
 *  3. **só anda com a faixa andando.** Contando sozinho com o transporte
 *     parado ele não marca o tempo de nada.
 *
 * Os cliques são AGENDADOS no relógio do AudioContext, alguns à frente,
 * como o transporte faz com as camadas: um `setInterval` disparando
 * `start()` no "agora" tremeria com qualquer engasgo da thread principal —
 * e um metrônomo que treme é pior que nenhum.
 *
 * Parte da sala (static/js/room/). Os arquivos compartilham escopo e são
 * carregados na ordem definida em rooms/partials/room/_scripts.html — a
 * ordem importa: cada um usa o que os anteriores declararam.
 * ====================================================================== */

const STUDIO_METRO_HORIZONTE_S = 0.25;   // quanto se agenda à frente
const STUDIO_METRO_POR_COMPASSO = 4;     // o forte a cada quatro

const studioMetroBtn = document.getElementById('studioMetroBtn');

// O sample do clique. Baixado uma vez (são 2,6 KB) e decodificado no
// contexto de áudio do player. `studioMetroAtaque` é quanto o arquivo leva
// até o ataque de verdade: o clique é disparado esse tanto ANTES da batida,
// pra que o som — e não o começo do arquivo — caia em cima dela.
let studioMetroAmostra = null;
let studioMetroAtaque = 0;
let studioMetroCarregando = null;

function studioCarregaClique() {
  if (studioMetroAmostra) return Promise.resolve(studioMetroAmostra);
  if (studioMetroCarregando) return studioMetroCarregando;
  const src = studioMetroBtn && studioMetroBtn.dataset.clickSrc;
  if (!src) return Promise.resolve(null);
  studioMetroCarregando = fetch(src)
    .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error('clique'))))
    .then((bytes) => player.audioContext.decodeAudioData(bytes))
    .then((buffer) => {
      // o ataque: primeira amostra acima de 5% do pico, em qualquer canal
      let pico = 0;
      for (let c = 0; c < buffer.numberOfChannels; c++) {
        const d = buffer.getChannelData(c);
        for (let i = 0; i < d.length; i++) if (Math.abs(d[i]) > pico) pico = Math.abs(d[i]);
      }
      let primeiro = buffer.length;
      for (let c = 0; c < buffer.numberOfChannels; c++) {
        const d = buffer.getChannelData(c);
        for (let i = 0; i < primeiro; i++) {
          if (Math.abs(d[i]) > pico * 0.05) { primeiro = i; break; }
        }
      }
      studioMetroAtaque = primeiro < buffer.length ? primeiro / buffer.sampleRate : 0;
      studioMetroAmostra = buffer;
      return buffer;
    })
    .catch(() => {
      studioMetroCarregando = null;   // tenta de novo na próxima vez
      return null;
    });
  return studioMetroCarregando;
}

let studioMetroLigado = false;
let studioMetroTimer = null;
// até onde a grade já foi agendada, em segundos MUSICAIS da faixa. É por
// ele que um seek no meio da música não repete (nem pula) cliques.
let studioMetroAte = 0;
const studioMetroCliques = new Set();

function studioCancelaCliques() {
  studioMetroCliques.forEach(({ fonte, ganho }) => {
    try { fonte.stop(); } catch (e) { /* já terminou */ }
    fonte.disconnect();
    ganho.disconnect();
  });
  studioMetroCliques.clear();
}

function studioReiniciaMetronomo() {
  studioCancelaCliques();
  studioMetroAte = 0;
  if (studioMetroLigado) studioAgendaCliques();
}

/** O BPM da faixa aberta. O exato quando existe: o chip mostra 128, mas a
 *  grade é montada com 128,02, e a diferença entre os dois vira meia
 *  batida de desalinho no fim de uma faixa de três minutos. */
function studioBpmDaFaixa() {
  const dados = studio.trackId ? analiseEmCache(studio.trackId) : null;
  if (!dados) return null;
  const bpm = dados.bpm_exato || dados.bpm;
  return bpm && bpm > 0 ? bpm : null;
}

/** A âncora da grade, em segundos da faixa (ver `beat_offset_ms`). */
function studioAncoraDaFaixa() {
  const dados = studio.trackId ? analiseEmCache(studio.trackId) : null;
  const ms = dados && dados.beat_offset_ms;
  return ms == null ? 0 : ms / 1000;
}

/** Segundos entre cliques. Acompanha o Speed: com a faixa a 0,8x, o
 *  metrônomo tem de andar a 0,8x também, senão o clique sai de fase com a
 *  música que a pessoa está ouvindo pra gravar por cima. */
function studioIntervaloDoMetro() {
  const bpm = studioBpmDaFaixa();
  if (!bpm) return null;
  return 60 / (bpm * studioVelocidade());
}

/**
 * A próxima batida da FAIXA depois de uma posição musical.
 *
 * É o que faltava pro metrônomo servir: antes ele começava a contar no
 * instante do clique, e a chance de esse instante cair em cima de uma
 * batida é o acaso — o clique soava contra a música mesmo com o BPM certo.
 * Agora a grade é a da faixa (âncora + n × período), medida na análise, e
 * o metrônomo só encontra a próxima casa dela a partir de onde o cursor
 * está.
 *
 * Conta em segundos MUSICAIS (os mesmos do transporte); quem traduz pro
 * relógio do AudioContext é quem agenda, dividindo pela velocidade.
 */
function studioProximaBatida(posicao) {
  const bpm = studioBpmDaFaixa();
  if (!bpm) return null;
  const periodo = 60 / bpm;
  const ancora = studioAncoraDaFaixa();
  const base = studioClip(STUDIO_BASE_ID);
  for (const parte of studioSegmentos(base)) {
    if (parte.fim < posicao) continue;
    const original = parte.de + Math.max(0, posicao - parte.inicio);
    const n = Math.ceil((original - ancora) / periodo - 1e-6);
    const batida = ancora + n * periodo;
    if (batida >= parte.ate - 1e-6) continue;
    return { tempo: parte.inicio + batida - parte.de, periodo, indice: n };
  }
  return null;
}

// no tempo forte o sample sobe ~4 semitons e sai mais alto — o "um" do
// compasso se reconhece sem contar
const STUDIO_METRO_FORTE_TAXA = 1.26;

function studioClique(quando, forte) {
  const ctx = player.audioContext;
  const ganho = ctx.createGain();
  let fonte;
  let inicio = quando;

  if (studioMetroAmostra) {
    fonte = ctx.createBufferSource();
    fonte.buffer = studioMetroAmostra;
    const taxa = forte ? STUDIO_METRO_FORTE_TAXA : 1;
    fonte.playbackRate.value = taxa;
    // ~+4 dB em relação à primeira versão (0,9 / 0,6). O sample já vem
    // perto do volume máximo, então não passa muito disso sem distorcer
    ganho.gain.value = forte ? 1.4 : 1.0;
    // o ataque do arquivo encolhe junto com a taxa
    inicio = Math.max(ctx.currentTime, quando - studioMetroAtaque / taxa);
  } else {
    // reserva, se o arquivo não carregou: o bip sintetizado de antes
    fonte = ctx.createOscillator();
    fonte.type = 'square';
    fonte.frequency.value = forte ? 1600 : 1000;
    ganho.gain.setValueAtTime(0.0001, quando);
    ganho.gain.exponentialRampToValueAtTime(forte ? 0.5 : 0.28, quando + 0.002);
    ganho.gain.exponentialRampToValueAtTime(0.0001, quando + 0.045);
  }

  fonte.connect(ganho);
  ganho.connect(ctx.destination);      // fora do master: o clique NÃO entra na mistura
  const item = { fonte, ganho };
  studioMetroCliques.add(item);
  fonte.onended = () => {
    studioMetroCliques.delete(item);
    fonte.disconnect();
    ganho.disconnect();
  };
  fonte.start(inicio);
  if (!studioMetroAmostra) fonte.stop(quando + 0.06);
}

/**
 * Agenda os cliques que cabem no horizonte.
 *
 * Duas traduções acontecem aqui. A grade da faixa está em segundos
 * MUSICAIS; o AudioContext conta em segundos de relógio, e a velocidade é
 * o câmbio entre os dois (posição musical / velocidade = tempo de
 * relógio). E o tempo forte não é "de quatro em quatro cliques desde que
 * liguei": é o índice da batida NA FAIXA, então o "um" cai onde o compasso
 * cai, mesmo ligando o metrônomo no meio de um.
 */
function studioAgendaCliques() {
  if (!studio.playing) return studioParaMetronomo();
  const bpm = studioBpmDaFaixa();
  if (!bpm) return studioParaMetronomo();

  const ctx = player.audioContext;
  const velocidade = studioVelocidade();
  const horizonte = ctx.currentTime + STUDIO_METRO_HORIZONTE_S;

  // O clique sai DIRETO na saída (ver studioClique), mas a mistura passa
  // pelo esticador de tempo quando há Speed ou Pitch — e ele atrasa o som
  // em ~40 ms. Sem esta compensação o metrônomo batia na frente da música
  // justamente quando a velocidade não é 1, que é quando se liga o
  // metrônomo pra conferir se ainda está no tempo.
  const atrasoDaMistura = studio.esticandoAgora
    ? STUDIO_ESTICADOR_ATRASO(ctx.sampleRate) / ctx.sampleRate : 0;

  // A mesma âncora das fontes, inclusive durante os 80 ms de arranque.
  const agoraMusical = Math.max(studio.startAt,
    studio.startAt + (ctx.currentTime - studio.startCtxTime - atrasoDaMistura) * velocidade);
  const t0 = studio.startCtxTime;

  let batida = studioProximaBatida(Math.max(agoraMusical, studioMetroAte));
  if (!batida) return;

  let guarda = 0;
  while (guarda++ < 64) {
    const quando = t0 + atrasoDaMistura + (batida.tempo - studio.startAt) / velocidade;
    if (quando >= horizonte) break;
    if (quando > ctx.currentTime + 0.005) {
      studioClique(quando, ((batida.indice % STUDIO_METRO_POR_COMPASSO) + STUDIO_METRO_POR_COMPASSO)
        % STUDIO_METRO_POR_COMPASSO === 0);
    }
    studioMetroAte = batida.tempo + 0.00001;   // preserva a primeira batida após a emenda
    batida = studioProximaBatida(studioMetroAte);
    if (!batida) break;
  }
}

function studioTocaMetronomo() {
  if (studioMetroLigado) return;
  if (!studio.playing) {
    showToast('Dê play primeiro.');
    return;
  }
  if (!studioIntervaloDoMetro()) {
    showToast('BPM não detectado.');
    return;
  }
  player.resumeContext();
  studioMetroLigado = true;
  studioMetroAte = 0;
  studioPintaMetronomo();
  // o sample costuma já estar carregado (ver o fim do arquivo); se não
  // estiver, os cliques começam quando ele chegar — é questão de ms
  if (studioMetroAmostra || !(studioMetroBtn && studioMetroBtn.dataset.clickSrc)) {
    studioAgendaCliques();
  } else {
    studioCarregaClique().then(() => {
      if (studioMetroLigado) studioAgendaCliques();
    });
  }
  // um relógio de 60 ms olhando 250 ms à frente: mesmo que a thread
  // engasgue por 150 ms, os cliques já estão marcados na agenda do áudio
  studioMetroTimer = setInterval(() => {
    if (studioMetroAmostra || !studioMetroCarregando) studioAgendaCliques();
  }, 60);
}

function studioParaMetronomo() {
  studioCancelaCliques();
  if (!studioMetroLigado && !studioMetroTimer) return;
  studioMetroLigado = false;
  clearInterval(studioMetroTimer);
  studioMetroTimer = null;
  studioPintaMetronomo();
}

/** Liga, desliga e apaga o botão.
 *
 *  Duas condições pra ele estar disponível: a faixa tem de ter BPM (senão
 *  não há andamento a seguir) e tem de estar TOCANDO (senão não há o que
 *  acompanhar). As duas podem mudar sem clique nenhum — o BPM chega quando
 *  a análise termina, e o transporte para sozinho no fim da faixa —, então
 *  quem repinta é `studioPintaTransporte`, a cada mudança de estado. */
function studioPintaMetronomo() {
  if (!studioMetroBtn) return;
  const disponivel = !!studioBpmDaFaixa() && studio.playing;
  studioMetroBtn.disabled = !disponivel;
  if (!disponivel && studioMetroLigado) studioParaMetronomo();
  studioMetroBtn.classList.toggle('is-on', studioMetroLigado);
  studioMetroBtn.setAttribute('aria-pressed', String(studioMetroLigado));
}

studioMetroBtn?.addEventListener('click', () => {
  if (studioMetroLigado) studioParaMetronomo(); else studioTocaMetronomo();
});

// baixa o clique já na abertura da sala, pra ele estar pronto no 1º toque
if (studioMetroBtn && player && player.audioContext) studioCarregaClique();

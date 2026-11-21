const STUDIO_METRO_HORIZONTE_S = 0.25;
const STUDIO_METRO_POR_COMPASSO = 4;

const studioMetroBtn = document.getElementById('studioMetroBtn');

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
      studioMetroCarregando = null;
      return null;
    });
  return studioMetroCarregando;
}

let studioMetroLigado = false;
let studioMetroTimer = null;
let studioMetroAte = 0;
const studioMetroCliques = new Set();

function studioCancelaCliques() {
  studioMetroCliques.forEach(({ fonte, ganho }) => {
    try { fonte.stop(); } catch (e) {  }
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

function studioBpmDaFaixa() {
  const dados = studio.trackId ? analiseEmCache(studio.trackId) : null;
  if (!dados) return null;
  const bpm = dados.bpm_exato || dados.bpm;
  return bpm && bpm > 0 ? bpm : null;
}

function studioAncoraDaFaixa() {
  const dados = studio.trackId ? analiseEmCache(studio.trackId) : null;
  const ms = dados && dados.beat_offset_ms;
  return ms == null ? 0 : ms / 1000;
}

function studioIntervaloDoMetro() {
  const bpm = studioBpmDaFaixa();
  if (!bpm) return null;
  return 60 / (bpm * studioVelocidade());
}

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
    ganho.gain.value = forte ? 1.4 : 1.0;
    inicio = Math.max(ctx.currentTime, quando - studioMetroAtaque / taxa);
  } else {
    fonte = ctx.createOscillator();
    fonte.type = 'square';
    fonte.frequency.value = forte ? 1600 : 1000;
    ganho.gain.setValueAtTime(0.0001, quando);
    ganho.gain.exponentialRampToValueAtTime(forte ? 0.5 : 0.28, quando + 0.002);
    ganho.gain.exponentialRampToValueAtTime(0.0001, quando + 0.045);
  }

  fonte.connect(ganho);
  ganho.connect(ctx.destination);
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

function studioAgendaCliques() {
  if (!studio.playing) return studioParaMetronomo();
  const bpm = studioBpmDaFaixa();
  if (!bpm) return studioParaMetronomo();

  const ctx = player.audioContext;
  const velocidade = studioVelocidade();
  const horizonte = ctx.currentTime + STUDIO_METRO_HORIZONTE_S;

  const atrasoDaMistura = studio.esticandoAgora
    ? STUDIO_ESTICADOR_ATRASO(ctx.sampleRate) / ctx.sampleRate : 0;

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
    studioMetroAte = batida.tempo + 0.00001;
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
  if (studioMetroAmostra || !(studioMetroBtn && studioMetroBtn.dataset.clickSrc)) {
    studioAgendaCliques();
  } else {
    studioCarregaClique().then(() => {
      if (studioMetroLigado) studioAgendaCliques();
    });
  }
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

if (studioMetroBtn && player && player.audioContext) studioCarregaClique();

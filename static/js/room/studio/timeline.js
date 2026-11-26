const studioModal = document.getElementById('studioModal');
const studioWave = document.getElementById('studioWave');
const studioErrorEl = document.getElementById('studioError');
const studioPlayBtn = document.getElementById('studioPlayBtn');
const studioRecBtn = document.getElementById('studioRecBtn');

const STUDIO_ICONE_PLAY = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20"></polygon></svg>';
const STUDIO_ICONE_PAUSE = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4.2" height="16" rx="1"></rect><rect x="13.8" y="4" width="4.2" height="16" rx="1"></rect></svg>';

let studioAberto = false;
let studioAbertura = 0;
let studioPreparando = null;

const STUDIO_GRAVANDO_ID = 'gravando';

function studioErro(mensagem) {
  if (studioErrorEl) studioErrorEl.textContent = mensagem || '';
}

function podeUsarStudio() {
  return IS_HOST || !!STUDIO_COLLAB;
}

function pintaAcessoAoStudio() {
  const item = document.getElementById('trackMenuStudio');
  if (item) item.hidden = !podeUsarStudio();
  studio.canEdit = podeUsarStudio();
  if (!studio.canEdit && (studioAberto || studioPreparando)) {
    showToast('Studio desligado.');
    fechaStudio();
  }
}

const STUDIO_TRAVA_RENOVA_MS = 20000;
let studioTravaFaixa = null;
let studioTravaTimer = null;

async function studioPegaTrava(trackId) {
  const { ok, status, data } = await postJson(`/api/rooms/${ROOM_ID}/studio-lock/`, { track: trackId })
    .catch(() => ({ ok: false, status: 0, data: {} }));
  if (status === 409) return { ok: false, quem: (data && data.editing_by) || 'Outra pessoa' };
  return { ok: true, travou: ok };
}

function studioRenovaTrava() {
  clearInterval(studioTravaTimer);
  studioTravaTimer = setInterval(async () => {
    if (!studioTravaFaixa) return;
    const r = await studioPegaTrava(studioTravaFaixa);
    if (!r.ok) showToast(`${r.quem} está editando esta faixa no Studio.`, { timeout: 6000 });
  }, STUDIO_TRAVA_RENOVA_MS);
}

function studioSoltaTrava() {
  clearInterval(studioTravaTimer);
  studioTravaTimer = null;
  const faixa = studioTravaFaixa;
  studioTravaFaixa = null;
  if (!faixa) return;
  fetch(`/api/rooms/${ROOM_ID}/studio-lock/`, {
    method: 'DELETE',
    keepalive: true,
    headers: { 'Content-Type': 'application/json', 'X-CSRFToken': CSRF_TOKEN },
    body: JSON.stringify({ track: faixa }),
  }).catch(() => {  });
}

window.addEventListener('pagehide', studioSoltaTrava);

async function abreStudio(trackId) {
  if (!podeUsarStudio()) {
    showToast('Só o host abre o Studio.');
    return;
  }
  if (!trackId || !player.trackUrls[trackId]) {
    showToast('Faixa indisponível.');
    return;
  }

  if (studioAberto) return;

  const trava = await studioPegaTrava(trackId);
  if (!trava.ok) {
    showToast(`${trava.quem} está editando esta faixa no Studio.`, { timeout: 6000 });
    return;
  }
  if (studioAberto) return;
  studioTravaFaixa = trackId;
  studioRenovaTrava();

  const pedido = ++studioAbertura;
  studioPreparando?.remove();
  const aviso = showToast('Carregando o Studio…', { timeout: 0 });
  studioPreparando = aviso;
  const cancelar = document.createElement('button');
  cancelar.type = 'button';
  cancelar.textContent = 'Cancelar';
  cancelar.addEventListener('click', fechaStudio);
  aviso.appendChild(cancelar);
  const contexto = player.resumeContext();
  try {
    const pronto = await studioCarrega(trackId);
    await contexto;
    if (pedido !== studioAbertura || !podeUsarStudio()) return;
    if (player.trackUrls[trackId] !== pronto.url) throw new Error('A faixa mudou durante o carregamento. Abra o Studio novamente.');
    if (player.audioContext.state !== 'running') throw new Error('Toque novamente em Studio para liberar o áudio neste navegador.');
    studioAdotaPreparacao(pronto);
    studioVistaSegundos = 12;
    studioVistaInicio = -6;
    studioArrastando = false;
    studioErro('');
    player.detachRoom();
    studioAberto = true;
    openModal(studioModal, null);
    studioAlinhaCamadas();
    studioPintaStems();
    studioTocar(0);
    studioPintaFicha();
    studioPinta();
    if (typeof studioAbreAnotacoes === 'function') studioAbreAnotacoes(trackId);
    requestAnimationFrame(studioDesenha);
  } catch (error) {
    if (pedido === studioAbertura) {
      if (studioAberto) fechaStudio(); else studioSoltaTrava();
      showToast(error.message || 'Erro ao abrir o Studio.');
    }
  } finally {
    aviso.remove();
    if (studioPreparando === aviso) studioPreparando = null;
  }
}

function fechaStudio() {
  studioAbertura++;
  if (typeof studioFechaPaineisDoMicrofone === 'function') studioFechaPaineisDoMicrofone();
  if (typeof studioFechaAnotacoes === 'function') studioFechaAnotacoes();
  studioPreparando?.remove();
  studioPreparando = null;
  studioSoltaTrava();
  if (!studioAberto) return;
  studioAberto = false;
  if (studio.recording) studioPararGravacao();
  studioParaMetronomo();
  studioPausar();
  studioDescartaCanais();
  player.attachRoom();
  closeModal(studioModal);
}

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || studioAberto || !studioPreparando) return;
  fechaStudio();
});

let studioLarguraCanvas = 0;
let studioAlturaCanvas = 0;
let studioVistaSegundos = 12;
let studioVistaInicio = -6;
const studioPicosDetalhados = new WeakMap();
const STUDIO_BLOCO_PICO = 256;

function studioPicoDoTrecho(buffer, de, ate) {
  if (!buffer) return 0;
  let cache = studioPicosDetalhados.get(buffer);
  if (!cache) {
    cache = { dados: buffer.getChannelData(0), blocos: new Map() };
    studioPicosDetalhados.set(buffer, cache);
  }
  const inicio = Math.max(0, Math.floor(de * buffer.sampleRate));
  const fim = Math.min(buffer.length, Math.ceil(ate * buffer.sampleRate));
  let pico = 0;
  for (let i = inicio; i < fim;) {
    const bloco = Math.floor(i / STUDIO_BLOCO_PICO);
    const limite = Math.min(fim, (bloco + 1) * STUDIO_BLOCO_PICO);
    const inteiro = i % STUDIO_BLOCO_PICO === 0 && limite - i === STUDIO_BLOCO_PICO;
    let valor = inteiro ? cache.blocos.get(bloco) : undefined;
    if (valor === undefined) {
      valor = 0;
      for (let j = i; j < limite; j++) valor = Math.max(valor, Math.abs(cache.dados[j]));
      if (inteiro) cache.blocos.set(bloco, valor);
    }
    pico = Math.max(pico, valor);
    i = limite;
  }
  return pico;
}

function studioAjustaCanvas() {
  if (!studioWave) return false;
  const escala = window.devicePixelRatio || 1;
  const caixa = studioWave.getBoundingClientRect();
  if (!caixa.width) return false;

  studioLarguraCanvas = Math.round(caixa.width);
  studioAlturaCanvas = Math.round(caixa.height);
  const largura = Math.round(studioLarguraCanvas * escala);
  const altura = Math.round(studioAlturaCanvas * escala);
  if (studioWave.width !== largura) studioWave.width = largura;
  if (studioWave.height !== altura) studioWave.height = altura;
  studioWave.getContext('2d').setTransform(escala, 0, 0, escala, 0, 0);
  return true;
}

function studioSegundoParaX(segundo) {
  return (segundo - studioVistaInicio) / studioVistaSegundos * studioLarguraCanvas;
}

function studioXParaSegundo(x) {
  return Math.max(0, Math.min(studioDuracao(),
    studioVistaInicio + (x / (studioLarguraCanvas || 1)) * studioVistaSegundos));
}

function studioDesenhaClip(ctx, clip, faixaTopo, faixaAltura, cor, forte) {
  const picos = clip.peaks;
  if (!clip.buffer && (!picos || !picos.length)) return;

  const dur = studioDuracaoDoClip(clip) / 1000;
  if (!dur) return;

  const offset = (clip.offset_ms || 0) / 1000;
  const x0 = studioSegundoParaX(offset);
  const editada = studioDuracaoEditada(clip) / 1000;
  const x1 = studioSegundoParaX(offset + editada);
  const meio = faixaTopo + faixaAltura / 2;
  const partes = studioSegmentos(clip);
  const mudo = clip.settings && clip.settings.muted;

  ctx.save();
  ctx.fillStyle = cor;
  ctx.globalAlpha = mudo ? 0.18 : (forte ? 1 : 0.34);
  const dt = STUDIO_BARRA_PASSO * studioVistaSegundos / Math.max(1, studioLarguraCanvas);
  const k0 = Math.max(0, Math.floor((studioVistaInicio - offset) / dt));
  const k1 = Math.min(Math.ceil(editada / dt), Math.ceil((studioVistaInicio + studioVistaSegundos - offset) / dt));
  for (let k = k0; k < k1; k++) {
    const segundo = k * dt;
    const parte = partes.find((p) => segundo >= p.inicio && segundo < p.fim);
    if (!parte) continue;
    const original = parte.de + segundo - parte.inicio;
    const fim = Math.min(parte.ate, original + dt);
    const pico = clip.buffer ? studioPicoDoTrecho(clip.buffer, original, fim)
      : picos[Math.min(picos.length - 1, Math.floor(original / dur * picos.length))] || 0;
    const altura = Math.min(faixaAltura, Math.max(STUDIO_BARRA_LARGURA, Math.pow(pico, 0.6) * faixaAltura));
    ctx.fillRect(studioSegundoParaX(offset + segundo), meio - altura / 2, STUDIO_BARRA_LARGURA, altura);
  }
  ctx.restore();
}

function studioPistasDeGravacao() {
  return studio.layers.length + (studio.recording ? 1 : 0);
}

const STUDIO_COR_ONDA = '#f2f2f2';
const STUDIO_BARRA_PASSO = 3;
const STUDIO_BARRA_LARGURA = 1.5;
const STUDIO_REGUA = 18;

const STUDIO_GRADE_PASSO = 100;

function studioDesenhaGrade(ctx) {
  const alvo = studioVistaSegundos * 16 / Math.max(1, studioLarguraCanvas);
  const passo = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60, 120, 300].find(p => p >= alvo) || alvo;
  const meio = studioLarguraCanvas / 2;
  ctx.save();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let k = Math.ceil(studioVistaInicio / passo); k * passo <= studioVistaInicio + studioVistaSegundos; k++) {
    const segundo = k * passo;
    if (segundo < 0 || segundo > studioDuracao()) continue;
    const x = Math.round(studioSegundoParaX(segundo)) + 0.5;
    if (Math.abs(x - meio) < (studio.selection ? 84 : 44) || x > studioLarguraCanvas - 48) continue;
    ctx.moveTo(x, 4);
    ctx.lineTo(x, k % 5 === 0 ? 14 : 10);
  }
  ctx.stroke();
  ctx.restore();
}

const STUDIO_RESPIRO = 10;

function studioAreaUtil() {
  const altura = Math.max(10, studioAlturaCanvas - STUDIO_REGUA - STUDIO_RESPIRO * 2);
  return { topo: STUDIO_REGUA + STUDIO_RESPIRO, altura };
}

function studioBanda(clip) {
  const util = studioAreaUtil();
  const pistas = studioPistasDeGravacao();
  if (!pistas) return { topo: util.topo, altura: util.altura };

  const metade = util.altura / 2;
  if (clip.id === STUDIO_BASE_ID) return { topo: util.topo, altura: metade };

  const altura = metade / pistas;
  const indice = clip.id === STUDIO_GRAVANDO_ID
    ? pistas - 1
    : Math.max(0, studio.layers.findIndex((c) => String(c.id) === String(clip.id)));
  return { topo: util.topo + metade + indice * altura, altura };
}

const STUDIO_BLOCO_RECUO = 6;
const STUDIO_ONDA_RECUO = 8;
const STUDIO_BLOCO_RAIO = 8;

function studioPista(clip) {
  const topo = STUDIO_REGUA;
  const total = Math.max(10, studioAlturaCanvas - STUDIO_REGUA);
  const pistas = studioPistasDeGravacao();
  const altura = total / (pistas + 1);
  const indice = clip.id === STUDIO_BASE_ID ? 0
    : clip.id === STUDIO_GRAVANDO_ID ? pistas
    : 1 + Math.max(0, studio.layers.findIndex((c) => String(c.id) === String(clip.id)));
  return { topo: topo + indice * altura, altura };
}

function studioBloco(clip) {
  const pista = studioPista(clip);
  const recuo = Math.min(STUDIO_BLOCO_RECUO, pista.altura * 0.12);
  const bloco = { topo: pista.topo + recuo, altura: Math.max(4, pista.altura - recuo * 2) };
  const dentro = Math.min(STUDIO_ONDA_RECUO, bloco.altura * 0.15);
  return {
    pista,
    bloco,
    onda: { topo: bloco.topo + dentro, altura: Math.max(2, bloco.altura - dentro * 2) },
  };
}

function studioRetanguloRedondo(ctx, x, y, w, h, r) {
  const raio = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  if (ctx.roundRect) {
    ctx.roundRect(x, y, w, h, raio);
  } else {
    ctx.moveTo(x + raio, y);
    ctx.arcTo(x + w, y, x + w, y + h, raio);
    ctx.arcTo(x + w, y + h, x, y + h, raio);
    ctx.arcTo(x, y + h, x, y, raio);
    ctx.arcTo(x, y, x + w, y, raio);
    ctx.closePath();
  }
}

function studioDesenhaBloco(ctx, clip, gravacao, selecionada) {
  const { bloco } = studioBloco(clip);
  const offset = (clip.offset_ms || 0) / 1000;
  const x0 = studioSegundoParaX(offset);
  const x1 = studioSegundoParaX(offset + studioDuracaoEditada(clip) / 1000);
  if (x1 < 0 || x0 > studioLarguraCanvas) return;
  ctx.save();
  ctx.fillStyle = gravacao
    ? (selecionada ? 'rgba(239, 68, 68, 0.18)' : 'rgba(239, 68, 68, 0.10)')
    : (selecionada ? 'rgba(255, 255, 255, 0.07)' : 'rgba(255, 255, 255, 0.045)');
  studioRetanguloRedondo(ctx, x0, bloco.topo, Math.max(2, x1 - x0), bloco.altura, STUDIO_BLOCO_RAIO);
  ctx.fill();
  ctx.restore();
}

function studioDesenhaFundoDaPista(ctx, clip, gravacao) {
  const { pista } = studioBloco(clip);
  ctx.save();
  ctx.fillStyle = gravacao ? 'rgba(239, 68, 68, 0.06)' : 'rgba(255, 255, 255, 0.025)';
  ctx.fillRect(0, pista.topo, studioLarguraCanvas, pista.altura);
  ctx.restore();
}

function studioDesenhaBordaDaPista(ctx, clip, gravacao) {
  const { pista } = studioBloco(clip);
  const y0 = Math.round(pista.topo) + 0.5;
  const y1 = Math.round(pista.topo + pista.altura) - 0.5;
  ctx.save();
  ctx.strokeStyle = gravacao ? 'rgba(225, 29, 72, 0.9)' : 'rgba(255, 255, 255, 0.35)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, y0);
  ctx.lineTo(studioLarguraCanvas, y0);
  ctx.moveTo(0, y1);
  ctx.lineTo(studioLarguraCanvas, y1);
  ctx.stroke();
  ctx.restore();
}

function studioDesenha() {
  if ((!studioArrastando || studioArrastandoCursor) && !studio.selection) {
    studioVistaInicio = Math.max(0, studioPosicao()) - studioVistaSegundos / 2;
  }
  const cortar = document.getElementById('studioCutBtn');
  if (cortar) {
    cortar.hidden = !studio.selection;
    cortar.disabled = !studio.selection || !studio.canEdit || studio.recording;
  }
  const juntar = document.getElementById('studioJoinBtn');
  if (juntar) {
    juntar.hidden = !studioPodeJuntar(studioSelecionado());
    juntar.disabled = !studio.canEdit || studio.recording || studio.recordStarting || studio.salvando;
  }
  if (!studioWave || !studioAjustaCanvas()) return;
  const ctx = studioWave.getContext('2d');
  ctx.clearRect(0, 0, studioLarguraCanvas, studioAlturaCanvas);

  const selecionado = String(studio.selected);
  const pistas = studioPistasDeGravacao();
  const base = studioClip(STUDIO_BASE_ID);
  const clipSelecionado = studioSelecionado();
  const selecionadoEhGravacao = !!clipSelecionado && clipSelecionado.id !== STUDIO_BASE_ID;

  if (pistas && clipSelecionado) studioDesenhaFundoDaPista(ctx, clipSelecionado, selecionadoEhGravacao);

  if (pistas) {
    const bordas = new Set();
    const pistasTodas = [{ id: STUDIO_BASE_ID }, ...studio.layers];
    if (studio.recording) pistasTodas.push({ id: STUDIO_GRAVANDO_ID });
    pistasTodas.forEach((clip) => {
      const pista = studioPista(clip);
      bordas.add(Math.round(pista.topo + pista.altura));
      if (clip.id !== STUDIO_BASE_ID) bordas.add(Math.round(pista.topo));
    });
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    bordas.forEach((y) => {
      const linha = Math.min(y, studioAlturaCanvas - 1) + 0.5;
      ctx.moveTo(0, linha);
      ctx.lineTo(studioLarguraCanvas, linha);
    });
    ctx.stroke();
    ctx.restore();
  }

  studioDesenhaGrade(ctx);

  if (base) {
    const onda = studioBloco(base).onda;
    studioDesenhaBloco(ctx, base, false, pistas > 0 && selecionado === STUDIO_BASE_ID);
    studioDesenhaClip(ctx, base, onda.topo, onda.altura, STUDIO_COR_ONDA,
                      selecionado === STUDIO_BASE_ID);
  }
  studio.layers.forEach((camada) => {
    const ativa = String(camada.id) === selecionado;
    const onda = studioBloco(camada).onda;
    studioDesenhaBloco(ctx, camada, true, ativa);
    studioDesenhaClip(ctx, camada, onda.topo, onda.altura, '#ef4444', ativa);
  });
  if (studio.recording) studioDesenhaGravacao(ctx);

  if (pistas && clipSelecionado) studioDesenhaBordaDaPista(ctx, clipSelecionado, selecionadoEhGravacao);

  studioDesenhaSelecao(ctx);
  studioDesenhaCursor(ctx);
  studioPintaRelogio();
}

function studioDesenhaGravacao(ctx) {
  const { bloco, onda: banda } = studioBloco({ id: STUDIO_GRAVANDO_ID });
  const x0 = studioSegundoParaX(studio.recordOffsetMs / 1000);
  const x1 = studioSegundoParaX(studioPosicao());
  const picos = studio.recordPeaks;
  const meio = banda.topo + banda.altura / 2;

  ctx.save();
  ctx.fillStyle = 'rgba(239, 68, 68, 0.14)';
  studioRetanguloRedondo(ctx, x0, bloco.topo, Math.max(2, x1 - x0), bloco.altura, STUDIO_BLOCO_RAIO);
  ctx.fill();

  if (picos.length) {
    ctx.strokeStyle = '#ef4444';
    ctx.lineWidth = 1;
    for (let x = Math.max(0, Math.floor(x0)); x < Math.min(studioLarguraCanvas, x1); x += 3) {
      const frac = (x - x0) / Math.max(1, x1 - x0);
      const pico = picos[Math.min(picos.length - 1, Math.floor(frac * picos.length))] || 0;
      const altura = Math.max(1, Math.pow(pico, 0.75) * banda.altura * 0.9);
      ctx.beginPath();
      ctx.moveTo(x + 0.5, meio - altura / 2);
      ctx.lineTo(x + 0.5, meio + altura / 2);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function studioDesenhaSelecao(ctx) {
  if (!studio.selection) return;
  const clip = studioSelecionado();
  if (!clip) return;

  const banda = studioBloco(clip).bloco;
  const x0 = studioSegundoParaX(Math.min(studio.selection.de, studio.selection.ate));
  const x1 = studioSegundoParaX(Math.max(studio.selection.de, studio.selection.ate));

  ctx.save();
  ctx.fillStyle = 'rgba(253, 224, 71, 0.16)';
  ctx.fillRect(x0, banda.topo, Math.max(1, x1 - x0), banda.altura);
  ctx.strokeStyle = 'rgba(253, 224, 71, 0.75)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x0 + 0.5, banda.topo);
  ctx.lineTo(x0 + 0.5, banda.topo + banda.altura);
  ctx.moveTo(x1 - 0.5, banda.topo);
  ctx.lineTo(x1 - 0.5, banda.topo + banda.altura);
  ctx.stroke();
  ctx.restore();
}

function studioDesenhaCursor(ctx) {
  const x = Math.max(1, Math.min(studioLarguraCanvas - 1, studioSegundoParaX(studioPosicao())));

  ctx.save();
  ctx.strokeStyle = '#fde047';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x, STUDIO_REGUA);
  ctx.lineTo(x, studioAlturaCanvas);
  ctx.stroke();
  ctx.restore();
}

function studioPintaRelogio() {
  const agora = document.getElementById('studioTimeNow');
  const fim = document.getElementById('studioTimeTotal');
  const sel = studio.selection;
  if (agora) {
    agora.textContent = sel
      ? `${studioTempoPreciso(studioTempoReal(sel.de))} – ${studioTempoPreciso(studioTempoReal(sel.ate))}`
      : studioTempoPreciso(studioTempoReal(studioPosicao()));
    agora.classList.toggle('is-selecao', !!sel);
  }
  if (fim) fim.textContent = studioTempoPreciso(studioTempoReal(studioDuracao()));
  const zoom = document.getElementById('studioZoomValue');
  if (zoom) zoom.textContent = `${Number(studioTempoReal(studioVistaSegundos).toFixed(2))} s`;
  const menos = document.getElementById('studioZoomOut');
  const mais = document.getElementById('studioZoomIn');
  if (menos) menos.disabled = studioVistaSegundos >= Math.max(12, studioDuracao() * 2);
  if (mais) mais.disabled = studioVistaSegundos <= 1;
}

function studioTempoPreciso(segundos) {
  const centesimos = Math.max(0, Math.floor(segundos * 100 + 0.00001));
  return `${formatTime(Math.floor(centesimos / 100))}.${String(centesimos % 100).padStart(2, '0')}`;
}

function studioZoom(fator) {
  const centro = studio.selection ? (studio.selection.de + studio.selection.ate) / 2 : Math.max(0, studioPosicao());
  studioVistaSegundos = Math.max(1, Math.min(Math.max(12, studioDuracao() * 2), studioVistaSegundos * fator));
  studioVistaInicio = centro - studioVistaSegundos / 2;
  studioDesenha();
}

document.getElementById('studioZoomIn')?.addEventListener('click', () => studioZoom(0.5));
document.getElementById('studioZoomOut')?.addEventListener('click', () => studioZoom(2));
let studioRodaTimer = null;
let studioRodaRetomar = false;
studioWave?.addEventListener('wheel', (e) => {
  if (!studioLarguraCanvas || studio.recording || studio.recordStarting) return;
  e.preventDefault();
  const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
  if (!studioRodaTimer) { studioRodaRetomar = studio.playing; studioPausar(); }
  studio.selection = null;
  studioSeek(studioPosicao() + delta * studioVistaSegundos / studioLarguraCanvas);
  clearTimeout(studioRodaTimer);
  studioRodaTimer = setTimeout(() => {
    studioRodaTimer = null;
    if (studioRodaRetomar) studioTocar(studio.position);
  }, 220);
}, { passive: false });

const STUDIO_PEGA_CURSOR = 9;

let studioArrastando = false;
let studioArrasteX0 = 0;
let studioArrastandoCursor = false;
let studioArrasteRetomar = false;
let studioArrastePosicao = 0;

function studioEmCimaDoCursor(x) {
  return Math.abs(x - studioSegundoParaX(studioPosicao())) <= STUDIO_PEGA_CURSOR;
}

studioWave?.addEventListener('pointerdown', (e) => {
  if (!studioLarguraCanvas || studio.recording || studio.recordStarting || e.button > 0) return;
  e.preventDefault();
  const caixa = studioWave.getBoundingClientRect();
  const x = e.clientX - caixa.left;

  studioArrastando = true;
  studioArrasteX0 = x;
  studioArrastandoCursor = studioEmCimaDoCursor(x);
  studioArrasteRetomar = studio.playing;
  studioArrastePosicao = Math.max(0, studioPosicao());
  studio.selection = null;
  studioPausar();
  studioWave.setPointerCapture(e.pointerId);

  studioDesenha();
});

studioWave?.addEventListener('pointermove', (e) => {
  const caixa = studioWave.getBoundingClientRect();
  const x = e.clientX - caixa.left;

  if (!studioArrastando) {
    studioWave.style.cursor = studioEmCimaDoCursor(x) ? 'ew-resize' : '';
    return;
  }

  if (studioArrastandoCursor) {
    const porPixel = studioVistaSegundos / (studioLarguraCanvas || 1);
    studioSeek(studioArrastePosicao + (x - studioArrasteX0) * porPixel);
    return;
  }

  if (Math.abs(x - studioArrasteX0) < 4) return;
  studio.selection = {
    de: studioXParaSegundo(Math.min(studioArrasteX0, x)),
    ate: studioXParaSegundo(Math.max(studioArrasteX0, x)),
  };
  studioDesenha();
});

function studioTerminaArraste(e) {
  if (!studioArrastando) return;
  studioArrastando = false;
  try { studioWave.releasePointerCapture(e.pointerId); } catch (err) {  }

  if (e.type === 'pointercancel') {
    studio.selection = null;
    studioArrastandoCursor = false;
    studioSeek(studioArrastePosicao);
    if (studioArrasteRetomar) studioTocar(studio.position);
    studioArrasteRetomar = false;
    return;
  }

  if (studioArrastandoCursor) {
    studioArrastandoCursor = false;
    if (studioArrasteRetomar) studioTocar(studio.position);
    studioArrasteRetomar = false;
    studioDesenha();
    return;
  }

  const caixa = studioWave.getBoundingClientRect();
  const x = e.clientX - caixa.left;
  if (!studio.selection || Math.abs(x - studioArrasteX0) < 4) {
    studio.selection = null;
    studioSeek(studioXParaSegundo(x));
    if (studioArrasteRetomar) studioTocar(studio.position);
  }
  studioArrasteRetomar = false;
  studioDesenha();
}

studioWave?.addEventListener('pointerup', studioTerminaArraste);
studioWave?.addEventListener('pointercancel', studioTerminaArraste);

document.addEventListener('pointerdown', (e) => {
  if (!studioAberto || !studio.selection) return;
  const alvo = e.target;
  if (!(alvo instanceof Element)) return;
  if (studioWave && (alvo === studioWave || studioWave.contains(alvo))) return;
  if (alvo.closest('#studioCutBtn, .studio-zoom')) return;

  studio.selection = null;
  studioDesenha();
}, true);

document.addEventListener('keydown', (e) => {
  if (!studioAberto || (e.key !== 'Delete' && e.key !== 'Backspace')) return;
  const alvo = e.target;
  if (alvo && (alvo.tagName === 'INPUT' || alvo.tagName === 'TEXTAREA' || alvo.isContentEditable)) return;
  if (!studio.selection) return;

  e.preventDefault();
  studioApagaSelecao();
});

document.getElementById('studioCutBtn')?.addEventListener('click', studioApagaSelecao);
document.getElementById('studioJoinBtn')?.addEventListener('click', studioJuntaTrechos);

function studioJuntaTrechos() {
  if (!studioAberto || !studio.canEdit || studio.recording || studio.recordStarting || studio.salvando) return;
  const clip = studioSelecionado();
  if (!studioPodeJuntar(clip)) return;
  const offset = (clip.offset_ms || 0) / 1000;
  const atual = studioPosicao();
  const original = studioTempoOriginal(clip, atual - offset);
  const removido = studioDuracaoEditada(clip);
  clip.settings.joined_cuts = clip.settings.cuts.map(c => ({ ...c }));
  studio.selection = null;
  studio.sujo = true;
  const pos = atual < offset ? atual : offset + studioTempoEditado(clip, original);
  studioSeek(Math.min(studioDuracao(), pos));
  studioPinta();
  showToast('Trechos unidos.');
}

function studioApagaSelecao() {
  if (!studioAberto || !studio.selection || studio.recording) return;
  if (!studio.canEdit) {
    showToast('Studio desligado.');
    return;
  }

  const clip = studioSelecionado();
  const entra = (clip.offset_ms || 0) / 1000;
  const de = (Math.min(studio.selection.de, studio.selection.ate) - entra) * 1000;
  const ate = (Math.max(studio.selection.de, studio.selection.ate) - entra) * 1000;

  if (!studioCorta(clip, de, ate)) {
    showToast('Selecione um trecho.');
    return;
  }
  studio.selection = null;
  studio.sujo = true;
  studioReagenda();
  studioPinta();
  showToast('Trecho apagado.');
}

window.addEventListener('resize', () => { if (studioAberto) studioDesenha(); });

function studioPintaTransporte() {
  if (studioPlayBtn) {
    studioPlayBtn.innerHTML = studio.playing ? STUDIO_ICONE_PAUSE : STUDIO_ICONE_PLAY;
    studioPlayBtn.setAttribute('aria-label', studio.playing ? 'Pausar' : 'Tocar');
    studioPlayBtn.classList.toggle('is-playing', studio.playing);
  }
  if (studioRecBtn) {
    studioRecBtn.classList.toggle('is-recording', studio.recording);
    studioRecBtn.setAttribute('aria-pressed', String(studio.recording));
  }
  studioPintaMetronomo();
}

studioPlayBtn?.addEventListener('click', () => {
  if (studio.playing) studioPausar(); else studioTocar();
});

document.getElementById('studioRewindBtn')?.addEventListener('click', () => studioSeek(0));


function studioEscreveFicha(dados) {
  const chaveEl = document.getElementById('studioChipKey');
  const bpmEl = document.getElementById('studioChipBpm');
  const fichaEl = document.getElementById('studioChipSpecs');
  if (!chaveEl) return;

  studioFichaOriginal = {
    key: (dados && dados.key) || null,
    bpm: (dados && (dados.bpm_exato || dados.bpm)) || null,
  };
  studioPintaChipsMusicais();
  fichaEl.textContent = dados ? studioFormatoDaFicha(dados) : '—';
  studioPintaMetronomo();
  studioReiniciaMetronomo();
}

const STUDIO_NOTAS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

let studioFichaOriginal = { key: null, bpm: null };

function studioTransporTom(tom, semitons) {
  const m = /^([A-G]#?)\s+(Maj|Min)$/.exec(tom || '');
  if (!m) return tom;
  const i = STUDIO_NOTAS.indexOf(m[1]);
  if (i < 0) return tom;
  const passo = Math.round(semitons);
  return `${STUDIO_NOTAS[(((i + passo) % 12) + 12) % 12]} ${m[2]}`;
}

function studioPintaChipsMusicais() {
  const chaveEl = document.getElementById('studioChipKey');
  const bpmEl = document.getElementById('studioChipBpm');
  if (!chaveEl || !bpmEl) return;
  const { key, bpm } = studioFichaOriginal;
  const velocidade = studio.settings ? studioVelocidade() : 1;
  const semitons = studio.settings ? studioTom() : 0;

  const tomAgora = key ? studioTransporTom(key, semitons) : null;
  chaveEl.textContent = tomAgora || '—';
  chaveEl.title = key && tomAgora !== key ? `Original: ${key}` : '';
  chaveEl.classList.toggle('is-changed', !!key && tomAgora !== key);

  const bpmAgora = bpm ? Math.round(bpm * velocidade) : null;
  bpmEl.textContent = bpmAgora ? `${bpmAgora} BPM` : '— BPM';
  const mudou = !!bpm && Math.abs(velocidade - 1) > 1e-6;
  bpmEl.title = mudou ? `Original: ${Math.round(bpm)} BPM` : '';
  bpmEl.classList.toggle('is-changed', mudou);
}

async function studioPintaFicha() {
  if (!studio.trackId) return;
  const faixa = studio.trackId;

  const emCache = analiseEmCache(faixa);
  studioEscreveFicha(emCache);

  const dados = emCache || await analiseDaFaixa(faixa);
  if (studio.trackId !== faixa) return;
  if (!emCache) studioEscreveFicha(dados);

  if (!analiseIncompleta(dados)) return;
  studioAnalisaFaixa(faixa);
}

function studioFormatoDaFicha(dados) {
  const partes = [];
  if (dados.format) partes.push(dados.format);
  if (dados.sample_rate) partes.push(`${(dados.sample_rate / 1000).toFixed(1)} kHz`);
  if (dados.bit_depth) partes.push(`${dados.bit_depth}-bit`);
  if (dados.channels === 1) partes.push('mono');
  return partes.length ? partes.join(' · ') : '—';
}

async function studioAnalisaFaixa(faixa) {
  if (!window.SarauTrackAnalysis) return;
  for (let espera = 0; espera < 20 && !studio.baseBuffer; espera++) {
    await new Promise((pronto) => setTimeout(pronto, 250));
  }
  if (!studio.baseBuffer || studio.trackId !== faixa) return;

  const dados = await analisaSeFaltar(faixa, studio.baseBuffer);
  if (studio.trackId !== faixa) return;
  studioEscreveFicha(dados);
}

/* =========================================================================
 * Studio: a onda e o transporte.
 *
 * Abre pelo menu de três pontinhos da faixa. Aqui moram a abertura e o
 * fechamento do modal, o desenho da onda (com a régua que acompanha o cursor, a
 * seleção do mouse e os trechos cortados) e os botões de tocar e gravar.
 * Camadas, efeitos e salvar estão em `room/studio/mixer.js`; o áudio, em
 * `studio.js`.
 *
 * Duas regras que valem pra tudo abaixo:
 *
 *  * **Editar tira você do sincronismo da sala.** Ao abrir, o player local
 *    se desliga do transporte compartilhado (`player.detachRoom()`) e só
 *    volta ao fechar: ninguém consegue editar uma música que a mão de
 *    outra pessoa está arrastando.
 *  * **Nada sai daqui sem "Salvar".** Gravar, cortar e girar um efeito
 *    mudam a prévia na hora; só o botão manda pro servidor, e "Cancelar"
 *    devolve o que estava salvo.
 *
 * Parte da sala (static/js/room/). Os arquivos compartilham escopo e são
 * carregados na ordem definida em rooms/partials/room/_scripts.html — a
 * ordem importa: cada um usa o que os anteriores declararam.
 * ====================================================================== */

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

// a pista do take em andamento não é uma camada ainda: tem id próprio só
// pra `studioPista` saber onde desenhá-la
const STUDIO_GRAVANDO_ID = 'gravando';

function studioErro(mensagem) {
  if (studioErrorEl) studioErrorEl.textContent = mensagem || '';
}

/** Quem pode abrir o Studio: o host sempre; convidado só com "Permitir
 *  colaboração de studio" ligada. O servidor confere a mesma regra em toda
 *  gravação e todo salvamento — esconder o item do menu é conveniência,
 *  não permissão. */
function podeUsarStudio() {
  return IS_HOST || !!STUDIO_COLLAB;
}

/** Mostra ou esconde o item "Studio" no menu da faixa. Chamado no boot e a
 *  cada `room.update`, porque o host pode virar o interruptor com a sala
 *  cheia — e quem já estava no Studio sem direito é mandado embora. */
function pintaAcessoAoStudio() {
  const item = document.getElementById('trackMenuStudio');
  if (item) item.hidden = !podeUsarStudio();
  studio.canEdit = podeUsarStudio();
  if (!studio.canEdit && (studioAberto || studioPreparando)) {
    showToast('Studio desligado.');
    fechaStudio();
  }
}

// ---------------------------------------------------------------------
// trava de edição: uma pessoa por faixa
// ---------------------------------------------------------------------
//
// Quem abre o Studio de uma faixa pega a trava dela no servidor e a renova
// enquanto o painel está aberto. Quem tenta abrir a mesma faixa nesse meio
// tempo recebe o aviso com o nome de quem está editando. Sem renovação
// (aba fechada, internet caiu) a trava caduca sozinha no servidor.

const STUDIO_TRAVA_RENOVA_MS = 20000;
let studioTravaFaixa = null;
let studioTravaTimer = null;

async function studioPegaTrava(trackId) {
  const { ok, status, data } = await postJson(`/api/rooms/${ROOM_ID}/studio-lock/`, { track: trackId })
    .catch(() => ({ ok: false, status: 0, data: {} }));
  if (status === 409) return { ok: false, quem: (data && data.editing_by) || 'Outra pessoa' };
  // qualquer outro erro não bloqueia aqui: o servidor recusa o que for
  // proibido na hora de salvar, e a rede instável não deve trancar ninguém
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
  // keepalive: a soltura sai mesmo se for o fechamento da aba que chamou
  fetch(`/api/rooms/${ROOM_ID}/studio-lock/`, {
    method: 'DELETE',
    keepalive: true,
    headers: { 'Content-Type': 'application/json', 'X-CSRFToken': CSRF_TOKEN },
    body: JSON.stringify({ track: faixa }),
  }).catch(() => { /* caduca sozinha no servidor */ });
}

window.addEventListener('pagehide', studioSoltaTrava);

// ---------------------------------------------------------------------
// abrir e fechar
// ---------------------------------------------------------------------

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

  // outra pessoa está com esta faixa aberta: avisa quem é e não abre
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
  // Resume on the original gesture, while the room continues playing.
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
    studioAlinhaCamadas();   // a lista foi pintada com o modal escondido (largura zero)
    studioPintaStems();
    studioTocar(0);
    // Canvas panels need a visible layout before starting their draw loops.
    studioPintaFicha();
    studioPinta();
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
  studioPreparando?.remove();
  studioPreparando = null;
  studioSoltaTrava();
  if (!studioAberto) return;
  studioAberto = false;
  if (studio.recording) studioPararGravacao();
  studioParaMetronomo();     // o clique é do painel: some com ele
  studioPausar();
  studioDescartaCanais();
  // volta pro sincronismo e pula pro ponto em que a sala está agora
  player.attachRoom();
  closeModal(studioModal);
}

// Esc e clique fora fecham como qualquer modal — mas o Studio tem
// desmontagem própria (sair do sincronismo é um estado, não uma classe de
// CSS). O handler genérico já escondeu o modal quando este roda, por isso
// a decisão é por `studioAberto`, e não por `hidden`.
studioModal?.addEventListener('click', (e) => {
  if (e.target === studioModal) fechaStudio();
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || (!studioAberto && !studioPreparando)) return;
  // Esc dentro de um campo é "desfaz o que eu estava escrevendo", não
  // "fecha o Studio" — quem trata isso é o próprio campo
  const alvo = document.activeElement;
  if (alvo && (alvo.isContentEditable || alvo.tagName === 'INPUT')) return;
  fechaStudio();
});

// ---------------------------------------------------------------------
// a onda
// ---------------------------------------------------------------------
//
// Base em cima, camadas embaixo — como na mesa: a faixa que já existia e o
// que se gravou por cima dela, na mesma régua de tempo. Por cima de tudo
// vão a seleção (o trecho que o Delete apaga) e o cursor. Durante a
// reprodução, a régua e a onda passam sob o cursor centralizado.

let studioLarguraCanvas = 0;
let studioAlturaCanvas = 0;
let studioVistaSegundos = 12;
let studioVistaInicio = -6;
const studioPicosDetalhados = new WeakMap();
const STUDIO_BLOCO_PICO = 256;

/** Pequenos blocos em cache preservam os transientes ao ampliar a onda.
 * Só percorre as amostras visíveis, uma vez por bloco e por buffer. */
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

/** Desenha um clip na faixa horizontal que lhe cabe. O que foi cortado não
 *  é desenhado: sumiu de verdade, e é essa ausência que confirma o corte
 *  sem precisar de legenda. */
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

  // Barras presas ao TEMPO, não ao pixel: cada uma cobre sempre o mesmo
  // trecho do áudio e só desliza (em subpixel) quando a régua anda. Presas
  // ao pixel, cada quadro reamostrava a coluna e a onda "tremia".
  ctx.save();
  ctx.fillStyle = cor;
  ctx.globalAlpha = mudo ? 0.18 : (forte ? 1 : 0.34);
  const dt = STUDIO_BARRA_PASSO * studioVistaSegundos / Math.max(1, studioLarguraCanvas);
  const k0 = Math.max(0, Math.floor((studioVistaInicio - offset) / dt));
  const k1 = Math.min(Math.ceil(editada / dt), Math.ceil((studioVistaInicio + studioVistaSegundos - offset) / dt));
  for (let k = k0; k < k1; k++) {
    const segundo = k * dt;
    const parte = partes.find((p) => segundo >= p.inicio && segundo < p.fim);
    if (!parte) continue;   // cortado
    const original = parte.de + segundo - parte.inicio;
    const fim = Math.min(parte.ate, original + dt);
    const pico = clip.buffer ? studioPicoDoTrecho(clip.buffer, original, fim)
      : picos[Math.min(picos.length - 1, Math.floor(original / dur * picos.length))] || 0;
    // silêncio vira um pontinho do tamanho da largura da barra: em fila,
    // eles desenham a linha pontilhada no meio do bloco
    const altura = Math.min(faixaAltura, Math.max(STUDIO_BARRA_LARGURA, Math.pow(pico, 0.6) * faixaAltura));
    ctx.fillRect(studioSegundoParaX(offset + segundo), meio - altura / 2, STUDIO_BARRA_LARGURA, altura);
  }
  ctx.restore();
}

/** Quantas pistas de gravação o canvas tem agora: as camadas mais a que
 *  está sendo gravada neste instante. Zero quer dizer que a faixa ainda
 *  não tem overdub nenhum. */
function studioPistasDeGravacao() {
  return studio.layers.length + (studio.recording ? 1 : 0);
}

// A cor da faixa original. Cinza claro, e não branco: no fundo #242424 o
// branco puro vibrava, e a onda passava a ser a coisa mais forte da tela —
// mais forte até que o cursor amarelo, que é o que precisa saltar.
const STUDIO_COR_ONDA = '#f2f2f2';
const STUDIO_BARRA_PASSO = 3;       // px entre barras (no zoom atual)
const STUDIO_BARRA_LARGURA = 1.5;   // px de cada barra
const STUDIO_REGUA = 18;            // px da régua de tempo no topo

// Grade de fundo: traços verticais bem claros, atrás da onda. São uma
// régua — dão noção de distância entre dois pontos do áudio, que uma onda
// sozinha não dá. Espaçamento ALVO, não contagem fixa: com um número fixo
// de divisões, o painel mais estreito amontoaria os traços e o mais largo
// os deixaria longe demais um do outro.
const STUDIO_GRADE_PASSO = 100;   // pixels entre traços, aproximado

/** Os traços verticais do fundo. Desenhados antes de tudo que é onda. */
function studioDesenhaGrade(ctx) {
  // Régua no topo: tracinhos curtos (e um maior a cada 5), interrompidos
  // onde o relógio escreve o tempo atual (centro) e o total (direita).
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

// Respiro entre a onda e a moldura do palco. O pico mais alto encostando
// na borda lia como onda CORTADA — e num editor, "cortado" quer dizer uma
// coisa muito específica. O cursor e o fundo das pistas continuam indo de
// ponta a ponta: quem recua é o desenho da onda, não a régua de tempo.
const STUDIO_RESPIRO = 10;

/** Onde o desenho das ondas pode ir (o canvas menos o respiro). */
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

// --- pistas e blocos (visual de DAW) ----------------------------------
//
// Cada camada mora numa PISTA que vai de ponta a ponta do canvas, e o
// áudio dela é um BLOCO de cantos arredondados que ocupa só o trecho de
// tempo em que ela toca. A pista selecionada ganha fundo tingido e uma
// linha fina em cima e embaixo, de ponta a ponta — é assim que se vê qual
// camada os cortes e os efeitos vão atingir.

const STUDIO_BLOCO_RECUO = 6;    // px entre a borda da pista e o bloco
const STUDIO_ONDA_RECUO = 8;     // px entre a borda do bloco e a onda
const STUDIO_BLOCO_RAIO = 8;

/** A régua fica fora; base, gravações prontas e take em andamento dividem
 *  igualmente o restante do canvas. A altura se adapta ao adicionar ou
 *  remover uma camada, sem dar mais espaço à faixa original. */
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

/** O bloco dentro da pista (e a área da onda dentro do bloco). */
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

/** O bloco de uma camada: vai de onde ela entra até onde ela acaba. */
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

/** Fundo tingido da pista selecionada (vai antes de tudo). */
function studioDesenhaFundoDaPista(ctx, clip, gravacao) {
  const { pista } = studioBloco(clip);
  ctx.save();
  ctx.fillStyle = gravacao ? 'rgba(239, 68, 68, 0.06)' : 'rgba(255, 255, 255, 0.025)';
  ctx.fillRect(0, pista.topo, studioLarguraCanvas, pista.altura);
  ctx.restore();
}

/** As duas linhas finas da pista selecionada, de ponta a ponta. */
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
  // A régua acompanha o cursor (ele fica no meio e a onda passa por baixo)
  // sempre — inclusive enquanto se ARRASTA o cursor. Só a seleção de
  // trecho congela a vista, pra um mesmo pixel continuar valendo o mesmo
  // instante enquanto o trecho é marcado.
  if ((!studioArrastando || studioArrastandoCursor) && !studio.selection) {
    studioVistaInicio = Math.max(0, studioPosicao()) - studioVistaSegundos / 2;
  }
  const cortar = document.getElementById('studioCutBtn');
  if (cortar) {
    cortar.hidden = !studio.selection;   // "Apagar" só existe com um trecho escolhido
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

  // 1. fundo da pista selecionada (só com mais de uma pista: sozinha, a
  //    base não tem de quem se distinguir)
  if (pistas && clipSelecionado) studioDesenhaFundoDaPista(ctx, clipSelecionado, selecionadoEhGravacao);

  // 2. divisórias cinza entre TODAS as pistas (base e cada gravação),
  //    selecionadas ou não: é o que mostra onde cada camada mora. A pista
  //    selecionada ganha a borda colorida por cima, no passo 5.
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
      // a última (fundo da pista de baixo) cai rente à borda do canvas
      const linha = Math.min(y, studioAlturaCanvas - 1) + 0.5;
      ctx.moveTo(0, linha);
      ctx.lineTo(studioLarguraCanvas, linha);
    });
    ctx.stroke();
    ctx.restore();
  }

  // 3. a régua (fundo — uma linha por cima da onda pareceria um corte)
  studioDesenhaGrade(ctx);

  // 4. blocos e ondas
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

  // 5. a borda da pista selecionada, por cima dos blocos
  if (pistas && clipSelecionado) studioDesenhaBordaDaPista(ctx, clipSelecionado, selecionadoEhGravacao);

  studioDesenhaSelecao(ctx);
  studioDesenhaCursor(ctx);
  studioPintaRelogio();
}

/** A onda do take EM ANDAMENTO: os picos que o analisador colheu quadro a
 *  quadro, espalhados entre o ponto em que a gravação começou e o cursor.
 *  Sem isto, gravar era um retângulo vazio até o encoder fechar o arquivo
 *  — não dava pra ver se o microfone estava captando. */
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

/** O trecho selecionado, na faixa da camada escolhida — é ele que o Delete
 *  apaga, então o destaque fica onde o corte vai acontecer, e não na
 *  altura inteira do canvas. */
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
  // com um trecho selecionado, o relógio do topo mostra o TRECHO, numa
  // etiqueta amarela (a cor da seleção), no lugar do tempo atual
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
// Sem slider: navega-se pela própria onda — clique/arraste no cursor e a
// roda do mouse (ou o trackpad) empurra a régua pros lados.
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

// --- o mouse em cima da onda -----------------------------------------
//
// Três gestos no mesmo canvas, e a diferença entre eles é ONDE o dedo
// desce:
//
//  * em cima do cursor amarelo -> ARRASTA o cursor. A música acompanha:
//    solto em qualquer ponto, é dali que ela continua. É o gesto que
//    faltava — antes, chegar a um ponto exato era clicar, errar, clicar de
//    novo, porque cada clique era um salto às cegas;
//  * em qualquer outro lugar, andando -> SELECIONA um trecho (o que o
//    Delete apaga);
//  * em qualquer outro lugar, sem andar -> só move o cursor pra lá.
//
// Os dois últimos são o mesmo gesto até o dedo andar, então a decisão
// entre eles é tomada no `pointerup`, pela distância percorrida.

const STUDIO_PEGA_CURSOR = 9;   // raio, em pixels, pra "desci em cima dele"

let studioArrastando = false;
let studioArrasteX0 = 0;
let studioArrastandoCursor = false;
let studioArrasteRetomar = false;
let studioArrastePosicao = 0;

/** O dedo desceu perto do cursor? */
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
  // Congela a régua durante a seleção; um mesmo pixel continua valendo
  // o mesmo instante. Só o transporte é retomado ao soltar o cursor.
  studioPausar();
  studioWave.setPointerCapture(e.pointerId);

  // pegar o cursor não o move: ele só passa a seguir o arraste
  studioDesenha();
});

studioWave?.addEventListener('pointermove', (e) => {
  const caixa = studioWave.getBoundingClientRect();
  const x = e.clientX - caixa.left;

  // sem botão apertado: o ponteiro só avisa que dá pra pegar o cursor
  if (!studioArrastando) {
    studioWave.style.cursor = studioEmCimaDoCursor(x) ? 'ew-resize' : '';
    return;
  }

  if (studioArrastandoCursor) {
    // Arrastar o cursor é "puxar a fita": o cursor continua no meio e a
    // onda desliza por baixo, junto com o mouse, quadro a quadro — antes a
    // vista ficava congelada e só saltava pro lugar novo ao soltar.
    // Arrastar pra direita avança, como mover o cursor pra direita.
    // Prévia pausada durante o gesto; o áudio só retoma ao soltar.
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
  try { studioWave.releasePointerCapture(e.pointerId); } catch (err) { /* já solto */ }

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
    studioSeek(studioXParaSegundo(x));     // clique seco: só move o cursor
    if (studioArrasteRetomar) studioTocar(studio.position);
  }
  studioArrasteRetomar = false;
  studioDesenha();
}

studioWave?.addEventListener('pointerup', studioTerminaArraste);
studioWave?.addEventListener('pointercancel', studioTerminaArraste);

/** Clicou fora da onda -> a seleção some. Um trecho destacado é um estado
 *  armado (o Delete e o "Cortar" miram nele), e deixá-lo aceso enquanto a
 *  mão já está em outro canto do modal é pedir um corte por engano.
 *
 *  O "Cortar" é a exceção óbvia: ele existe pra agir SOBRE a seleção, e o
 *  `pointerdown` chega antes do `click`, então limpar aqui apagaria o
 *  trecho justo no gesto que quer cortá-lo. */
document.addEventListener('pointerdown', (e) => {
  if (!studioAberto || !studio.selection) return;
  const alvo = e.target;
  if (!(alvo instanceof Element)) return;
  if (studioWave && (alvo === studioWave || studioWave.contains(alvo))) return;
  if (alvo.closest('#studioCutBtn, .studio-zoom')) return;

  studio.selection = null;
  studioDesenha();
}, true);   // captura: o clique pode ser engolido antes de chegar ao document

/** Delete (ou Backspace) apaga o trecho selecionado DA CAMADA escolhida.
 *  O tempo não anda pra trás: o trecho vira silêncio e o resto fica onde
 *  estava — encurtar a faixa tiraria do lugar as camadas gravadas contra
 *  aquele instante. */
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
  studioReagenda();      // um corte muda o que está agendado, não um valor
  studioPinta();
  showToast('Trecho apagado.');
}

window.addEventListener('resize', () => { if (studioAberto) studioDesenha(); });

// ---------------------------------------------------------------------
// transporte
// ---------------------------------------------------------------------

function studioPintaTransporte() {
  if (studioPlayBtn) {
    // o ícone É o estado: quadrado enquanto toca, triângulo quando parado
    studioPlayBtn.innerHTML = studio.playing ? STUDIO_ICONE_PAUSE : STUDIO_ICONE_PLAY;
    studioPlayBtn.setAttribute('aria-label', studio.playing ? 'Pausar' : 'Tocar');
    studioPlayBtn.classList.toggle('is-playing', studio.playing);
  }
  if (studioRecBtn) {
    studioRecBtn.classList.toggle('is-recording', studio.recording);
    studioRecBtn.setAttribute('aria-pressed', String(studio.recording));
  }
  // o metrônomo só existe com a faixa andando: pausar o transporte é o que
  // o desliga, e não um segundo clique no botão
  studioPintaMetronomo();
}

studioPlayBtn?.addEventListener('click', () => {
  if (studio.playing) studioPausar(); else studioTocar();
});

document.getElementById('studioRewindBtn')?.addEventListener('click', () => studioSeek(0));

studioRecBtn?.addEventListener('click', () => studioGravar());

// ---------------------------------------------------------------------
// ficha da faixa
// ---------------------------------------------------------------------

/** Tom, BPM e ficha técnica da faixa aberta. Vêm do mesmo endpoint que o
 *  antigo "Mais informações" usava — o Studio tomou o lugar dele no menu,
 *  então a ficha veio junto em vez de sumir. */
/** Escreve os chips com o que se sabe agora. Separado da busca porque é
 *  chamado três vezes: com o cache na abertura, com a resposta da rede e
 *  de novo quando a análise local termina. */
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

// Tom e BPM MEDIDOS da faixa (sem Speed/Pitch). Os chips mostram o que se
// OUVE agora, calculado a partir destes.
let studioFichaOriginal = { key: null, bpm: null };

/** "D# Min" deslocado de `semitons` (arredondado pro semitom mais perto). */
function studioTransporTom(tom, semitons) {
  const m = /^([A-G]#?)\s+(Maj|Min)$/.exec(tom || '');
  if (!m) return tom;
  const i = STUDIO_NOTAS.indexOf(m[1]);
  if (i < 0) return tom;
  const passo = Math.round(semitons);
  return `${STUDIO_NOTAS[(((i + passo) % 12) + 12) % 12]} ${m[2]}`;
}

/**
 * Os chips de tom e BPM acompanham os sliders.
 *
 * O BPM é o medido vezes a velocidade (128 a 0,75x toca a 96). O tom é o
 * medido deslocado pelo que se ouve (`studioTom`): em varispeed é o que a
 * velocidade desloca, fora dele o que o Pitch pediu — arredondado pro
 * semitom mais perto. Passando o mouse, o chip mostra o valor original.
 */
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

  // O cache primeiro, SEM await: a sala já buscou a ficha de cada faixa no
  // aquecimento (ver waveform.js), então o painel abre preenchido. Só
  // quando ela não está lá é que os chips passam por um traço.
  const emCache = analiseEmCache(faixa);
  studioEscreveFicha(emCache);

  const dados = emCache || await analiseDaFaixa(faixa);
  if (studio.trackId !== faixa) return;      // trocaram de faixa no meio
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

/** Calcula tom e BPM na PRIMEIRA vez que alguém abre a faixa, e devolve
 *  pro servidor. Aqui sai de graça: o buffer da base já foi decodificado
 *  pra desenhar a onda, então não há um segundo download nem uma segunda
 *  decodificação. */
async function studioAnalisaFaixa(faixa) {
  if (!window.SarauTrackAnalysis) return;
  for (let espera = 0; espera < 20 && !studio.baseBuffer; espera++) {
    await new Promise((pronto) => setTimeout(pronto, 250));
  }
  if (!studio.baseBuffer || studio.trackId !== faixa) return;

  // `analisaSeFaltar` escreve no cache compartilhado e devolve pro
  // servidor — da próxima vez que qualquer pessoa abrir esta faixa, os
  // chips já vêm prontos. E roda em fatias: o painel continua respondendo
  // enquanto a conta acontece.
  const dados = await analisaSeFaltar(faixa, studio.baseBuffer);
  if (studio.trackId !== faixa) return;
  studioEscreveFicha(dados);
}

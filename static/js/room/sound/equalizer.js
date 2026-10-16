/* =========================================================================
 * Modal de som (abas) e o equalizador de "Personalizar".
 *
 * O painel em si — espectro, curva, bolinhas, ficha e bypass — mora em
 * `eq_panel.js`, e é o MESMO que o Studio usa. Este arquivo só diz de onde
 * vêm os números deste lado: os filtros do tocador da sala.
 *
 * Parte da sala (static/js/room/). Os arquivos compartilham escopo e são
 * carregados na ordem definida em rooms/partials/room/_scripts.html — a
 * ordem importa: cada um usa o que os anteriores declararam.
 * ====================================================================== */

// ---------------------------------------------------------------------
// modal de configurações de som
// ---------------------------------------------------------------------

const soundSettingsModal = document.getElementById('soundSettingsModal');
const eqBypassBtn = document.getElementById('eqBypassBtn');
let eqBypassed = false;

const modalTabsBar = document.querySelector('.modal-tabs');
const modalTabs = Array.from(document.querySelectorAll('.modal-tab'));
const modalTabContents = Array.from(document.querySelectorAll('.modal-tab-content'));
let activeTabIndex = 0;

/** Barrinha que desliza por baixo da aba ativa. Precisa medir com o modal
 *  já visível — antes disso `offsetWidth` é 0. */
function moveTabIndicator() {
  if (!modalTabsBar) return;
  const tab = modalTabs[activeTabIndex];
  if (!tab || !tab.offsetWidth) return;
  modalTabsBar.style.setProperty('--tab-indicator-left', `${tab.offsetLeft}px`);
  modalTabsBar.style.setProperty('--tab-indicator-width', `${tab.offsetWidth}px`);
  modalTabsBar.style.setProperty('--tab-indicator-opacity', '1');
}

/** Troca de aba com entrada direcional: ir pra aba da direita traz o
 *  conteúdo de fora pela direita; voltar traz pela esquerda. */
function activateTab(name) {
  const index = modalTabs.findIndex((t) => t.dataset.tab === name);
  if (index === -1) return;

  const goingBack = index < activeTabIndex;
  activeTabIndex = index;

  modalTabs.forEach((t, i) => t.classList.toggle('active', i === index));
  modalTabContents.forEach((c) => {
    const isTarget = c.id === `tab-${name}`;
    c.classList.toggle('from-left', isTarget && goingBack);
    c.classList.remove('active');
    if (isTarget) {
      // reinicia a animação mesmo quando é a mesma aba de antes
      void c.offsetWidth;
      c.classList.add('active');
    }
  });

  moveTabIndicator();
  if (name === 'eq') startVisualizer();
  if (name === 'efeitos') montaEfeitos();
}

document.getElementById('soundSettingsBtn').addEventListener('click', () => {
  openModal(soundSettingsModal, null);
  activeTabIndex = 0;
  activateTab('eq');
  requestAnimationFrame(moveTabIndicator);   // modal visível: agora dá pra medir
  player.resumeContext();
  startVisualizer();
});

modalTabs.forEach((tab) => {
  tab.addEventListener('click', () => activateTab(tab.dataset.tab));
});

window.addEventListener('resize', moveTabIndicator);

const sendSpeed = throttle((value) => player.setSpeed(value), CONTROL_THROTTLE_MS);
const sendPitch = throttle((value) => player.setPitch(value), CONTROL_THROTTLE_MS);

/** Desenha o valor de Speed (número e slider). Um lugar só, porque em
 *  varispeed quem mexe no Speed pode ser o slider do Pitch.
 *
 *  `valor` é a VELOCIDADE (1 = normal); o slider guarda o expoente dela
 *  (ver `sliderDaVelocidade`, em room/context.js), que é o que põe o 1,00x no
 *  meio do curso. */
function pintaSpeed(valor) {
  speedEl.value = sliderDaVelocidade(valor);
  speedValEl.textContent = `${Number(valor).toFixed(2)}x`;
}

speedEl.addEventListener('input', () => {
  if (!canControl(player.state)) {
    speedEl.value = sliderDaVelocidade(player.state.speed);
    showToast('Só o host controla a reprodução.');
    return;
  }
  const value = velocidadeDoSlider(speedEl.value);
  speedValEl.textContent = `${value.toFixed(2)}x`;
  // em varispeed os dois controles são o MESMO ajuste: mexer aqui move o
  // slider de Pitch junto (ver pintaPitch)
  pintaPitch();
  player._setSpeed(value);  // resposta local imediata
  sendSpeed(value);         // e um envio por vez pra sala (throttled)
});

// A legenda que ficava embaixo do Varispeed saiu: ela repetia, em três
// linhas, o que a própria linha do interruptor já explica em uma.

// --- varispeed ---------------------------------------------------------
//
// Ajuste compartilhado: host e convidados ouvem a mesma relação de tom e velocidade.
//
// Ligado, Pitch e Speed deixam de ser dois controles e passam a ser duas
// VISTAS do mesmo ajuste — é o que uma fita faz: acelerar sobe o tom, e
// não há como subir o tom sem acelerar. Então mexer num move o outro, o
// número e o slider. Antes o Pitch era só desativado, o que respondia à
// pergunta errada: ele não é inútil em varispeed, ele é o mesmo botão.
//
// A conta é exata nos dois sentidos, e não por acaso: 12 semitons = uma
// oitava = o dobro da velocidade, e as duas escalas dos sliders (0.5..2x
// e -12..+12 st) cobrem exatamente a mesma faixa.

const varispeedSwitch = document.getElementById('varispeedSwitch');

function semitonsParaVelocidade(st) {
  return Math.min(2, Math.max(0.5, Math.pow(2, st / 12)));
}

function velocidadeParaSemitons(velocidade) {
  return Math.min(12, Math.max(-12, 12 * Math.log2(velocidade || 1)));
}

/** Desenha o valor de Pitch. Em varispeed mostra o tom que a VELOCIDADE
 *  está produzindo — no número E na posição do slider, senão o controle
 *  ficaria parado mentindo enquanto o som já mudou. */
/** Semitons pro rótulo: meio semitom de resolução e sinal explícito
 *  ("+2.5 st", "-1.0 st"), mas o zero é só "0 st" — "+0.0 st" era ruído
 *  onde nada foi mexido. Usado aqui e no Studio. */
function sarauFormataSemitons(st) {
  const meio = Math.round(st * 2) / 2;
  if (meio === 0) return '0 st';
  return `${meio > 0 ? '+' : ''}${meio.toFixed(1)} st`;
}

function pintaPitch() {
  if (!pitchValEl) return;

  if (player.varispeed) {
    // O tom sai do SLIDER de velocidade, não de `player.state.speed`:
    // enquanto se arrasta, o estado da sala ainda é o de antes (ele só
    // volta pelo WebSocket) e o número ficaria um passo atrás do som.
    const st = velocidadeParaSemitons(velocidadeDoSlider(speedEl.value));
    // meio semitom de resolução no NÚMERO: a velocidade é contínua, e um
    // inteiro daria a impressão de que só passa por notas exatas
    pitchValEl.textContent = sarauFormataSemitons(st);
    if (document.activeElement !== pitchEl) pitchEl.value = st;
    return;
  }
  pitchValEl.textContent = `${pitchEl.value} st`;
}

function pintaVarispeed() {
  if (!varispeedSwitch) return;
  const ligado = player.varispeed;

  varispeedSwitch.classList.toggle('is-on', ligado);
  varispeedSwitch.setAttribute('aria-checked', String(ligado));

  // `step="any"` enquanto o varispeed está ligado: o slider precisa poder
  // parar em qualquer ponto pra acompanhar a velocidade, que é contínua.
  // Desligando, o Pitch volta a andar de semitom em semitom e ao valor que
  // a SALA tem — o tom derivado da velocidade não vale mais nada.
  pitchEl.step = ligado ? 'any' : '1';
  if (!ligado) pitchEl.value = (player.state && player.state.pitch_semitones) || 0;

  pintaPitch();
}

if (varispeedSwitch) {
  varispeedSwitch.addEventListener('click', () => {
    if (!IS_HOST) return;
    player.resumeContext();
    player.setVarispeed(!player.varispeed);
  });
}

pitchEl.addEventListener('input', () => {
  if (!canControl(player.state)) {
    pitchEl.value = player.varispeed
      ? player.varispeedSemitones()
      : player.state.pitch_semitones;
    showToast('Só o host controla a reprodução.');
    return;
  }
  const value = parseFloat(pitchEl.value);

  // Em varispeed, arrastar o Pitch é arrastar a VELOCIDADE: o tom não tem
  // como subir sozinho. Então o que vai pra sala é o speed — e o slider e
  // o número do Speed acompanham na tela.
  if (player.varispeed) {
    const velocidade = semitonsParaVelocidade(value);
    pintaSpeed(velocidade);
    pitchValEl.textContent = sarauFormataSemitons(value);
    player._setSpeed(velocidade);
    sendSpeed(velocidade);
    return;
  }

  pintaPitch();
  sendPitch(value);
});

// --- o ganho de cada banda -------------------------------------------
//
// Este equalizador tinha DOIS controles pro mesmo número: a bolinha na
// curva e um knob embaixo do painel. O knob veio antes; a bolinha chegou
// com o painel novo (o mesmo do Studio, que nunca teve knob). Dois
// controles pro mesmo ajuste é uma escolha a mais pra fazer e um lugar a
// mais pra discordar, então ficou a bolinha — que mostra ganho E
// frequência no mesmo gesto, o que o knob não fazia.
//
// O que o knob também era, sem parecer: o LUGAR onde o número morava. Ele
// guardava o valor em dB e o painel o lia de volta (`fonte.ganho`). Sem
// knob, o número precisa de uma casa própria — é este objeto.
//
// Declarado aqui em cima porque o painel (mais adiante no arquivo) lê e
// escreve nele: um `const` lá embaixo cairia na zona morta temporal.
const eqGanhoPorBanda = {};

// Escreve nos filtros do tocador. A lista de bandas é a MESMA que desenha
// o painel (`SARAU_EQ_BANDAS`, em player.js), então uma banda nova não
// precisa ser lembrada aqui.
const EQ_ESCREVE_GANHO = {
  low: (v) => player.setEqLow(v),
  mid: (v) => player.setEqMid(v),
  high: (v) => player.setEqHigh(v),
};

SARAU_EQ_BANDAS.forEach((banda) => { eqGanhoPorBanda[banda.id] = 0; });

/** Guarda o ganho da banda e o aplica no filtro. Um lugar só: quem mexe é
 *  a bolinha do painel, e é daqui que o desenho lê de volta. */
function eqDefineGanho(id, db) {
  const limite = SARAU_EQ_DB_LIMITE;
  const valor = Math.max(-limite, Math.min(limite, Number(db) || 0));
  eqGanhoPorBanda[id] = valor;
  const escreve = EQ_ESCREVE_GANHO[id];
  if (escreve) escreve(valor);
}

/** Zera as três bandas — é o que `resetSoundSettings` chama ao sair da
 *  sala (as configurações de som são de sessão, não de conta). */
function eqZeraGanhos() {
  Object.keys(eqGanhoPorBanda).forEach((id) => eqDefineGanho(id, 0));
}

// =====================================================================
// Painel do equalizador
// =====================================================================
//
// O desenho, o arraste e a ficha moram em `eq_panel.js` — o MESMO painel
// que o Studio usa. Aqui só se diz de onde vêm os números e pra onde eles
// vão: neste lado, os filtros do tocador da sala.
//
// O que NÃO é compartilhado é o valor. Este equalizador é o seu par de
// fones: não é salvo, não sai da sua máquina e não muda o que as outras
// pessoas ouvem. O do Studio é da camada e entra no arquivo quando alguém
// salva. Juntar os dois faria o ajuste do seu fone ser gravado dentro da
// faixa no "Salvar" — dois significados no mesmo número.

/** Liga (ou desliga) o bypass.
 *
 *  Não há mais nada pra apagar aqui: quem mostra o bypass é o próprio
 *  painel (a curva vira uma reta e as bolinhas param de responder, em
 *  `eq_panel.js`), e o ganho guardado continua intacto — é ele que volta
 *  quando o bypass sai. */
function eqAplicaBypass(ligado) {
  eqBypassed = ligado;
  player.setEqBypass(ligado);
}

const eqPainel = criaPainelEq({
  canvas: document.getElementById('eqVisualizer'),
  ficha: {
    nome: document.getElementById('eqBanda'),
    hz: document.getElementById('eqHz'),
    db: document.getElementById('eqDb'),
    q: document.getElementById('eqQ'),
  },
  bypass: eqBypassBtn,
  fonte: {
    // o laço se desliga sozinho quando a aba do equalizador sai da tela
    ativo: () => !soundSettingsModal.hidden
      && document.getElementById('tab-eq').classList.contains('active'),
    analisador: () => player.getAnalyser(),
    resposta: (freqs) => player.getEqResponse(freqs),

    // a bolinha é a única mão no ganho: ela escreve aqui, e é daqui que o
    // desenho e a ficha leem de volta
    ganho: (id) => eqGanhoPorBanda[id] || 0,
    defineGanho: eqDefineGanho,

    freq: (id) => player.getEqFreq(id),
    defineFreq: (id, hz) => player.setEqFreq(id, hz),

    bypass: () => eqBypassed,
    defineBypass: eqAplicaBypass,
  },
});

function startVisualizer() {
  eqPainel.liga();
}

const soundSettingsModal = document.getElementById('soundSettingsModal');
const eqBypassBtn = document.getElementById('eqBypassBtn');
let eqBypassed = false;

const modalTabsBar = document.querySelector('.modal-tabs');
const modalTabs = Array.from(document.querySelectorAll('.modal-tab'));
const modalTabContents = Array.from(document.querySelectorAll('.modal-tab-content'));
let activeTabIndex = 0;

function moveTabIndicator() {
  if (!modalTabsBar) return;
  const tab = modalTabs[activeTabIndex];
  if (!tab || !tab.offsetWidth) return;
  modalTabsBar.style.setProperty('--tab-indicator-left', `${tab.offsetLeft}px`);
  modalTabsBar.style.setProperty('--tab-indicator-width', `${tab.offsetWidth}px`);
  modalTabsBar.style.setProperty('--tab-indicator-opacity', '1');
}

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
      void c.offsetWidth;
      c.classList.add('active');
    }
  });

  moveTabIndicator();
  if (name === 'eq') startVisualizer();
}

document.getElementById('soundSettingsBtn').addEventListener('click', () => {
  openModal(soundSettingsModal, null);
  activeTabIndex = 0;
  activateTab('eq');
  requestAnimationFrame(moveTabIndicator);
  player.resumeContext();
  startVisualizer();
});

modalTabs.forEach((tab) => {
  tab.addEventListener('click', () => activateTab(tab.dataset.tab));
});

window.addEventListener('resize', moveTabIndicator);

const sendSpeed = throttle((value) => player.setSpeed(value), CONTROL_THROTTLE_MS);
const sendPitch = throttle((value) => player.setPitch(value), CONTROL_THROTTLE_MS);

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
  pintaPitch();
  player._setSpeed(value);
  sendSpeed(value);
});

const varispeedSwitch = document.getElementById('varispeedSwitch');

function semitonsParaVelocidade(st) {
  return Math.min(2, Math.max(0.5, Math.pow(2, st / 12)));
}

function velocidadeParaSemitons(velocidade) {
  return Math.min(12, Math.max(-12, 12 * Math.log2(velocidade || 1)));
}

function sarauFormataSemitons(st) {
  const meio = Math.round(st * 2) / 2;
  if (meio === 0) return '0 st';
  return `${meio > 0 ? '+' : ''}${meio.toFixed(1)} st`;
}

function pintaPitch() {
  if (!pitchValEl) return;

  if (player.varispeed) {
    const st = velocidadeParaSemitons(velocidadeDoSlider(speedEl.value));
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

const eqGanhoPorBanda = {};

const EQ_ESCREVE_GANHO = {
  low: (v) => player.setEqLow(v),
  mid: (v) => player.setEqMid(v),
  high: (v) => player.setEqHigh(v),
};

SARAU_EQ_BANDAS.forEach((banda) => { eqGanhoPorBanda[banda.id] = 0; });

function eqDefineGanho(id, db) {
  const limite = SARAU_EQ_DB_LIMITE;
  const valor = Math.max(-limite, Math.min(limite, Number(db) || 0));
  eqGanhoPorBanda[id] = valor;
  const escreve = EQ_ESCREVE_GANHO[id];
  if (escreve) escreve(valor);
}

function eqZeraGanhos() {
  Object.keys(eqGanhoPorBanda).forEach((id) => eqDefineGanho(id, 0));
}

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
    ativo: () => !soundSettingsModal.hidden
      && document.getElementById('tab-eq').classList.contains('active'),
    analisador: () => player.getAnalyser(),
    resposta: (freqs) => player.getEqResponse(freqs),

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

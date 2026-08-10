/* =========================================================================
 * Volume local e o mudo pelo ícone.
 * 
 * Com o controle aberto, o ícone deixa de ser "abrir" e passa a ser
 * mudo/não-mudo — o botão já está dentro da pílula.
 *
 * Parte da sala (static/js/room/). Os arquivos compartilham escopo e são
 * carregados na ordem definida em rooms/partials/room/_scripts.html — a
 * ordem importa: cada um usa o que os anteriores declararam.
 * ====================================================================== */

// ---------------------------------------------------------------------
// volume (local)
// ---------------------------------------------------------------------

const volumeBtn = document.getElementById('volumeBtn');
const volumePopover = window.SarauUI.register(document.getElementById('volumePopover'));
const volumeSlider = document.getElementById('volumeSlider');
const volumeVal = document.getElementById('volumeVal');
const soundVolume = document.getElementById('soundVolume');
const soundVolumeVal = document.getElementById('soundVolumeVal');

const volumeIconOn = volumeBtn.querySelector('.volume-icon-on');
const volumeIconOff = volumeBtn.querySelector('.volume-icon-off');
var volumeAntesDoMudo = null;   // pra onde voltar ao desmutar (var: `resetSoundSettings` lá em cima escreve nela)

function estaMudo() {
  return volumeAntesDoMudo !== null;
}

function pintaVolume(pct) {
  volumeSlider.value = pct;
  // o preenchimento amarelo é um gradiente: o CSS lê esta variável
  volumeSlider.style.setProperty('--vol-pct', `${pct}%`);
  volumeVal.textContent = `${pct}%`;
  if (soundVolume) soundVolume.value = pct;
  if (soundVolumeVal) soundVolumeVal.textContent = `${pct}%`;
  const mudo = estaMudo() || pct === 0;
  // SVG não reflete a propriedade `.hidden` no atributo como um HTMLElement.
  volumeIconOn.toggleAttribute('hidden', mudo);
  volumeIconOff.toggleAttribute('hidden', !mudo);
  volumeBtn.classList.toggle('is-muted', mudo);
  volumeBtn.setAttribute('aria-pressed', String(mudo));
  volumeBtn.title = mudo ? 'Tirar o mudo' : 'Volume';
}

function alternaMudo() {
  if (estaMudo()) {
    const voltar = volumeAntesDoMudo;
    volumeAntesDoMudo = null;
    pintaVolume(voltar);
    player.setVolume(voltar / 100);
    return;
  }

  const atual = parseInt(volumeSlider.value, 10);
  // já está no zero: mutar não mudaria nada, e ao desmutar não haveria
  // volume nenhum pra onde voltar
  volumeAntesDoMudo = atual > 0 ? atual : 100;
  pintaVolume(0);
  player.setVolume(0);
}

volumeBtn.addEventListener('click', (e) => {
  e.stopPropagation();

  // Com o controle aberto, o ícone deixa de ser "abrir o volume" e passa a
  // ser mudo/não-mudo: o botão já está dentro da pílula, e fechar dali
  // seria o gesto menos útil dos dois. Fora dele, Esc e clique fora
  // continuam fechando.
  if (window.SarauUI.isOpen(volumePopover)) {
    alternaMudo();
    return;
  }

  // o popover é ancorado por CSS (fica preso ao botão), então aqui só
  // entra a exclusividade: abrir ele fecha qualquer outro menu
  window.SarauUI.closeAll(volumePopover);
  volumePopover.classList.remove('is-closing');
  volumePopover.hidden = false;
});

// pinta o preenchimento já no carregamento: sem isto a barra só ficaria
// amarela depois do primeiro toque no controle
pintaVolume(parseInt(volumeSlider.value, 10));

[volumeSlider, soundVolume].filter(Boolean).forEach((slider) => {
  slider.addEventListener('input', () => {
    const pct = parseInt(slider.value, 10);
    // Os dois controles compartilham o volume local e desfazem o mudo.
    volumeAntesDoMudo = null;
    pintaVolume(pct);
    player.setVolume(pct / 100);
  });
});

const outputOffset = document.getElementById('outputOffset');
const outputOffsetVal = document.getElementById('outputOffsetVal');
function aplicaPermissaoDeSincronia() {
  const allowed = !IS_HOST && GUESTS_CAN_ADJUST_SYNC;
  document.getElementById('outputOffsetGroup').hidden = !allowed;
  document.getElementById('outputOffsetNote').hidden = !allowed;
  outputOffset.disabled = !allowed;
  player.setOutputAdjustmentAllowed(allowed);
  if (!allowed) {
    outputOffset.value = '0';
    outputOffsetVal.textContent = '0 ms';
  }
}
aplicaPermissaoDeSincronia();
outputOffset.addEventListener('input', () => {
  if (outputOffset.disabled) return;
  const ms = Number(outputOffset.value);
  outputOffsetVal.textContent = `${ms > 0 ? '+' : ''}${ms} ms`;
});
// Uma única busca ao soltar. Buscar a cada pixel voltaria a picotar o som.
outputOffset.addEventListener('change', () => player.setOutputOffset(Number(outputOffset.value)));

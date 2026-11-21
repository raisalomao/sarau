const CELULAR = window.matchMedia('(max-width: 768px)');
const playerHandle = document.getElementById('floatingPlayerHandle');

let fichaFundo = null;

function fichaAberta() {
  return !!floatingPlayer && floatingPlayer.classList.contains('is-expanded');
}

function garanteFundo() {
  if (fichaFundo && fichaFundo.isConnected) return fichaFundo;
  fichaFundo = document.createElement('div');
  fichaFundo.className = 'player-sheet-backdrop';
  fichaFundo.id = 'playerSheetBackdrop';
  fichaFundo.hidden = true;
  fichaFundo.addEventListener('click', fechaFicha);
  floatingPlayer.parentNode.insertBefore(fichaFundo, floatingPlayer);
  return fichaFundo;
}

function abreFicha() {
  if (!floatingPlayer || floatingPlayer.hidden || !CELULAR.matches) return;
  if (fichaAberta()) return;
  window.SarauUI.closeAll();
  garanteFundo().hidden = false;
  floatingPlayer.classList.add('is-expanded');
  setWaveformCentered(true);
}

function fechaFicha() {
  if (!fichaAberta()) return;
  floatingPlayer.classList.remove('is-expanded');
  setWaveformCentered(CELULAR.matches);
  window.SarauUI.close(volumePopover);
  if (fichaFundo) fichaFundo.hidden = true;
}

const playPauseDaPilula = document.getElementById('floatingPlayPause');
const capaDaPilula = document.getElementById('floatingPlayerArt');

floatingPlayer?.addEventListener('click', (e) => {
  if (!CELULAR.matches || fichaAberta()) return;

  const caminho = e.composedPath().filter((no) => no instanceof Element);
  const passouPor = (seletor) => caminho.some((no) => no.matches(seletor));

  if (passouPor('.floating-player-info')) {
    e.preventDefault();
    abreFicha();
    return;
  }

  if (passouPor('button, input, a, .waveform-container, .queue-popover, .volume-popover')) return;

  if (capaDaPilula && caminho.includes(capaDaPilula)) {
    playPauseDaPilula?.click();
    return;
  }

  abreFicha();
});

playerHandle?.addEventListener('click', fechaFicha);

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') fechaFicha();
});

CELULAR.addEventListener('change', (e) => {
  if (!e.matches) fechaFicha();
  setWaveformCentered(e.matches);
});

if (CELULAR.matches) setWaveformCentered(true);

if (floatingPlayer) {
  new MutationObserver(() => {
    if (floatingPlayer.hidden) fechaFicha();
  }).observe(floatingPlayer, { attributes: true, attributeFilter: ['hidden'] });
}

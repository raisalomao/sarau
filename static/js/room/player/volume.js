const volumeBtn = document.getElementById('volumeBtn');
const volumePopover = window.SarauUI.register(document.getElementById('volumePopover'));
const volumeSlider = document.getElementById('volumeSlider');
const volumeVal = document.getElementById('volumeVal');
const soundVolume = document.getElementById('soundVolume');
const soundVolumeVal = document.getElementById('soundVolumeVal');

const volumeIconOn = volumeBtn.querySelector('.volume-icon-on');
const volumeIconOff = volumeBtn.querySelector('.volume-icon-off');
var volumeAntesDoMudo = null;

function estaMudo() {
  return volumeAntesDoMudo !== null;
}

function pintaVolume(pct) {
  volumeSlider.value = pct;
  volumeSlider.style.setProperty('--vol-pct', `${pct}%`);
  volumeVal.textContent = `${pct}%`;
  if (soundVolume) soundVolume.value = pct;
  if (soundVolumeVal) soundVolumeVal.textContent = `${pct}%`;
  const mudo = estaMudo() || pct === 0;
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
  volumeAntesDoMudo = atual > 0 ? atual : 100;
  pintaVolume(0);
  player.setVolume(0);
}

volumeBtn.addEventListener('click', (e) => {
  e.stopPropagation();

  if (window.SarauUI.isOpen(volumePopover)) {
    alternaMudo();
    return;
  }

  window.SarauUI.closeAll(volumePopover);
  volumePopover.classList.remove('is-closing');
  volumePopover.hidden = false;
});

pintaVolume(parseInt(volumeSlider.value, 10));

[volumeSlider, soundVolume].filter(Boolean).forEach((slider) => {
  slider.addEventListener('input', () => {
    const pct = parseInt(slider.value, 10);
    volumeAntesDoMudo = null;
    pintaVolume(pct);
    player.setVolume(pct / 100);
  });
});

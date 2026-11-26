const studioDelaySync = document.getElementById('studioDelaySync');
const studioDelayTime = document.getElementById('studioDelayTime');

function studioBatidaDoDelay() {
  const bpm = studioBpmDaFaixa() || (typeof studioFichaOriginal !== 'undefined' && studioFichaOriginal.bpm);
  if (!bpm || bpm <= 0) return null;
  return 60 / (bpm * studioVelocidade());
}

function studioDelayDaNota(nota) {
  const batida = studioBatidaDoDelay();
  if (!batida) return null;
  return Math.min(1500, Math.max(10, Math.round(batida * 1000 * nota)));
}

function studioPintaDelaySync() {
  if (!studioDelaySync || !studioDelayTime) return;
  const atual = Number(studioDelayTime.value);
  const semBpm = !studioBatidaDoDelay();
  studioDelaySync.querySelectorAll('[data-nota]').forEach((botao) => {
    const alvo = studioDelayDaNota(Number(botao.dataset.nota));
    botao.disabled = semBpm || !studio.canEdit;
    botao.title = semBpm ? 'Sem BPM desta faixa' : `${alvo} ms`;
    const ligado = alvo != null && Math.abs(alvo - atual) <= 1;
    botao.classList.toggle('is-on', ligado);
    botao.setAttribute('aria-pressed', String(ligado));
  });
}

studioDelaySync?.addEventListener('click', (e) => {
  const botao = e.target.closest('[data-nota]');
  if (!botao || botao.disabled) return;
  const ms = studioDelayDaNota(Number(botao.dataset.nota));
  if (ms == null) return;
  studioDelayTime.value = ms;
  studioDelayTime.dispatchEvent(new Event('input', { bubbles: true }));
  studioPintaDelaySync();
});

studioDelayTime?.addEventListener('input', studioPintaDelaySync);
studioDelayTime?.addEventListener('sarau-dial-valor', studioPintaDelaySync);
document.getElementById('studioSpeed')?.addEventListener('input', studioPintaDelaySync);
document.querySelector('[data-studio-fx="delay"]')?.addEventListener('click', studioPintaDelaySync);

const fxGrid = document.getElementById('fxGrid');
const fxVolume = document.getElementById('fxVolume');
const fxVolumeVal = document.getElementById('fxVolumeVal');

function tocaEfeito(id) {
  if (!window.SarauSoundEffects) return 0;
  player.resumeContext();
  return window.SarauSoundEffects.tocar(player.audioContext, id);
}

function pulsaBotaoDeEfeito(id, duracao) {
  const botao = fxGrid && fxGrid.querySelector(`[data-fx="${id}"]`);
  if (!botao) return;
  botao.classList.add('is-playing');
  clearTimeout(botao._fxTimer);
  botao._fxTimer = setTimeout(() => botao.classList.remove('is-playing'),
    Math.max(180, (duracao || 1) * 1000));
}

player.onEffect = (id, msg) => {
  const duracao = tocaEfeito(id);
  pulsaBotaoDeEfeito(id, duracao);
  if (msg && msg.by_id !== CURRENT_USER_ID) {
    addNotification(`${msg.by_name} tocou um efeito na sala.`);
  }
};

function montaEfeitos() {
  if (!fxGrid || !window.SarauSoundEffects || fxGrid.children.length) return;

  const nota = document.getElementById('fxNote');
  if (nota) {
    nota.textContent = IS_HOST
      ? 'Os efeitos tocam por cima da faixa, sem abaixar nem pausar o que está rolando. '
        + 'Como você é o host, todo mundo na sala ouve.'
      : 'Os efeitos tocam por cima da faixa, sem abaixar nem pausar o que está rolando. '
        + 'Só você ouve — apenas o host toca efeitos para a sala.';
  }

  window.SarauSoundEffects.EFEITOS.forEach((efeito) => {
    const botao = document.createElement('button');
    botao.type = 'button';
    botao.className = 'fx-btn';
    botao.dataset.fx = efeito.id;
    const icone = (window.SARAU_CONTEXT.fxIcons || {})[efeito.id];
    botao.innerHTML = (icone
      ? `<img class="fx-icone" src="${icone}" alt="" width="32" height="32" draggable="false">`
      : `<span class="fx-emoji">${efeito.emoji}</span>`)
      + `<span class="fx-nome">${escapeHtml(efeito.nome)}</span>`;

    botao.addEventListener('click', () => {
      if (IS_HOST) {
        player.playEffect(efeito.id);
      } else {
        tocaEfeito(efeito.id);
      }
      pulsaBotaoDeEfeito(efeito.id);
    });

    fxGrid.appendChild(botao);
  });
}

if (fxVolume) {
  fxVolume.addEventListener('input', () => {
    const pct = parseInt(fxVolume.value, 10);
    fxVolumeVal.textContent = `${pct}%`;
    if (window.SarauSoundEffects) window.SarauSoundEffects.setVolume(pct / 100);
  });
}

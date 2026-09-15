/* =========================================================================
 * Aba de efeitos sonoros.
 * 
 * A lista dos efeitos vive em `audio/effects.js`, junto com o código que os
 * sintetiza — aqui só se monta a grade e se decide quem ouve: host espalha
 * pra sala, convidado ouve só no próprio navegador.
 *
 * Parte da sala (static/js/room/). Os arquivos compartilham escopo e são
 * carregados na ordem definida em rooms/partials/room/_scripts.html — a
 * ordem importa: cada um usa o que os anteriores declararam.
 * ====================================================================== */

// =====================================================================
// Efeitos sonoros
// =====================================================================
//
// Os botões saem da lista em static/js/audio/effects.js: a lista e o
// código que sintetiza cada efeito vivem no mesmo lugar, então não há duas
// listas pra manter em dia.

const fxGrid = document.getElementById('fxGrid');
const fxVolume = document.getElementById('fxVolume');
const fxVolumeVal = document.getElementById('fxVolumeVal');

/** Toca o efeito neste navegador. */
function tocaEfeito(id) {
  if (!window.SarauSoundEffects) return 0;
  // o contexto pode estar suspenso se ninguém tocou em nada ainda
  player.resumeContext();
  return window.SarauSoundEffects.tocar(player.audioContext, id);
}

/** Acende o botão enquanto o efeito dura. Vale também pro efeito que
 *  chegou de outra pessoa: dá pra ver o que a sala ouviu. */
function pulsaBotaoDeEfeito(id, duracao) {
  const botao = fxGrid && fxGrid.querySelector(`[data-fx="${id}"]`);
  if (!botao) return;
  botao.classList.add('is-playing');
  clearTimeout(botao._fxTimer);
  botao._fxTimer = setTimeout(() => botao.classList.remove('is-playing'),
    Math.max(180, (duracao || 1) * 1000));
}

// efeito disparado pelo host: chega por WebSocket e toca aqui
player.onEffect = (id, msg) => {
  const duracao = tocaEfeito(id);
  pulsaBotaoDeEfeito(id, duracao);
  // quem disparou já sabe que disparou; a notificação é pros outros
  if (msg && msg.by_id !== CURRENT_USER_ID) {
    addNotification(`${msg.by_name} tocou um efeito na sala.`);
  }
};

function montaEfeitos() {
  if (!fxGrid || !window.SarauSoundEffects || fxGrid.children.length) return;

  // quem é host precisa saber que o airhorn vai sair na caixa de todo
  // mundo, e quem é convidado precisa saber que não vai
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
    // ícone 3D quando existe (SARAU_CONTEXT.fxIcons); o emoji fica de
    // reserva, pra um efeito novo que ainda não ganhou imagem
    const icone = (window.SARAU_CONTEXT.fxIcons || {})[efeito.id];
    botao.innerHTML = (icone
      ? `<img class="fx-icone" src="${icone}" alt="" width="32" height="32" draggable="false">`
      : `<span class="fx-emoji">${efeito.emoji}</span>`)
      + `<span class="fx-nome">${escapeHtml(efeito.nome)}</span>`;

    botao.addEventListener('click', () => {
      // Host: manda pra sala e todo mundo ouve (inclusive ele, pelo mesmo
      // broadcast — assim ninguém ouve duas vezes).
      // Convidado: toca só aqui, sem incomodar os outros.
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

/* =========================================================================
 * Interações de uma faixa: clicar pra tocar, kebab e arrastar pra
 * reordenar.
 *
 * Parte da sala (static/js/room/). Os arquivos compartilham escopo e são
 * carregados na ordem definida em rooms/partials/room/_scripts.html — a
 * ordem importa: cada um usa o que os anteriores declararam.
 * ====================================================================== */

// ---------------------------------------------------------------------
// interações de faixa (clique, kebab, reordenar)
// ---------------------------------------------------------------------

// --- arrastar pra reordenar, ou pra substituir -------------------------
//
// O arraste em si mora em `room/tracks/drag.js` (com eventos de ponteiro, pra a
// roda do mouse continuar rolando a lista — ver o cabeçalho de lá). Aqui
// ficam as duas coisas que são DESTA lista: o que acontece ao soltar entre
// duas faixas, e o que acontece ao soltar em cima de uma.

// Fração central da linha que conta como "em cima" em vez de "entre". 40%
// deixa 30% de cada lado pra reordenar — que é o gesto de sempre, e é onde
// a mira já estava acostumada a ir (a borda da linha).
const SOLTAR_EM_CIMA_ZONA = 0.4;

/** Pode trocar o arquivo desta faixa? É a mesma regra do servidor
 *  (`RoomViewSet._require_replace`); aqui ela só evita oferecer um gesto
 *  que vai ser recusado. */
function podeSubstituirFaixa(item) {
  if (IS_HOST) return true;
  if (GUESTS_CAN_REPLACE) return true;
  // sem a permissão da sala, só a própria faixa: é o mesmo critério de
  // "Remover da fila" (ver openTrackMenu), e é o arquivo de quem a pôs ali
  // que some
  const quemPos = item.dataset.addedBy;
  return quemPos !== '' && parseInt(quemPos, 10) === CURRENT_USER_ID;
}

async function substituiFaixa(origem, alvo) {
  const idOrigem = parseInt(origem.dataset.trackId, 10);
  const idAlvo = parseInt(alvo.dataset.trackId, 10);
  if (!Number.isInteger(idOrigem) || !Number.isInteger(idAlvo)) return;

  const nomeOrigem = origem.querySelector('.track-title')?.textContent.trim() || 'a faixa arrastada';
  const nomeAlvo = alvo.querySelector('.track-title')?.textContent.trim() || 'a faixa de baixo';

  // Confirma porque é destrutivo e o gesto é rápido: meio segundo de
  // arraste apaga o áudio de uma faixa e tira outra da sala. É a mesma
  // cautela do "Salvar" do Studio, que é o outro ponto do Sarau que troca os
  // bytes de uma faixa.
  const ok = await askConfirm({
    title: 'Substituir a versão?',
    message: `"${nomeAlvo}" passa a ser "${nomeOrigem}" — mesmo arquivo, mesmo nome, `
      + 'na posição em que já está. A faixa arrastada sai da lista. Não dá pra desfazer.',
    confirmLabel: 'Substituir',
    danger: true,
  });
  if (!ok) return;

  const { ok: deu, data } = await postJson(`/api/rooms/${ROOM_ID}/replace-track/`, {
    target: idAlvo,
    source: idOrigem,
  });
  if (!deu) {
    showToast(data.detail || 'Erro ao substituir a faixa.');
    return;
  }
  showToast('Faixa substituída.');
}

const arrasteDaLista = ligaArrasteDeLista({
  raiz: trackList,
  seletor: '.track-item',
  // linha que ainda está subindo não tem id no servidor: arrastá-la
  // mandaria uma ordem que o servidor recusa inteira
  podePegar: (item) => !item.classList.contains('is-uploading'),
  zonaMeio: SOLTAR_EM_CIMA_ZONA,
  podeSoltarEmCima: (origem, alvo) => !origem.classList.contains('is-uploading')
    && !alvo.classList.contains('is-uploading')
    && podeSubstituirFaixa(alvo),
  aoSoltarEmCima: substituiFaixa,
  aoReordenar: (raiz) => {
    renumberTracks();
    const ordem = ordemDaLista(raiz, '.track-item');
    if (ordem.length) player.reorderTracks(ordem);
  },
});

function attachDragHandlers(item) {
  arrasteDaLista.anexa(item);
}

function attachTrackItemHandlers(item) {
  if (item.dataset.handlersAttached === '1') return;
  item.dataset.handlersAttached = '1';

  const kebab = item.querySelector('.track-action');
  if (kebab) {
    kebab.addEventListener('click', (e) => {
      e.stopPropagation();
      openTrackMenu(kebab, item);
    });
  }

  item.addEventListener('click', () => {
    if (item.classList.contains('is-uploading')) return;
    if (!canSkipTracks()) {
      showToast(AVISO_SEM_TROCA_DE_FAIXA);
      return;
    }
    const trackId = parseInt(item.dataset.trackId, 10);
    if (Number.isInteger(trackId)) playTrackId(trackId);
  });

  attachDragHandlers(item);
}

document.querySelectorAll('.track-item').forEach(attachTrackItemHandlers);

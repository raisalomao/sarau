const SOLTAR_EM_CIMA_ZONA = 0.4;

function podeSubstituirFaixa(item) {
  if (IS_HOST) return true;
  if (GUESTS_CAN_REPLACE) return true;
  const quemPos = item.dataset.addedBy;
  return quemPos !== '' && parseInt(quemPos, 10) === CURRENT_USER_ID;
}

async function substituiFaixa(origem, alvo) {
  const idOrigem = parseInt(origem.dataset.trackId, 10);
  const idAlvo = parseInt(alvo.dataset.trackId, 10);
  if (!Number.isInteger(idOrigem) || !Number.isInteger(idAlvo)) return;

  const nomeOrigem = origem.querySelector('.track-title')?.textContent.trim() || 'a faixa arrastada';
  const nomeAlvo = alvo.querySelector('.track-title')?.textContent.trim() || 'a faixa de baixo';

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

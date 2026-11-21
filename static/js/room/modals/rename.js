const renameModal = document.getElementById('renameModal');
const renameInput = document.getElementById('renameInput');
const renameError = document.getElementById('renameError');
const renameConfirmBtn = document.getElementById('renameConfirmBtn');

let renomeandoAgora = null;

function openRenameModal({ titulo, apoio, valor, placeholder, salvar }) {
  renomeandoAgora = { salvar, valor };
  document.getElementById('renameModalTitle').textContent = titulo;
  document.getElementById('renameModalSub').textContent = apoio;
  renameInput.placeholder = placeholder || '';
  renameInput.value = valor;
  renameError.textContent = '';
  openModal(renameModal, renameInput);
  requestAnimationFrame(() => {
    const fim = renameInput.value.length;
    renameInput.setSelectionRange(fim, fim);
  });
}

async function salvaNomeDaFaixa(trackId, nome) {
  const { ok, data } = await postJson(`/api/rooms/${ROOM_ID}/rename-track/`,
                                      { track: trackId, title: nome });
  if (!ok) {
    return (data && Object.values(data).flat()[0])
      || 'Não foi possível renomear esta faixa.';
  }
  showToast('Faixa renomeada.');
  return null;
}

function openRenomearFaixa(trackId) {
  const item = QUEUE.find((q) => q.track_id === trackId);
  if (!item) return;

  openRenameModal({
    titulo: 'Renomear',
    apoio: 'O nome muda pra todo mundo na sala',
    valor: item.title || '',
    placeholder: 'Nome da faixa',
    salvar: (nome) => salvaNomeDaFaixa(trackId, nome),
  });
}

async function submitRename() {
  if (!renomeandoAgora) return;
  const novo = renameInput.value.trim();
  if (!novo) {
    renameError.textContent = 'Escreva um nome.';
    return;
  }
  if (novo === renomeandoAgora.valor) {
    closeModal(renameModal);
    return;
  }

  renameConfirmBtn.disabled = true;
  const erro = await renomeandoAgora.salvar(novo);
  renameConfirmBtn.disabled = false;

  if (erro) {
    renameError.textContent = erro;
    return;
  }
  closeModal(renameModal);
}

renameConfirmBtn?.addEventListener('click', submitRename);
renameInput?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') submitRename();
});

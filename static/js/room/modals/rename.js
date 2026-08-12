/* Modal de renomear faixas.
 * Ordem de carga: rooms/partials/room/_scripts.html. */

// --- renomear pelo modal ---------------------------------------------
//
// O nome da SALA se edita no próprio título (inline). Este modal é o
// caminho pra renomear uma FAIXA: funciona bem no celular e mostra o erro
// dentro dele, sem depender de toast. A função é genérica porque o dia em
// que a sala também quiser um modal, é o mesmo.

const renameModal = document.getElementById('renameModal');
const renameInput = document.getElementById('renameInput');
const renameError = document.getElementById('renameError');
const renameConfirmBtn = document.getElementById('renameConfirmBtn');

// Quem está sendo renomeado agora: a sala ou uma faixa. O modal é um só
// (mesma pergunta, mesma resposta), e é este objeto que diz o que fazer
// quando alguém aperta Salvar.
let renomeandoAgora = null;

/** Abre o modal de renomear.
 *
 *  `salvar` recebe o nome novo e devolve `null` quando deu certo, ou a
 *  mensagem de erro pra mostrar dentro do modal — assim quem chama decide
 *  o que fazer, e o modal não precisa saber o que está renomeando. */
function openRenameModal({ titulo, apoio, valor, placeholder, salvar }) {
  renomeandoAgora = { salvar, valor };
  document.getElementById('renameModalTitle').textContent = titulo;
  document.getElementById('renameModalSub').textContent = apoio;
  renameInput.placeholder = placeholder || '';
  renameInput.value = valor;
  renameError.textContent = '';
  openModal(renameModal, renameInput);
  requestAnimationFrame(() => renameInput.select());
}

/** Manda o nome novo pro servidor. Devolve `null` quando deu certo, ou a
 *  mensagem de erro.
 *
 *  É o caminho ÚNICO de renomear uma faixa: o modal do menu e a edição
 *  direto no título do Studio passam os dois por aqui, então a permissão,
 *  a mensagem de erro e o aviso pra sala são os mesmos nos dois. */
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

/** Renomear uma FAIXA pelo modal (o caminho do menu de três pontinhos).
 *  Vale pro host sempre e pros convidados com "Permitir renomear faixas"
 *  ligada — a mesma regra que o servidor confere. */
function openRenomearFaixa(trackId) {
  const item = QUEUE.find((q) => q.track_id === trackId);
  if (!item) return;

  openRenameModal({
    titulo: 'Renomear',
    apoio: 'O nome muda pra todo mundo na sala. O arquivo continua o mesmo.',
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


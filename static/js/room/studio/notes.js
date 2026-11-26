const studioNotes = document.getElementById('studioNotes');
const studioNotesBtn = document.getElementById('studioNotesBtn');
const studioNotesPessoas = document.getElementById('studioNotesPessoas');
const studioTarefasEl = document.getElementById('studioTarefas');
const studioTarefasConta = document.getElementById('studioTarefasConta');
const studioTarefaForm = document.getElementById('studioTarefaForm');
const studioTarefaTexto = document.getElementById('studioTarefaTexto');
const studioTarefaAdd = document.getElementById('studioTarefaAdd');
const studioConversaEl = document.getElementById('studioConversa');
const studioConversaVazia = document.getElementById('studioConversaVazia');
const studioMensagemForm = document.getElementById('studioMensagemForm');
const studioMensagemTexto = document.getElementById('studioMensagemTexto');
const studioMensagemConta = document.getElementById('studioMensagemConta');

const STUDIO_NOTAS_ICONE_APAGAR = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';
const STUDIO_NOTAS_DESKTOP = window.matchMedia ? window.matchMedia('(min-width: 1100px)') : { matches: true };
let studioNotasFaixa = null;
let studioNotasPedido = 0;
let studioNotasDados = { tasks: [], messages: [] };

function studioNotasAberto() {
  return !!studioNotes && !studioNotes.hidden;
}

function studioMostraNotas(aberto) {
  if (!studioNotes) return;
  studioNotes.hidden = !aberto;
  studioNotesBtn?.setAttribute('aria-pressed', String(aberto));
  studioNotes.classList.toggle('is-folha', aberto && !STUDIO_NOTAS_DESKTOP.matches);
}

function studioNotasEndereco() {
  return `/api/rooms/${ROOM_ID}/studio-notes/`;
}

function studioQuandoFoi(iso) {
  if (!iso) return '';
  const quando = new Date(iso);
  const segundos = Math.max(0, (Date.now() - quando.getTime()) / 1000);
  if (segundos < 60) return 'agora';
  if (segundos < 3600) return `há ${Math.floor(segundos / 60)} min`;
  if (segundos < 86400) return `há ${Math.floor(segundos / 3600)} h`;
  return quando.toLocaleDateString('pt-BR', { day: 'numeric', month: 'short' });
}

function studioAvatarDaPessoa(pessoa, classe) {
  const avatar = document.createElement('span');
  avatar.className = classe;
  avatar.style.setProperty('--avatar-hue', String(Number(pessoa?.hue ?? 220)));
  avatar.title = pessoa?.name || 'Alguém';
  window.SarauAvatar.render(avatar, pessoa?.initials || '??', pessoa?.photo_url || '');
  return avatar;
}

function studioPintaPessoas() {
  const vistos = new Map();
  [...studioNotasDados.messages.map((m) => m.author), ...studioNotasDados.tasks.map((t) => t.created_by)]
    .forEach((pessoa) => { if (pessoa && !vistos.has(pessoa.id)) vistos.set(pessoa.id, pessoa); });
  studioNotesPessoas.replaceChildren(...[...vistos.values()].slice(0, 4)
    .map((pessoa) => studioAvatarDaPessoa(pessoa, 'studio-notes-avatar is-pequeno')));
}

function studioPintaTarefas() {
  const tarefas = studioNotasDados.tasks;
  const feitas = tarefas.filter((t) => t.done).length;
  studioTarefasConta.textContent = tarefas.length ? `· ${feitas} de ${tarefas.length}` : '';
  studioTarefasEl.replaceChildren(...tarefas.map((tarefa) => {
    const item = document.createElement('li');
    item.className = 'studio-tarefa';
    item.classList.toggle('is-feita', tarefa.done);
    const rotulo = document.createElement('label');
    const caixa = document.createElement('input');
    caixa.type = 'checkbox';
    caixa.checked = tarefa.done;
    caixa.dataset.tarefa = tarefa.id;
    const texto = document.createElement('span');
    texto.textContent = tarefa.text;
    rotulo.append(caixa, texto);
    const apagar = document.createElement('button');
    apagar.type = 'button';
    apagar.className = 'studio-tarefa-apagar';
    apagar.dataset.apagar = tarefa.id;
    apagar.setAttribute('aria-label', `Apagar a tarefa "${tarefa.text}"`);
    apagar.innerHTML = STUDIO_NOTAS_ICONE_APAGAR;
    item.append(rotulo, apagar);
    return item;
  }));
}

function studioPintaConversa() {
  const mensagens = studioNotasDados.messages;
  const noFim = studioConversaEl.scrollHeight - studioConversaEl.scrollTop - studioConversaEl.clientHeight < 40;
  studioConversaVazia.hidden = mensagens.length > 0;
  studioConversaEl.replaceChildren(...mensagens.map((mensagem) => {
    const item = document.createElement('li');
    item.className = 'studio-mensagem-item';
    const corpo = document.createElement('div');
    const cabeca = document.createElement('p');
    cabeca.className = 'studio-mensagem-autor';
    const nome = document.createElement('strong');
    nome.textContent = mensagem.author?.id === CURRENT_USER_ID ? 'Você' : (mensagem.author?.name || 'Alguém');
    const quando = document.createElement('time');
    quando.dateTime = mensagem.created_at || '';
    quando.textContent = studioQuandoFoi(mensagem.created_at);
    cabeca.append(nome, quando);
    const texto = document.createElement('p');
    texto.className = 'studio-mensagem-texto';
    texto.textContent = mensagem.text;
    corpo.append(cabeca, texto);
    item.append(studioAvatarDaPessoa(mensagem.author, 'studio-notes-avatar'), corpo);
    if (mensagem.author?.id === CURRENT_USER_ID) {
      const apagar = document.createElement('button');
      apagar.type = 'button';
      apagar.className = 'studio-tarefa-apagar';
      apagar.dataset.apagarMensagem = mensagem.id;
      apagar.setAttribute('aria-label', 'Apagar sua mensagem');
      apagar.innerHTML = STUDIO_NOTAS_ICONE_APAGAR;
      item.append(apagar);
    }
    return item;
  }));
  if (noFim) studioConversaEl.scrollTop = studioConversaEl.scrollHeight;
}

function studioPintaNotas() {
  if (!studioNotes) return;
  studioPintaPessoas();
  studioPintaTarefas();
  studioPintaConversa();
}

function studioAdotaNotas(dados, faixa) {
  if (faixa !== studioNotasFaixa) return;
  studioNotasDados = { tasks: dados.tasks || [], messages: dados.messages || [] };
  studioPintaNotas();
}

async function studioCarregaNotas() {
  const faixa = studioNotasFaixa;
  if (!faixa) return;
  const pedido = ++studioNotasPedido;
  try {
    const resp = await fetch(`${studioNotasEndereco()}?track=${encodeURIComponent(faixa)}`);
    if (!resp.ok || pedido !== studioNotasPedido) return;
    studioAdotaNotas(await resp.json(), faixa);
  } catch (e) {  }
}

async function studioEnviaNota(metodo, corpo) {
  const faixa = studioNotasFaixa;
  if (!faixa) return false;
  studioNotasPedido++;
  const resp = await apiRequest(studioNotasEndereco(), metodo, { track: faixa, ...corpo });
  if (!resp.ok) {
    showToast(resp.data?.text?.[0] || resp.data?.detail || 'Não deu para salvar a anotação.');
    studioCarregaNotas();
    return false;
  }
  studioAdotaNotas(resp.data, faixa);
  return true;
}

function studioAbreAnotacoes(trackId) {
  studioNotasFaixa = trackId;
  studioNotasDados = { tasks: [], messages: [] };
  studioTarefaForm.hidden = true;
  studioTarefaAdd.hidden = false;
  studioPintaNotas();
  studioMostraNotas(STUDIO_NOTAS_DESKTOP.matches);
  studioCarregaNotas();
}

function studioFechaAnotacoes() {
  studioNotasFaixa = null;
  studioNotasPedido++;
  studioMostraNotas(false);
}

function studioAlternaAnotacoes() {
  const abrir = !studioNotasAberto();
  studioMostraNotas(abrir);
  if (abrir && !STUDIO_NOTAS_DESKTOP.matches) studioNotes.focus();
  if (!abrir) studioNotesBtn?.focus();
}

function studioContaMensagem() {
  const enviar = studioMensagemForm?.querySelector('button[type="submit"]');
  if (enviar && studioMensagemTexto) enviar.disabled = !studioMensagemTexto.value.trim();
  if (!studioMensagemConta) return;
  const limite = studioMensagemTexto.maxLength > 0 ? studioMensagemTexto.maxLength : 250;
  const usados = studioMensagemTexto.value.length;
  studioMensagemConta.textContent = `${usados}/${limite}`;
}

function studioEscondeNovaTarefa() {
  studioTarefaTexto.value = '';
  studioTarefaForm.hidden = true;
  studioTarefaAdd.hidden = false;
}

studioNotesBtn?.addEventListener('click', studioAlternaAnotacoes);

studioTarefaAdd?.addEventListener('click', () => {
  studioTarefaAdd.hidden = true;
  studioTarefaForm.hidden = false;
  studioTarefaTexto.focus();
});

studioTarefaForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const texto = studioTarefaTexto.value.trim();
  if (!texto) return studioEscondeNovaTarefa();
  studioTarefaTexto.value = '';
  await studioEnviaNota('POST', { kind: 'task', text: texto });
  studioTarefaTexto.focus();
});

studioTarefaTexto?.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  e.preventDefault();
  e.stopPropagation();
  studioEscondeNovaTarefa();
  studioTarefaAdd.focus();
});

studioTarefaTexto?.addEventListener('blur', () => {
  if (!studioTarefaTexto.value.trim()) studioEscondeNovaTarefa();
});

studioTarefasEl?.addEventListener('change', (e) => {
  const caixa = e.target.closest('input[data-tarefa]');
  if (!caixa) return;
  const tarefa = studioNotasDados.tasks.find((t) => String(t.id) === caixa.dataset.tarefa);
  if (tarefa) tarefa.done = caixa.checked;
  studioPintaTarefas();
  studioEnviaNota('PATCH', { task: Number(caixa.dataset.tarefa), done: caixa.checked });
});

studioTarefasEl?.addEventListener('click', (e) => {
  const botao = e.target.closest('[data-apagar]');
  if (!botao) return;
  studioNotasDados.tasks = studioNotasDados.tasks.filter((t) => String(t.id) !== botao.dataset.apagar);
  studioPintaTarefas();
  studioEnviaNota('DELETE', { task: Number(botao.dataset.apagar) });
});

studioConversaEl?.addEventListener('click', (e) => {
  const botao = e.target.closest('[data-apagar-mensagem]');
  if (!botao) return;
  const id = botao.dataset.apagarMensagem;
  studioNotasDados.messages = studioNotasDados.messages.filter((m) => String(m.id) !== id);
  studioPintaConversa();
  studioEnviaNota('DELETE', { message: Number(id) });
});

studioMensagemForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const texto = studioMensagemTexto.value.trim();
  if (!texto) return;
  studioMensagemTexto.value = '';
  studioContaMensagem();
  const enviou = await studioEnviaNota('POST', { kind: 'message', text: texto });
  if (enviou) studioConversaEl.scrollTop = studioConversaEl.scrollHeight;
  else studioMensagemTexto.value = texto;
  studioContaMensagem();
});

studioMensagemTexto?.addEventListener('input', studioContaMensagem);

studioMensagemTexto?.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  e.stopPropagation();
  studioMensagemTexto.blur();
});

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !studioNotasAberto()) return;
  const alvo = document.activeElement;
  if (alvo?.type === 'text' && studioNotes.contains(alvo)) return;
  if (!studioNotes.classList.contains('is-folha')) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  studioMostraNotas(false);
  studioNotesBtn?.focus();
}, true);

STUDIO_NOTAS_DESKTOP.addEventListener?.('change', () => {
  if (studioNotasAberto()) studioMostraNotas(true);
});

player.onStudioAnnotations = (trackId, autor) => {
  if (!studioNotasFaixa || String(trackId) !== String(studioNotasFaixa)) return;
  if (autor === CURRENT_USER_ID) return;
  studioCarregaNotas();
};

setInterval(() => {
  if (studioNotasAberto()) studioPintaConversa();
}, 60000);

const moveTrackModal = document.getElementById('moveTrackModal');
const moveTrackSub = document.getElementById('moveTrackSub');
const moveTrackSearch = document.getElementById('moveTrackSearch');
const moveTrackList = document.getElementById('moveTrackList');
const moveTrackEmpty = document.getElementById('moveTrackEmpty');
const trackMenuMove = document.getElementById('trackMenuMove');

let moverFaixaId = null;
let moverPedido = 0;
let movendo = false;
let moverCarregando = false;

function moverNormaliza(texto) {
  return String(texto || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}

function moverDetalhe(sala) {
  if (sala.has_track) return 'Já tem esta faixa';
  if (sala.full) return `Sala cheia · ${sala.track_count} de ${sala.track_limit} faixas`;
  if (!sala.track_count) return 'Nenhuma faixa ainda';
  return `${sala.track_count} faixa${sala.track_count === 1 ? '' : 's'} · ${formatDurationLabel(sala.duration_ms)}`;
}

function moverLinha(sala) {
  const item = document.createElement('li');
  item.dataset.moveRoomItem = '';
  item.dataset.search = moverNormaliza(sala.name);
  const botao = document.createElement('button');
  botao.type = 'button';
  botao.className = 'rec-room';
  botao.dataset.room = sala.id;
  botao.disabled = sala.has_track || sala.full;
  const capa = document.createElement('span');
  capa.className = 'rec-room-cover';
  capa.setAttribute('aria-hidden', 'true');
  const tom = Number(sala.hue) || 0;
  capa.style.background = `linear-gradient(145deg, hsl(${tom} 45% 24%), hsl(${tom} 25% 9%))`;
  if (sala.cover_url) {
    const imagem = document.createElement('img');
    imagem.src = sala.cover_url;
    imagem.alt = '';
    imagem.loading = 'lazy';
    capa.append(imagem);
  }
  const textos = document.createElement('span');
  textos.className = 'rec-room-text';
  const nome = document.createElement('span');
  nome.className = 'rec-room-name';
  nome.textContent = sala.name;
  const detalhe = document.createElement('span');
  detalhe.className = 'rec-room-meta';
  detalhe.textContent = moverDetalhe(sala);
  textos.append(nome, detalhe);
  botao.append(capa, textos);
  item.append(botao);
  return item;
}

function moverLimpaSalas() {
  moveTrackList.querySelectorAll('[data-move-room-item]').forEach((item) => item.remove());
}

function moverFiltra() {
  if (moverCarregando) return;
  const termo = moverNormaliza(moveTrackSearch.value);
  let visiveis = 0;
  moveTrackList.querySelectorAll('[data-move-room-item]').forEach((item) => {
    const mostrar = !termo || item.dataset.search.includes(termo);
    item.hidden = !mostrar;
    if (mostrar) visiveis += 1;
  });
  const novaSala = moveTrackList.querySelector('[data-move-new-room]')?.closest('li');
  if (novaSala) novaSala.hidden = Boolean(termo);
  const nada = Boolean(termo) && visiveis === 0;
  moveTrackList.hidden = nada;
  moveTrackEmpty.textContent = 'Nenhuma sala encontrada.';
  moveTrackEmpty.hidden = !nada;
}

function moverAviso(texto) {
  moveTrackList.hidden = false;
  moveTrackEmpty.textContent = texto;
  moveTrackEmpty.hidden = false;
}

async function abreMover(roomTrackId) {
  const faixa = QUEUE.find((q) => q.room_track_id === roomTrackId);
  if (!faixa) return;
  moverFaixaId = faixa.track_id;
  movendo = false;
  moverCarregando = true;
  moveTrackSub.textContent = `Escolha uma sala pra "${faixa.title || 'Sem título'}"`;
  moveTrackSearch.value = '';
  moverLimpaSalas();
  moverTrava(false);
  moverAviso('Carregando suas salas…');
  openModal(moveTrackModal, moveTrackSearch);
  const pedido = ++moverPedido;
  const resp = await apiRequest(`/api/rooms/${ROOM_ID}/move-targets/?track=${encodeURIComponent(faixa.track_id)}`, 'GET');
  if (pedido !== moverPedido || moveTrackModal.hidden) return;
  moverCarregando = false;
  if (!resp.ok) {
    moverAviso(resp.data?.detail || 'Não deu para carregar suas salas.');
    return;
  }
  moveTrackList.append(...(resp.data.rooms || []).map(moverLinha));
  moverFiltra();
}

function moverTrava(travar, botao) {
  moveTrackList.querySelectorAll('button').forEach((b) => {
    if (travar) {
      b.dataset.estava = b.disabled ? '1' : '';
      b.disabled = true;
    } else if ('estava' in b.dataset) {
      b.disabled = b.dataset.estava === '1';
      delete b.dataset.estava;
    }
  });
  moveTrackSearch.disabled = travar;
  if (botao) botao.classList.toggle('is-sending', travar);
}

async function moveParaSala(botao) {
  if (movendo || !moverFaixaId) return;
  movendo = true;
  const nova = 'moveNewRoom' in botao.dataset;
  const nome = botao.querySelector('.rec-room-name')?.textContent || '';
  const meta = botao.querySelector('.rec-room-meta');
  const antes = meta ? meta.textContent : '';
  moverTrava(true, botao);
  if (meta) meta.textContent = nova ? 'Criando a sala…' : 'Movendo…';
  const resp = await apiRequest(`/api/rooms/${ROOM_ID}/move-track/`, 'POST', { track: moverFaixaId, target: nova ? 'new' : botao.dataset.room });
  if (resp.ok) {
    closeModal(moveTrackModal);
    showToast(nova ? 'Movida para uma sala nova.' : `Movida para "${nome}".`);
  } else {
    const erro = resp.data?.target;
    showToast((Array.isArray(erro) ? erro[0] : erro) || resp.data?.detail || 'Não deu para mover a faixa.');
    if (meta) meta.textContent = antes;
    moverTrava(false, botao);
  }
  movendo = false;
}

trackMenuMove?.addEventListener('click', () => {
  const roomTrackId = activeTrackMenuRoomTrackId;
  closeTrackMenu();
  if (roomTrackId) abreMover(roomTrackId);
});

moveTrackSearch?.addEventListener('input', moverFiltra);

moveTrackList?.addEventListener('click', (e) => {
  const botao = e.target.closest('button[data-room], button[data-move-new-room]');
  if (!botao || botao.disabled) return;
  moveParaSala(botao);
});

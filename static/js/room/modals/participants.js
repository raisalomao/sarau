const participantsModal = document.getElementById('participantsModal');
const participantsOnlineTitle = document.getElementById('participantsOnlineTitle');
const participantsOnline = document.getElementById('participantsOnline');
const participantsOfflineGroup = document.getElementById('participantsOfflineGroup');
const participantsOfflineTitle = document.getElementById('participantsOfflineTitle');
const participantsOffline = document.getElementById('participantsOffline');
const roomParticipantsBtn = document.getElementById('roomParticipantsBtn');
const roomParticipantsCount = document.getElementById('roomParticipantsCount');

let participantesMembros = [];
let participantesNaSala = new Set();

function participantesHaQuanto(iso) {
  if (!iso) return '';
  const quando = new Date(iso);
  const minutos = Math.max(0, (Date.now() - quando.getTime()) / 60000);
  if (minutos < 1) return 'agora';
  if (minutos < 60) return `há ${Math.floor(minutos)} min`;
  if (minutos < 1440) return `há ${Math.floor(minutos / 60)} h`;
  const dias = Math.floor(minutos / 1440);
  if (dias < 30) return `há ${dias} dia${dias === 1 ? '' : 's'}`;
  return `em ${quando.toLocaleDateString('pt-BR', { day: 'numeric', month: 'short' })}`;
}

function participantesDetalhe(membro, naSala) {
  if (membro.user_id === CURRENT_USER_ID && membro.is_host) return 'Você';
  if (!naSala && membro.last_listened_at) return `Ouviu ${participantesHaQuanto(membro.last_listened_at)}`;
  if (membro.is_host) return 'Criou a sala';
  return membro.joined_at ? `Entrou ${participantesHaQuanto(membro.joined_at)}` : '';
}

function participantesMarcas(membro) {
  const marcas = [];
  if (membro.is_host) marcas.push('Host');
  const controle = player.state && player.state.controller_id;
  if (controle && controle === membro.user_id && !membro.is_host) marcas.push('Com o controle');
  if (membro.user_id === CURRENT_USER_ID && !membro.is_host) marcas.push('Você');
  return marcas;
}

function participantesLinha(membro, naSala) {
  const item = document.createElement('li');
  item.className = 'participants-item';
  item.classList.toggle('is-away', !naSala);

  const avatar = document.createElement('span');
  avatar.className = 'participants-avatar';
  avatar.style.setProperty('--avatar-hue', String(Number(membro.hue ?? 220)));
  window.SarauAvatar.render(avatar, membro.initials, membro.photo_url || '');
  if (naSala) {
    const ponto = document.createElement('span');
    ponto.className = 'participants-online';
    ponto.setAttribute('aria-hidden', 'true');
    avatar.append(ponto);
  }

  const texto = document.createElement('div');
  texto.className = 'participants-text';
  const nome = document.createElement('p');
  nome.className = 'participants-name';
  const rotulo = document.createElement('span');
  rotulo.textContent = membro.username;
  nome.append(rotulo);
  participantesMarcas(membro).forEach((marca) => {
    const etiqueta = document.createElement('span');
    etiqueta.className = 'participants-badge';
    etiqueta.textContent = marca;
    nome.append(etiqueta);
  });
  const detalhe = document.createElement('p');
  detalhe.className = 'participants-detail';
  detalhe.textContent = participantesDetalhe(membro, naSala);
  texto.append(nome, detalhe);

  item.append(avatar, texto);
  return item;
}

function participantesOrdem(a, b) {
  if (a.is_host !== b.is_host) return a.is_host ? -1 : 1;
  return String(a.joined_at || '').localeCompare(String(b.joined_at || ''));
}

function participantesOrdemFora(a, b) {
  if (a.is_host !== b.is_host) return a.is_host ? -1 : 1;
  return String(b.last_listened_at || '').localeCompare(String(a.last_listened_at || ''));
}

function participantesAtualizaContagem() {
  if (roomParticipantsCount) roomParticipantsCount.textContent = participantesMembros.length ? String(participantesMembros.length) : '';
}

function participantesPinta() {
  participantesAtualizaContagem();
  if (!participantsModal || participantsModal.hidden) return;

  const naSala = participantesMembros.filter((m) => participantesNaSala.has(m.user_id)).sort(participantesOrdem);
  const fora = participantesMembros.filter((m) => !participantesNaSala.has(m.user_id)).sort(participantesOrdemFora);

  participantsOnlineTitle.textContent = `Na sala agora · ${naSala.length}`;
  participantsOnline.replaceChildren(...naSala.map((m) => participantesLinha(m, true)));
  participantsOfflineGroup.hidden = fora.length === 0;
  participantsOfflineTitle.textContent = `Fora da sala · ${fora.length}`;
  participantsOffline.replaceChildren(...fora.map((m) => participantesLinha(m, false)));
}

function abreParticipantes() {
  closeRoomMenu();
  participantsModal.hidden = false;
  participantesPinta();
  openModal(participantsModal, participantsModal.querySelector('[data-close-modal]'));
}

roomParticipantsBtn?.addEventListener('click', abreParticipantes);

const participantesMembrosAntes = player.onMembersUpdate;
player.onMembersUpdate = (members) => {
  if (participantesMembrosAntes) participantesMembrosAntes(members);
  participantesMembros = Array.isArray(members) ? members : [];
  participantesPinta();
};

const participantesPresencaAntes = player.onPresenceUpdate;
player.onPresenceUpdate = (presenca) => {
  if (participantesPresencaAntes) participantesPresencaAntes(presenca);
  participantesNaSala = new Set(((presenca && presenca.users) || []).map((u) => u.user_id));
  participantesPinta();
};

const participantesEstadoAntes = player.onStateChange;
player.onStateChange = (state) => {
  if (participantesEstadoAntes) participantesEstadoAntes(state);
  if (participantsModal && !participantsModal.hidden) participantesPinta();
};

setInterval(() => {
  if (participantsModal && !participantsModal.hidden) participantesPinta();
}, 60000);

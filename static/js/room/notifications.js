const notificationsBtn = document.getElementById('notificationsBtn');
const notificationsPanel = document.getElementById('notificationsPanel');
const notifList = document.getElementById('notifList');
const notifBadge = document.getElementById('notifBadge');
const knownMemberIds = new Set(CTX.knownMemberIds || []);
let notifications = [];
let unreadCount = 0;

function addNotification(text) {
  notifications.unshift({ text, time: new Date() });
  notifications = notifications.slice(0, 20);
  unreadCount += 1;
  renderNotifications();
}

function renderNotifications() {
  if (notifications.length === 0) {
    notifList.innerHTML = '<p class="notif-empty">Nenhuma novidade ainda.</p>';
  } else {
    notifList.innerHTML = notifications.map((n) => `
      <div class="notif-item">
        <span>${escapeHtml(n.text)}</span>
        <span class="notif-item-time">${n.time.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</span>
      </div>
    `).join('');
  }

  if (unreadCount > 0) {
    notifBadge.textContent = unreadCount > 9 ? '9+' : unreadCount;
    notifBadge.hidden = false;
  } else {
    notifBadge.hidden = true;
  }
}

notificationsBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  if (window.SarauUI.isOpen(notificationsPanel)) {
    closeMenu(notificationsPanel);
    return;
  }
  unreadCount = 0;
  renderNotifications();
  openMenu(notificationsPanel, notificationsBtn);
});

const roomPresence = document.getElementById('roomPresence');
const roomPresenceLabel = document.getElementById('roomPresenceLabel');

player.onPresenceUpdate = (presenca) => {
  if (!roomPresence || !presenca) return;

  const mostrar = (presenca.guests || 0) > 0;
  roomPresence.hidden = !mostrar;
  if (!mostrar) return;

  const total = presenca.count || 0;
  roomPresenceLabel.textContent = `${total} ouvindo`;
  roomPresence.setAttribute('aria-label',
    `${total} pessoa${total === 1 ? '' : 's'} com a sala aberta agora`);
};

player.onMembersUpdate = (members) => {
  members.forEach((m) => {
    if (!knownMemberIds.has(m.user_id)) {
      knownMemberIds.add(m.user_id);
      if (m.user_id !== CURRENT_USER_ID) addNotification(`${m.username} entrou na sala`);
    }
  });
};

const PRAZO_DA_REMOCAO_S = 30;
const FOLGA_DA_REMOCAO_S = 2;

const pedidosDeRemocaoEmAberto = new Map();

function aguardaRespostaDaRemocao(roomTrackId) {
  clearTimeout(pedidosDeRemocaoEmAberto.get(roomTrackId));
  const faixa = QUEUE.find((item) => item.room_track_id === roomTrackId);
  const nome = faixa && faixa.title ? `"${faixa.title}"` : 'a faixa';
  pedidosDeRemocaoEmAberto.set(roomTrackId, setTimeout(() => {
    pedidosDeRemocaoEmAberto.delete(roomTrackId);
    const aviso = `O host não respondeu ao seu pedido para remover ${nome}.`;
    showToast(aviso, { timeout: 6000 });
    addNotification(aviso);
  }, (PRAZO_DA_REMOCAO_S + FOLGA_DA_REMOCAO_S) * 1000));
}

player.onRemovalRequest = (msg) => {
  if (!IS_HOST && msg.target_user_id !== CURRENT_USER_ID) return;

  const toast = document.createElement('div');
  toast.className = 'control-toast';
  let secondsLeft = PRAZO_DA_REMOCAO_S;
  toast.innerHTML = `
    <span><strong>${escapeHtml(msg.requester_name)}</strong> quer remover "<strong>${escapeHtml(msg.track_title)}</strong>" da sala. <span class="removal-countdown">(${secondsLeft}s)</span></span>
    <div class="toast-actions">
      <button class="accept">Aceitar</button>
      <button class="reject">Recusar</button>
    </div>
  `;
  window.SarauUI.mountToast(toast);

  const countdownEl = toast.querySelector('.removal-countdown');
  const interval = setInterval(() => {
    secondsLeft -= 1;
    if (countdownEl) countdownEl.textContent = `(${secondsLeft}s)`;
    if (secondsLeft <= 0) {
      clearInterval(interval);
      toast.remove();
    }
  }, 1000);

  toast.querySelector('.accept').addEventListener('click', () => {
    clearInterval(interval);
    player.respondRemoveTrack(msg.request_token, true);
    toast.remove();
  });
  toast.querySelector('.reject').addEventListener('click', () => {
    clearInterval(interval);
    player.respondRemoveTrack(msg.request_token, false);
    toast.remove();
  });
};

player.onRemovalResult = (msg) => {
  clearTimeout(pedidosDeRemocaoEmAberto.get(msg.room_track_id));
  pedidosDeRemocaoEmAberto.delete(msg.room_track_id);
  const message = msg.accepted
    ? `Remoção de "${msg.track_title}" aceita.`
    : `Remoção de "${msg.track_title}" negada.`;
  showToast(message);
  addNotification(message);
};

/* =========================================================================
 * Notificações e presença: quem entrou, quem saiu, o que mudou.
 *
 * Parte da sala (static/js/room/). Os arquivos compartilham escopo e são
 * carregados na ordem definida em rooms/partials/room/_scripts.html — a
 * ordem importa: cada um usa o que os anteriores declararam.
 * ====================================================================== */

// ---------------------------------------------------------------------
// notificações e presença
// ---------------------------------------------------------------------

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

// --- quem está ouvindo agora -----------------------------------------
//
// É diferente de "membros da sala": ali estão todos que já entraram alguma
// vez. Aqui é quem está com a página aberta neste momento.

const roomPresence = document.getElementById('roomPresence');
const roomPresenceLabel = document.getElementById('roomPresenceLabel');

player.onPresenceUpdate = (presenca) => {
  if (!roomPresence || !presenca) return;

  // só aparece quando há gente ALÉM do host: numa sala em que você está
  // sozinho, "1 ouvindo" não conta nada a ninguém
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

player.onRemovalRequest = (msg) => {
  if (!IS_HOST && msg.target_user_id !== CURRENT_USER_ID) return;

  const toast = document.createElement('div');
  toast.className = 'control-toast';
  let secondsLeft = 30;
  toast.innerHTML = `
    <span><strong>${escapeHtml(msg.requester_name)}</strong> quer remover "<strong>${escapeHtml(msg.track_title)}</strong>" da fila. <span class="removal-countdown">(${secondsLeft}s)</span></span>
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
  const message = msg.accepted
    ? `Remoção de "${msg.track_title}" aceita.`
    : `Remoção de "${msg.track_title}" negada.`;
  showToast(message);
  addNotification(message);
};

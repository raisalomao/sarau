function openMenu(menu, anchor) {
  window.SarauUI.open(menu, anchor, { align: 'end' });
}

function closeMenu(menu) {
  window.SarauUI.close(menu);
}

function toggleMenu(menu, anchor) {
  window.SarauUI.toggle(menu, anchor, { align: 'end' });
}

const roomOptionsBtn = document.getElementById('roomOptionsBtn');
const roomMenu = document.getElementById('roomMenu');
const pinLabel = document.getElementById('pinLabel');
let roomIsPinned = CTX.isPinned;

function openRoomMenu() {
  if (pinLabel) pinLabel.textContent = roomIsPinned ? 'Desfixar' : 'Fixar';
  openMenu(roomMenu, roomOptionsBtn);
}

function closeRoomMenu() {
  closeMenu(roomMenu);
}

roomOptionsBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  if (window.SarauUI.isOpen(roomMenu)) closeRoomMenu(); else openRoomMenu();
});

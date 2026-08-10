/* Menu da sala e infraestrutura dos menus.
 * Ordem de carga: rooms/partials/room/_scripts.html. */

// ---------------------------------------------------------------------
// menus (sala, compartilhar, faixa, fila)
// ---------------------------------------------------------------------

/* Abrir/fechar passa pelo SarauUI (static/js/shared/ui.js) por dois motivos:
 *  1. ele fecha o que estiver aberto antes de abrir o próximo — era isso
 *     que faltava pra dois menus pararem de se sobrepor;
 *  2. ele mede o menu e encaixa dentro da viewport (o cálculo antigo
 *     grudava no `right` do botão e vazava a tela em telas estreitas). */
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
  if (pinLabel) pinLabel.textContent = roomIsPinned ? 'Desfixar sala' : 'Fixar sala';
  openMenu(roomMenu, roomOptionsBtn);
}

function closeRoomMenu() {
  closeMenu(roomMenu);
}

roomOptionsBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  if (window.SarauUI.isOpen(roomMenu)) closeRoomMenu(); else openRoomMenu();
});


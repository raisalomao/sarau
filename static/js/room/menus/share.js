const shareBtn = document.getElementById('shareBtn');
const shareMenu = document.getElementById('shareMenu');
const qrModal = document.getElementById('qrModal');
const qrModalImg = document.getElementById('qrModalImg');

shareBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  toggleMenu(shareMenu, shareBtn);
});

shareMenu.querySelector('[data-action="copy-code"]').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(CTX.roomCode);
    closeMenu(shareMenu);
    showToast('Código copiado.');
  } catch (err) {
    showToast('Não foi possível copiar.');
  }
});

shareMenu.querySelector('[data-action="generate-qr"]').addEventListener('click', () => {
  closeMenu(shareMenu);
  const urlDaSala = `${window.location.origin}/rooms/${ROOM_ID}/`;
  qrModalImg.src = `/rooms/${ROOM_ID}/qrcode.png`;

  document.getElementById('qrModalAnchor').href = urlDaSala;
  openModal(qrModal, null);
});

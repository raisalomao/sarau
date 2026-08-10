/* =========================================================================
 * Compartilhar a sala: o código e o QR.
 *
 * Saiu de `room/modals/settings.js` porque é outro assunto — aquele arquivo é
 * sobre a sala ser SUA (renomear, fixar, configurar, ordenar); este é sobre
 * deixar outra pessoa entrar nela. E porque o arquivo passou de 750 linhas,
 * que é o teto que `ModularizacaoDoJsTests` cobra: o ponto da divisão era
 * achar as coisas, e um arquivo de mil linhas é o problema que ela resolveu
 * voltando pela porta dos fundos.
 *
 * Parte da sala (static/js/room/). Os arquivos compartilham escopo e são
 * carregados na ordem definida em rooms/partials/room/_scripts.html — a
 * ordem importa: cada um usa o que os anteriores declararam.
 * ====================================================================== */

const shareBtn = document.getElementById('shareBtn');
const shareMenu = document.getElementById('shareMenu');
const qrModal = document.getElementById('qrModal');
const qrModalImg = document.getElementById('qrModalImg');

shareBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  toggleMenu(shareMenu, shareBtn);
});

// O botão MOSTRA o código (ver menus/_share.html) e continua copiando ao
// clicar. Falhando a cópia, o menu fica aberto: o código está escrito nele,
// e fechá-lo tiraria da tela a única coisa que ainda funciona.
shareMenu.querySelector('[data-action="copy-code"]').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(CTX.roomCode);
    closeMenu(shareMenu);
    showToast('Código copiado.');
  } catch (err) {
    // clipboard exige contexto seguro (https/localhost)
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


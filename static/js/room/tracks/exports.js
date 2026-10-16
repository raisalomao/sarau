/* Room export: let the browser stream the archive to disk without a Blob
 * containing every track. Loaded after room/modals/settings.js; the shared scope
 * and load order are defined in rooms/partials/room/_scripts.html. */
document.getElementById('roomExportBtn')?.addEventListener('click', () => {
  window.SarauUI.closeAll();
  if (!podeExportarFaixa()) return;
  if (!QUEUE.length) {
    showToast('Nenhuma faixa para exportar.');
    return;
  }
  const link = document.createElement('a');
  link.href = `/api/rooms/${ROOM_ID}/export/`;
  link.download = '';
  document.body.appendChild(link);
  link.click();
  link.remove();
  showToast('Preparando o ZIP…');
});

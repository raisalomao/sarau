document.getElementById('roomExportBtn')?.addEventListener('click', () => {
  window.SarauUI.closeAll();
  if (!podeExportarFaixa()) return;
  if (!QUEUE.length) {
    showToast('Nenhuma faixa para exportar.');
    return;
  }
  baixaComAviso(`/api/rooms/${ROOM_ID}/export/`);
});

function baixaComAviso(url) {
  const marca = Math.random().toString(36).slice(2, 12);
  const cookie = `sarau_dl_${marca}`;
  const toast = showToast('Preparando seu download', { timeout: 0 });
  toast.classList.add('is-download');
  const giro = document.createElement('span');
  giro.className = 'toast-spinner';
  giro.setAttribute('aria-hidden', 'true');
  toast.prepend(giro);
  const fechar = document.createElement('button');
  fechar.type = 'button';
  fechar.className = 'toast-close';
  fechar.setAttribute('aria-label', 'Fechar aviso');
  fechar.innerHTML = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';
  toast.append(fechar);

  let vigia = null;
  let limite = null;
  const encerra = () => {
    clearInterval(vigia);
    clearTimeout(limite);
    document.cookie = `${cookie}=; Max-Age=0; path=/`;
    toast.remove();
  };
  fechar.addEventListener('click', encerra);
  vigia = setInterval(() => {
    if (document.cookie.split('; ').some((par) => par.startsWith(`${cookie}=`))) encerra();
  }, 300);
  limite = setTimeout(encerra, 120000);

  const link = document.createElement('a');
  link.href = `${url}${url.includes('?') ? '&' : '?'}dl=${marca}`;
  link.download = '';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

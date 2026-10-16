/* Ordenação persistida da biblioteca.
 * Ordem de carga: rooms/partials/room/_scripts.html. */

// =====================================================================
// Ordenar a fila
// =====================================================================
//
// A ordenação é PERSISTIDA (vai pelo mesmo `reorder_tracks` do arraste),
// senão a lista voltaria ao normal no próximo `queue.update` — e as outras
// pessoas da sala continuariam vendo a ordem antiga.

const sortMenu = document.getElementById('sortMenu');
const sortTracksBtn = document.getElementById('sortTracksBtn');

const CRITERIOS = {
  alpha: {
    rotulo: 'ordem alfabética',
    compara: (a, b) => (a.title || '').localeCompare(b.title || '', 'pt-BR', { sensitivity: 'base' }),
  },
  upload: {
    rotulo: 'data de upload',
    // mais antigas primeiro; sem data, vai pro fim
    compara: (a, b) => (a.added_at || '9999').localeCompare(b.added_at || '9999'),
  },
  duration: {
    rotulo: 'duração',
    compara: (a, b) => (a.duration_ms || 0) - (b.duration_ms || 0),
  },
};

if (sortTracksBtn && sortMenu) {
  window.SarauUI.register(sortMenu);

  sortTracksBtn.addEventListener('click', (e) => {
    e.stopPropagation();

    if (window.SarauUI.isOpen(sortMenu)) {
      window.SarauUI.close(sortMenu);
      sortTracksBtn.setAttribute('aria-expanded', 'false');
      return;
    }

    // `parent: roomMenu` mantém o menu da sala aberto por trás: "Ordenar"
    // não é uma ação, é um caminho — sumir com o menu de origem faria
    // perder a referência de onde se está.
    //
    // O submenu é ancorado no PRÓPRIO item, então nasce onde o dedo já
    // está, à direita da seta.
    window.SarauUI.open(sortMenu, sortTracksBtn, { align: 'start', parent: roomMenu });
    sortTracksBtn.setAttribute('aria-expanded', 'true');
  });

  sortMenu.querySelectorAll('[data-sort]').forEach((botao) => {
    botao.addEventListener('click', () => {
      const criterio = CRITERIOS[botao.dataset.sort];
      // escolhida a opção, o caminho inteiro se fecha
      window.SarauUI.close(sortMenu);
      closeRoomMenu();
      sortTracksBtn.setAttribute('aria-expanded', 'false');
      if (!criterio || QUEUE.length < 2) return;

      const ordenada = QUEUE.slice().sort(criterio.compara);
      const ordem = ordenada.map((item) => item.room_track_id);

      const igual = ordem.every((id, i) => id === QUEUE[i].room_track_id);
      if (igual) {
        showToast('Fila já ordenada.');
        return;
      }

      player.reorderTracks(ordem);
      showToast('Fila ordenada.');
    });
  });
}

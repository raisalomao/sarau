(function () {
  const MODO_LISTA_FIXO = '(max-width: 640px)';

  const recentListening = new Map();
  window.SarauHome = {
    recordListening(roomId, at) {
      recentListening.set(String(roomId), at);
      window.dispatchEvent(new Event('sarau:listened'));
    },
    mount(root, csrfToken) {
      const CSRF_TOKEN = csrfToken;
      const byId = (id) => root.querySelector(`[data-sarau-id="${id}"], #${id}`);

      function openModal(overlay, focusEl) {
        window.SarauUI.closeAll();
        overlay.classList.remove('is-closing');
        overlay.hidden = false;
        requestAnimationFrame(() => focusEl && focusEl.focus());
      }

      function closeModal(overlay) {
        window.SarauUI.close(overlay);
        overlay.querySelectorAll('.modal-error').forEach((el) => (el.textContent = ''));
        overlay.querySelectorAll('input').forEach((el) => (el.value = ''));
      }

      root.querySelectorAll('.modal-overlay:not([data-modal-proprio])').forEach((overlay) => {
        overlay.addEventListener('click', (e) => {
          if (e.target === overlay) closeModal(overlay);
        });
        overlay.querySelectorAll('[data-close-modal]').forEach((btn) => {
          btn.addEventListener('click', () => closeModal(overlay));
        });
      });

      root.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        root.querySelectorAll('.modal-overlay:not([hidden]):not([data-modal-proprio])').forEach(closeModal);
      });

      async function apiRequest(url, method, body) {
        const resp = await fetch(url, {
          method,
          headers: {
            'Content-Type': 'application/json',
            'X-CSRFToken': CSRF_TOKEN,
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        const data = await resp.json().catch(() => ({}));
        return { ok: resp.ok, status: resp.status, data };
      }

      async function postJson(url, body) {
        return apiRequest(url, 'POST', body);
      }

      function showToast(message, { timeout = 4000 } = {}) {
        const toast = document.createElement('div');
        toast.className = 'control-toast';
        const span = document.createElement('span');
        span.textContent = message;
        toast.appendChild(span);
        window.SarauUI.mountToast(toast);
        setTimeout(() => toast.remove(), timeout);
        return toast;
      }

      const fabAddBtn = byId('fabAddBtn');
      const fabMenu = byId('fabMenu');
      const fabLabel = fabAddBtn.querySelector('.fab-label');

      function pintaFab(aberto) {
        const rotulo = aberto ? 'Fechar' : 'Adicionar';
        fabMenu.hidden = !aberto;
        fabAddBtn.setAttribute('aria-expanded', String(aberto));
        fabAddBtn.setAttribute('aria-label', rotulo);
        if (fabLabel) fabLabel.textContent = rotulo;
      }
      const fechaFab = () => { if (!fabMenu.hidden) pintaFab(false); };

      fabAddBtn.addEventListener('click', () => {
        const abrir = fabMenu.hidden;
        if (abrir) window.SarauUI.closeAll();
        pintaFab(abrir);
        if (abrir) fabMenu.querySelector('.fab-menu-item').focus({ preventScroll: true });
      });
      function fechaFabFora(e) {
        if (fabMenu.hidden) return;
        if (fabMenu.contains(e.target) || fabAddBtn.contains(e.target)) return;
        fechaFab();
      }
      function fechaFabEsc(e) {
        if (e.key !== 'Escape' || fabMenu.hidden) return;
        fechaFab();
        fabAddBtn.focus();
      }
      document.addEventListener('click', fechaFabFora, true);
      document.addEventListener('keydown', fechaFabEsc);

      byId('fabJoinBtn').addEventListener('click', () => {
        fechaFab();
        openModal(joinModal, joinCodeInput);
      });

      const createRoomBtn = byId('createRoomBtn');

      createRoomBtn.addEventListener('click', async () => {
        fechaFab();
        const keepPlayback = window.SarauNavigation?.isHome && window.SarauNavigation.hasActivePlayback;
        createRoomBtn.disabled = true;
        try {
          const { ok, data } = await postJson('/api/rooms/', { name: 'default', is_public: true });
          if (!ok) throw new Error(data.detail || 'Não foi possível criar a sala.');
          if (keepPlayback) {
            window.SarauNavigation.navigate('/rooms/');
            showToast('Sala criada.');
          } else {
            window.SarauUI.navigate(`/rooms/${data.id}/`);
          }
        } catch (error) {
          showToast(error.message || 'Não foi possível criar a sala.');
        } finally {
          createRoomBtn.disabled = false;
        }
      });

      const gravador = window.SarauGravador
        ? window.SarauGravador.mount(root, { csrfToken: CSRF_TOKEN, showToast })
        : null;
      byId('fabRecordBtn')?.addEventListener('click', () => {
        fechaFab();
        gravador?.abrir();
      });

      const joinModal = byId('joinModal');
      const joinCodeInput = byId('joinCodeInput');
      const joinError = byId('joinError');
      const joinConfirmBtn = byId('joinConfirmBtn');

      byId('joinByCodeBtn').addEventListener('click', () => {
        openModal(joinModal, joinCodeInput);
      });

      joinCodeInput.addEventListener('input', () => {
        joinCodeInput.value = joinCodeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
        joinCodeInput.scrollLeft = 0;
      });

      async function submitJoin() {
        const code = joinCodeInput.value.trim();
        if (!code) {
          joinError.textContent = 'Digita o código da sala.';
          return;
        }

        joinConfirmBtn.disabled = true;
        const { ok, data } = await postJson('/api/rooms/join-by-code/', { code });
        joinConfirmBtn.disabled = false;

        if (!ok) {
          joinError.textContent = data.detail || 'Código inválido.';
          return;
        }

        window.SarauUI.navigate(`/rooms/${data.id}/`);
      }

      joinConfirmBtn.addEventListener('click', submitJoin);
      joinCodeInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') submitJoin();
      });

      const roomMenu = byId('roomMenu');
      const pinLabel = byId('pinLabel');
      let activeRoomId = null;
      let activeRoomPinned = false;

      window.SarauUI.register(roomMenu);

      function openRoomMenu(btn) {
        activeRoomId = btn.dataset.roomId;
        activeRoomPinned = btn.dataset.roomPinned === 'true';
        pinLabel.textContent = activeRoomPinned ? 'Desfixar' : 'Fixar';

        roomMenu.classList.remove('is-closing');
        btn.closest('.room-title-row').appendChild(roomMenu);
        roomMenu.hidden = false;
      }

      function closeRoomMenu() {
        window.SarauUI.close(roomMenu);
      }

      root.querySelectorAll('.room-kebab').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const sameCard = activeRoomId === btn.dataset.roomId;
          if (window.SarauUI.isOpen(roomMenu) && sameCard) closeRoomMenu();
          else openRoomMenu(btn);
        });
      });

      root.addEventListener('click', (e) => {
        if (!roomMenu.hidden && !roomMenu.contains(e.target) && !e.target.closest('.room-kebab')) {
          closeRoomMenu();
        }
      });

      root.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') closeRoomMenu();
      });

      const renameModal = byId('renameModal');
      const renameInput = byId('renameInput');
      const renameError = byId('renameError');
      const renameConfirmBtn = byId('renameConfirmBtn');
      let renamingRoomId = null;

      roomMenu.querySelector('[data-action="rename"]').addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        renamingRoomId = activeRoomId;
        const card = cardDaSala(renamingRoomId);
        const titleEl = card && card.querySelector('.room-title');
        closeRoomMenu();
        renameInput.value = titleEl ? titleEl.textContent.trim() : '';
        openModal(renameModal, renameInput);
        requestAnimationFrame(() => {
          const fim = renameInput.value.length;
          renameInput.setSelectionRange(fim, fim);
        });
      });

      async function submitRename() {
        const newName = renameInput.value.trim();
        if (!newName) {
          renameError.textContent = 'Digita um nome pra sala.';
          return;
        }

        const roomId = renamingRoomId;
        renameConfirmBtn.disabled = true;
        const { ok } = await apiRequest(`/api/rooms/${roomId}/`, 'PATCH', { name: newName });
        renameConfirmBtn.disabled = false;

        if (!ok) {
          renameError.textContent = 'Não foi possível renomear a sala (só quem criou pode).';
          return;
        }

        const card = cardDaSala(roomId);
        const titleEl = card && card.querySelector('.room-title');
        if (titleEl) titleEl.textContent = newName;
        if (card) card.dataset.searchText = normalize(`${newName} ${card.dataset.searchDetails || ''}`);
        filterRooms();
        const kebab = card && card.querySelector('.room-kebab');
        if (kebab) kebab.dataset.roomName = newName;

        closeModal(renameModal);
        showToast('Sala renomeada.');
      }

      renameConfirmBtn.addEventListener('click', submitRename);
      renameInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') submitRename();
      });

      function cardDaSala(roomId) {
        return root.querySelector(`.room-card[data-room-id="${roomId}"]`);
      }

      function estaFixada(card) {
        const kebab = card.querySelector('.room-kebab');
        return !!kebab && kebab.dataset.roomPinned === 'true';
      }

      function pintarAlfinete(card, fixada) {
        const kebab = card.querySelector('.room-kebab');
        if (kebab) kebab.dataset.roomPinned = fixada ? 'true' : 'false';

        const wrap = card.querySelector('.room-title-wrap');
        if (!wrap) return;
        const atual = wrap.querySelector('.room-pin-icon');

        if (!fixada) {
          if (atual) atual.remove();
          return;
        }
        if (atual) return;

        const molde = byId('pinIconTemplate');
        if (!molde) return;
        const icone = molde.content.firstElementChild.cloneNode(true);
        icone.classList.add('is-new');
        wrap.prepend(icone);
      }

      function reordenarCards() {
        const grid = root.querySelector('.room-grid');
        if (!grid) return;

        const cards = Array.from(grid.children);

        const fixadas = cards.filter(estaFixada);
        const normais = cards.filter((c) => !estaFixada(c));

        const escuta = (card) => Math.max(
          Date.parse(card.dataset.lastListenedAt) || 0,
          recentListening.get(card.dataset.roomId) || 0,
        );
        const ordenarPorEscuta = (a, b) => escuta(b) - escuta(a)
          || (Date.parse(b.dataset.createdAt) || 0) - (Date.parse(a.dataset.createdAt) || 0)
          || a.dataset.roomId.localeCompare(b.dataset.roomId);
        fixadas.sort(ordenarPorEscuta);
        normais.sort(ordenarPorEscuta);

        const alvo = [...fixadas, ...normais];
        if (alvo.every((card, i) => card === cards[i])) return;

        const antes = new Map(cards.map((card) => [card, card.getBoundingClientRect()]));
        alvo.forEach((card) => grid.appendChild(card));
        if (window.SarauUI.reduceMotion) return;

        alvo.forEach((card) => {
          const de = antes.get(card);
          const para = card.getBoundingClientRect();
          const dx = de.left - para.left;
          const dy = de.top - para.top;
          if (!dx && !dy) return;
          card.animate(
            [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }],
            { duration: 260, easing: 'cubic-bezier(0.2, 0.8, 0.3, 1)' },
          );
        });
      }

      const pinBtn = roomMenu.querySelector('[data-action="pin"]');

      pinBtn.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const roomId = activeRoomId;
        const fixar = !activeRoomPinned;

        closeRoomMenu();
        pinBtn.disabled = true;
        const { ok } = await apiRequest(`/api/rooms/${roomId}/`, 'PATCH', { is_pinned: fixar });
        pinBtn.disabled = false;

        if (!ok) {
          showToast('Só o host pode fazer isso.');
          return;
        }

        const card = cardDaSala(roomId);
        if (!card) {
          window.SarauUI.navigate(window.location.href);
          return;
        }

        pintarAlfinete(card, fixar);
        if (roomId === activeRoomId) activeRoomPinned = fixar;
        reordenarCards();
      });

      const deleteModal = byId('deleteModal');
      const deleteConfirmBtn = byId('deleteConfirmBtn');

      roomMenu.querySelector('[data-action="delete"]').addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        closeRoomMenu();
        openModal(deleteModal, deleteConfirmBtn);
      });

      deleteConfirmBtn.addEventListener('click', async () => {
        deleteConfirmBtn.disabled = true;

        const { ok, status, data } = await apiRequest(`/api/rooms/${activeRoomId}/`, 'DELETE');

        if (ok) {
          closeModal(deleteModal);
          cardDaSala(activeRoomId)?.remove();
          deleteConfirmBtn.disabled = false;
          if (window.SarauNavigation?.roomId === activeRoomId) {
            window.SarauNavigation.release();
            window.location.assign('/rooms/');
            return;
          }
          filterRooms();
        } else {
          deleteConfirmBtn.disabled = false;
          window.SarauUI.close(deleteModal);
          showToast(status === 403
            ? 'Só o host pode deletar.'
            : ((data && data.detail) || 'Não foi possível deletar a sala. Tente de novo.'));
        }
      });

      reordenarCards();
      window.addEventListener('sarau:listened', reordenarCards);

      const viewToggle = byId('roomsViewToggle');
      const celular = window.matchMedia(MODO_LISTA_FIXO);
      function pintaGrade() {
        const grid = root.querySelector('.room-grid');
        const preferido = viewToggle ? viewToggle.dataset.view : 'list';
        if (grid) grid.classList.toggle('is-list', celular.matches || preferido === 'list');
      }
      function aplicaModo(modo) {
        if (viewToggle) viewToggle.dataset.view = modo;
        pintaGrade();
        if (!viewToggle) return;
        const rotulo = modo === 'list' ? 'Ver em coletânea' : 'Ver em lista';
        viewToggle.setAttribute('aria-label', rotulo);
        const tip = viewToggle.hasAttribute('data-sarau-tip') ? 'data-sarau-tip' : 'title';
        viewToggle.setAttribute(tip, rotulo);
      }
      if (viewToggle) {
        viewToggle.addEventListener('click', () => {
          const modo = viewToggle.dataset.view === 'list' ? 'grid' : 'list';
          document.cookie = `sarau_rooms_view=${modo}; path=/; max-age=31536000; SameSite=Lax`;
          aplicaModo(modo);
        });
      }
      pintaGrade();
      celular.addEventListener('change', pintaGrade);

      function pintaTocando(tocando) {
        const idDaSala = window.SarauNavigation && window.SarauNavigation.roomId;
        const tocadorVisivel = !!document.querySelector('.floating-player:not([hidden])');
        root.querySelectorAll('.room-card').forEach((card) => {
          const esta = !!idDaSala && card.dataset.roomId === String(idDaSala);
          card.classList.toggle('is-now-playing', esta);
          card.classList.toggle('is-playing', esta && tocando);
          card.classList.toggle('is-in-player', esta && tocadorVisivel);
          const botao = card.querySelector('.room-cover-play');
          if (botao) botao.setAttribute('aria-label', esta && tocando ? 'Pausar' : 'Tocar');
        });
      }
      const aoTocar = (e) => pintaTocando(!!(e.detail && e.detail.playing));
      pintaTocando(!!(window.SarauNavigation && window.SarauNavigation.hasActivePlayback));
      window.addEventListener('sarau:playback', aoTocar);

      root.addEventListener('click', (e) => {
        const botao = e.target.closest && e.target.closest('.room-cover-play');
        if (!botao) return;
        e.preventDefault();
        e.stopPropagation();
        const tocador = document.getElementById('floatingPlayPause');
        if (tocador) tocador.click();
      });
      const normalize = (value) => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
      const search = byId('roomSearchInput');
      const searchButton = byId('focusRoomSearch');
      const searchPanel = byId('roomSearchPanel');
      const searchActions = byId('homeTopbarActions');
      const closeSearchButton = byId('closeRoomSearch');
      const chips = [...root.querySelectorAll('[data-genre]')];
      let selectedGenre = new URL(location.href).searchParams.get('genre') || '';
      function filterRooms() {
        if (!root.isConnected) return;
        const searching = !searchPanel.hidden;
        const words = normalize(search.value).trim().split(/\s+/).filter(Boolean);
        const waitingForQuery = searching && words.length === 0;
        let count = 0;
        root.querySelectorAll('.room-card').forEach((card) => {
          card.hidden = searching && (waitingForQuery
            || !words.every((word) => normalize(card.dataset.searchText).includes(word))
            || !!(selectedGenre && !card.dataset.genres.split('|').includes(selectedGenre)));
          if (!card.hidden) count++;
        });
        chips.forEach((chip) => chip.setAttribute('aria-pressed', String(chip.dataset.genre === selectedGenre)));
        const searchCount = byId('roomSearchCount');
        searchCount.textContent = `${count} ${count === 1 ? 'sala' : 'salas'}`;
        searchCount.hidden = waitingForQuery;
        const grid = byId('roomSearchGrid');
        if (grid) grid.hidden = waitingForQuery;
        const catalogEmpty = byId('roomCatalogEmpty');
        if (catalogEmpty) catalogEmpty.hidden = searching;
        byId('roomSearchEmpty').hidden = waitingForQuery || count > 0 || (!searching && !grid);
        const searchIdle = byId('roomSearchIdle');
        if (searchIdle) searchIdle.hidden = !waitingForQuery;
        const url = new URL(location.href);
        if (searching && search.value.trim()) url.searchParams.set('q', search.value.trim()); else url.searchParams.delete('q');
        if (searching && selectedGenre) url.searchParams.set('genre', selectedGenre); else url.searchParams.delete('genre');
        history.replaceState(history.state, '', url);
      }
      search.addEventListener('input', filterRooms);
      chips.forEach((chip) => chip.addEventListener('click', () => {
        selectedGenre = chip.dataset.genre === selectedGenre ? '' : chip.dataset.genre;
        filterRooms();
      }));
      function closeSearch() {
        searchPanel.hidden = true;
        closeSearchButton.hidden = true;
        searchActions.hidden = false;
        searchButton.setAttribute('aria-expanded', 'false');
        search.value = '';
        selectedGenre = '';
        filterRooms();
      }
      closeSearchButton.addEventListener('click', () => {
        closeSearch();
        searchButton.focus();
      });
      searchButton.addEventListener('click', () => {
        searchPanel.hidden = false;
        closeSearchButton.hidden = false;
        searchActions.hidden = true;
        searchButton.setAttribute('aria-expanded', 'true');
        search.value = '';
        selectedGenre = '';
        filterRooms();
        search.focus();
      });
      function closeSearchOutside(event) {
        if (!searchPanel.hidden && !searchPanel.contains(event.target)
            && !closeSearchButton.contains(event.target) && !searchButton.contains(event.target)) {
          closeSearch();
        }
      }
      document.addEventListener('click', closeSearchOutside, true);
      root.querySelector('.home-topbar').addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || searchPanel.hidden) return;
        event.stopPropagation();
        closeSearch();
        searchButton.focus();
      });
      filterRooms();

      const fabWrap = root.querySelector('.fab-wrap');
      const bottomRow = document.getElementById('sarauBottomBar');
      if (fabWrap && bottomRow) bottomRow.appendChild(fabWrap);

      const gradeDeEntrada = root.querySelector('.room-grid.is-entrando');
      const fimDaEntrada = gradeDeEntrada
        ? setTimeout(() => gradeDeEntrada.classList.remove('is-entrando'), 2400)
        : null;

      return () => {
        clearTimeout(fimDaEntrada);
        if (fabWrap && bottomRow && fabWrap.parentElement === bottomRow) root.appendChild(fabWrap);
        document.removeEventListener('click', closeSearchOutside, true);
        window.removeEventListener('sarau:listened', reordenarCards);
        celular.removeEventListener('change', pintaGrade);
        document.removeEventListener('click', fechaFabFora, true);
        document.removeEventListener('keydown', fechaFabEsc);
        window.removeEventListener('sarau:playback', aoTocar);
        window.SarauUI.unregister(roomMenu);
        gravador?.dispose();
      };
    },
  };
  if (window.SARAU_HOME_CTX) window.SarauHome.mount(document.getElementById('sarauPage'), window.SARAU_HOME_CTX.csrfToken);
})();

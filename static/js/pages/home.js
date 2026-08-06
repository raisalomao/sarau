(function () {
  // Mantém a ordem imediata durante a navegação persistente, mesmo se o
  // registro da escuta ainda estiver a caminho do servidor.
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

      // fecha ao clicar fora do card, no botão "Cancelar" ou com Esc
      root.querySelectorAll('.modal-overlay').forEach((overlay) => {
        overlay.addEventListener('click', (e) => {
          if (e.target === overlay) closeModal(overlay);
        });
        overlay.querySelectorAll('[data-close-modal]').forEach((btn) => {
          btn.addEventListener('click', () => closeModal(overlay));
        });
      });

      root.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        root.querySelectorAll('.modal-overlay:not([hidden])').forEach(closeModal);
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

      /** Aviso curto no canto. Substitui os alert() do navegador, que
       *  travavam a página inteira só pra dizer que algo não deu certo. */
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

      // --- criar sala ---
      const createRoomBtn = byId('createRoomBtn');

      createRoomBtn.addEventListener('click', async () => {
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

      // --- entrar com código ---
      const joinModal = byId('joinModal');
      const joinCodeInput = byId('joinCodeInput');
      const joinError = byId('joinError');
      const joinConfirmBtn = byId('joinConfirmBtn');

      byId('joinByCodeBtn').addEventListener('click', () => {
        openModal(joinModal, joinCodeInput);
      });

      joinCodeInput.addEventListener('input', () => {
        joinCodeInput.value = joinCodeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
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

      // --- menu de opções da sala (renomear / fixar / deletar) ---
      const roomMenu = byId('roomMenu');
      const pinLabel = byId('pinLabel');
      let activeRoomId = null;
      let activeRoomPinned = false;

      window.SarauUI.register(roomMenu);

      function openRoomMenu(btn) {
        activeRoomId = btn.dataset.roomId;
        activeRoomPinned = btn.dataset.roomPinned === 'true';
        pinLabel.textContent = activeRoomPinned ? 'Desafixar sala' : 'Fixar sala';

        // move o menu pra dentro do title-row do card clicado — assim ele
        // fica posicionado por CSS puro (position:absolute relativo ao
        // próprio card), sem depender de cálculo de pixel/scroll/viewport
        roomMenu.classList.remove('is-closing');
        btn.closest('.room-title-row').appendChild(roomMenu);
        roomMenu.hidden = false;
      }

      function closeRoomMenu() {
        window.SarauUI.close(roomMenu);
      }

      root.querySelectorAll('.room-kebab').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.preventDefault();   // não deixa navegar pro <a> da sala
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

      // --- renomear (modal no lugar do prompt() do navegador) -----------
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
        requestAnimationFrame(() => renameInput.select());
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

        // troca o nome no card em vez de recarregar a página inteira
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

      // --- fixar / desafixar, sem recarregar a página -------------------
      //
      // Antes isto era um `location.reload()`: funcionava, mas custava uma
      // volta inteira no servidor e jogava a rolagem pro topo só pra
      // acender um ícone. Agora o DOM é atualizado na mão — e como o home
      // ordena por fixação, última escuta e criação, os cards também são
      // reordenados aqui, senão a tela ficaria mentindo até o próximo F5.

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

        // clona o molde do template em vez de repetir o SVG aqui dentro
        const molde = byId('pinIconTemplate');
        if (!molde) return;
        const icone = molde.content.firstElementChild.cloneNode(true);
        icone.classList.add('is-new');
        wrap.prepend(icone);
      }

      /** Fixadas primeiro; em cada grupo, a última sala ouvida vem antes. */
      function reordenarCards() {
        const grid = root.querySelector('.room-grid');
        if (!grid) return;

        const cards = Array.from(grid.children);

        // Separa os dois grupos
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
        if (alvo.every((card, i) => card === cards[i])) return;   // já está na ordem

        // FLIP: mede antes, move, e anima do lugar antigo pro novo.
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
        // guardados agora: o menu fecha em seguida e `activeRoomId` pode
        // apontar pra outro card antes da resposta chegar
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

      // Selecionando os elementos do novo modal
      const deleteModal = byId('deleteModal');
      const deleteConfirmBtn = byId('deleteConfirmBtn');

      // Ao clicar em deletar no menu de 3 pontinhos...
      roomMenu.querySelector('[data-action="delete"]').addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        closeRoomMenu();
        openModal(deleteModal, deleteConfirmBtn); // Abre o modal maravilhoso
      });

      // Quando confirmar dentro do modal...
      deleteConfirmBtn.addEventListener('click', async () => {
        deleteConfirmBtn.disabled = true; // Evita duplo clique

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
          window.SarauUI.close(deleteModal); // Usando close direto do SarauUI
          // A mensagem depende do motivo: "só o host" apenas quando o
          // servidor recusou por permissão (403). Antes, QUALQUER falha
          // (erro do servidor, rede) dizia isso — inclusive pro próprio host.
          showToast(status === 403
            ? 'Só o host pode deletar.'
            : ((data && data.detail) || 'Não foi possível deletar a sala. Tente de novo.'));
        }
      });

      reordenarCards();
      window.addEventListener('sarau:listened', reordenarCards);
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
        // busca aberta e nada digitado: o cartaz do meio da tela, que é o
        // único jeito de essa tela dizer o que está esperando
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
      // "Fechar" fecha — e limpa no caminho (`closeSearch` zera o campo e
      // o filtro de estilo). Era "Limpar", que deixava a busca aberta e
      // sem saída visível: pra recuperar os botões da topbar era preciso
      // adivinhar que clicar fora funcionava.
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
      // Capture also sees clicks on controls that stop propagation, including
      // the floating player outside the home root during persistent navigation.
      document.addEventListener('click', closeSearchOutside, true);
      root.querySelector('.home-topbar').addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || searchPanel.hidden) return;
        event.stopPropagation();
        closeSearch();
        searchButton.focus();
      });
      filterRooms();

      // --- "Criar uma sala" na linha do rodapé -----------------------
      //
      // Com uma sala aberta por trás (navegação persistente), o tocador
      // flutuante está na tela: os dois botões do rodapé dividem a mesma
      // linha, centralizados juntos, em vez de o "Criar uma sala" cair
      // por cima da barra. Quem cria a linha é o navigation.js; aqui o
      // menu principal só EMPRESTA o seu botão pra ela.
      //
      // O empréstimo é desfeito na saída: o botão é filho desta página, e
      // deixá-lo na linha persistente faria um botão de uma página que já
      // não existe sobreviver na tela.
      const fabWrap = root.querySelector('.fab-wrap');
      const bottomRow = document.getElementById('sarauBottomBar');
      if (fabWrap && bottomRow) bottomRow.appendChild(fabWrap);

      return () => {
        if (fabWrap && bottomRow && fabWrap.parentElement === bottomRow) root.appendChild(fabWrap);
        document.removeEventListener('click', closeSearchOutside, true);
        window.removeEventListener('sarau:listened', reordenarCards);
        window.SarauUI.unregister(roomMenu);
      };
    },
  };
  if (window.SARAU_HOME_CTX) window.SarauHome.mount(document.getElementById('sarauPage'), window.SARAU_HOME_CTX.csrfToken);
})();

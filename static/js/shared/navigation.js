(function () {
  'use strict';
  let session = null;
  let roomPage = null;
  let homePage = null;
  let disposeHome = null;
  let disposeProfile = null;
  let pending = null;
  let sequence = 0;
  let roomScroll = 0;
  let displayedUrl = location.href;

  function homeUrl(url) { return url.pathname === '/rooms/' || url.pathname === '/'; }
  function accepts(url) {
    return session && url.origin === location.origin
      && (homeUrl(url) || url.pathname === session.path);
  }

  function removeHome() {
    disposeProfile?.();
    disposeProfile = null;
    disposeHome?.();
    disposeHome = null;
    homePage?.remove();
    homePage = null;
  }

  function namespaceIds(root) {
    root.querySelectorAll('[id]').forEach((el) => {
      el.dataset.sarauId = el.id;
      el.id = `home-${el.id}`;
    });
    root.querySelectorAll('[for], [aria-controls], [aria-labelledby], [aria-describedby]').forEach((el) => {
      ['for', 'aria-controls', 'aria-labelledby', 'aria-describedby'].forEach((attr) => {
        if (el.hasAttribute(attr)) el.setAttribute(attr, el.getAttribute(attr).split(' ').map((id) => `home-${id}`).join(' '));
      });
    });
  }

  async function visit(url, fromHistory = false) {
    const token = ++sequence;
    pending?.abort();
    pending = null;
    if (!homeUrl(url)) {
      window.SarauUI.closeAll();
      removeHome();
      roomPage.hidden = false;
      roomPage.inert = false;
      document.title = session.title();
      document.body.classList.remove('sarau-home-active', 'sarau-leaving');
      if (!fromHistory && location.href !== url.href) history.pushState({}, '', url);
      displayedUrl = url.href;
      window.scrollTo(0, roomScroll);
      window.dispatchEvent(new Event('resize'));
      return;
    }

    const controller = new AbortController();
    pending = controller;
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(url, { signal: controller.signal, headers: { 'X-Sarau-Navigation': 'home' } });
      if (!response.ok || response.redirected) throw new Error('Home unavailable');
      const html = new DOMParser().parseFromString(await response.text(), 'text/html');
      const next = html.getElementById('sarauPage');
      const marker = next?.querySelector('[data-home-page]');
      if (!marker) throw new Error('Unexpected page');
      if (token !== sequence) return;
      next.querySelectorAll('script').forEach((el) => el.remove());
      namespaceIds(next);
      next.id = 'sarauHomePage';
      session.beforeHome();
      window.SarauUI.closeAll();
      if (!homePage) roomScroll = window.scrollY;
      removeHome();
      roomPage.hidden = true;
      roomPage.inert = true;
      homePage = next;
      roomPage.after(homePage);
      if (!fromHistory && location.href !== url.href) history.pushState({}, '', url);
      displayedUrl = url.href;
      document.title = html.title;
      document.body.classList.remove('sarau-leaving');
      document.body.classList.add('sarau-home-active');
      disposeHome = window.SarauHome.mount(homePage, marker.dataset.csrfToken);
      disposeProfile = window.SarauProfile.mount(homePage);
      window.SarauUI.adoptTitles(homePage);
      window.scrollTo(0, 0);
    } catch (error) {
      if (token !== sequence) return;
      if (fromHistory) history.replaceState({}, '', displayedUrl);
      const toast = document.createElement('div');
      toast.className = 'control-toast';
      toast.textContent = 'Não foi possível abrir o menu. Tente novamente; o player continua ativo.';
      window.SarauUI.mountToast(toast);
      setTimeout(() => toast.remove(), 5000);
    } finally {
      clearTimeout(timeout);
      if (token === sequence) pending = null;
    }
  }

  window.SarauNavigation = {
    get roomId() { return session?.roomId; },
    get isHome() { return !!homePage; },
    get hasActivePlayback() { return !!session?.isPlaying?.(); },
    registerRoom(options) {
      roomPage = document.getElementById('sarauPage');
      session = { ...options, path: `/rooms/${options.roomId}/` };
      const persistent = document.createElement('div');
      persistent.id = 'sarauPersistentPlayer';
      document.body.appendChild(persistent);
      const bottomRow = document.createElement('div');
      bottomRow.className = 'bottom-bar-row';
      bottomRow.id = 'sarauBottomBar';
      persistent.appendChild(bottomRow);
      const player = document.getElementById('floatingPlayer');
      if (player) bottomRow.appendChild(player);
      ['queueMenu', 'queueTrackMenu', 'soundSettingsModal', 'confirmModal'].forEach((id) => {
        const el = document.getElementById(id);
        if (el) persistent.appendChild(el);
      });
      displayedUrl = location.href;
    },
    navigate(href) {
      const url = new URL(href, location.href);
      if (!accepts(url)) return false;
      void visit(url);
      return true;
    },
    precisaConfirmarTroca(href) {
      if (!session?.confirmar) return false;
      if (!session.isPlaying?.()) return false;
      let url;
      try { url = new URL(href, location.href); } catch (e) { return false; }
      const sala = url.origin === location.origin && url.pathname.match(/^\/rooms\/([^/]+)\/$/);
      return !!sala && sala[1] !== String(session.roomId);
    },
    confirmaTrocaDeSala() {
      if (!session?.confirmar) return Promise.resolve(true);
      return session.confirmar({
        title: 'Parar a música?',
        message: 'Continua tocando para quem ficar na sala.',
        confirmLabel: 'Trocar de sala',
        cancelLabel: 'Continuar ouvindo',
        danger: false,
        tocando: session.agora?.() || null,
      });
    },
    release() {
      sequence++;
      pending?.abort();
      session?.destroy();
      session = null;
    },
  };

  window.addEventListener('popstate', () => {
    const url = new URL(location.href);
    if (accepts(url)) void visit(url, true);
  });
})();

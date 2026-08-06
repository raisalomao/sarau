/* =========================================================================
 * Sarau — camada de UI compartilhada (home + sala).
 * =========================================================================
 * Resolve três coisas que estavam espalhadas (ou faltando) nas páginas:
 *
 *  1. POPOVERS/MENUS: abertura exclusiva (abrir um fecha o outro, então
 *     dois menus nunca mais se sobrepõem), posicionamento que respeita a
 *     borda da tela e fechamento imediato.
 *  2. TOOLTIPS: o `title` nativo não dá pra posicionar, estilizar nem
 *     animar — e o navegador consegue empilhar o dele por cima de
 *     qualquer coisa. Aqui o `title` é adotado num tooltip só, do tamanho
 *     do texto, que nunca cobre o elemento que o gerou.
 *  3. TRANSIÇÃO DE ABA/PÁGINA: entrada e saída suaves, inclusive no
 *     mobile, e sempre respeitando `prefers-reduced-motion`.
 * ====================================================================== */

(function () {
  'use strict';

  /* `matchMedia` existe em qualquer navegador atual, mas um ambiente sem
     ele (webview capado, runner de teste) derrubaria o arquivo inteiro
     logo na primeira linha — e junto o menu, o tooltip e a navegação. */
  function mediaQuery(query) {
    return window.matchMedia ? window.matchMedia(query) : { matches: false };
  }

  const reduceMotion = mediaQuery('(prefers-reduced-motion: reduce)');
  const coarsePointer = mediaQuery('(pointer: coarse)');

  const EDGE_GAP = 8;        // respiro mínimo entre o popover e a borda da tela
  const ANCHOR_GAP = 8;      // distância entre o botão e o popover

  // =====================================================================
  // popovers / menus
  // =====================================================================

  const popovers = new Set();

  /* Submenu -> menu que o abriu.
   *
   * Sem isso, abrir um submenu fecha o menu de origem (a regra de
   * exclusividade não sabe diferenciar "outro menu" de "meu pai"), e quem
   * está escolhendo uma opção perde de vista de onde veio. Com o vínculo:
   * abrir o filho preserva o pai, e fechar o pai leva o filho junto. */
  const paiDoPopover = new Map();

  let lastOpenedAt = 0;

  function isOpen(el) {
    return !!el && !el.hidden && !el.classList.contains('is-closing');
  }

  /** Posiciona o popover abaixo do botão, sem deixar vazar da viewport.
   *  Mede com `visibility: hidden` porque um elemento `[hidden]` não tem
   *  caixa — sem isso, altura e largura voltariam zeradas. */
  function place(el, anchor, options) {
    const opts = options || {};
    const align = opts.align || 'end';   // 'end' = alinhado pela direita do botão
    const gap = opts.gap != null ? opts.gap : ANCHOR_GAP;

    const wasHidden = el.hidden;
    if (wasHidden) {
      el.style.visibility = 'hidden';
      el.hidden = false;
    }

    const a = anchor.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;

    // abaixo por padrão; se não couber, vira pra cima
    let top = a.bottom + gap;
    if (top + box.height > vh - EDGE_GAP) {
      const above = a.top - gap - box.height;
      top = above >= EDGE_GAP ? above : Math.max(EDGE_GAP, vh - box.height - EDGE_GAP);
    }

    let left = align === 'start' ? a.left
      : align === 'center' ? a.left + (a.width - box.width) / 2
      : a.right - box.width;
    left = Math.min(Math.max(EDGE_GAP, left), Math.max(EDGE_GAP, vw - box.width - EDGE_GAP));

    el.style.top = `${Math.round(top)}px`;
    el.style.left = `${Math.round(left)}px`;
    el.style.right = 'auto';
    el.style.bottom = 'auto';

    if (wasHidden) {
      el.hidden = true;
      el.style.visibility = '';
    }
  }

  function open(el, anchor, options) {
    if (!el) return;
    const opts = options || {};

    popovers.add(el);
    if (opts.parent) paiDoPopover.set(el, opts.parent);
    else paiDoPopover.delete(el);

    closeAll(el);
    hideTooltip();

    el.classList.remove('is-closing');
    if (anchor) place(el, anchor, options);
    el.hidden = false;
    lastOpenedAt = Date.now();
  }

  function close(el) {
    if (!el || el.hidden) return;
    paiDoPopover.forEach((pai, filho) => { if (pai === el) close(filho); });
    el.classList.remove('is-closing');
    el.hidden = true;
  }

  /** Fecha tudo, menos `except` e a cadeia de menus que levou até ele. */
  function closeAll(except) {
    const preservar = new Set();
    for (let atual = except; atual; atual = paiDoPopover.get(atual)) {
      if (preservar.has(atual)) break;   // ciclo: não trava o laço
      preservar.add(atual);
    }
    popovers.forEach((el) => { if (!preservar.has(el)) close(el); });
  }

  function toggle(el, anchor, options) {
    if (isOpen(el)) close(el); else open(el, anchor, options);
  }

  function register(el) {
    if (el) popovers.add(el);
    return el;
  }

  // rolar a página desancoraria o menu do botão: fecha em vez de perseguir.
  // (o guarda de 350 ms evita que o "quique" de scroll do iOS feche o menu
  // no mesmo toque que acabou de abri-lo)
  window.addEventListener('scroll', (event) => {
    if (event.target?.closest?.('.modal-card, .room-menu, .queue-popover, .volume-popover')) return;
    if (Date.now() - lastOpenedAt < 350) return;
    closeAll();
    hideTooltip();
  }, { passive: true, capture: true });

  window.addEventListener('resize', () => { closeAll(); hideTooltip(); });

  // =====================================================================
  // tooltips
  // =====================================================================

  const TIP_ATTR = 'data-sarau-tip';
  const SHOW_DELAY = 350;
  let tipEl = null;
  let tipAnchor = null;
  let tipTimer = null;

  function ensureTipEl() {
    if (tipEl) return tipEl;
    tipEl = document.createElement('div');
    tipEl.className = 'sarau-tooltip';
    tipEl.setAttribute('role', 'tooltip');
    tipEl.hidden = true;
    document.body.appendChild(tipEl);
    return tipEl;
  }

  /** Move `title` pra um atributo próprio: assim o balão nativo do
   *  navegador para de aparecer junto (dois tooltips na mesma âncora) e o
   *  texto continua acessível via aria-label quando não houver outro. */
  /* Onde tooltip NÃO faz sentido.
   *
   * O tocador flutuante fica sempre na tela, e o mouse cruza por ele o
   * tempo todo indo pra outro lugar — cada travessia acendia um balão que
   * ninguém pediu. Os controles dele também são os mais familiares do
   * app (tocar, pular, volume), então o balão explicava o óbvio.
   *
   * Ali o `title` não é só ignorado: ele é REMOVIDO. Deixá-lo faria o
   * navegador desenhar o balão nativo dele, que é justamente o que se quer
   * evitar. O texto vira `aria-label`, então quem usa leitor de tela não
   * perde nada. */
  const SELETOR_SEM_TOOLTIP = [
    // o tocador fica sempre na tela e o mouse cruza por ele o tempo todo
    // indo pra outro lugar; cada travessia acendia um balão
    '.floating-player', '.volume-popover', '.queue-popover',
    // a topbar é a mesma em toda página: depois da primeira visita, os
    // ícones já foram aprendidos e o balão só atrapalha
    '.topbar',
  ].join(', ');

  function podeTerTooltip(el) {
    return !(el.closest && el.closest(SELETOR_SEM_TOOLTIP));
  }

  function adoptTitles(root) {
    const scope = root && root.querySelectorAll ? root : document;
    const nodes = [];
    if (scope.getAttribute && scope.getAttribute('title')) nodes.push(scope);
    scope.querySelectorAll('[title]').forEach((el) => nodes.push(el));

    nodes.forEach((el) => {
      const text = el.getAttribute('title');
      if (!text) return;

      el.removeAttribute('title');
      if (!el.getAttribute('aria-label')) el.setAttribute('aria-label', text);
      if (podeTerTooltip(el)) el.setAttribute(TIP_ATTR, text);
    });
  }

  function positionTip(anchor) {
    const el = ensureTipEl();
    const a = anchor.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;

    let top = a.bottom + 8;
    if (top + box.height > vh - EDGE_GAP) {
      const above = a.top - 8 - box.height;
      top = above >= EDGE_GAP ? above : Math.max(EDGE_GAP, vh - box.height - EDGE_GAP);
    }

    let left = a.left + (a.width - box.width) / 2;
    left = Math.min(Math.max(EDGE_GAP, left), Math.max(EDGE_GAP, vw - box.width - EDGE_GAP));

    el.style.top = `${Math.round(top)}px`;
    el.style.left = `${Math.round(left)}px`;
  }

  function showTooltip(anchor) {
    const text = anchor.getAttribute(TIP_ATTR);
    if (!text) return;

    const el = ensureTipEl();
    tipAnchor = anchor;
    el.textContent = text;
    el.hidden = false;
    positionTip(anchor);
    requestAnimationFrame(() => el.classList.add('is-visible'));
  }

  function hideTooltip() {
    clearTimeout(tipTimer);
    tipAnchor = null;
    if (!tipEl || tipEl.hidden) return;
    tipEl.classList.remove('is-visible');
    const el = tipEl;
    setTimeout(() => { if (!el.classList.contains('is-visible')) el.hidden = true; }, 140);
  }

  function scheduleTooltip(anchor) {
    clearTimeout(tipTimer);
    if (anchor === tipAnchor) return;
    tipTimer = setTimeout(() => showTooltip(anchor), SHOW_DELAY);
  }

  document.addEventListener('pointerover', (e) => {
    if (coarsePointer.matches) return;   // no toque, tooltip fica preso na tela
    const anchor = e.target.closest && e.target.closest(`[${TIP_ATTR}]`);
    if (!anchor) {
      if (tipAnchor && !tipAnchor.contains(e.target)) hideTooltip();
      return;
    }
    scheduleTooltip(anchor);
  });

  document.addEventListener('pointerout', (e) => {
    const anchor = e.target.closest && e.target.closest(`[${TIP_ATTR}]`);
    if (!anchor) return;
    if (e.relatedTarget && anchor.contains(e.relatedTarget)) return;
    hideTooltip();
  });

  document.addEventListener('focusin', (e) => {
    const anchor = e.target.closest && e.target.closest(`[${TIP_ATTR}]`);
    if (anchor) showTooltip(anchor);
  });

  document.addEventListener('focusout', hideTooltip);
  document.addEventListener('pointerdown', hideTooltip, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideTooltip(); });

  // =====================================================================
  // transição de entrada/saída
  // =====================================================================

  function markLeaving() {
    if (reduceMotion.matches) return;
    document.body.classList.add('sarau-leaving');
  }

  /** Navegação disparada por código (redirect depois de criar/entrar numa
   *  sala): dá tempo da animação de saída aparecer antes de trocar a página. */
  function navigate(url) {
    if (window.SarauNavigation?.navigate(url)) return;
    if (reduceMotion.matches) {
      window.location.href = url;
      return;
    }
    markLeaving();
    setTimeout(() => { window.location.href = url; }, 130);
  }

  document.addEventListener('click', (e) => {
    const link = e.target.closest && e.target.closest('a[href]');
    if (!link || e.defaultPrevented || e.button !== 0) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (link.target && link.target !== '_self') return;
    if (link.hasAttribute('download')) return;

    let url;
    try { url = new URL(link.href, window.location.href); } catch (err) { return; }
    if (url.origin !== window.location.origin) return;
    if (window.SarauNavigation?.navigate(url.href)) {
      e.preventDefault();
      return;
    }
    if (url.href === window.location.href || (url.pathname === window.location.pathname && url.hash)) return;

    markLeaving();   // sem preventDefault: a navegação segue normal
  });

  document.addEventListener('submit', (e) => {
    if (e.target && e.target.method && e.target.method.toLowerCase() === 'post') markLeaving();
  });

  // voltar pelo botão do navegador (bfcache) restaurava a página já
  // desbotada, porque a classe de saída continuava lá
  window.addEventListener('pageshow', () => document.body.classList.remove('sarau-leaving'));

  // =====================================================================
  // boot
  // =====================================================================

  function boot() {
    adoptTitles(document);

    // linhas de faixa, toasts e menus criados em runtime também têm `title`
    const observer = new MutationObserver((mutations) => {
      mutations.forEach((m) => {
        m.addedNodes.forEach((node) => {
          if (node.nodeType === 1) adoptTitles(node);
        });
      });
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  function mountToast(toast) {
    let stack = document.getElementById('sarauToasts');
    if (!stack) {
      stack = document.createElement('div');
      stack.id = 'sarauToasts';
      stack.className = 'sarau-toasts';
      document.body.appendChild(stack);
    }
    toast.setAttribute('role', 'status');
    stack.appendChild(toast);
  }

  window.SarauUI = {
    open, close, closeAll, toggle, isOpen, place, register,
    navigate, markLeaving, adoptTitles, hideTooltip, mountToast,
    unregister(el) { popovers.delete(el); },
    get reduceMotion() { return reduceMotion.matches; },
  };
})();

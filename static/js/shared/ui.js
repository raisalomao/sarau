(function () {
  'use strict';

  function mediaQuery(query) {
    return window.matchMedia ? window.matchMedia(query) : { matches: false };
  }

  const reduceMotion = mediaQuery('(prefers-reduced-motion: reduce)');
  const coarsePointer = mediaQuery('(pointer: coarse)');

  const EDGE_GAP = 8;
  const ANCHOR_GAP = 8;

  const popovers = new Set();

  const paiDoPopover = new Map();

  let lastOpenedAt = 0;

  function isOpen(el) {
    return !!el && !el.hidden && !el.classList.contains('is-closing');
  }

  function place(el, anchor, options) {
    const opts = options || {};
    const align = opts.align || 'end';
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

    if (opts.side === 'left' && opts.parent) {
      const pai = opts.parent.getBoundingClientRect();
      let esquerda = pai.left - gap - box.width;
      if (esquerda < EDGE_GAP) esquerda = pai.right + gap;
      if (esquerda + box.width <= vw - EDGE_GAP) {
        const recuo = parseFloat(getComputedStyle(el).paddingTop) || 0;
        const alto = Math.min(Math.max(EDGE_GAP, a.top - recuo), Math.max(EDGE_GAP, vh - box.height - EDGE_GAP));
        el.style.top = `${Math.round(alto)}px`;
        el.style.left = `${Math.round(esquerda)}px`;
        el.style.right = 'auto';
        el.style.bottom = 'auto';
        if (wasHidden) {
          el.hidden = true;
          el.style.visibility = '';
        }
        return;
      }
    }

    let top = a.bottom + gap;
    if (opts.prefer === 'above' && a.top - gap - box.height >= EDGE_GAP) {
      top = a.top - gap - box.height;
    } else if (top + box.height > vh - EDGE_GAP) {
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

  function closeAll(except) {
    const preservar = new Set();
    for (let atual = except; atual; atual = paiDoPopover.get(atual)) {
      if (preservar.has(atual)) break;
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

  window.addEventListener('scroll', (event) => {
    if (event.target?.closest?.('.modal-card, .studio-notes, .room-menu, .queue-popover, .volume-popover')) return;
    if (Date.now() - lastOpenedAt < 350) return;
    closeAll();
    hideTooltip();
  }, { passive: true, capture: true });

  window.addEventListener('resize', () => { closeAll(); hideTooltip(); });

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

  const SELETOR_SEM_TOOLTIP = [
    '.floating-player', '.volume-popover', '.queue-popover',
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
    if (coarsePointer.matches) return;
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
    if (!anchor) return;
    let peloTeclado = true;
    try { peloTeclado = e.target.matches(':focus-visible'); } catch (err) {  }
    if (peloTeclado) showTooltip(anchor);
  });

  document.addEventListener('focusout', hideTooltip);
  document.addEventListener('pointerdown', hideTooltip, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideTooltip(); });

  function markLeaving() {
    if (reduceMotion.matches) return;
    document.body.classList.add('sarau-leaving');
  }

  function navigate(url) {
    if (window.SarauNavigation?.navigate(url)) return;
    if (window.SarauNavigation?.precisaConfirmarTroca?.(url)) {
      window.SarauNavigation.confirmaTrocaDeSala().then((ok) => { if (ok) sai(url); });
      return;
    }
    sai(url);
  }

  function sai(url) {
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
    if (window.SarauNavigation?.precisaConfirmarTroca?.(url.href)) {
      e.preventDefault();
      window.SarauNavigation.confirmaTrocaDeSala().then((ok) => { if (ok) sai(url.href); });
      return;
    }
    if (url.href === window.location.href || (url.pathname === window.location.pathname && url.hash)) return;

    markLeaving();
  });

  document.addEventListener('submit', (e) => {
    if (e.target && e.target.method && e.target.method.toLowerCase() === 'post') markLeaving();
  });

  window.addEventListener('pageshow', () => document.body.classList.remove('sarau-leaving'));

  function boot() {
    adoptTitles(document);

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

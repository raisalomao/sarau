/* Aplica a preferência antes da primeira pintura, em todas as páginas. */
(function () {
  'use strict';
  const storageKey = 'sarau-theme';
  const html = document.documentElement;

  function sync(root = document) {
    root.querySelectorAll('[data-theme-toggle]').forEach((button) => {
      button.setAttribute('aria-checked', String(html.dataset.theme === 'dark'));
    });
  }

  function apply(theme) {
    html.dataset.theme = theme === 'light' ? 'light' : 'dark';
    sync();
  }

  let saved;
  try { saved = localStorage.getItem(storageKey); } catch (_) { /* armazenamento indisponível */ }
  apply(saved);

  window.SarauTheme = {
    sync,
    toggle() {
      apply(html.dataset.theme === 'dark' ? 'light' : 'dark');
      try { localStorage.setItem(storageKey, html.dataset.theme); } catch (_) { /* vale nesta página */ }
    },
  };

  document.addEventListener('click', (event) => {
    if (event.target.closest('[data-theme-toggle]')) window.SarauTheme.toggle();
  });
  document.addEventListener('DOMContentLoaded', () => sync(), { once: true });
  window.addEventListener('storage', (event) => {
    if (event.key === storageKey || event.key === null) apply(event.newValue);
  });
})();

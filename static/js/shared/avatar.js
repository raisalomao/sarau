/* Avatares compartilhados: a foto cobre as iniciais; erros revelam o fallback. */
(function () {
  'use strict';

  function render(element, initials, url) {
    element.replaceChildren(document.createTextNode(initials || '??'));
    if (!url) return;
    const image = document.createElement('img');
    image.className = 'user-avatar-photo';
    image.alt = '';
    image.src = url;
    element.appendChild(image);
  }

  window.SarauAvatar = {
    render,
    markup(initials, url) {
      const element = document.createElement('span');
      render(element, initials, url);
      return element.innerHTML;
    },
  };

  document.addEventListener('error', (event) => {
    if (event.target.classList?.contains('user-avatar-photo')) event.target.remove();
  }, true);
  document.querySelectorAll('img.user-avatar-photo').forEach((image) => {
    if (image.complete && !image.naturalWidth) image.remove();
  });
})();

(function () {
  'use strict';

  window.SarauProfile = { mount(root) {
    window.SarauTheme?.sync(root);
    const byId = (id) => root.querySelector(`[data-sarau-id="${id}"], #${id}`);
    const modal = byId('profileModal');
    const botao = byId('profileBtn');
    if (!modal || !botao || modal.dataset.profileMounted) return;
    modal.dataset.profileMounted = 'true';

    const campo = byId('profileNameInput');
    const avatar = byId('profileAvatar');
    const erroEl = byId('profileError');
    const salvar = byId('profileSaveBtn');
    const fotoInput = byId('profilePhotoInput');
    const escolher = byId('profilePhotoChooseBtn');
    const remover = byId('profilePhotoRemoveBtn');
    const cancelar = byId('profileCancelBtn');
    const csrf = window.SARAU_CONTEXT?.csrfToken || window.SARAU_HOME_CTX?.csrfToken || '';
    let nomeSalvo = campo.value;
    let fotoSalva = avatar.dataset.photoUrl || '';
    let arquivo = null;
    let previewUrl = '';
    let removerFoto = false;
    let salvando = false;

    function iniciais(nome) {
      const partes = nome.trim().split(/[\s._]+/).filter(Boolean);
      if (partes.length >= 2) return (partes[0][0] + partes[1][0]).toUpperCase();
      return nome.slice(0, 2).toUpperCase() || '??';
    }

    const fotosQuebradas = new Set();
    let montado = null;

    function pinta() {
      const url = previewUrl || (removerFoto ? '' : fotoSalva);
      const visivel = fotosQuebradas.has(url) ? '' : url;
      const nome = iniciais(campo.value);
      if (montado !== `${nome}|${visivel}`) {
        montado = `${nome}|${visivel}`;
        window.SarauAvatar.render(avatar, nome, visivel);
      }
      pintaRemover();
    }

    function pintaRemover() {
      const img = avatar.querySelector('img.user-avatar-photo');
      const temFoto = !!img && img.complete && img.naturalWidth > 0;
      escolher.setAttribute('aria-label', temFoto ? 'Alterar foto' : 'Adicionar foto');
      remover.hidden = !temFoto;
    }
    avatar.addEventListener('load', pintaRemover, true);
    avatar.addEventListener('error', (event) => {
      if (event.target.tagName !== 'IMG') return;
      fotosQuebradas.add(event.target.getAttribute('src'));
      montado = null;
      pintaRemover();
    }, true);
    const fotoInicial = avatar.querySelector('img.user-avatar-photo');
    if (fotoInicial && fotoInicial.complete && !fotoInicial.naturalWidth) {
      fotosQuebradas.add(fotoInicial.getAttribute('src'));
      fotoInicial.remove();
    } else if (!fotoInicial && fotoSalva) {
      fotosQuebradas.add(fotoSalva);
    }
    pintaRemover();

    function descartaPreview() {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = '';
      arquivo = null;
      fotoInput.value = '';
    }

    function restaura() {
      descartaPreview();
      removerFoto = false;
      campo.value = nomeSalvo;
      erroEl.textContent = '';
      pinta();
    }

    function fechar() {
      if (salvando) return;
      window.SarauUI.close(modal);
      restaura();
    }

    botao.addEventListener('click', (event) => {
      event.stopPropagation();
      window.SarauUI.closeAll();
      restaura();
      modal.classList.remove('is-closing');
      modal.hidden = false;
      requestAnimationFrame(() => modal.querySelector('.profile-card').focus({ preventScroll: true }));
    });

    cancelar.addEventListener('click', fechar);
    const dicaDoNome = campo.getAttribute('data-sarau-tip');
    campo.addEventListener('blur', () => campo.setAttribute('data-sarau-tip', dicaDoNome));
    campo.addEventListener('focus', () => {
      campo.removeAttribute('data-sarau-tip');
      window.SarauUI.hideTooltip?.();
      requestAnimationFrame(() => {
        const fim = campo.value.length;
        try { campo.setSelectionRange(fim, fim); } catch (_) {  }
      });
    });

    campo.addEventListener('input', () => { erroEl.textContent = ''; pinta(); });
    campo.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); salvar.click(); }
    });
    escolher.addEventListener('click', () => fotoInput.click());
    fotoInput.addEventListener('change', () => {
      const selecionado = fotoInput.files[0];
      if (!selecionado) return;
      if (selecionado.size > 5 * 1024 * 1024) {
        erroEl.textContent = 'A foto deve ter no máximo 5 MB.';
        fotoInput.value = '';
        return;
      }
      descartaPreview();
      arquivo = selecionado;
      previewUrl = URL.createObjectURL(arquivo);
      removerFoto = false;
      erroEl.textContent = '';
      pinta();
    });
    remover.addEventListener('click', () => {
      descartaPreview();
      removerFoto = Boolean(fotoSalva);
      erroEl.textContent = '';
      pinta();
    });

    function ocupado(value) {
      salvando = value;
      modal.setAttribute('aria-busy', String(value));
      [salvar, campo, escolher, remover, cancelar]
        .forEach((element) => { element.disabled = value; });
      salvar.textContent = value ? 'Salvando...' : 'Salvar';
    }

    salvar.addEventListener('click', async () => {
      if (salvando) return;
      const nome = campo.value.trim();
      if (!nome) { erroEl.textContent = 'Digite um nome de usuário.'; return; }
      if (nome === nomeSalvo && !arquivo && !removerFoto) { fechar(); return; }

      const body = new FormData();
      if (nome !== nomeSalvo) body.append('username', nome);
      if (arquivo) body.append('photo', arquivo);
      if (removerFoto) body.append('remove_photo', 'true');
      ocupado(true);
      erroEl.textContent = '';
      let resposta;
      let dados = {};
      try {
        resposta = await fetch('/api/profile/', {
          method: 'PATCH', headers: { 'X-CSRFToken': csrf }, body,
        });
        dados = await resposta.json().catch(() => ({}));
      } catch {
        resposta = null;
      }
      ocupado(false);
      if (!resposta?.ok) {
        erroEl.textContent = dados.detail || 'Não foi possível salvar o perfil. Tente novamente.';
        return;
      }

      nomeSalvo = dados.username;
      fotoSalva = dados.photo_url || '';
      avatar.dataset.photoUrl = fotoSalva;
      if (window.SARAU_CONTEXT?.currentUserId === dados.user_id) {
        Object.assign(window.SARAU_CONTEXT, {
          currentUsername: dados.username,
          currentUserInitials: dados.initials,
          currentUserPhotoUrl: fotoSalva,
        });
      }
      fechar();
      window.SarauUI.navigate(window.location.href);
    });

    modal.querySelectorAll('[data-close-modal]').forEach((element) => {
      element.addEventListener('click', fechar);
    });
    modal.addEventListener('click', (event) => { if (event.target === modal) fechar(); });
    root.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !modal.hidden) fechar();
    });
    return descartaPreview;
  } };
  window.SarauProfile.mount(document.getElementById('sarauPage'));
})();

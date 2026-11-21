(function () {
  'use strict';

  const modal = document.getElementById('coverModal');
  if (!modal) return;

  const changeBtn = document.getElementById('changeCoverBtn');
  const recentsEl = document.getElementById('coverRecents');
  const previewImg = document.getElementById('coverPreviewImg');
  const previewEmpty = document.getElementById('coverPreviewEmpty');
  const addedLabel = document.getElementById('coverAddedLabel');
  const optionsBtn = document.getElementById('coverOptionsBtn');
  const optionsMenu = window.SarauUI.register(document.getElementById('coverOptionsMenu'));
  const errorEl = document.getElementById('coverError');

  const fileInput = document.getElementById('coverFileInput');
  const uploadBtn = document.getElementById('coverUploadBtn');
  const cameraBtn = document.getElementById('coverCameraBtn');
  const cameraBox = document.getElementById('coverCamera');
  const cameraVideo = document.getElementById('coverCameraVideo');
  const shotBtn = document.getElementById('coverShotBtn');
  const cameraCancelBtn = document.getElementById('coverCameraCancelBtn');
  const stage = document.querySelector('.cover-stage');

  const RECENTS_SHOWN = 3;

  let covers = (CTX.covers || []).filter((c) => c && c.url);
  let currentId = CTX.room ? CTX.room.cover_id : null;
  let focusedId = currentId;
  let cameraStream = null;
  let busy = false;

  function coverById(id) {
    return covers.find((c) => c.id === id) || null;
  }

  function recentCovers() {
    const current = coverById(currentId);
    const others = covers.filter((c) => c.id !== currentId);
    return (current ? [current, ...others] : others).slice(0, RECENTS_SHOWN);
  }

  function formatAddedAt(iso) {
    if (!iso) return '';
    const date = new Date(iso);
    if (isNaN(date.getTime())) return '';
    const sameYear = date.getFullYear() === new Date().getFullYear();
    return date.toLocaleDateString('pt-BR', {
      day: 'numeric',
      month: 'short',
      year: sameYear ? undefined : 'numeric',
    });
  }

  function setError(message) {
    errorEl.textContent = message || '';
  }

  function renderRecents() {
    recentsEl.innerHTML = '';

    recentCovers().forEach((cover) => {
      const thumb = document.createElement('button');
      thumb.type = 'button';
      thumb.className = 'cover-thumb';
      thumb.setAttribute('role', 'listitem');
      thumb.classList.toggle('is-current', cover.id === currentId);
      thumb.classList.toggle('is-focused', cover.id === focusedId);
      thumb.title = cover.id === currentId ? 'Capa atual' : 'Usar esta capa';

      const img = document.createElement('img');
      img.src = cover.url;
      img.alt = '';
      thumb.appendChild(img);

      thumb.addEventListener('click', () => {
        if (cover.id === currentId) {
          focusedId = cover.id;
          render();
          return;
        }
        applyCover({ coverId: cover.id });
      });

      recentsEl.appendChild(thumb);
    });
  }

  function renderPreview() {
    const focused = coverById(focusedId) || coverById(currentId);
    const url = focused ? focused.url : null;

    if (url) {
      previewImg.src = url;
      previewImg.hidden = false;
      previewEmpty.hidden = true;
    } else {
      previewImg.removeAttribute('src');
      previewImg.hidden = true;
      previewEmpty.hidden = false;
    }

    const when = focused ? formatAddedAt(focused.added_at) : '';
    addedLabel.textContent = when
      ? `Adicionada em ${when}`
      : (url ? 'Capa da sala' : 'Nenhuma imagem ainda');

    optionsBtn.hidden = !url;
  }

  function render() {
    renderRecents();
    renderPreview();
  }

  function applyRoom(room) {
    if (!room) return;
    currentId = room.cover_id || null;
    focusedId = currentId;
    if (room.cover && room.cover.url && !coverById(room.cover.id)) {
      covers = [room.cover, ...covers];
    }
    if (typeof setRoomCoverUrl === 'function') setRoomCoverUrl(room.cover_url || null);
    if (!modal.hidden) render();
  }

  function setBusy(value) {
    busy = value;
    modal.classList.toggle('is-busy', value);
    [uploadBtn, cameraBtn, shotBtn].forEach((btn) => { if (btn) btn.disabled = value; });
  }

  async function applyCover({ coverId = null, file = null } = {}) {
    if (busy) return;
    setError('');
    setBusy(true);

    try {
      let response;
      if (coverId != null) {
        response = await apiRequest(`/api/rooms/${ROOM_ID}/cover/`, 'POST', { cover_id: coverId });
      } else {
        const form = new FormData();
        form.append('image', file, file.name || 'capa.jpg');
        const resp = await fetch(`/api/rooms/${ROOM_ID}/cover/`, {
          method: 'POST',
          headers: { 'X-CSRFToken': CSRF_TOKEN },
          body: form,
        });
        const data = await resp.json().catch(() => ({}));
        response = { ok: resp.ok, status: resp.status, data };
      }

      if (!response.ok) {
        const data = response.data || {};
        const detail = data.image || data.cover_id || data.detail || 'Não foi possível salvar a capa.';
        setError(Array.isArray(detail) ? detail[0] : detail);
        return;
      }

      covers = (response.data.covers || []).filter((c) => c && c.url);
      applyRoom(response.data.room);
      render();
      showToast('Capa atualizada.');
    } catch (err) {
      setError('Não foi possível salvar a capa. Tenta de novo?');
    } finally {
      setBusy(false);
    }
  }

  async function removeCover() {
    if (busy) return;
    const confirmed = await askConfirm({
      title: 'Remover capa?',
      message: 'A sala volta a usar a cor gerada automaticamente. A imagem continua no histórico.',
      confirmLabel: 'Remover capa',
    });
    if (!confirmed) return;

    setBusy(true);
    const { ok, data } = await apiRequest(`/api/rooms/${ROOM_ID}/cover/`, 'DELETE');
    setBusy(false);

    if (!ok) {
      setError((data && data.detail) || 'Não foi possível remover a capa.');
      return;
    }
    covers = (data.covers || []).filter((c) => c && c.url);
    applyRoom(data.room);
    render();
  }

  uploadBtn.addEventListener('click', () => fileInput.click());

  fileInput.addEventListener('change', () => {
    const file = fileInput.files && fileInput.files[0];
    fileInput.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('Esse arquivo não é uma imagem.');
      return;
    }
    applyCover({ file });
  });

  function stopCamera() {
    if (cameraStream) {
      cameraStream.getTracks().forEach((track) => track.stop());
      cameraStream = null;
    }
    cameraVideo.srcObject = null;
    cameraBox.hidden = true;
    if (stage) stage.classList.remove('is-camera');
  }

  cameraBtn.addEventListener('click', async () => {
    setError('');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setError('Este navegador não abre a câmera. Use "Upload".');
      return;
    }

    try {
      cameraStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 1280 } },
        audio: false,
      });
    } catch (err) {
      setError(err && err.name === 'NotAllowedError'
        ? 'Permissão de câmera negada.'
        : 'Não consegui abrir a câmera.');
      return;
    }

    cameraVideo.srcObject = cameraStream;
    cameraBox.hidden = false;
    if (stage) stage.classList.add('is-camera');
    cameraVideo.play().catch(() => {});
  });

  cameraCancelBtn.addEventListener('click', stopCamera);

  shotBtn.addEventListener('click', () => {
    if (!cameraStream) return;

    const w = cameraVideo.videoWidth;
    const h = cameraVideo.videoHeight;
    if (!w || !h) {
      setError('A câmera ainda está iniciando, tenta de novo em um instante.');
      return;
    }

    const side = Math.min(w, h);
    const canvas = document.createElement('canvas');
    canvas.width = side;
    canvas.height = side;

    const ctx = canvas.getContext('2d');
    ctx.translate(side, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(
      cameraVideo, (w - side) / 2, (h - side) / 2, side, side, 0, 0, side, side,
    );

    canvas.toBlob((blob) => {
      if (!blob) {
        setError('Não consegui capturar a foto.');
        return;
      }
      stopCamera();
      applyCover({ file: new File([blob], 'camera.jpg', { type: 'image/jpeg' }) });
    }, 'image/jpeg', 0.9);
  });

  optionsBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    window.SarauUI.toggle(optionsMenu, optionsBtn, { align: 'start' });
  });

  function exportFileName(url) {
    const extension = (url.split('.').pop() || 'jpg').split('?')[0];
    const slug = String(lastSavedName || 'sala')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^\w-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .toLowerCase() || 'sala';
    return `capa-${slug}.${extension}`;
  }

  function download(href, filename, revoke) {
    const link = document.createElement('a');
    link.href = href;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    if (revoke) setTimeout(() => URL.revokeObjectURL(href), 1000);
  }

  optionsMenu.querySelector('[data-action="export-cover"]').addEventListener('click', async () => {
    window.SarauUI.close(optionsMenu);
    const cover = coverById(focusedId) || coverById(currentId);
    if (!cover) return;

    const filename = exportFileName(cover.url);
    try {
      const resp = await fetch(cover.url);
      if (!resp.ok) throw new Error('falha ao baixar');
      download(URL.createObjectURL(await resp.blob()), filename, true);
    } catch (err) {
      download(cover.url, filename, false);
    }
  });

  optionsMenu.querySelector('[data-action="remove-cover"]').addEventListener('click', () => {
    window.SarauUI.close(optionsMenu);
    removeCover();
  });

  document.addEventListener('click', (e) => {
    if (window.SarauUI.isOpen(optionsMenu) && !optionsMenu.contains(e.target) && !optionsBtn.contains(e.target)) {
      window.SarauUI.close(optionsMenu);
    }
  });

  function openCoverModal() {
    setError('');
    focusedId = currentId;
    render();
    openModal(modal, null);
  }

  if (changeBtn) changeBtn.addEventListener('click', openCoverModal);

  const coverLarge = document.getElementById('roomCoverLarge');
  const semHover = window.matchMedia('(hover: none)');

  if (changeBtn && coverLarge) {
    coverLarge.addEventListener('click', (e) => {
      if (!semHover.matches) return;
      if (e.target.closest && e.target.closest('#changeCoverBtn')) return;
      coverLarge.classList.toggle('is-revealed');
    });

    changeBtn.addEventListener('click', () => coverLarge.classList.remove('is-revealed'));

    document.addEventListener('click', (e) => {
      if (!coverLarge.classList.contains('is-revealed')) return;
      if (e.target.closest && e.target.closest('#roomCoverLarge')) return;
      coverLarge.classList.remove('is-revealed');
    });

    semHover.addEventListener('change', () => coverLarge.classList.remove('is-revealed'));
  }

  modal.addEventListener('click', (e) => { if (e.target === modal) stopCamera(); });
  modal.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', stopCamera);
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') stopCamera(); });
  window.addEventListener('pagehide', stopCamera);

  window.SarauCover = { applyRoom, open: openCoverModal };
})();

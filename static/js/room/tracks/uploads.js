const addTracksBtn = document.getElementById('addTracksBtn');
const trackFileInput = document.getElementById('trackFileInput');
const dropOverlay = document.getElementById('dropOverlay');
const dropHintText = document.getElementById('dropHintText');
const dropRoomZone = document.querySelector('.room-layout');

const AUDIO_EXTENSIONS = ['.mp3', '.wav', '.flac', '.ogg', '.oga', '.opus', '.m4a', '.mp4', '.aac', '.aif', '.aiff', '.wma'];
let pendingUploads = 0;

addTracksBtn.addEventListener('click', () => trackFileInput.click());
trackList.addEventListener('click', (e) => {
  if (e.target.closest('[data-add-tracks]')) trackFileInput.click();
});

function cleanFilenameTitle(filename) {
  return filename.replace(/\.[^/.]+$/, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function isAudioFile(file) {
  if (file.type && file.type.startsWith('audio/')) return true;
  const name = (file.name || '').toLowerCase();
  return AUDIO_EXTENSIONS.some((ext) => name.endsWith(ext));
}

function formatSpeed(bytesPerSec) {
  if (bytesPerSec > 1024 * 1024) return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
  return `${Math.round(bytesPerSec / 1024)} KB/s`;
}

function enviaArquivoComProgresso(url, campos, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const formData = new FormData();
    Object.keys(campos).forEach((chave) => formData.append(chave, campos[chave]));

    const startTime = performance.now();

    xhr.upload.addEventListener('progress', (e) => {
      if (!e.lengthComputable) return;
      const elapsedSec = (performance.now() - startTime) / 1000;
      const speed = elapsedSec > 0.1 ? e.loaded / elapsedSec : 0;
      onProgress(Math.round((e.loaded / e.total) * 100), speed);
    });

    xhr.addEventListener('load', () => {
      let payload = {};
      try { payload = JSON.parse(xhr.responseText); } catch (err) {  }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(payload);
      } else {
        const detail = payload.file || payload.detail || payload.room
          || payload.track || `status ${xhr.status}`;
        reject(new Error(Array.isArray(detail) ? detail[0] : detail));
      }
    });
    xhr.addEventListener('error', () => reject(new Error('erro de rede')));
    xhr.addEventListener('abort', () => reject(new Error('upload cancelado')));

    xhr.open('POST', url);
    xhr.setRequestHeader('X-CSRFToken', CSRF_TOKEN);
    xhr.send(formData);
  });
}

function uploadTrackWithProgress(file, onProgress) {
  return enviaArquivoComProgresso('/api/tracks/', { file, room: ROOM_ID }, onProgress);
}

function createUploadRow(file) {
  const emptyState = document.getElementById('emptyQueueState');
  if (emptyState) emptyState.remove();

  const row = document.createElement('div');
  row.className = 'track-item is-uploading is-queued';
  row.innerHTML = `
    <span class="track-num"><span class="track-num-digit">${trackList.children.length + 1}</span></span>
    <div class="track-info">
      <span class="track-title">${escapeHtml(cleanFilenameTitle(file.name))}</span>
      <span class="track-date is-uploading">
        <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"></path><path d="m5 12 7-7 7 7"></path></svg>
        <span class="upload-pct">Na fila</span>
      </span>
    </div>
    <span class="track-uploader is-mine" style="--avatar-hue: ${Number(CTX.currentUserHue != null ? CTX.currentUserHue : 220)}" title="Você">${window.SarauAvatar.markup(CTX.currentUserInitials || 'EU', CTX.currentUserPhotoUrl)}</span>
  `;
  trackList.appendChild(row);
  return row;
}

async function uploadOne(file, linhaPronta) {
  const row = linhaPronta || createUploadRow(file);
  row.classList.remove('is-queued');
  const dateEl = row.querySelector('.track-date');
  const pctEl = row.querySelector('.upload-pct');

  try {
    pctEl.textContent = '0%';
    const data = await uploadTrackWithProgress(file, (pct, speed) => {
      pctEl.textContent = speed > 0 ? `${pct}% · ${formatSpeed(speed)}` : `${pct}%`;
    });

    const item = {
      room_track_id: data.room_track_id,
      track_id: data.id,
      title: data.title || cleanFilenameTitle(file.name),
      subtitle: 'Hoje',
      added_by_id: data.added_by_id,
      added_by_username: data.added_by_username,
      added_by_initials: data.added_by_initials || '??',
      added_by_photo_url: data.added_by_photo_url || '',
      added_by_hue: data.added_by_hue,
      duration_ms: data.duration_ms || 0,
      file_url: data.file,
    };

    row.classList.remove('is-uploading');
    row.dataset.trackId = item.track_id;
    row.dataset.roomTrackId = item.room_track_id;
    row.dataset.addedBy = item.added_by_id != null ? item.added_by_id : '';
    row.innerHTML = trackRowTemplate(item);

    if (data.file) player.trackUrls[data.id] = data.file;
    QUEUE.push(item);
    updateHeaderCounters(QUEUE);
    renumberTracks();
    attachTrackItemHandlers(row);
    return true;
  } catch (err) {
    row.classList.add('is-failed-row');
    pctEl.textContent = err.message || 'Falhou ao subir';
    dateEl.classList.remove('is-uploading');
    dateEl.classList.add('is-failed');
    return false;
  }
}

function vagasDeFaixa() {
  const teto = ROOM_SETTINGS && ROOM_SETTINGS.track_limit;
  if (teto == null) return null;
  return Math.max(0, teto - QUEUE.length - pendingUploads);
}

async function uploadFiles(fileList) {
  const files = Array.from(fileList).filter(isAudioFile);
  const rejected = fileList.length - files.length;
  if (rejected > 0) {
    showToast('Só arquivos de áudio.');
  }
  if (files.length === 0) return;

  const cabem = vagasDeFaixa();
  if (cabem !== null && files.length > cabem) {
    const cortados = files.length - cabem;
    files.length = Math.max(0, cabem);
    showToast(`Limite de ${ROOM_SETTINGS.track_limit} faixa(s).`,
      { timeout: 6000 });
    if (files.length === 0) return;
  }

  pendingUploads += files.length;
  addTracksBtn.disabled = true;

  const queue = files.map((file) => ({ file, row: createUploadRow(file) }));
  const workers = Array.from({ length: Math.min(UPLOAD_CONCURRENCY, queue.length) }, async () => {
    while (queue.length) {
      const { file, row } = queue.shift();
      try {
        await uploadOne(file, row);
      } finally {
        pendingUploads -= 1;
      }
    }
  });

  await Promise.all(workers);

  addTracksBtn.disabled = false;
  renumberTracks();

  if (deferredQueue) {
    const q = deferredQueue;
    deferredQueue = null;
    renderQueue(q);
  }
}

trackFileInput.addEventListener('change', async () => {
  const files = Array.from(trackFileInput.files);
  trackFileInput.value = '';
  await uploadFiles(files);
});

let dragDepth = 0;
let dropAlvo = null;

function hasFiles(e) {
  if (window.SarauNavigation?.isHome) return false;
  const dt = e.dataTransfer;
  if (!dt) return false;
  if (dt.types && Array.from(dt.types).includes('Files')) return true;
  return false;
}

function tituloDaFaixa(item) {
  return (item.querySelector('.track-title')?.textContent || '').trim() || 'esta faixa';
}

function faixaSobOCursor(e) {
  const alvo = e.target instanceof Element ? e.target.closest('.track-item') : null;
  if (!alvo || !alvo.dataset.trackId) return null;
  if (alvo.classList.contains('is-uploading')) return null;
  return podeSubstituirFaixa(alvo) ? alvo : null;
}

function medeMolduraDoDrop() {
  if (!dropRoomZone) return;
  const topo = document.querySelector('#sarauPage .topbar');
  const pecas = topo ? Array.from(topo.children).map((el) => el.getBoundingClientRect()).filter((r) => r.width > 0) : [];
  const largura = document.documentElement.clientWidth;
  const altura = window.innerHeight;
  const celular = largura <= 768;
  const esquerda = celular ? 10 : (pecas.length ? Math.min(...pecas.map((r) => r.left)) : 16);
  const direita = celular ? largura - 10 : (pecas.length ? Math.max(...pecas.map((r) => r.right)) : largura - 16);
  const cima = topo ? Math.max(10, topo.getBoundingClientRect().bottom + (celular ? 0 : 12)) : 10;
  const barra = document.getElementById('floatingPlayer');
  const caixaDaBarra = barra && !barra.hidden ? barra.getBoundingClientRect() : null;
  const baixo = caixaDaBarra && caixaDaBarra.height ? altura - caixaDaBarra.top + 16 : 24;
  dropRoomZone.style.setProperty('--drop-left', `${Math.round(esquerda)}px`);
  dropRoomZone.style.setProperty('--drop-right', `${Math.round(largura - direita)}px`);
  dropRoomZone.style.setProperty('--drop-top', `${Math.round(cima)}px`);
  dropRoomZone.style.setProperty('--drop-bottom', `${Math.round(baixo)}px`);
}

function pintaAlvoDeDrop(item) {
  if (dropAlvo && dropAlvo !== item) dropAlvo.classList.remove('is-drop-target');
  dropAlvo = item;

  if (item) item.classList.add('is-drop-target');
  if (dropRoomZone) dropRoomZone.classList.toggle('is-drop-target', !item);
  if (dropHintText) {
    dropHintText.textContent = item
      ? `Solte para adicionar uma nova versão a "${tituloDaFaixa(item)}"`
      : 'Solte para adicionar à fila';
  }
}

function apagaAlvoDeDrop() {
  dragDepth = 0;
  if (dropAlvo) dropAlvo.classList.remove('is-drop-target');
  dropAlvo = null;
  if (dropRoomZone) dropRoomZone.classList.remove('is-drop-target');
  dropOverlay.hidden = true;
}

window.addEventListener('dragenter', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth += 1;
  if (dragDepth === 1) medeMolduraDoDrop();
  dropOverlay.hidden = false;
  pintaAlvoDeDrop(faixaSobOCursor(e));
});

window.addEventListener('dragover', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  const alvo = faixaSobOCursor(e);
  e.dataTransfer.dropEffect = alvo ? 'link' : 'copy';
  pintaAlvoDeDrop(alvo);
});

window.addEventListener('dragleave', (e) => {
  if (!hasFiles(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) apagaAlvoDeDrop();
});

window.addEventListener('drop', async (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  const alvo = faixaSobOCursor(e);
  const arquivos = Array.from(e.dataTransfer.files);
  apagaAlvoDeDrop();

  if (alvo) await soltaNovaVersao(alvo, arquivos);
  else await uploadFiles(arquivos);
});

function marcaLinhaEnviando(item) {
  const dateEl = item.querySelector('.track-date');
  const antes = dateEl ? dateEl.innerHTML : '';
  item.classList.add('is-uploading');
  if (dateEl) {
    dateEl.classList.add('is-uploading');
    dateEl.innerHTML = '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" '
      + 'stroke="currentColor" stroke-width="2.5" stroke-linecap="round" '
      + 'stroke-linejoin="round"><path d="M12 19V5"></path><path d="m5 12 7-7 7 7"></path>'
      + '</svg><span class="upload-pct">0%</span>';
  }
  return (mensagem) => {
    item.classList.remove('is-uploading');
    if (!dateEl) return;
    if (mensagem) {
      dateEl.classList.remove('is-uploading');
      dateEl.classList.add('is-failed');
      dateEl.textContent = mensagem;
      setTimeout(() => {
        dateEl.classList.remove('is-failed');
        dateEl.innerHTML = antes;
      }, 6000);
      return;
    }
    dateEl.classList.remove('is-uploading');
    dateEl.innerHTML = antes;
  };
}

async function soltaNovaVersao(item, arquivos) {
  const audios = arquivos.filter(isAudioFile);
  if (audios.length === 0) {
    showToast('Só arquivos de áudio.');
    return;
  }
  if (audios.length > 1) {
    showToast('Só o primeiro arquivo foi usado.');
  }

  const file = audios[0];
  const nome = tituloDaFaixa(item);

  const ok = await askConfirm({
    title: 'Nova versão da faixa?',
    message: `"${nome}" passa a tocar o áudio de "${cleanFilenameTitle(file.name)}" — `
      + 'mesma posição, mesmo nome, na linha em que já está. O áudio atual '
      + 'é substituído e não dá pra desfazer.',
    confirmLabel: 'Substituir',
    danger: true,
  });
  if (!ok) return;

  const desfaz = marcaLinhaEnviando(item);
  const pctEl = item.querySelector('.upload-pct');

  try {
    const data = await enviaArquivoComProgresso(
      `/api/rooms/${ROOM_ID}/replace-track-file/`,
      { file, track: item.dataset.trackId },
      (pct, speed) => {
        if (pctEl) pctEl.textContent = speed > 0 ? `${pct}% · ${formatSpeed(speed)}` : `${pct}%`;
      },
    );
    desfaz();
    if (data.file_url) player.trackUrls[data.track_id] = data.file_url;
    showToast('Faixa substituída.');
  } catch (err) {
    desfaz(err.message || 'Falhou ao subir');
    showToast(err.message || 'Erro ao substituir a faixa.');
  }
}

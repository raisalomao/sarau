/* =========================================================================
 * Upload por seleção ou arrastando arquivos pra tela.
 * 
 * O teto de faixas da sala é conferido aqui ANTES de enviar, mas quem decide
 * é o servidor: o navegador sobe vários arquivos em paralelo e só a
 * transação do lado de lá consegue contar direito.
 *
 * Parte da sala (static/js/room/). Os arquivos compartilham escopo e são
 * carregados na ordem definida em rooms/partials/room/_scripts.html — a
 * ordem importa: cada um usa o que os anteriores declararam.
 * ====================================================================== */

// ---------------------------------------------------------------------
// requisito 4: upload por seleção OU arrastando arquivos pra tela
// ---------------------------------------------------------------------

const addTracksBtn = document.getElementById('addTracksBtn');
const trackFileInput = document.getElementById('trackFileInput');
const dropOverlay = document.getElementById('dropOverlay');
const dropHintText = document.getElementById('dropHintText');
const dropRoomZone = document.querySelector('.room-layout');

const AUDIO_EXTENSIONS = ['.mp3', '.wav', '.flac', '.ogg', '.oga', '.opus', '.m4a', '.mp4', '.aac', '.aif', '.aiff', '.wma'];
let pendingUploads = 0;

addTracksBtn.addEventListener('click', () => trackFileInput.click());
// o botão de dentro da fila vazia nasce e morre com ela (template e
// `ensureEmptyState`), então o clique é pego na lista, e não nele.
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

/** Sobe um arquivo por XHR (e não `fetch`) porque é o único caminho que
 *  dá PROGRESSO de upload — e é o número que a linha da faixa mostra.
 *
 *  Um lugar só pros dois destinos: `/api/tracks/` (entra na fila) e
 *  `replace-track-file` (vira a versão nova de uma faixa). O que muda é a
 *  URL e o nome dos campos; o resto — progresso, velocidade, a mensagem
 *  de erro REAL do servidor — é igual, e tinha de continuar igual. */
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
      try { payload = JSON.parse(xhr.responseText); } catch (err) { /* resposta não-JSON */ }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(payload);
      } else {
        // mostra a mensagem real do servidor (formato inválido, tamanho, etc.)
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
  // nasce "na fila": a linha aparece na hora pra TODO arquivo escolhido,
  // e não só pros que já estão subindo (ver uploadFiles)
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
    // sem barra de progresso: o número e a velocidade já dizem tudo, e a
    // barra puxava o olho pra uma linha que ainda nem é uma faixa
    pctEl.textContent = '0%';
    const data = await uploadTrackWithProgress(file, (pct, speed) => {
      pctEl.textContent = speed > 0 ? `${pct}% · ${formatSpeed(speed)}` : `${pct}%`;
    });

    // A linha de upload vira uma linha de faixa DE VERDADE, redesenhada
    // pelo mesmo `trackRowTemplate` que a fila usa.
    //
    // Antes ela era remendada à mão (tirava a barra, colava um kebab), e o
    // remendo esquecia duas coisas: as cinco barrinhas do `track-num-playing`
    // — por isso a animação de "tocando" não aparecia até recarregar — e a
    // cor do avatar, que ficava no cinza-azulado fixo de 220 em vez da cor
    // do usuário. Recriar a partir do template resolve os dois de uma vez e
    // impede que o próximo campo novo seja esquecido aqui.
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
    // erro é a exceção: aí sim o texto acende em vermelho
    row.classList.add('is-failed-row');
    pctEl.textContent = err.message || 'Falhou ao subir';
    dateEl.classList.remove('is-uploading');
    dateEl.classList.add('is-failed');
    return false;
  }
}

/** Quantas faixas ainda cabem na sala, ou `null` quando não há teto.
 *  Conta os uploads em andamento junto: sem isso, selecionar dois lotes
 *  seguidos passaria do limite antes de o primeiro terminar. */
function vagasDeFaixa() {
  const teto = ROOM_SETTINGS && ROOM_SETTINGS.track_limit;
  if (teto == null) return null;
  return Math.max(0, teto - QUEUE.length - pendingUploads);
}

/** Sobe uma lista de arquivos com no máximo UPLOAD_CONCURRENCY em paralelo. */
async function uploadFiles(fileList) {
  const files = Array.from(fileList).filter(isAudioFile);
  const rejected = fileList.length - files.length;
  if (rejected > 0) {
    showToast('Só arquivos de áudio.');
  }
  if (files.length === 0) return;

  // Corta o excedente ANTES de subir.
  //
  // O servidor é quem decide (e recusa de verdade), mas mandar arquivo que
  // vai ser rejeitado é gastar a banda de quem está enviando pra receber
  // um erro no fim. Aqui a pessoa descobre na hora quantas cabem.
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

  // Todas as linhas aparecem JÁ, na ordem escolhida — as que esperam
  // vaga dizem "Na fila". Antes só nasciam as UPLOAD_CONCURRENCY que
  // estavam subindo, e a lista parecia ter perdido o resto dos arquivos.
  // O envio continua de dois em dois: mais que isso só divide a mesma
  // banda e faz todos terminarem mais tarde.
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

  // aplica a fila que chegou pelo WebSocket enquanto o upload rolava
  if (deferredQueue) {
    const q = deferredQueue;
    deferredQueue = null;
    renderQueue(q);
  }
}

trackFileInput.addEventListener('change', async () => {
  const files = Array.from(trackFileInput.files);
  trackFileInput.value = '';   // limpa antes: permite subir o mesmo arquivo de novo
  await uploadFiles(files);
});

// ---------------------------------------------------------------------
// arrastar arquivos pra dentro da sala
// ---------------------------------------------------------------------
//
// Dois destinos, e o gesto é o mesmo — o que decide é ONDE o cursor está
// quando se solta:
//
//   na sala          -> os arquivos entram na fila (o de sempre)
//   em cima de uma   -> aquele arquivo vira a VERSÃO NOVA da faixa; a
//   faixa               linha fica onde está, com o nome e a posição dela
//
// Por isso a dica não é um cartaz no meio da tela: enquanto se arrasta, a
// pergunta é "onde vai cair?", e quem responde é a moldura tracejada em
// volta do alvo da vez, com uma pílula no rodapé dizendo o que acontece.
//
// Uma faixa só acende se ela PUDER receber o arquivo (`podeSubstituirFaixa`,
// em room/tracks/actions.js — a mesma regra do servidor). Sem permissão, a
// moldura volta pra sala: o gesto continua valendo, só não como
// substituição.

let dragDepth = 0;
let dropAlvo = null;          // .track-item sob o cursor, ou null = a sala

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

/** A faixa que está debaixo do cursor E pode receber o arquivo. */
function faixaSobOCursor(e) {
  const alvo = e.target instanceof Element ? e.target.closest('.track-item') : null;
  if (!alvo || !alvo.dataset.trackId) return null;
  // linha que ainda está subindo não tem id no servidor
  if (alvo.classList.contains('is-uploading')) return null;
  return podeSubstituirFaixa(alvo) ? alvo : null;
}

/** Acende a moldura no alvo e escreve na pílula o que vai acontecer. */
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
  if (!hasFiles(e)) return;   // arrastar faixa dentro da fila não abre a dica
  e.preventDefault();
  dragDepth += 1;
  dropOverlay.hidden = false;
  pintaAlvoDeDrop(faixaSobOCursor(e));
});

window.addEventListener('dragover', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  // "copy" na sala (nasce uma faixa) e "link" numa faixa (a linha continua
  // a mesma, muda o que ela aponta): o cursor do sistema já conta qual dos
  // dois gestos está em curso, antes de a pessoa ler a pílula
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
  e.preventDefault();          // sem isso o navegador ABRE o arquivo e sai da sala
  // o alvo sai do EVENTO, e não do que a última pintura deixou guardado:
  // é o mesmo cálculo, mas sem depender de um `dragover` ter chegado no
  // lugar exato de onde o dedo soltou
  const alvo = faixaSobOCursor(e);
  const arquivos = Array.from(e.dataTransfer.files);
  apagaAlvoDeDrop();

  if (alvo) await soltaNovaVersao(alvo, arquivos);
  else await uploadFiles(arquivos);
});

// ---------------------------------------------------------------------
// nova versão de uma faixa (arquivo solto EM CIMA da linha)
// ---------------------------------------------------------------------

/** Mostra o progresso na própria linha, no lugar da data. Devolve uma
 *  função que desfaz — o sucesso não precisa dela (a fila é redesenhada
 *  pelo WebSocket), o erro sim. */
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
      // o vermelho é um aviso, não um estado da faixa: passa e a data volta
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
  // uma faixa recebe UMA versão: a segunda cobriria a primeira e o
  // resultado dependeria da ordem em que os uploads terminassem
  if (audios.length > 1) {
    showToast('Só o primeiro arquivo foi usado.');
  }

  const file = audios[0];
  const nome = tituloDaFaixa(item);

  // A MESMA cautela do arraste de faixa sobre faixa e do "Salvar" do
  // Studio: são os três pontos do Sarau que trocam os bytes de uma faixa, e
  // meio segundo de arraste não pode apagar o áudio de alguém sem aviso.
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
    // a URL nova já vale pro tocador antes de a fila ser redesenhada
    if (data.file_url) player.trackUrls[data.track_id] = data.file_url;
    showToast('Faixa substituída.');
  } catch (err) {
    desfaz(err.message || 'Falhou ao subir');
    showToast(err.message || 'Erro ao substituir a faixa.');
  }
}

/* A mesma notificação acompanha o pedido até o download, inclusive após reload. */
const studioStemJobs = new Map();
const stemsBtn = document.getElementById('stemsBtn');
const stemsSpinner = document.getElementById('stemsSpinner');
const studioStemsStorageKey = `sarau:stems:v1:${CURRENT_USER_ID}:${ROOM_ID}`;

function studioPintaStems() {
  const busy = !!studioStemJobs.get(studio.trackId)?.busy;
  if (stemsBtn) {
    stemsBtn.disabled = busy;
    stemsBtn.setAttribute('aria-busy', String(busy));
  }
  if (stemsSpinner) stemsSpinner.hidden = !busy;
}

function studioSalvaStems() {
  try {
    const saved = [...studioStemJobs.values()]
      .filter(job => job.id && !job.dismissed && job.status !== 'failed')
      .map(job => ({ id: job.id, trackId: job.trackId, title: job.title }));
    localStorage.setItem(studioStemsStorageKey, JSON.stringify(saved));
  } catch (_) { /* O servidor também permite recuperar pedidos ativos. */ }
}

function studioLeStems() {
  try {
    const saved = JSON.parse(localStorage.getItem(studioStemsStorageKey) || '[]');
    return Array.isArray(saved) ? saved.filter(item => item
      && Number.isSafeInteger(item.id) && item.id > 0
      && Number.isSafeInteger(item.trackId) && item.trackId > 0
      && typeof item.title === 'string').slice(0, 100) : [];
  } catch (_) { return []; }
}

function studioCriaAvisoStems(trackId, title, id = null) {
  studioStemJobs.get(trackId)?.toast.remove();
  // Mesmo modelo do "Carregando o Studio…": uma linha de texto e os botões
  // em pílula lado a lado. O nome da faixa fica no título (hover), pra
  // distinguir avisos quando há mais de uma faixa separando.
  const toast = showToast('', { timeout: 0 });
  toast.classList.add('studio-stem-toast');
  toast.title = title;
  const heading = toast.querySelector('span');
  heading.className = 'studio-stem-message';
  heading.textContent = 'Separando stems…';
  const actions = document.createElement('div');
  actions.className = 'toast-actions';
  const download = document.createElement('a');
  download.className = 'studio-stem-download';
  download.download = '';
  download.textContent = 'Baixar';
  download.hidden = true;
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.className = 'accept';
  retry.textContent = 'Retomar';
  retry.hidden = true;
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'studio-stem-close';
  close.setAttribute('aria-label', 'Fechar aviso de stems');
  close.textContent = 'Fechar';
  close.hidden = true;
  actions.appendChild(download);
  actions.appendChild(retry);
  actions.appendChild(close);
  toast.appendChild(actions);
  const job = { id, trackId, title, toast, heading, download, retry, close,
    busy: true, status: 'starting', dismissed: false };
  close.addEventListener('click', () => {
    job.dismissed = true;
    toast.remove();
    studioSalvaStems();
  });
  // baixou, acabou: o aviso some sozinho. A remoção espera o clique
  // terminar, senão o link sai da página antes de o download começar.
  download.addEventListener('click', () => {
    job.dismissed = true;
    studioSalvaStems();
    setTimeout(() => toast.remove(), 0);
  });
  retry.addEventListener('click', () => {
    if (job.busy) return;
    if (job.status === 'paused' && job.id) return studioAcompanhaStems(job);
    return studioIniciaStems(trackId, title);
  });
  studioStemJobs.set(trackId, job);
  studioPintaStems();
  return job;
}

function studioStatusStems(job, status, message) {
  job.status = status;
  job.busy = ['starting', 'queued', 'processing', 'reconnecting'].includes(status);
  const text = message || ({ queued: 'Stems na fila…', ready: 'Stems prontos',
    reconnecting: 'Reconectando…', paused: 'Acompanhamento pausado' }[status] || 'Separando stems…');
  if (job.heading.textContent !== text) job.heading.textContent = text;
  job.download.hidden = status !== 'ready';
  job.retry.hidden = !['failed', 'paused'].includes(status);
  job.retry.textContent = status === 'failed' ? 'Tentar novamente' : 'Retomar';
  job.close.hidden = job.busy;
  studioPintaStems();
}

async function studioConsultaStems(id) {
  const response = await fetch(`/api/stem-jobs/${id}/`, { signal: AbortSignal.timeout(20000) });
  if ([401, 403, 404].includes(response.status)) {
    const error = new Error('Este pedido não está mais disponível.');
    error.terminal = true;
    throw error;
  }
  if (!response.ok) throw new Error('Não foi possível consultar os stems.');
  return response.json();
}

async function studioAcompanhaStems(job, initial = null) {
  let data = initial;
  let failures = 0;
  const deadline = Date.now() + 30 * 60 * 1000;
  studioStatusStems(job, initial?.status === 'queued' ? 'queued' : 'processing');
  try {
    while (Date.now() < deadline) {
      if (data) {
        if (data.status === 'failed') {
          const error = new Error(data.error_message || 'Não foi possível separar os stems.');
          error.terminal = true;
          throw error;
        }
        if (data.status === 'ready' && data.zip_url) {
          job.download.href = data.zip_url;
          studioStatusStems(job, 'ready');
          return;
        }
        studioStatusStems(job, data.status);
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
      try {
        data = await studioConsultaStems(job.id);
        failures = 0;
      } catch (error) {
        if (error.terminal) throw error;
        data = null;
        studioStatusStems(job, 'reconnecting');
        await new Promise(resolve => setTimeout(resolve, Math.min(15000, 1000 * 2 ** Math.min(++failures, 4))));
      }
    }
    studioStatusStems(job, 'paused', 'Retome o acompanhamento para conferir o resultado.');
  } catch (error) {
    studioStatusStems(job, 'failed', error.message || 'Erro ao separar stems.');
  } finally {
    studioSalvaStems();
  }
}

async function studioIniciaStems(trackId, title) {
  if (studioStemJobs.get(trackId)?.busy) return;
  const job = studioCriaAvisoStems(trackId, title);
  try {
    const { ok, data } = await postJson(`/api/tracks/${trackId}/stems/`, {});
    if (!ok) throw new Error(data.detail || 'Não foi possível iniciar a separação.');
    job.id = data.id;
    studioSalvaStems();
    await studioAcompanhaStems(job, data);
  } catch (error) {
    studioStatusStems(job, 'failed', error.message || 'Erro ao separar stems.');
    studioSalvaStems();
  }
}

async function studioRestauraStems() {
  const following = [];
  function resume(item, initial = null) {
    // Um clique ou outra restauração pode já estar acompanhando esta faixa.
    if (studioStemJobs.has(item.trackId)) return;
    const job = studioCriaAvisoStems(item.trackId, item.title, item.id);
    following.push(studioAcompanhaStems(job, initial));
  }
  for (const saved of studioLeStems()) resume(saved);
  try {
    const response = await fetch(`/api/stem-jobs/active/?room=${encodeURIComponent(ROOM_ID)}`,
      { signal: AbortSignal.timeout(20000) });
    if (response.ok) {
      for (const item of await response.json()) {
        resume({ id: item.id, trackId: item.track, title: item.track_title || 'Faixa' }, item);
      }
      studioSalvaStems();
    }
  } catch (_) { /* Pedidos salvos continuam tentando reconectar. */ }
  await Promise.all(following);
}

stemsBtn?.addEventListener('click', () => {
  const trackId = studio.trackId;
  if (!studioAberto || !trackId) return;
  const title = QUEUE.find(item => item.track_id === trackId)?.title || 'Faixa';
  return studioIniciaStems(trackId, title);
});
window.addEventListener('online', studioRestauraStems);
const studioStemsRestaurados = studioRestauraStems();

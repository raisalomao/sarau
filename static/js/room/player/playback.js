/* =========================================================================
 * Reprodução: play/pause, troca de faixa e o estado que vem do servidor.
 * 
 * Também mora aqui o descarte das configurações de som ao sair da sala — elas
 * são de sessão, não de conta.
 *
 * Parte da sala (static/js/room/). Os arquivos compartilham escopo e são
 * carregados na ordem definida em rooms/partials/room/_scripts.html — a
 * ordem importa: cada um usa o que os anteriores declararam.
 * ====================================================================== */

// ---------------------------------------------------------------------
// reprodução
// ---------------------------------------------------------------------

const playBtn = document.getElementById('playPause');
const shuffleBtn = document.getElementById('shuffleBtn');

// Só uma reprodução efetiva conta: abrir a sala ou receber um estado
// bloqueado pelo autoplay não muda o histórico de escuta da pessoa.
player.audioEl.addEventListener('playing', () => {
  window.SarauHome.recordListening(ROOM_ID, Date.now());
  fetch(`/api/rooms/${ROOM_ID}/listened/`, {
    method: 'POST',
    headers: { 'X-CSRFToken': CSRF_TOKEN },
    keepalive: true,
  }).catch(() => {});
});

function updatePlayIcon(isPlaying) {
  const playSvg = '<svg viewBox="0 0 12 14" width="16" height="16" fill="currentColor"><path d="M1.37842 13.1206C1.69336 13.1206 1.95703 13.0107 2.29395 12.8203L10.9219 7.81787C11.5591 7.45166 11.8081 7.17334 11.8081 6.71924C11.8081 6.26514 11.5591 5.98682 10.9219 5.62061L2.29395 0.625488C1.95703 0.427734 1.69336 0.317871 1.37842 0.317871C0.785156 0.317871 0.367676 0.771973 0.367676 1.49707V11.9414C0.367676 12.6665 0.785156 13.1206 1.37842 13.1206Z"></path></svg>';
  const pauseSvg = '<svg viewBox="0 0 11 14" width="16" height="16" fill="currentColor"><path d="M1.30371 13.9048H3.24609C4.03467 13.9048 4.43311 13.498 4.43311 12.7178V1.3042C4.43311 0.499023 4.03467 0.125488 3.24609 0.117188H1.30371C0.523438 0.117188 0.116699 0.523926 0.116699 1.3042V12.7178C0.108398 13.498 0.515137 13.9048 1.30371 13.9048ZM7.5874 13.9048H9.52979C10.3101 13.9048 10.7168 13.498 10.7168 12.7178V1.3042C10.7168 0.499023 10.3101 0.117188 9.52979 0.117188H7.5874C6.79883 0.117188 6.40039 0.523926 6.40039 1.3042V12.7178C6.40039 13.498 6.79883 13.9048 7.5874 13.9048Z"></path></svg>';
  playBtn.innerHTML = isPlaying ? pauseSvg : playSvg;
  floatingPlayPause.innerHTML = isPlaying ? pauseSvg : playSvg;

  // Apertar play é o que abre o tocador flutuante (ver
  // `revelaTocadorFlutuante`, em waveform.js). É aqui e não no
  // `togglePlayPause` porque play chega de vários caminhos — o botão do
  // cabeçalho, o da barra, o teclado, a faixa clicada na lista e o estado
  // que vem do servidor — e todos passam por esta função.
  if (isPlaying) revelaTocadorFlutuante();

  // a auréola do fundo acompanha: pausou, ela se apaga aos poucos
  if (window.SarauAmbient) window.SarauAmbient.setTocando(isPlaying);

  // e a capa gira como um disco. Quem pausa a animação é o CSS
  // (`animation-play-state`), então ela congela no ângulo em que estava —
  // zerar o `transform` faria o disco dar um pulo de volta ao início.
  if (floatingPlayerArt) floatingPlayerArt.classList.toggle('is-spinning', isPlaying);
  atualizaGiroDoDisco();
}

function highlightCurrentTrack(trackId, isPlaying) {
  document.querySelectorAll('.track-item').forEach((el) => {
    const isThis = trackId != null && String(trackId) === el.dataset.trackId;
    el.classList.toggle('is-current', isThis);
    el.classList.toggle('is-paused', isThis && !isPlaying);
  });

  document.querySelectorAll('.queue-track-item').forEach((el) => {
    const isThis = trackId != null && String(trackId) === el.dataset.trackId;
    el.classList.toggle('is-playing', isThis);
    const title = el.querySelector('.queue-track-title');
    if (title) title.style.color = isThis ? '#ffffff' : '';
  });
}

/** Tira da fila "a seguir" a primeira entrada desta faixa — ela já vai
 *  tocar, não faz sentido continuar esperando a vez. */
function consomeDaFila(trackId) {
  const entrada = UP_NEXT.find((item) => item.track_id === trackId);
  if (entrada) player.upNextRemove(entrada.entry_id);
}

function playTrackId(trackId) {
  player.resumeContext();
  CURRENT_TRACK_ID = trackId;
  playing = true;
  updatePlayIcon(true);
  player.playTrackNow(trackId);
  player.changeTrack(trackId);
  highlightCurrentTrack(trackId, true);
  updateNowPlaying();
}

function togglePlayPause() {
  if (!canControl(player.state)) {
    showToast('Só o host controla a reprodução.');
    return;
  }
  player.resumeContext();

  // se ainda não tem faixa escolhida, começa pela primeira da fila
  if (!CURRENT_TRACK_ID && QUEUE.length > 0) {
    playTrackId(QUEUE[0].track_id);
    return;
  }

  playing = !playing;
  updatePlayIcon(playing);
  if (playing) {
    player.audioEl.play().catch(() => {});
    player.play();
  } else {
    player.audioEl.pause();
    player.pause();
  }
}

playBtn.addEventListener('click', togglePlayPause);

document.addEventListener('keydown', (e) => {
  if (e.code !== 'Space') return;
  const active = document.activeElement;
  const tag = active ? active.tagName.toLowerCase() : '';
  // espaço em botão/link já é "ativar" — não sequestra
  if (['input', 'textarea', 'select', 'button', 'a'].includes(tag)) return;
  if (active && active.isContentEditable) return;
  if (document.querySelector('.modal-overlay:not([hidden])')) return;
  e.preventDefault();
  togglePlayPause();
});

/* Os dois botões de aleatório (o do cabeçalho e o do tocador flutuante)
 * chamam ESTA função. Antes, o do player fazia `shuffleBtn.click()`: o
 * clique sintético saía do botão do cabeçalho, que fica fora do
 * #floatingPlayer, e o "clique fora" fechava o popover da fila. */
function toggleShuffle() {
  if (!IS_HOST) {
    showToast('Só o host ativa o aleatório.');
    return;
  }
  player.setShuffle(!player.state.shuffle);
}

shuffleBtn.addEventListener('click', toggleShuffle);

player.audioEl.addEventListener('ended', () => {
  if (!canControl(player.state)) return;
  const nextTrackId = pickNextTrackId();
  if (nextTrackId !== null) {
    // só quem controla consome a entrada: se todo mundo removesse, a
    // mesma entrada sairia N vezes e levaria as seguintes junto
    consomeDaFila(nextTrackId);
    playTrackId(nextTrackId);
  } else {
    playing = false;
    updatePlayIcon(false);
    player.pause();
  }
});

// ---------------------------------------------------------------------
// estado vindo do servidor
// ---------------------------------------------------------------------

const speedEl = document.getElementById('speed');
const pitchEl = document.getElementById('pitch');
const speedValEl = document.getElementById('speedVal');
const pitchValEl = document.getElementById('pitchVal');

const DISCO_VOLTA_BASE = 6;   // segundos por volta na velocidade normal

/** A rotação acompanha a velocidade da faixa: em 2x o disco gira o dobro.
 *
 *  Mudar a DURAÇÃO da animação (e não reiniciá-la) é o que mantém o
 *  ângulo: o navegador continua de onde estava, só passa a andar mais
 *  rápido — que é o que um vinil faz quando o prato acelera. */
function atualizaGiroDoDisco() {
  if (!floatingPlayerArt) return;
  const velocidade = (player.state && player.state.speed) || 1;
  const segundos = DISCO_VOLTA_BASE / Math.max(0.1, velocidade);
  floatingPlayerArt.style.setProperty('--disco-volta', `${segundos.toFixed(2)}s`);
}

function updateControlUI(state) {
  const allowed = canControl(state);
  ['speedGroup', 'pitchGroup', 'varispeedRow'].forEach((id) => {
    document.getElementById(id).hidden = !IS_HOST;
  });
  document.getElementById('speedGroup').classList.toggle('is-disabled', !allowed);
  document.getElementById('pitchGroup').classList.toggle('is-disabled', !allowed);
  speedEl.disabled = !allowed;
  pitchEl.disabled = !allowed;
  playBtn.style.opacity = allowed ? '1' : '0.4';
  playBtn.style.cursor = allowed ? 'pointer' : 'default';
  pintaTrocaDeFaixa();
}

/** Anterior/próxima do tocador flutuante apagam quando a pessoa não pode
 *  trocar de faixa. Continuam clicáveis: o clique explica o porquê (um
 *  botão morto sem explicação parece defeito). Chamada também quando o
 *  host vira "Deixar as pessoas mudarem o som" (ver room/modals/settings.js).
 *  Busca os botões pelo id porque `floatingPrevBtn` é declarado mais
 *  adiante, em waveform.js. */
function pintaTrocaDeFaixa() {
  const pode = canSkipTracks();
  ['floatingPrevBtn', 'floatingNextBtn'].forEach((id) => {
    const botao = document.getElementById(id);
    if (!botao) return;
    botao.classList.toggle('is-locked', !pode);
    botao.setAttribute('aria-disabled', String(!pode));
  });
  document.getElementById('trackList')?.classList.toggle('is-change-locked', !pode);
}

function syncSoundControlsFromState(state) {
  pintaVarispeed();
  // sem isso, mudar a velocidade num dispositivo deixava o slider dos
  // outros parado num valor que não era mais o da sala
  if (document.activeElement !== speedEl) {
    // o slider guarda o expoente da velocidade (ver room/context.js)
    speedEl.value = sliderDaVelocidade(state.speed);
    speedValEl.textContent = `${Number(state.speed).toFixed(2)}x`;
    atualizaGiroDoDisco();
  }
  if (document.activeElement !== pitchEl) {
    pitchEl.value = state.pitch_semitones;
    pintaPitch();
  }
}

player.onStateChange = (state) => {
  const trackChanged = CURRENT_TRACK_ID !== state.track_id;
  CURRENT_TRACK_ID = state.track_id;
  playing = state.is_playing;

  updateControlUI(state);
  syncSoundControlsFromState(state);
  highlightCurrentTrack(state.track_id, state.is_playing);
  updatePlayIcon(playing);
  shuffleBtn.classList.toggle('active', !!state.shuffle);
  floatingShuffleBtn.classList.toggle('active', !!state.shuffle);
  updateNowPlaying(trackChanged);

  if (state.is_playing && !player.autoplayBlocked) hideSyncPrompt();
};

player.onError = (detail) => showToast(detail);

// avisado uma vez só: se a mídia não aceita `Range`, buscar é impossível e
// insistir só faria a faixa reiniciar em loop
player.onSeekUnsupported = () => {
  showToast('Este arquivo não permite pular.', { timeout: 6000 });
};

let connectionToast = null;
player.onConnectionIssue = (reason) => {
  if (reason === 'sem-acesso') {
    showToast('Sem acesso à sala.', { timeout: 8000 });
    return;
  }
  if (!connectionToast) {
    connectionToast = showToast('Reconectando…', { timeout: 60000 });
  }
};

player.onConnectionRestored = () => {
  if (connectionToast) {
    connectionToast.remove();
    connectionToast = null;
  }
  showToast('Conexão restabelecida.', { timeout: 2500 });
};

// ---------------------------------------------------------------------
// requisito 3: entrar já ouvindo o que está tocando
// ---------------------------------------------------------------------

const syncPrompt = document.getElementById('syncPrompt');
const syncPromptLabel = document.getElementById('syncPromptLabel');

function showSyncPrompt(trackTitle) {
  syncPromptLabel.textContent = trackTitle
    ? `Tocando "${trackTitle}" — toque para ouvir junto`
    : 'A sala já está tocando — toque para ouvir junto';
  syncPrompt.hidden = false;
}

function hideSyncPrompt() {
  syncPrompt.hidden = true;
}

syncPrompt.addEventListener('click', () => {
  hideSyncPrompt();
  player.unlockAudio();
});

player.onAutoplayBlocked = () => {
  if (!IS_HOST) return;
  const item = queueItem(player.state.track_id);
  showSyncPrompt(item ? item.title : null);
};

// primeiro clique em qualquer lugar já libera o áudio no navegador
function unlockRoomAudio() {
  player.unlockAudio();
  if (player.state.is_playing) hideSyncPrompt();
}
['click', 'touchend', 'keydown'].forEach((event) => {
  document.addEventListener(event, unlockRoomAudio, { capture: true });
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    player._syncClock();
    player.resync();
  }
});

// bfcache: voltar pelo botão do navegador restaurava a página com o
// WebSocket morto e a fila congelada
window.addEventListener('pageshow', (e) => { if (e.persisted) window.location.reload(); });
window.addEventListener('pagehide', () => player.destroy());

// ---------------------------------------------------------------------
// requisito 2: configurações de som são de sessão
// ---------------------------------------------------------------------

/**
 * EQ, bypass e volume vivem só em memória (nada de localStorage), e a
 * velocidade/tom da sala voltam ao padrão no servidor quando o último
 * ouvinte desconecta. Esta função é o "descarte" explícito na saída.
 */
function resetSoundSettings() {
  // o Studio roda no mesmo AudioContext e não é filho do <audio>: sem
  // isto, a prévia (ou uma gravação em curso) sobreviveria à saída da sala
  if (typeof fechaStudio === 'function') fechaStudio();
  // `resetLocalSound` devolve os filtros ao padrão (ganho E frequência);
  // aqui só resta zerar o ganho guardado, que é de onde as bolinhas do
  // painel leem a altura delas (ver `eqGanhoPorBanda`, em equalizer.js)
  player.resetLocalSound();
  eqZeraGanhos();
  if (eqBypassed) eqAplicaBypass(false);
  // sair da sala também desfaz o mudo: senão a próxima sala abriria em
  // silêncio sem nada na tela explicando por quê
  volumeAntesDoMudo = null;
  pintaVolume(100);
  speedEl.value = 0;                 // 0 no slider = 1,00x, no meio do curso
  speedValEl.textContent = '1.00x';
  pitchEl.value = 0;
  pintaPitch();
}

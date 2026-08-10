/* =========================================================================
 * Contexto e utilidades da sala.
 * 
 * Primeiro arquivo a carregar: define `CTX`, as constantes e os helpers que
 * todos os outros usam (`showToast`, `apiRequest`, `escapeHtml`,
 * `formatTime`, `canControl`). Nada aqui depende de outro arquivo da sala.
 *
 * Parte da sala (static/js/room/). Os arquivos compartilham escopo e são
 * carregados na ordem definida em rooms/partials/room/_scripts.html — a
 * ordem importa: cada um usa o que os anteriores declararam.
 * ====================================================================== */

/* =========================================================================
 * Sala do Sarau — UI, fila e upload.
 * =========================================================================
 * Mudanças principais desta versão:
 *  1. o avatar de quem subiu aparece na própria faixa (saiu da barra de ações);
 *  2. configurações de som são de sessão: nada é persistido e sair devolve
 *     tudo ao padrão;
 *  3. quem entra cai direto na música que já está tocando (snapshot aplicado
 *     + aviso quando o navegador bloqueia o autoplay);
 *  4. arrastar arquivos pra tela sobe as faixas na hora.
 *  5. Waveform nativa baseada em SVG e input type="range".
 * ====================================================================== */

const CTX = window.SARAU_CONTEXT;
const CSRF_TOKEN = CTX.csrfToken;
const ROOM_ID = CTX.roomId;
const IS_HOST = CTX.isHost;
const CURRENT_USER_ID = CTX.currentUserId;
const ROOM_COVER_HUE = CTX.roomCoverHue;

// capa enviada pelo host (null = a sala usa o gradiente gerado pelo id).
// Trocar a capa repinta a lateral, o player flutuante e a fila sem reload.
let ROOM_COVER_URL = (CTX.room && CTX.room.cover_url) || null;

// As duas regras de Configurações que mudam a interface na hora, e por isso
// não são constantes: `room.update` reescreve as duas quando o host vira o
// interruptor, com a sala cheia de gente.
let STUDIO_COLLAB = !!CTX.studioCollabEnabled;   // convidado pode usar o Studio?
let SHOW_COVER = CTX.showCover !== false;        // a capa grande aparece?
let AURA_SYNC = CTX.auraMusicSync !== false;     // a auréola de cor acompanha a música?
let GUESTS_CAN_EXPORT = !!CTX.guestsCanExportTracks;   // convidado baixa faixa?
let GUESTS_CAN_DELETE = !!CTX.guestsCanDeleteTracks;
let GUESTS_CAN_ADJUST_SYNC = !!CTX.guestsCanAdjustSync;
let GUESTS_CAN_RENAME = !!CTX.guestsCanRenameTracks;   // convidado renomeia faixa?
let GUESTS_CAN_REPLACE = !!CTX.guestsCanReplaceTracks; // convidado troca o arquivo de uma faixa?
// Estas duas nascem LIGADAS quando o contexto não diz nada (`!== false`):
// é o comportamento que a sala sempre teve.
let GUESTS_CAN_CHANGE = CTX.guestsCanChangeTracks !== false; // convidado troca a faixa que está tocando?
let SHOW_AVATARS = CTX.showUploaderAvatars !== false;        // o avatar de quem subiu aparece na lista?

const UPLOAD_CONCURRENCY = 2;      // uploads simultâneos
const CONTROL_THROTTLE_MS = 60;    // até ~17 envios/s, abaixo do limite do servidor

let CURRENT_TRACK_ID = null;
let QUEUE = CTX.queue || [];
let totalDurationMs = CTX.totalDurationMs || 0;
let playing = false;

const wsProtocol = window.location.protocol === 'https:' ? 'wss' : 'ws';

const player = new SarauPlayer({
  wsUrl: `${wsProtocol}://${window.location.host}/ws/rooms/${ROOM_ID}/`,
  trackUrls: CTX.trackUrls,
  initialTrackId: CTX.currentTrackId,
  allowOutputAdjustment: !IS_HOST && GUESTS_CAN_ADJUST_SYNC,
  // Só recebe eventos depois que os módulos registraram todos os handlers.
  // Uma conexão rápida não pode antecipar os elementos do player.
  autoConnect: false,
  // aplica o estado que já existe na sala: é isso que faz um convidado
  // entrar e cair na faixa certa, na posição certa
  applyInitialSnapshot: true,
  // o AudioWorklet é carregado por URL; quem sabe o caminho com hash de
  // versão é o template, não o JS
  pitchWorkletUrl: CTX.pitchWorkletUrl,
  timeStretchWorkletUrl: CTX.timeStretchWorkletUrl,
});

// ---------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------

// --- o slider de Speed anda em OITAVAS ---------------------------------
//
// O controle vai de 0,5x a 2,0x e nasce em 1,0x. Numa régua linear, 1,0x
// cai a um terço do caminho: o padrão parecia estar "quase no mínimo", e
// metade do curso servia só pra acelerar.
//
// A régua é logarítmica, então o que o slider guarda é o EXPOENTE: -1 é
// meia velocidade, 0 é 1,0x (o meio exato) e +1 é o dobro. Além de
// centralizar o padrão, é a régua certa pra ouvido: de 1,0x pra 1,2x se
// escuta o mesmo tanto de mudança que de 1,2x pra 1,44x, e agora os dois
// ocupam o mesmo tanto de curso.
//
// E de graça: em varispeed o tom passa a ser LINEAR no slider — cada 1/12
// de passo é um semitom, porque dobrar a velocidade é subir uma oitava.

/** Velocidade (0,5 a 2) a partir da posição do slider (-1 a 1). */
function velocidadeDoSlider(posicao) {
  return Math.pow(2, Number(posicao) || 0);
}

/** Posição do slider a partir da velocidade. */
function sliderDaVelocidade(velocidade) {
  const v = Number(velocidade);
  if (!isFinite(v) || v <= 0) return 0;
  return Math.log2(v);
}

/** Escapa texto antes de ir pra innerHTML. Nome de usuário e título de
 *  faixa são conteúdo enviado por gente de fora — sem isso, um arquivo
 *  chamado `<img onerror=...>` viraria script rodando na sala inteira. */
function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(message, { timeout = 4000 } = {}) {
  const toast = document.createElement('div');
  toast.className = 'control-toast';
  toast.setAttribute('role', 'status');
  const span = document.createElement('span');
  span.textContent = message;
  toast.appendChild(span);
  window.SarauUI.mountToast(toast);
  if (timeout > 0) setTimeout(() => toast.remove(), timeout);
  return toast;
}

async function apiRequest(url, method, body) {
  const resp = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-CSRFToken': CSRF_TOKEN },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await resp.json().catch(() => ({}));
  return { ok: resp.ok, status: resp.status, data };
}

function postJson(url, body) {
  return apiRequest(url, 'POST', body);
}

function throttle(fn, wait) {
  let last = 0;
  let timer = null;
  let lastArgs = null;
  return (...args) => {
    lastArgs = args;
    const now = Date.now();
    const remaining = wait - (now - last);
    if (remaining <= 0) {
      last = now;
      fn(...lastArgs);
    } else if (!timer) {
      timer = setTimeout(() => {
        timer = null;
        last = Date.now();
        fn(...lastArgs);
      }, remaining);
    }
  };
}

/** mm:ss com os dois dígitos sempre (0:11 virava mais estreito que 10:11 e
 *  o relógio do player "pulava" de largura a cada dezena). Passando de uma
 *  hora vira h:mm:ss em vez de um "61:40" sem sentido. */
function formatTime(seconds) {
  if (!isFinite(seconds) || seconds < 0) seconds = 0;
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;

  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function formatDurationLabel(totalMs) {
  const totalSeconds = Math.floor((totalMs || 0) / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours) return `${hours}h ${minutes}m`;
  return `${minutes}m ${seconds}s`;
}

// ---------------------------------------------------------------------
// permissões
// ---------------------------------------------------------------------

/** Host sempre; e quem recebeu o controle da sala (o servidor valida de
 *  novo — isso aqui é só pra UI não prometer o que não pode cumprir). */
function canControl(state) {
  return IS_HOST || (state && state.controller_id === CURRENT_USER_ID);
}

/** Trocar a faixa que está tocando (clicar numa música, avançar, voltar).
 *  Livre pra todo mundo enquanto "Deixar as pessoas mudarem o som" estiver
 *  ligada; desligada, fica com quem controla a reprodução. Adicionar
 *  músicas e enfileirar continuam liberados de qualquer jeito. */
function canSkipTracks() {
  return GUESTS_CAN_CHANGE || canControl(player.state);
}

const AVISO_SEM_TROCA_DE_FAIXA = 'Só o host troca a faixa.';

// --- permissões de faixa ---------------------------------------------
//
// Moram aqui, junto de `canControl` e `canSkipTracks`, porque são a mesma
// pergunta ("quem pode o quê?") e são usadas por vários módulos.

/** Renomear e exportar: o host sempre pode; o convidado, só com a
 *  permissão da sala ligada. O servidor confere a mesma regra — esconder
 *  o item é conveniência, não permissão. */
function podeRenomearFaixa() {
  return IS_HOST || GUESTS_CAN_RENAME;
}

function podeExportarFaixa() {
  return IS_HOST || GUESTS_CAN_EXPORT;
}

/** Mostra ou esconde o que depende dessas duas permissões: os itens do
 *  menu da faixa e a edição do título no Studio. Chamado no boot e a cada
 *  `room.update`, porque o host vira o interruptor com a sala cheia. */
function pintaPermissoesDaFaixa() {
  const renomear = document.getElementById('trackMenuRename');
  const exportar = document.getElementById('trackMenuExport');
  const titulo = document.getElementById('studioTrackTitle');
  if (renomear) renomear.hidden = !podeRenomearFaixa();
  if (exportar) exportar.hidden = !podeExportarFaixa();
  const sala = document.getElementById('roomExportBtn');
  if (sala) sala.hidden = !podeExportarFaixa();
  // no Studio, o título da faixa É o campo: sem permissão ele volta a ser
  // só um texto
  if (titulo) {
    titulo.contentEditable = podeRenomearFaixa() ? 'true' : 'false';
    titulo.classList.toggle('is-editable', podeRenomearFaixa());
  }
}

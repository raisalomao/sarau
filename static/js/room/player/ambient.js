/* =========================================================================
 * Liga o fundo ambiente à faixa que está tocando.
 * 
 * A cor sai da tonalidade e do andamento (que a sala já calcula pro modal de
 * informações); o brilho, da energia do que toca agora.
 *
 * Parte da sala (static/js/room/). Os arquivos compartilham escopo e são
 * carregados na ordem definida em rooms/partials/room/_scripts.html — a
 * ordem importa: cada um usa o que os anteriores declararam.
 * ====================================================================== */

// ---------------------------------------------------------------------
// fundo ambiente
// ---------------------------------------------------------------------
//
// A cor sai do que a sala já sabe da faixa: tonalidade (maior = quente,
// menor = frio) e andamento (rápido = mais vivo e mais movimento). O
// brilho acompanha a energia do que está tocando, então o fundo respira.
//
// A análise é a MESMA do modal "Mais informações" — vem do servidor quando
// já existe, e nada é recalculado só por causa do fundo.

const ambienteEl = document.getElementById('roomCoverAmbient');
let ambienteTrackId = null;

/** A capa pode ainda não ter carregado quando a faixa começa, e pode ser
 *  trocada a qualquer momento. Nos dois casos a auréola precisa relerar as
 *  cores — senão ela fica com a paleta da capa anterior. */
function observaCapa() {
  const capa = document.getElementById('roomCoverPhoto');
  if (!capa || capa.dataset.ambienteLigado) return;
  capa.dataset.ambienteLigado = '1';

  capa.addEventListener('load', () => atualizaAmbiente(ambienteTrackId));
  // `src` trocado pelo seletor de capa: o `load` acima cobre, mas o
  // atributo pode ser limpo (capa removida) sem disparar evento nenhum
  new MutationObserver(() => atualizaAmbiente(ambienteTrackId))
    .observe(capa, { attributes: true, attributeFilter: ['src', 'hidden'] });
}

/** A auréola está acontecendo AGORA?
 *
 *  São duas condições, e não uma: o interruptor dela ("Aura Music Sync") e
 *  a capa ("Mostrar capa"). A auréola é a luz que escapa por trás da capa
 *  — sem capa na tela, não há atrás de quê. Por isso desligar a capa
 *  desliga a auréola junto, sem apagar a escolha de quem a queria ligada.
 */
function auraLigada() {
  return AURA_SYNC && SHOW_COVER;
}

// --- a dependência, do lado do modal ----------------------------------
//
// Mora aqui, e não em room/modals/settings.js, pra a regra "a auréola precisa da
// capa" ficar num arquivo só: o efeito, o interruptor e o aviso.

// O que se pediu pra auréola nesta passagem pelo modal, ainda sem salvar.
// Separado do interruptor porque ele pode estar apagado por falta de capa,
// e controle apagado não é memória.
let auraDesejada = ROOM_SETTINGS.aura_music_sync;

/** Apaga (ou acende) o interruptor da auréola conforme "Mostrar capa".
 *
 *  Sem capa ele fica sem clique e mostrando "desligado" — que é o que a
 *  auréola FAZ agora. O valor guardado não se perde (ver o "Salvar" em
 *  room/modals/settings.js): religar a capa devolve o fundo como estava, sem
 *  precisar lembrar de religá-lo também. */
function pintaDependenciaDaAura() {
  if (!settingsAuraSync) return;
  const temCapa = !!(settingsShowCover && settingsShowCover.classList.contains('is-on'));

  settingsAuraSync.disabled = !temCapa;
  pintaInterruptor(settingsAuraSync, temCapa && auraDesejada);
  document.getElementById('settingsAuraRow')?.classList.toggle('is-dependente', !temCapa);
  const aviso = document.getElementById('settingsAuraDep');
  if (aviso) aviso.hidden = temCapa;
}

/**
 * Liga e desliga o "Aura Music Sync" (Configurações da sala → Sala).
 *
 * Desligar PARA o laço de energia, e não só esconde o elemento: a auréola
 * lê o analisador a cada 120 ms, e um efeito invisível continuar medindo
 * áudio é exatamente o custo que quem desligou quis evitar. Religar
 * recomeça do zero e repinta a faixa que está tocando agora — senão o
 * fundo voltaria com a cor de quando foi desligado.
 *
 * `ligado` é o interruptor da auréola; quem chama por causa da CAPA passa
 * o valor guardado dela de novo (ver `aplicaMostrarCapa`), e é o
 * `auraLigada()` daqui que decide o que acontece na tela.
 */
function aplicaAuraSync(ligado) {
  if (ligado !== undefined) AURA_SYNC = ligado !== false;
  if (!ambienteEl) return;

  const rodando = auraLigada();
  ambienteEl.hidden = !rodando;
  if (!window.SarauAmbient) return;

  if (!rodando) {
    window.SarauAmbient.parar();
    return;
  }
  window.SarauAmbient.iniciar(ambienteEl, player.getAnalyser());
  window.SarauAmbient.setTocando(playing);
  atualizaAmbiente(ambienteTrackId != null ? ambienteTrackId : CURRENT_TRACK_ID);
}

async function atualizaAmbiente(trackId) {
  if (!ambienteEl || !window.SarauAmbient) return;
  ambienteTrackId = trackId;
  if (!auraLigada()) return;   // desligada: nada de buscar análise nem pintar
  observaCapa();

  // `coverHue` é o matiz da capa GERADA — o mesmo dos ladrilhos que estão
  // na tela agora. Não é uma reserva: sem foto, ELE é a capa, e é ele que
  // a auréola tem de seguir (ver ambient.js::definirFaixa).
  const capa = document.getElementById('roomCoverPhoto');
  const base = {
    coverImg: capa && !capa.hidden ? capa : null,
    coverHue: ROOM_COVER_HUE,
  };

  // pinta já com o que dá, sem esperar a rede
  window.SarauAmbient.definirFaixa(base);
  if (!trackId) return;

  // a ficha vem do cache compartilhado (ver waveform.js): o Studio, o
  // metrônomo e o fundo leem a MESMA análise, buscada uma vez por faixa
  const dados = analiseEmCache(trackId) || await analiseDaFaixa(trackId);
  if (!dados || ambienteTrackId !== trackId || !auraLigada()) return;
  window.SarauAmbient.definirFaixa({ ...base, key: dados.key, bpm: dados.bpm });
}

if (ambienteEl && window.SarauAmbient && auraLigada()) {
  window.SarauAmbient.iniciar(ambienteEl, player.getAnalyser());
  atualizaAmbiente(CURRENT_TRACK_ID);
} else if (ambienteEl) {
  // a sala abriu com o efeito desligado (ou sem capa na tela): o elemento
  // nem entra em cena
  ambienteEl.hidden = true;
}

function getCurrentTrackDurationMs() {
  const dur = player.audioEl.duration;
  if (dur && isFinite(dur) && dur > 0) return dur * 1000;
  const q = queueItem(CURRENT_TRACK_ID);
  return q ? q.duration_ms || 0 : 0;
}

function currentPlayFraction() {
  const dur = player.audioEl.duration || 0;
  return dur > 0 ? player.audioEl.currentTime / dur : 0;
}

function paintTimeLabel(seconds, durationSeconds) {
  if (!floatingTimeLabel) return;
  floatingTimeLabel.textContent = `${formatTime(seconds)} / ${formatTime(durationSeconds)}`;
}

// a música rolando move a onda — a não ser durante um arraste, quando quem
// manda na posição desenhada é o dedo/mouse
player.audioEl.addEventListener('timeupdate', () => {
  if (waveformScrubbing) return;
  const dur = player.audioEl.duration || 0;
  paintWaveform(dur > 0 ? player.audioEl.currentTime / dur : 0);
  paintTimeLabel(player.audioEl.currentTime, dur);
});

const sendSeek = throttle((ms) => player.seek(ms), CONTROL_THROTTLE_MS);

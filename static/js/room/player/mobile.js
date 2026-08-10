/* =========================================================================
 * A pílula do celular e a ficha que ela abre.
 *
 * No celular a barra do rodapé não mostra tudo: ela é uma PÍLULA (capa com
 * o play por cima, nome, onda e fila) e, ao ser tocada, vira uma FICHA que
 * ocupa a tela, com a capa grande e o resto dos controles.
 *
 * Aqui mora só o abre/fecha. O desenho dos dois estados é CSS
 * (`room_detail.css`, bloco "Tocador flutuante no celular"), e é o MESMO
 * elemento nos dois: a onda, o arraste da posição, a agulha e a fila
 * continuam sendo os mesmos nós com os mesmos ouvintes. Por isso este
 * arquivo mantém os nós e alterna a classe e o modo de movimento da onda.
 *
 * Três decisões que explicam o resto:
 *
 *  * **Só no celular.** No desktop cabe tudo na barra, e uma ficha por
 *    cima da tela seria um passo a mais pra chegar no mesmo lugar. Se a
 *    janela crescer com a ficha aberta, ela se fecha sozinha.
 *  * **O fundo escuro é irmão da barra, não filho.** A barra tem
 *    `backdrop-filter`, e um ancestral com filtro vira o bloco de
 *    contenção dos filhos `position: fixed`: dentro dela, o fundo cobriria
 *    a própria barra em vez da tela.
 *  * **Abrir a fila fecha a ficha.** A fila é um popover ancorado na barra
 *    e sobe a partir dela (ver `.queue-popover`); com a ficha aberta, ela
 *    subiria a partir do topo da tela, pra fora.
 *
 * Parte da sala (static/js/room/). Usa `floatingPlayer` (waveform.js) e
 * `floatingQueueBtn` (room/modals/queue.js), então carrega depois dos dois — a
 * ordem está em rooms/partials/room/_scripts.html.
 * ====================================================================== */

const CELULAR = window.matchMedia('(max-width: 768px)');
const playerHandle = document.getElementById('floatingPlayerHandle');

let fichaFundo = null;

function fichaAberta() {
  return !!floatingPlayer && floatingPlayer.classList.contains('is-expanded');
}

/** O fundo escuro nasce na primeira abertura e fica guardado: ele vive na
 *  linha do rodapé, que é persistente (ver navigation.js), então sobrevive
 *  à navegação junto com a barra. */
function garanteFundo() {
  if (fichaFundo && fichaFundo.isConnected) return fichaFundo;
  fichaFundo = document.createElement('div');
  fichaFundo.className = 'player-sheet-backdrop';
  fichaFundo.id = 'playerSheetBackdrop';
  fichaFundo.hidden = true;
  fichaFundo.addEventListener('click', fechaFicha);
  floatingPlayer.parentNode.insertBefore(fichaFundo, floatingPlayer);
  return fichaFundo;
}

function abreFicha() {
  if (!floatingPlayer || floatingPlayer.hidden || !CELULAR.matches) return;
  if (fichaAberta()) return;
  garanteFundo().hidden = false;
  floatingPlayer.classList.add('is-expanded');
  setWaveformCentered(true);
}

function fechaFicha() {
  if (!fichaAberta()) return;
  floatingPlayer.classList.remove('is-expanded');
  setWaveformCentered(false);
  window.SarauUI.close(volumePopover);
  if (fichaFundo) fichaFundo.hidden = true;
}

/** Um toque na pílula abre a ficha — menos nos controles, que já fazem
 *  outra coisa. O nome da faixa é a exceção ao contrário: no desktop ele é
 *  um link pra sala, mas quem toca nele no celular JÁ ESTÁ na sala, então
 *  ali o link não leva a lugar nenhum e o toque vira "abrir". */
floatingPlayer?.addEventListener('click', (e) => {
  if (!CELULAR.matches || fichaAberta()) return;

  const alvo = e.target;
  if (!(alvo instanceof Element)) return;

  if (alvo.closest('.floating-player-info')) {
    e.preventDefault();
    abreFicha();
    return;
  }

  if (alvo.closest('button, input, a, .waveform-container, .queue-popover, .volume-popover')) return;
  abreFicha();
});

playerHandle?.addEventListener('click', fechaFicha);

// a fila sobe A PARTIR da barra: com a ficha aberta ela subiria pra fora
// da tela. Sem `preventDefault`: quem abre a fila continua sendo o
// room/modals/queue.js, este ouvinte só tira a ficha da frente antes.
floatingQueueBtn?.addEventListener('click', () => {
  if (CELULAR.matches) fechaFicha();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') fechaFicha();
});

// a janela cresceu (girou o telefone, virou tablet): no desktop a barra
// mostra tudo, e a ficha não tem mais o que resolver
CELULAR.addEventListener('change', (e) => {
  if (!e.matches) fechaFicha();
});

// a faixa acabou e a barra sumiu: sem isto o fundo escuro ficaria na tela
// sozinho, cobrindo a página inteira
if (floatingPlayer) {
  new MutationObserver(() => {
    if (floatingPlayer.hidden) fechaFicha();
  }).observe(floatingPlayer, { attributes: true, attributeFilter: ['hidden'] });
}

/* =========================================================================
 * Arrastar itens de uma lista — um só, usado na biblioteca da sala e no
 * modal da fila.
 *
 * POR QUE NÃO É O ARRASTE DO NAVEGADOR
 *
 * Era `draggable="true"` com dragstart/dragover/drop, o arraste nativo do
 * HTML5. Ele parece de graça, mas cobra três coisas:
 *
 *  1. **a roda do mouse morre.** Durante um arraste nativo o navegador não
 *     entrega evento de roda a ninguém — é comportamento de plataforma, não
 *     regra do projeto. Numa lista com trinta faixas isso quer dizer que só
 *     dá pra mover uma faixa até onde a tela alcança: pra levá-la ao fim
 *     era soltar, rolar, pegar de novo, soltar, rolar. Este arquivo existe
 *     principalmente por causa disso;
 *  2. **não dá pra soltar no vazio.** Só quem chama `preventDefault` no
 *     `dragover` é alvo, e o espaço abaixo do último item não era;
 *  3. **`dragleave` dispara ao entrar num filho.** Passar do nome pro
 *     avatar dentro da MESMA linha apagava a guia e o `dragover` seguinte a
 *     repunha: a linha tremia.
 *
 * Com eventos de ponteiro o arraste é nosso: a roda rola como sempre, a
 * lista se aproxima sozinha quando o ponteiro encosta na borda da tela, e
 * o alvo é recalculado a cada rolagem — inclusive quando quem rolou foi a
 * roda, e não o ponteiro.
 *
 * Parte da sala (static/js/room/). Os arquivos compartilham escopo e são
 * carregados na ordem definida em rooms/partials/room/_scripts.html — a
 * ordem importa: cada um usa o que os anteriores declararam.
 * ====================================================================== */

// Quanto o dedo precisa andar pra virar arraste. Sem essa folga, um clique
// com a mão trêmula no trackpad virava um arraste de um pixel e a faixa não
// tocava — e tocar é o que 99% dos cliques numa faixa querem.
const ARRASTE_LIMIAR_PX = 6;

// Faixa de auto-rolagem nas bordas da janela, e o quanto ela anda por
// quadro no limite. A velocidade cresce conforme o ponteiro entra na faixa:
// encostar de leve rola devagar, colar na borda rola rápido.
const ARRASTE_BORDA_PX = 72;
const ARRASTE_VELOCIDADE_MAX = 18;

/**
 * Liga o arraste numa lista.
 *
 *   raiz        o contêiner dos itens
 *   seletor     o que é um item ('.track-item')
 *   podePegar   (item) => bool, opcional — false não inicia arraste
 *   zonaMeio    fração central da linha que conta como "soltar EM CIMA"
 *               em vez de "soltar ENTRE" (0 desliga; ver `aoSoltarEmCima`)
 *   podeSoltarEmCima (origem, alvo) => bool
 *   aoSoltarEmCima   (origem, alvo) => void
 *   aoReordenar      (raiz) => void, depois de mover o nó no DOM
 *   rolavel     elemento com rolagem própria (o modal), opcional — sem
 *               ele quem rola é a janela
 */
function ligaArrasteDeLista({
  raiz, seletor, podePegar, zonaMeio = 0,
  podeSoltarEmCima, aoSoltarEmCima, aoReordenar, rolavel,
}) {
  if (!raiz) return { anexa() {} };

  let origem = null;
  let arrastando = false;
  let alvoAtual = null;
  let emCima = false;
  let partidaX = 0;
  let partidaY = 0;
  let ultimoX = 0;
  let ultimoY = 0;
  let quadroDeRolagem = null;

  const itens = () => Array.from(raiz.querySelectorAll(seletor));

  function limpaMarcas() {
    itens().forEach((el) => {
      el.classList.remove('drag-over-top', 'drag-over-bottom', 'drag-over-replace');
    });
  }

  /** Qual item está debaixo do ponteiro, e em que terço dele.
   *
   *  `elementFromPoint` e não a caixa de cada item: com a lista rolando
   *  durante o arraste, as caixas mudam a cada quadro e perguntar ao
   *  navegador "o que está AQUI agora" é a única resposta que não envelhece.
   */
  function alvoEm(x, y) {
    const sob = document.elementFromPoint(x, y);
    const item = sob && sob.closest ? sob.closest(seletor) : null;
    if (!item || item === origem || !raiz.contains(item)) return null;
    return item;
  }

  function marca(x, y) {
    limpaMarcas();
    const item = alvoEm(x, y);
    alvoAtual = item;
    emCima = false;
    if (!item) return;

    const caixa = item.getBoundingClientRect();
    const posicao = (y - caixa.top) / (caixa.height || 1);

    // O terço do meio é "substituir", as pontas são "inserir aqui". São
    // gestos diferentes porque são intenções diferentes — e a borda, que é
    // onde se mira pra reordenar, continua sendo a metade externa da linha.
    const meio = zonaMeio > 0 && posicao > (0.5 - zonaMeio / 2) && posicao < (0.5 + zonaMeio / 2);
    if (meio && podeSoltarEmCima && podeSoltarEmCima(origem, item)) {
      emCima = true;
      item.classList.add('drag-over-replace');
      return;
    }
    item.classList.toggle('drag-over-top', posicao < 0.5);
    item.classList.toggle('drag-over-bottom', posicao >= 0.5);
  }

  /** Rola sozinho quando o ponteiro encosta na borda.
   *
   *  A roda continua funcionando (é o ganho principal deste arquivo), mas
   *  quem está com a faixa na mão costuma estar com a outra no nada: a
   *  borda resolve sem exigir a segunda mão. */
  function passoDeRolagem() {
    if (!arrastando) { quadroDeRolagem = null; return; }
    quadroDeRolagem = requestAnimationFrame(passoDeRolagem);

    const caixa = rolavel
      ? rolavel.getBoundingClientRect()
      : { top: 0, bottom: window.innerHeight };

    let delta = 0;
    const doTopo = ultimoY - caixa.top;
    const doFundo = caixa.bottom - ultimoY;
    if (doTopo < ARRASTE_BORDA_PX) {
      delta = -ARRASTE_VELOCIDADE_MAX * (1 - Math.max(0, doTopo) / ARRASTE_BORDA_PX);
    } else if (doFundo < ARRASTE_BORDA_PX) {
      delta = ARRASTE_VELOCIDADE_MAX * (1 - Math.max(0, doFundo) / ARRASTE_BORDA_PX);
    }
    if (!delta) return;

    if (rolavel) rolavel.scrollTop += delta;
    else window.scrollBy(0, delta);
    marca(ultimoX, ultimoY);   // a lista andou: o alvo debaixo do dedo mudou
  }

  function comeca() {
    arrastando = true;
    origem.classList.add('is-dragging');
    document.body.classList.add('sarau-arrastando');
    if (!quadroDeRolagem) quadroDeRolagem = requestAnimationFrame(passoDeRolagem);
  }

  function termina() {
    arrastando = false;
    origem = null;
    alvoAtual = null;
    emCima = false;
    document.body.classList.remove('sarau-arrastando');
    if (quadroDeRolagem) cancelAnimationFrame(quadroDeRolagem);
    quadroDeRolagem = null;
    limpaMarcas();
    raiz.querySelectorAll('.is-dragging').forEach((el) => el.classList.remove('is-dragging'));
  }

  // A rolagem por RODA não mexe o ponteiro, então nenhum `pointermove`
  // chega — mas a lista andou debaixo dele e o alvo é outro. Reavaliar no
  // `scroll` é o que faz a roda servir pra alguma coisa durante o arraste.
  const aoRolar = () => { if (arrastando) marca(ultimoX, ultimoY); };
  window.addEventListener('scroll', aoRolar, { passive: true });
  if (rolavel) rolavel.addEventListener('scroll', aoRolar, { passive: true });

  function anexa(item) {
    if (item.dataset.arrasteLigado === '1') return;
    item.dataset.arrasteLigado = '1';

    item.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;                       // só o botão principal
      if (e.target.closest('button, a, input, [contenteditable="true"]')) return;
      if (podePegar && !podePegar(item)) return;

      origem = item;
      partidaX = e.clientX;
      partidaY = e.clientY;
      ultimoX = e.clientX;
      ultimoY = e.clientY;
      // a captura vem já: sem ela o ponteiro sai do item no primeiro
      // movimento e os `pointermove` seguintes vão pro elemento de baixo
      item.setPointerCapture(e.pointerId);
    });

    item.addEventListener('pointermove', (e) => {
      if (!origem || origem !== item) return;
      ultimoX = e.clientX;
      ultimoY = e.clientY;

      if (!arrastando) {
        if (Math.hypot(e.clientX - partidaX, e.clientY - partidaY) < ARRASTE_LIMIAR_PX) return;
        comeca();
      }
      e.preventDefault();
      marca(e.clientX, e.clientY);
    });

    item.addEventListener('pointerup', (e) => {
      if (!origem || origem !== item) return;
      try { item.releasePointerCapture(e.pointerId); } catch (err) { /* já solto */ }

      // não passou do limiar: foi um clique, e o `click` do item cuida
      if (!arrastando) { origem = null; return; }

      // o `click` que vem logo atrás deste `pointerup` precisa ser engolido
      // (ver o listener de `click` abaixo): sem isso, soltar a faixa no
      // lugar novo também TOCAVA a faixa
      item.dataset.arrastou = '1';

      const deOnde = origem;
      const alvo = alvoAtual;
      const eraEmCima = emCima;
      const caixa = alvo ? alvo.getBoundingClientRect() : null;
      const metadeDeCima = caixa ? (e.clientY - caixa.top) < caixa.height / 2 : false;

      termina();
      if (!alvo) return;

      if (eraEmCima) {
        if (aoSoltarEmCima) aoSoltarEmCima(deOnde, alvo);
        return;
      }
      raiz.insertBefore(deOnde, metadeDeCima ? alvo : alvo.nextSibling);
      if (aoReordenar) aoReordenar(raiz);
    });

    item.addEventListener('pointercancel', () => {
      if (origem === item) termina();
    });

    // Um arraste que virou arraste não pode virar clique também: sem isto,
    // soltar a faixa no lugar novo TOCAVA a faixa. Em captura, pra chegar
    // antes do `click` que toca (ver room/tracks/actions.js).
    item.addEventListener('click', (e) => {
      if (item.dataset.arrastou === '1') {
        item.dataset.arrastou = '0';
        e.stopImmediatePropagation();
        e.preventDefault();
      }
    }, true);
  }

  return { anexa };
}

/** A ordem atual da lista, pronta pra mandar ao servidor.
 *
 *  Ignora linhas de upload em andamento: elas ainda não têm
 *  `room_track_id` e viravam NaN, fazendo o servidor recusar a
 *  reordenação inteira. */
function ordemDaLista(raiz, seletor) {
  return Array.from(raiz.querySelectorAll(seletor))
    .map((el) => parseInt(el.dataset.roomTrackId, 10))
    .filter((id) => Number.isInteger(id));
}

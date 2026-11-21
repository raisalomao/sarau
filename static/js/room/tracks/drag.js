const ARRASTE_LIMIAR_PX = 6;

const ARRASTE_BORDA_PX = 72;
const ARRASTE_VELOCIDADE_MAX = 18;

const ARRASTE_DESLIZE_MS = 150;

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
  let fantasma = null;
  let vao = null;
  let ordemAntes = [];
  let deslizandoAte = 0;
  let remarcar = null;

  const itens = () => Array.from(raiz.querySelectorAll(seletor));

  function limpaMarcas() {
    itens().forEach((el) => el.classList.remove('drag-over-replace'));
  }

  function alvoEm(x, y) {
    const sob = document.elementFromPoint(x, y);
    const item = sob && sob.closest ? sob.closest(seletor) : null;
    if (!item || item === origem || !raiz.contains(item)) return null;
    return item;
  }

  function vizinho(el, lado) {
    let atual = el[lado];
    while (atual === origem) atual = atual[lado];
    return atual;
  }

  function moveVao(pai, referencia) {
    const outras = itens().filter((el) => el !== origem);
    const antes = new Map(outras.map((el) => [el, el.getBoundingClientRect().top]));
    pai.insertBefore(vao, referencia);
    deslizandoAte = performance.now() + ARRASTE_DESLIZE_MS;
    if (window.SarauUI && window.SarauUI.reduceMotion) return;

    outras.forEach((el) => {
      const dy = antes.get(el) - el.getBoundingClientRect().top;
      if (!dy) return;
      el.style.transition = 'none';
      el.style.transform = `translateY(${dy}px)`;
      el.getBoundingClientRect();
      el.style.transition = `transform ${ARRASTE_DESLIZE_MS}ms ease`;
      el.style.transform = '';
    });
  }

  function marca(x, y) {
    if (fantasma) {
      fantasma.style.transform = `translate(${x - partidaX}px, ${y - partidaY}px)`;
    }

    const espera = deslizandoAte - performance.now();
    if (espera > 0) {
      clearTimeout(remarcar);
      remarcar = setTimeout(() => { if (arrastando) marca(ultimoX, ultimoY); }, espera + 10);
      return;
    }

    const item = alvoEm(x, y);
    if (!item) return;

    const caixa = item.getBoundingClientRect();
    const posicao = (y - caixa.top) / (caixa.height || 1);

    const meio = zonaMeio > 0 && posicao > (0.5 - zonaMeio / 2) && posicao < (0.5 + zonaMeio / 2);
    if (meio && podeSoltarEmCima && podeSoltarEmCima(origem, item)) {
      if (alvoAtual !== item || !emCima) {
        limpaMarcas();
        item.classList.add('drag-over-replace');
      }
      alvoAtual = item;
      emCima = true;
      return;
    }

    limpaMarcas();
    alvoAtual = item;
    emCima = false;

    const antes = posicao < 0.5;
    const jaEsta = antes ? vizinho(vao, 'nextElementSibling') === item
                         : vizinho(vao, 'previousElementSibling') === item;
    if (jaEsta) return;
    moveVao(item.parentNode, antes ? item : item.nextSibling);
  }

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
    marca(ultimoX, ultimoY);
  }

  function comeca() {
    arrastando = true;
    ordemAntes = itens();
    const caixa = origem.getBoundingClientRect();

    fantasma = origem.cloneNode(true);
    fantasma.removeAttribute('id');
    fantasma.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
    fantasma.classList.add('sarau-drag-ghost');
    fantasma.setAttribute('aria-hidden', 'true');
    Object.assign(fantasma.style, {
      left: `${caixa.left}px`,
      top: `${caixa.top}px`,
      width: `${caixa.width}px`,
      height: `${caixa.height}px`,
    });
    document.body.appendChild(fantasma);

    vao = document.createElement('div');
    vao.className = 'sarau-drag-slot';
    vao.style.height = `${caixa.height}px`;
    origem.parentNode.insertBefore(vao, origem.nextSibling);

    origem.classList.add('is-dragging');
    document.body.classList.add('sarau-arrastando');
    if (!quadroDeRolagem) quadroDeRolagem = requestAnimationFrame(passoDeRolagem);
  }

  function termina() {
    arrastando = false;
    if (origem) origem.classList.remove('is-dragging');
    origem = null;
    alvoAtual = null;
    emCima = false;
    deslizandoAte = 0;
    clearTimeout(remarcar);
    if (fantasma) fantasma.remove();
    if (vao) vao.remove();
    fantasma = null;
    vao = null;
    document.body.classList.remove('sarau-arrastando');
    document.removeEventListener('keydown', aoTeclar, true);
    if (quadroDeRolagem) cancelAnimationFrame(quadroDeRolagem);
    quadroDeRolagem = null;
    limpaMarcas();
    itens().forEach((el) => { el.style.transition = ''; el.style.transform = ''; });
  }

  function aoTeclar(e) {
    if (e.key !== 'Escape' || !arrastando) return;
    e.preventDefault();
    e.stopPropagation();
    const item = origem;
    termina();
    if (item) item.dataset.arrastou = '1';
  }

  const aoRolar = () => { if (arrastando) marca(ultimoX, ultimoY); };
  window.addEventListener('scroll', aoRolar, { passive: true });
  if (rolavel) rolavel.addEventListener('scroll', aoRolar, { passive: true });

  function anexa(item) {
    if (item.dataset.arrasteLigado === '1') return;
    item.dataset.arrasteLigado = '1';

    item.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if (e.target.closest('button, a, input, [contenteditable="true"]')) return;
      if (podePegar && !podePegar(item)) return;

      origem = item;
      partidaX = e.clientX;
      partidaY = e.clientY;
      ultimoX = e.clientX;
      ultimoY = e.clientY;
      item.setPointerCapture(e.pointerId);
    });

    item.addEventListener('pointermove', (e) => {
      if (!origem || origem !== item) return;
      ultimoX = e.clientX;
      ultimoY = e.clientY;

      if (!arrastando) {
        if (Math.hypot(e.clientX - partidaX, e.clientY - partidaY) < ARRASTE_LIMIAR_PX) return;
        comeca();
        document.addEventListener('keydown', aoTeclar, true);
      }
      e.preventDefault();
      marca(e.clientX, e.clientY);
    });

    item.addEventListener('pointerup', (e) => {
      if (!origem || origem !== item) return;
      try { item.releasePointerCapture(e.pointerId); } catch (err) {  }

      if (!arrastando) { origem = null; return; }

      item.dataset.arrastou = '1';

      const deOnde = origem;
      const alvo = alvoAtual;
      const eraEmCima = emCima;

      if (eraEmCima && alvo) {
        termina();
        if (aoSoltarEmCima) aoSoltarEmCima(deOnde, alvo);
        return;
      }

      if (vao && vao.parentNode) vao.parentNode.insertBefore(deOnde, vao);
      termina();
      const depois = itens();
      const mudou = depois.length !== ordemAntes.length
        || depois.some((el, i) => el !== ordemAntes[i]);
      if (mudou && aoReordenar) aoReordenar(raiz);
    });

    item.addEventListener('pointercancel', () => {
      if (origem === item) termina();
    });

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

function ordemDaLista(raiz, seletor) {
  return Array.from(raiz.querySelectorAll(seletor))
    .map((el) => parseInt(el.dataset.roomTrackId, 10))
    .filter((id) => Number.isInteger(id));
}

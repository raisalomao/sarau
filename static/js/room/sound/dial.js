(function () {
  const ESPACO = 13;
  const ALTURA = 17;
  const CURVA = 7;
  const valorNativo = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');

  function montaDial(grupo) {
    const entrada = grupo.querySelector('input[type="range"]');
    const dial = grupo.querySelector('.sarau-dial');
    if (!entrada || !dial) return;

    const min = Number(entrada.min);
    const max = Number(entrada.max);
    const passo = Number(entrada.dataset.dialPasso) || 1;
    const padrao = Number(entrada.dataset.dialPadrao);
    const cor = entrada.dataset.dialCor || '#ffffff';
    const curva = entrada.dataset.dialReto ? 0 : CURVA;
    const inclina = entrada.dataset.dialReto ? 0 : 12;

    const valor = () => Number(valorNativo.get.call(entrada));

    function desenha() {
      const largura = dial.clientWidth;
      const altura = dial.clientHeight;
      if (!largura || !altura) return;
      const v = valor();
      const claro = document.documentElement.dataset.theme === 'light';
      const centro = largura / 2;
      const chao = altura / 2 + (ALTURA * 1.45 - curva) / 2;
      const quantos = Math.ceil(centro / ESPACO) + 2;
      const primeiro = Math.round((v - min) / passo);
      const pecas = [];
      for (let k = primeiro - quantos; k <= primeiro + quantos; k += 1) {
        const marca = min + k * passo;
        if (marca < min - 1e-9 || marca > max + 1e-9) continue;
        const desvio = ((marca - v) / passo) * ESPACO;
        if (Math.abs(desvio) < 2.5) continue;
        const d = Math.min(1, Math.abs(desvio) / centro);
        if (d >= 0.98) continue;
        const queda = 1 - Math.pow(d, 1.6);
        const antes = desvio < 0;
        const opacidade = (antes ? 0.92 : 0.5) * queda;
        const cinza = Math.round(claro ? (antes ? 40 + d * 70 : 120 + d * 40) : (antes ? 228 - d * 70 : 150 - d * 30));
        const alto = ALTURA * (k % 5 === 0 ? 1.3 : 1);
        const desce = d * d * curva;
        const giro = Math.sign(desvio) * d * inclina;
        const x = centro + desvio - 1.5;
        const y = chao + desce - alto;
        pecas.push(`<i class="sarau-dial-traco" style="height:${alto}px;background:rgb(${cinza},${cinza},${cinza});opacity:${opacidade.toFixed(3)};transform:translate(${x.toFixed(1)}px,${y.toFixed(1)}px) rotate(${giro.toFixed(2)}deg)"></i>`);
      }
      const agulha = ALTURA * 1.45;
      pecas.push(`<i class="sarau-dial-agulha" style="left:${centro - 1.5}px;top:${chao - agulha}px;height:${agulha}px;background:${claro && cor === '#ffffff' ? '#111111' : cor}"></i>`);
      dial.innerHTML = pecas.join('');
    }

    Object.defineProperty(entrada, 'value', {
      configurable: true,
      get() { return valorNativo.get.call(this); },
      set(novo) { valorNativo.set.call(this, novo); desenha(); entrada.dispatchEvent(new Event('sarau-dial-valor')); },
    });

    function ajusta(bruto) {
      const degrau = entrada.step === 'any' ? 0.01 : (Number(entrada.step) || 1);
      const preso = Math.min(max, Math.max(min, Math.round((bruto - min) / degrau) * degrau + min));
      return Number(preso.toFixed(4));
    }

    function aplica(novo, fim) {
      if (novo === valor() && !fim) return;
      valorNativo.set.call(entrada, String(novo));
      desenha();
      entrada.dispatchEvent(new Event('input', { bubbles: true }));
      if (fim) entrada.dispatchEvent(new Event('change', { bubbles: true }));
    }

    let arrasto = null;
    grupo.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || entrada.disabled || grupo.classList.contains('is-disabled')) return;
      arrasto = { x: e.clientX, v: valor(), mexeu: false };
      grupo.setPointerCapture(e.pointerId);
      grupo.classList.add('is-arrastando');
    });
    grupo.addEventListener('pointermove', (e) => {
      if (!arrasto) return;
      const dx = e.clientX - arrasto.x;
      if (Math.abs(dx) > 1) arrasto.mexeu = true;
      aplica(ajusta(arrasto.v - (dx / ESPACO) * passo), false);
    });
    const solta = () => {
      if (!arrasto) return;
      const mexeu = arrasto.mexeu;
      arrasto = null;
      grupo.classList.remove('is-arrastando');
      if (mexeu) entrada.dispatchEvent(new Event('change', { bubbles: true }));
    };
    grupo.addEventListener('pointerup', solta);
    grupo.addEventListener('pointercancel', solta);
    grupo.addEventListener('dblclick', () => {
      if (entrada.disabled) return;
      if (Number.isFinite(padrao)) aplica(ajusta(padrao), true);
    });
    grupo.addEventListener('wheel', (e) => {
      if (entrada.disabled || grupo.classList.contains('is-disabled')) return;
      e.preventDefault();
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      aplica(ajusta(valor() + Math.sign(delta) * passo), true);
    }, { passive: false });

    entrada.addEventListener('input', desenha);
    new ResizeObserver(desenha).observe(dial);
    desenha();
  }

  document.querySelectorAll('.is-dial').forEach(montaDial);
})();

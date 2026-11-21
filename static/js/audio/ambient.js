(function () {
  'use strict';

  const INTERVALO_MS = 120;
  const SUAVIZACAO = 0.08;

  const QUINTAS = ['C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#', 'G#', 'D#', 'A#', 'F'];

  const FADE_PAUSA_S = 3;
  const SAT_MINIMA = 12;

  let alvo = null;
  let analisador = null;
  let timer = null;
  let energiaSuave = 0;
  let dados = null;
  let tocando = true;

  function matizDaTonalidade(tom) {
    if (!tom) return null;
    const [nota, modo] = tom.split(' ');
    const passo = QUINTAS.indexOf(nota);
    if (passo === -1) return null;

    const base = (passo / 12) * 360;
    return (base + (modo === 'Min' ? 200 : 20)) % 360;
  }

  function paletaDaImagem(img) {
    try {
      const largura = 24;
      const altura = 24;
      const canvas = document.createElement('canvas');
      canvas.width = largura;
      canvas.height = altura;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, largura, altura);
      const pixels = ctx.getImageData(0, 0, largura, altura).data;

      const faixas = [[0, 8], [8, 16], [16, 24]];
      const cores = faixas.map(([de, ate]) => {
        let melhor = null;
        let melhorPeso = -1;
        let somaL = 0;
        let total = 0;

        for (let y = de; y < ate; y++) {
          for (let x = 0; x < largura; x++) {
            const i = (y * largura + x) * 4;
            const [h, sat, luz] = rgbParaHsl(pixels[i], pixels[i + 1], pixels[i + 2]);
            somaL += luz;
            total++;

            if (luz < 12 || luz > 92 || sat < SAT_MINIMA) continue;
            const peso = sat * (1 - Math.abs(luz - 55) / 100);
            if (peso > melhorPeso) {
              melhorPeso = peso;
              melhor = { h, s: sat, l: luz };
            }
          }
        }

        if (!melhor) {
          const luz = total ? somaL / total : 50;
          return { h: null, s: 0, l: luz };
        }
        return melhor;
      });

      return cores;
    } catch (e) {
      return null;
    }
  }

  function rgbParaHsl(r, g, b) {
    const rn = r / 255;
    const gn = g / 255;
    const bn = b / 255;
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const l = (max + min) / 2;

    if (max === min) return [0, 0, l * 100];

    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);

    let h;
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;

    return [((h * 60) + 360) % 360, s * 100, l * 100];
  }

  function matizDaImagem(img) {
    try {
      const lado = 16;
      const canvas = document.createElement('canvas');
      canvas.width = lado;
      canvas.height = lado;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, lado, lado);
      const pixels = ctx.getImageData(0, 0, lado, lado).data;

      let r = 0;
      let g = 0;
      let b = 0;
      let peso = 0;
      let somaSat = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const max = Math.max(pixels[i], pixels[i + 1], pixels[i + 2]);
        const min = Math.min(pixels[i], pixels[i + 1], pixels[i + 2]);
        const saturacao = max === 0 ? 0 : (max - min) / max;
        somaSat += saturacao;
        const p = 0.15 + saturacao;
        r += pixels[i] * p;
        g += pixels[i + 1] * p;
        b += pixels[i + 2] * p;
        peso += p;
      }
      if (!peso) return null;
      if ((somaSat / (pixels.length / 4)) * 100 < SAT_MINIMA) return null;
      return matizDeRgb(r / peso, g / peso, b / peso);
    } catch (e) {
      return null;
    }
  }

  function matizDeRgb(r, g, b) {
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    if (max === min) return null;

    const d = max - min;
    let h;
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;

    return ((h * 60) + 360) % 360;
  }

  const estado = {
    paleta: null,
    matiz: 220,
    saturacao: 45,
    velocidade: 26,
  };

  function aplica() {
    if (!alvo) return;
    alvo.style.setProperty('--amb-hue', estado.matiz.toFixed(0));
    alvo.style.setProperty('--amb-sat', `${estado.saturacao.toFixed(0)}%`);
    alvo.style.setProperty('--amb-speed', `${estado.velocidade.toFixed(0)}s`);

    const cores = estado.paleta || [
      { h: estado.matiz, s: estado.saturacao, l: 55 },
      { h: estado.matiz, s: estado.saturacao, l: 44 },
      { h: estado.matiz, s: estado.saturacao, l: 34 },
    ];

    cores.forEach((cor, i) => {
      const sat = cor.h == null ? 0 : Math.max(25, Math.min(85, cor.s));
      const luz = Math.max(28, Math.min(62, cor.l));
      const matiz = cor.h == null ? 0 : cor.h;
      alvo.style.setProperty(`--amb-c${i + 1}`, `hsl(${matiz.toFixed(0)} ${sat.toFixed(0)}% ${luz.toFixed(0)}%)`);
    });
  }

  function definirFaixa({ key, bpm, coverImg, coverHue } = {}) {
    const daTonalidade = matizDaTonalidade(key);
    const temCapa = !!(coverImg && coverImg.complete && coverImg.naturalWidth);

    estado.paleta = temCapa ? paletaDaImagem(coverImg) : null;

    const daCapa = temCapa ? matizDaImagem(coverImg) : null;

    let matiz = daCapa != null ? daCapa : coverHue;
    if (matiz == null) matiz = daTonalidade;
    if (matiz == null) matiz = estado.matiz;

    const modoMenor = typeof key === 'string' && key.endsWith('Min');
    const andamento = bpm || 100;

    estado.matiz = matiz;
    estado.saturacao = Math.max(20, Math.min(70,
      34 + (andamento - 100) * 0.18 + (modoMenor ? -8 : 8)));
    estado.velocidade = Math.max(10, Math.min(40, 2400 / andamento));

    aplica();
  }

  function misturaMatiz(a, b, peso) {
    let delta = ((b - a + 540) % 360) - 180;
    return (a + delta * peso + 360) % 360;
  }

  function iniciar(elemento, analyser) {
    alvo = elemento;

    const doServidor = parseFloat(elemento?.style.getPropertyValue('--amb-hue'));
    if (!Number.isNaN(doServidor)) estado.matiz = doServidor;

    tocando = true;
    analisador = analyser || null;
    if (analisador) dados = new Uint8Array(analisador.frequencyBinCount);
    aplica();

    clearInterval(timer);
    timer = setInterval(passo, INTERVALO_MS);
  }

  function setTocando(estaTocando) {
    if (tocando === estaTocando) return;
    tocando = estaTocando;
    if (!alvo) return;

    if (estaTocando) {
      alvo.style.setProperty('--amb-fade', '0.4s');
      if (!timer) timer = setInterval(passo, INTERVALO_MS);
      return;
    }

    clearInterval(timer);
    timer = null;
    alvo.style.setProperty('--amb-fade', `${FADE_PAUSA_S}s`);
    alvo.style.setProperty('--amb-glow', '0');
  }

  function passo() {
    if (!alvo || !analisador || !dados) return;

    analisador.getByteFrequencyData(dados);

    const ate = Math.max(1, Math.floor(dados.length * 0.25));
    let soma = 0;
    for (let i = 0; i < ate; i++) soma += dados[i];
    const energia = soma / ate / 255;

    energiaSuave += (energia - energiaSuave) * SUAVIZACAO;

    alvo.style.setProperty('--amb-glow', (0.18 + energiaSuave * 0.55).toFixed(3));
  }

  function parar() {
    clearInterval(timer);
    timer = null;
    if (alvo) alvo.style.setProperty('--amb-glow', '0.18');
  }

  window.SarauAmbient = {
    iniciar,
    parar,
    setTocando,
    paletaDaImagem,
    rgbParaHsl,
    definirFaixa,
    matizDaTonalidade,
    matizDaImagem,
    misturaMatiz,
    estado,
  };
})();

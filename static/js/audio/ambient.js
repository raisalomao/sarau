/* =========================================================================
 * Fundo ambiente atrás da capa.
 * =========================================================================
 *
 * A ideia é a do "modo ambiente" do YouTube: uma auréola de cor que
 * escapa por trás da imagem e tinge a área em volta. Só que aqui a cor não
 * vem só da capa — ela também responde ao que a faixa É.
 *
 * De onde sai a "emoção"
 * ----------------------
 * Nada de adivinhação: são os dados que a sala já tem.
 *
 *   TONALIDADE  maior -> quente e claro | menor -> frio e escuro
 *               É a associação mais firme que existe em música ocidental,
 *               e a sala já calcula a tonalidade pro modal de informações.
 *   BPM         andamento rápido -> mais saturado e mais movimento
 *   ENERGIA     o quanto está tocando AGORA (vem do analisador) controla o
 *               brilho, então o fundo respira junto com a música em vez de
 *               ficar parado num tom fixo.
 *
 * Sem tonalidade nem BPM (faixa ainda não analisada), o fundo cai na cor
 * da capa — ou no matiz da sala, quando não há capa. Nunca fica sem
 * resposta.
 *
 * Por que CSS e não canvas
 * ------------------------
 * São três manchas radiais desfocadas. Um canvas exigiria redesenhar tudo
 * a cada quadro; com gradientes o navegador compõe na GPU e o JavaScript
 * só mexe em variáveis CSS de vez em quando.
 * ====================================================================== */

(function () {
  'use strict';

  const INTERVALO_MS = 120;        // de quanto em quanto tempo o brilho é reavaliado
  const SUAVIZACAO = 0.08;         // o quanto a energia nova pesa (o resto é inércia)

  // Matiz de referência por tonalidade. Não é aleatório: segue o círculo
  // das quintas, então tons vizinhos em música ficam vizinhos em cor —
  // trocar de faixa dentro do mesmo campo harmônico não dá um salto.
  const QUINTAS = ['C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#', 'G#', 'D#', 'A#', 'F'];

  const FADE_PAUSA_S = 3;          // a auréola some em 3s quando pausa
  // abaixo disto (em %) o pixel é cinza: ruído de JPEG numa foto P&B dá
  // 2-8% de "saturação" com um matiz qualquer, que não é cor de verdade
  const SAT_MINIMA = 12;

  let alvo = null;                 // elemento que recebe as variáveis
  let analisador = null;
  let timer = null;
  let energiaSuave = 0;
  let dados = null;
  let tocando = true;

  /** Matiz (0-360) a partir da tonalidade, ex.: "C Maj". */
  function matizDaTonalidade(tom) {
    if (!tom) return null;
    const [nota, modo] = tom.split(' ');
    const passo = QUINTAS.indexOf(nota);
    if (passo === -1) return null;

    const base = (passo / 12) * 360;
    // menor puxa pro lado frio; maior, pro quente
    return (base + (modo === 'Min' ? 200 : 20)) % 360;
  }

  /** As cores que MANDAM na capa, uma por região da imagem.
   *
   *  A média de tudo dava um cinza qualquer: uma capa metade vermelha e
   *  metade azul virava roxo lavado. Pegando uma cor dominante por região
   *  (topo, meio, base), a auréola sai com as cores que a pessoa está
   *  vendo, e não com a média delas.
   *
   *  A dominância é por SATURAÇÃO, não por quantidade: um fundo cinza
   *  ocupa mais pixels que o detalhe colorido, mas é o detalhe que dá
   *  identidade à capa. */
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

            // pixel quase preto ou quase branco não tem cor útil — nem
            // pixel CINZA: o matiz dele é lixo (cinza puro dá h = 0, que é
            // vermelho), e era isso que pintava de vermelho a auréola de
            // uma capa em preto e branco
            if (luz < 12 || luz > 92 || sat < SAT_MINIMA) continue;
            const peso = sat * (1 - Math.abs(luz - 55) / 100);
            if (peso > melhorPeso) {
              melhorPeso = peso;
              melhor = { h, s: sat, l: luz };
            }
          }
        }

        if (!melhor) {
          // região sem cor nenhuma (preto e branco): devolve o brilho dela,
          // pra auréola acompanhar a capa mesmo assim
          const luz = total ? somaL / total : 50;
          return { h: null, s: 0, l: luz };
        }
        return melhor;
      });

      return cores;
    } catch (e) {
      // capa vinda de outro domínio suja o canvas; melhor não ter cor do
      // que derrubar a página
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

  /** Cor média da capa, pra auréola nascer da imagem como no YouTube. */
  function matizDaImagem(img) {
    try {
      const lado = 16;   // 16x16 basta: o que interessa é a cor dominante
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
        // pixels quase cinzas não têm matiz útil: entram com peso baixo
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
      // capa praticamente sem cor (P&B): não há matiz a tirar dela
      if ((somaSat / (pixels.length / 4)) * 100 < SAT_MINIMA) return null;
      return matizDeRgb(r / peso, g / peso, b / peso);
    } catch (e) {
      // capa vinda de outro domínio suja o canvas; melhor não ter cor do
      // que derrubar a página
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

  // =====================================================================
  // API
  // =====================================================================

  const estado = {
    paleta: null,      // cores tiradas da capa (ver paletaDaImagem)
    matiz: 220,
    saturacao: 45,
    velocidade: 26,   // segundos por volta da animação
  };

  function aplica() {
    if (!alvo) return;
    alvo.style.setProperty('--amb-hue', estado.matiz.toFixed(0));
    alvo.style.setProperty('--amb-sat', `${estado.saturacao.toFixed(0)}%`);
    alvo.style.setProperty('--amb-speed', `${estado.velocidade.toFixed(0)}s`);

    // Com capa ENVIADA, as três manchas usam as cores dela. Sem, usam o
    // matiz da capa GERADA em três claridades — um só matiz, porque a capa
    // gerada também é de um matiz só (`hsl(H 45% 24%)` -> `hsl(H 25% 9%)`,
    // ver rooms/views.py::_cover_hues).
    //
    // Antes as três giravam 45° e -40° em volta do matiz, e o resultado
    // era um arco-íris atrás de um quadrado liso: numa sala verde a
    // auréola tinha verde, azul e amarelo. Variar a CLARIDADE dá o mesmo
    // movimento sem inventar cor que não está na capa.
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

  /** Define a cor de base a partir do que se sabe da faixa.
   *  `{ key, bpm, coverImg, coverHue }` — todos opcionais.
   *
   *  `coverHue` é o matiz da capa GERADA (o gradiente que a sala ganha
   *  quando ninguém enviou foto). Ele não é uma reserva de último caso:
   *  é uma capa, e capa manda. */
  function definirFaixa({ key, bpm, coverImg, coverHue } = {}) {
    const daTonalidade = matizDaTonalidade(key);
    const temCapa = !!(coverImg && coverImg.complete && coverImg.naturalWidth);

    // A CAPA MANDA. Ela é o que está na tela; a tonalidade entra só como
    // ajuste de saturação e ritmo, não como cor.
    estado.paleta = temCapa ? paletaDaImagem(coverImg) : null;

    const daCapa = temCapa ? matizDaImagem(coverImg) : null;

    // Ordem: foto enviada > capa gerada > tonalidade da música.
    //
    // A capa gerada passou à frente da tonalidade porque ela TAMBÉM é a
    // capa: numa sala nova de capa verde, deixar a tonalidade escolher
    // punha uma auréola roxa atrás de um quadrado verde — e a mesma sala
    // mudava de cor a cada faixa, enquanto a capa ficava parada. Com foto
    // isso nunca acontecia (a foto mandava), e era exatamente a diferença
    // que dava a impressão de que a auréola "só funciona com capa".
    //
    // A tonalidade não some: ela continua mandando na saturação e na
    // velocidade aqui embaixo, que é o que faz a auréola respirar junto
    // com a música sem brigar com o que está na tela.
    let matiz = daCapa != null ? daCapa : coverHue;
    if (matiz == null) matiz = daTonalidade;
    if (matiz == null) matiz = estado.matiz;

    const modoMenor = typeof key === 'string' && key.endsWith('Min');
    const andamento = bpm || 100;

    estado.matiz = matiz;
    // menor puxa a saturação pra baixo (mais sóbrio); andamento rápido
    // puxa pra cima
    estado.saturacao = Math.max(20, Math.min(70,
      34 + (andamento - 100) * 0.18 + (modoMenor ? -8 : 8)));
    // 60 BPM -> volta lenta; 180 BPM -> quase o triplo da velocidade
    estado.velocidade = Math.max(10, Math.min(40, 2400 / andamento));

    aplica();
  }

  /** Caminho mais curto entre dois matizes no círculo — sem isso, ir de
   *  350° a 10° passaria por todo o espectro no meio. */
  function misturaMatiz(a, b, peso) {
    let delta = ((b - a + 540) % 360) - 180;
    return (a + delta * peso + 360) % 360;
  }

  function iniciar(elemento, analyser) {
    alvo = elemento;

    // O matiz da sala já está escrito no elemento pelo servidor (ver
    // room/_cover.html). Lê-lo antes do primeiro `aplica()` é o que evita
    // a piscada: sem isso o estado de fábrica (220, azul) ia pra tela e
    // só era corrigido no quadro seguinte, quando `definirFaixa` chegava.
    const doServidor = parseFloat(elemento?.style.getPropertyValue('--amb-hue'));
    if (!Number.isNaN(doServidor)) estado.matiz = doServidor;

    tocando = true;
    analisador = analyser || null;
    if (analisador) dados = new Uint8Array(analisador.frequencyBinCount);
    aplica();

    clearInterval(timer);
    // `setInterval` e não `requestAnimationFrame`: o fundo muda devagar de
    // propósito, e um laço a 60fps só pra ler o nível gastaria bateria à
    // toa numa coisa que ninguém olha diretamente
    timer = setInterval(passo, INTERVALO_MS);
  }

  /** Pausou: a auréola se apaga aos poucos, em vez de sumir de uma vez.
   *
   *  Quem faz a rampa é o CSS (uma transição de 3s no `opacity`), não um
   *  laço aqui: o navegador interpola na GPU e o desbotamento continua
   *  liso mesmo se a aba estiver ocupada. O laço de energia é DESLIGADO
   *  enquanto isso — se continuasse rodando, escreveria `--amb-glow` por
   *  cima da transição a cada 120 ms e a rampa nunca chegaria ao fim. */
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

    // média só do grave e do médio-grave: é o que se sente como "energia"
    // numa música, e o agudo oscila demais pra servir de base
    const ate = Math.max(1, Math.floor(dados.length * 0.25));
    let soma = 0;
    for (let i = 0; i < ate; i++) soma += dados[i];
    const energia = soma / ate / 255;

    // inércia: sem isso o fundo pisca a cada batida, o que cansa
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

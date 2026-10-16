/* =========================================================================
 * O painel de equalizador — UM só, usado nos dois lugares.
 *
 * Existem dois equalizadores no Sarau, e eles fazem coisas diferentes:
 *
 *   PERSONALIZAR  mexe nos filtros do tocador da sala. É o SEU fone: não
 *                 é salvo em lugar nenhum, não sai da sua máquina e não
 *                 muda o que as outras pessoas ouvem.
 *   STUDIO        mexe na CAMADA selecionada. Vai pro servidor junto da
 *                 faixa e entra dentro do arquivo quando alguém salva.
 *
 * O que eles têm em comum é o painel: espectro ao vivo, curva tirada dos
 * próprios filtros, três bolinhas que se arrastam, a ficha da banda em
 * foco e o bypass. Isso tudo mora AQUI, uma vez.
 *
 * Antes eram duas implementações quase iguais em `equalizer.js` e
 * `room/studio/equalizer.js`. "Quase" é o problema: o arraste livre existia num e não
 * no outro, a ficha só existia num, o bypass só no outro — e toda correção
 * precisava ser feita em dois lugares, o que na prática quer dizer que era
 * feita em um.
 *
 * O QUE NÃO É COMPARTILHADO É O ESTADO. Quem diz de onde vêm os valores e
 * pra onde eles vão é o `fonte` que cada lado passa (ver `criaPainelEq`).
 * Juntar os estados faria o ajuste do seu fone ser gravado dentro da faixa
 * no "Salvar" — dois significados diferentes no mesmo número.
 *
 * Parte da sala (static/js/room/). Os arquivos compartilham escopo e são
 * carregados na ordem definida em rooms/partials/room/_scripts.html — a
 * ordem importa: cada um usa o que os anteriores declararam.
 * ====================================================================== */

// As bandas (`SARAU_EQ_BANDAS`) e o limite de ganho (`SARAU_EQ_DB_LIMITE`) são
// declarados em static/js/audio/player.js: quem monta filtro a partir delas é o
// áudio, dos dois lados, e `player.js` é o arquivo que a sala e a home
// carregam antes de todo o resto. Aqui ficam só as medidas do DESENHO.
const SARAU_EQ_FREQ_MIN = 20;
const SARAU_EQ_FREQ_MAX = 20000;
const SARAU_EQ_DB_PAINEL = 18;     // topo e fundo do desenho
const SARAU_EQ_RAIO = 9;

/** Frequência mostrada como a pessoa lê: "320 Hz", "1 kHz", "3.2 kHz". */
function sarauEqFormataHz(hz) {
  if (hz >= 1000) {
    const k = hz / 1000;
    return `${(Math.round(k * 10) / 10).toString().replace('.0', '')} kHz`;
  }
  return `${Math.round(hz)} Hz`;
}

/**
 * Monta um painel de equalizador em cima de um canvas.
 *
 * `fonte` é o contrato com quem está usando o painel — é ele que diz de
 * onde os números vêm e pra onde vão. Precisa de:
 *
 *   ativo()              o painel ainda está visível? (o laço de desenho
 *                        se desliga sozinho quando isso vira falso)
 *   analisador()         AnalyserNode pro espectro, ou null
 *   resposta(freqs)      a curva em dB, pixel a pixel (vem dos PRÓPRIOS
 *                        filtros, pra o que se vê ser o que se ouve)
 *   ganho(id)            dB da banda
 *   defineGanho(id, db)
 *   freq(id)             Hz da banda
 *   defineFreq(id, hz)
 *   bypass()             está em bypass?
 *   defineBypass(v)
 *   rotulo()             (opcional) texto de apoio embaixo do painel
 *
 * Devolve `{ liga, pinta }`: `liga` começa o laço de desenho (é seguro
 * chamar várias vezes) e `pinta` atualiza só a ficha de texto.
 */
function criaPainelEq({ canvas, ficha, bypass, fonte }) {
  if (!canvas) return { liga() {}, pinta() {} };

  const ctx = canvas.getContext('2d');
  let largura = 0;
  let altura = 0;
  let frequencias = null;
  let rodando = false;
  let arrastando = null;
  let pontos = [];

  // Qual banda a ficha está descrevendo. Muda ao clicar ou arrastar uma
  // bolinha; começa no grave, que é a primeira da esquerda. É de exibição,
  // não de áudio — as três continuam valendo ao mesmo tempo.
  let foco = SARAU_EQ_BANDAS[0].id;

  function ajusta() {
    const escala = window.devicePixelRatio || 1;
    const caixa = canvas.getBoundingClientRect();
    if (!caixa.width) return false;

    largura = Math.round(caixa.width);
    altura = Math.round(caixa.height);
    canvas.width = Math.round(largura * escala);
    canvas.height = Math.round(altura * escala);
    ctx.setTransform(escala, 0, 0, escala, 0, 0);

    // uma frequência por pixel, em escala logarítmica — é assim que se
    // ouve: a distância de 100 a 200 Hz vale a mesma de 1k a 2k
    frequencias = new Float32Array(largura);
    for (let x = 0; x < largura; x++) {
      const t = x / (largura - 1 || 1);
      frequencias[x] = SARAU_EQ_FREQ_MIN * Math.pow(SARAU_EQ_FREQ_MAX / SARAU_EQ_FREQ_MIN, t);
    }
    return true;
  }

  const freqParaX = (hz) => (Math.log(hz / SARAU_EQ_FREQ_MIN)
    / Math.log(SARAU_EQ_FREQ_MAX / SARAU_EQ_FREQ_MIN)) * largura;
  const xParaFreq = (x) => SARAU_EQ_FREQ_MIN
    * Math.pow(SARAU_EQ_FREQ_MAX / SARAU_EQ_FREQ_MIN, Math.max(0, Math.min(1, x / (largura || 1))));
  const dbParaY = (db) => ((SARAU_EQ_DB_PAINEL - db) / (SARAU_EQ_DB_PAINEL * 2)) * altura;
  const yParaDb = (y) => SARAU_EQ_DB_PAINEL - (y / altura) * (SARAU_EQ_DB_PAINEL * 2);

  // Espectro SUAVE: o FFT cru tem uma raia por ~23 Hz, e no agudo (em que
  // o eixo logarítmico espreme centenas de raias num pixel) isso virava um
  // serrilhado de picos finos. Três alisamentos, do mais físico ao mais
  // visual:
  //  1. cada pixel é a MÉDIA das raias de uma faixa de 1/6 de oitava em
  //     volta dele (é assim que analisadores de mixagem desenham);
  //  2. no tempo, o valor persegue o novo com inércia — sobe rápido, desce
  //     devagar —, sem tremer a cada quadro;
  //  3. no espaço, uma média móvel de alguns pixels, e o traço sai em
  //     curvas (quadráticas pelos pontos médios), não em segmentos.
  const OITAVA_DA_MEDIA = 1 / 6;
  const RAIO_DO_ALISAMENTO = 6;          // px
  const PASSO_DO_TRACO = 4;              // px entre pontos da curva
  let espectroSuave = null;
  let somaRaias = null;

  function desenhaEspectro(analisador, dados) {
    analisador.getByteFrequencyData(dados);
    const n = dados.length;
    const hzPorRaia = player.audioContext.sampleRate / 2 / n;

    // soma acumulada: média de qualquer faixa de raias em O(1)
    if (!somaRaias || somaRaias.length !== n + 1) somaRaias = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) somaRaias[i + 1] = somaRaias[i] + dados[i];

    if (!espectroSuave || espectroSuave.length !== largura) espectroSuave = new Float32Array(largura);
    const bruto = new Float32Array(largura);
    const meiaFaixa = Math.pow(2, OITAVA_DA_MEDIA / 2);
    for (let x = 0; x < largura; x++) {
      const f = frequencias[x];
      let de = Math.floor(f / meiaFaixa / hzPorRaia);
      let ate = Math.ceil(f * meiaFaixa / hzPorRaia);
      de = Math.max(0, Math.min(n - 1, de));
      ate = Math.max(de + 1, Math.min(n, ate));
      const alvo = (somaRaias[ate] - somaRaias[de]) / (ate - de) / 255;
      const atual = espectroSuave[x];
      espectroSuave[x] = atual + (alvo - atual) * (alvo > atual ? 0.35 : 0.12);
    }

    // média móvel no espaço
    for (let x = 0; x < largura; x++) {
      let soma = 0;
      let k = 0;
      for (let j = x - RAIO_DO_ALISAMENTO; j <= x + RAIO_DO_ALISAMENTO; j++) {
        if (j < 0 || j >= largura) continue;
        soma += espectroSuave[j];
        k++;
      }
      bruto[x] = k ? soma / k : 0;
    }

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(0, altura);
    const y = (x) => altura - bruto[Math.min(largura - 1, x)] * altura;
    let px = 0;
    let py = y(0);
    ctx.lineTo(px, py);
    for (let x = PASSO_DO_TRACO; x < largura + PASSO_DO_TRACO; x += PASSO_DO_TRACO) {
      const nx = Math.min(x, largura);
      const ny = y(nx);
      ctx.quadraticCurveTo(px, py, (px + nx) / 2, (py + ny) / 2);
      px = nx;
      py = ny;
    }
    ctx.lineTo(largura, py);
    ctx.lineTo(largura, altura);
    ctx.closePath();

    const tinta = ctx.createLinearGradient(0, 0, 0, altura);
    tinta.addColorStop(0, 'rgba(255, 255, 255, 0.20)');
    tinta.addColorStop(1, 'rgba(255, 255, 255, 0.04)');
    ctx.fillStyle = tinta;
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.lineWidth = 1;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.restore();
  }

  function desenhaLinhaZero() {
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([1.5, 6]);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0, dbParaY(0));
    ctx.lineTo(largura, dbParaY(0));
    ctx.stroke();
    ctx.restore();
  }

  function desenhaCurva(resposta, mudo) {
    ctx.save();
    ctx.strokeStyle = mudo ? 'rgba(255, 255, 255, 0.35)' : '#ffffff';
    ctx.lineWidth = 1;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let x = 0; x < largura; x++) {
      const y = dbParaY(resposta[x]);
      if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.restore();
  }

  function desenhaBolinhas(resposta, mudo) {
    pontos = SARAU_EQ_BANDAS.map((banda) => {
      // a bolinha fica ONDE A BANDA ESTÁ, não onde ela nasceu: é isso que
      // dá sentido ao arraste horizontal
      const x = Math.max(0, Math.min(largura - 1, Math.round(freqParaX(fonte.freq(banda.id)))));
      return { id: banda.id, x, y: dbParaY(resposta[x]) };
    });

    ctx.save();
    pontos.forEach((ponto) => {
      // em foco = a que a ficha está descrevendo. Amarela, a mesma cor que
      // o resto do painel usa pra "é isto que está em jogo agora".
      const emFoco = foco === ponto.id;
      const ativa = arrastando === ponto.id;
      ctx.beginPath();
      ctx.arc(ponto.x, ponto.y, SARAU_EQ_RAIO + (ativa ? 2 : 0), 0, Math.PI * 2);
      ctx.fillStyle = mudo
        ? 'rgba(255, 255, 255, 0.4)'
        : (emFoco ? '#fde047' : '#ffffff');
      ctx.fill();
      if (ativa) {
        ctx.strokeStyle = emFoco ? 'rgba(253, 224, 71, 0.35)' : 'rgba(255, 255, 255, 0.35)';
        ctx.lineWidth = 6;
        ctx.stroke();
      }
    });
    ctx.restore();
  }

  /** A ficha da banda em foco: nome do filtro, frequência e ganho.
   *
   *  Sem ela as três bolinhas eram três alturas sem unidade — dava pra
   *  ouvir a diferença, nunca pra repetir o ajuste nem comparar com outra
   *  camada. O Q só aparece no filtro de pico, que é o único onde ele quer
   *  dizer alguma coisa (numa prateleira não há sino pra estreitar). */
  function pinta() {
    if (!ficha) return;
    const banda = sarauEqBanda(foco);
    if (!banda) return;

    const db = fonte.ganho(banda.id) || 0;
    if (ficha.nome) ficha.nome.textContent = banda.rotulo;
    if (ficha.hz) ficha.hz.textContent = sarauEqFormataHz(fonte.freq(banda.id));
    if (ficha.db) {
      // o sinal explícito no positivo: "+3.0" e "-3.0" se leem como par,
      // "3.0" e "-3.0" não
      ficha.db.textContent = `${db > 0 ? '+' : ''}${db.toFixed(1)} dB`;
      ficha.db.classList.toggle('is-ativo', Math.abs(db) >= 0.1);
    }
    if (ficha.q) {
      ficha.q.hidden = !banda.q;
      if (banda.q) ficha.q.textContent = `Q: ${banda.q.toFixed(1)}`;
    }
  }

  function pintaBypass() {
    if (!bypass) return;
    const ligado = !!fonte.bypass();
    bypass.classList.toggle('active', ligado);
    bypass.setAttribute('aria-pressed', String(ligado));
  }

  /** Liga o laço de desenho. Ele sai sozinho quando `fonte.ativo()` vira
   *  falso (modal fechado, outra aba), sem ninguém precisar desligá-lo. */
  function liga() {
    if (rodando) return;
    if (!ajusta()) return;       // ainda invisível: sem caixa pra medir
    rodando = true;

    const dados = new Uint8Array(2048);
    (function desenha() {
      const analisador = fonte.analisador();
      if (!fonte.ativo() || !analisador) {
        rodando = false;
        return;
      }
      requestAnimationFrame(desenha);

      // largura OU altura: no Studio o canvas acompanha a altura do painel,
      // que muda quando a janela cruza um dos tamanhos de tela
      const caixaAtual = canvas.getBoundingClientRect();
      if (Math.round(caixaAtual.width) !== largura
          || Math.round(caixaAtual.height) !== altura) ajusta();

      const mudo = !!fonte.bypass();
      ctx.clearRect(0, 0, largura, altura);
      desenhaEspectro(analisador, dados.subarray(0, analisador.frequencyBinCount));
      desenhaLinhaZero();
      const resposta = fonte.resposta(frequencias);
      desenhaCurva(resposta, mudo);
      desenhaBolinhas(resposta, mudo);
      pinta();
      pintaBypass();
    })();
  }

  // --- arrastar as bolinhas ------------------------------------------
  //
  // A bolinha segue o dedo nos DOIS eixos: a altura vira dB e a horizontal
  // vira a frequência da banda. Presa na vertical, ela era um slider
  // desenhado num gráfico — dava pra dizer "quanto", nunca "onde", e
  // "onde" é metade de equalizar.

  function maisProxima(x, y) {
    let melhor = null;
    let perto = Infinity;
    pontos.forEach((ponto) => {
      const d = Math.hypot(ponto.x - x, ponto.y - y);
      if (d < perto) { perto = d; melhor = ponto; }
    });
    // margem generosa: no toque o dedo cobre a bolinha inteira
    return perto <= SARAU_EQ_RAIO * 3 ? melhor : null;
  }

  function escreve(id, x, y) {
    const banda = sarauEqBanda(id);
    if (!banda) return;
    fonte.defineGanho(id, Math.max(-SARAU_EQ_DB_LIMITE, Math.min(SARAU_EQ_DB_LIMITE, yParaDb(y))));
    fonte.defineFreq(id, Math.round(Math.max(banda.min, Math.min(banda.max, xParaFreq(x)))));
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (fonte.bypass() || !pontos.length) return;
    const caixa = canvas.getBoundingClientRect();
    const alvo = maisProxima(e.clientX - caixa.left, e.clientY - caixa.top);
    if (!alvo) return;
    e.preventDefault();
    arrastando = alvo.id;
    foco = alvo.id;              // a ficha passa a falar desta banda
    pinta();
    canvas.setPointerCapture(e.pointerId);
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!arrastando) return;
    e.preventDefault();
    const caixa = canvas.getBoundingClientRect();
    escreve(arrastando, e.clientX - caixa.left, e.clientY - caixa.top);
  });

  function solta(e) {
    if (!arrastando) return;
    arrastando = null;
    try { canvas.releasePointerCapture(e.pointerId); } catch (err) { /* já solto */ }
  }

  canvas.addEventListener('pointerup', solta);
  canvas.addEventListener('pointercancel', solta);

  // Duplo clique devolve a banda ao lugar de fábrica — nos dois eixos.
  // Zerar só o ganho deixaria a bolinha "zerada" parada numa frequência
  // que ninguém escolheu.
  canvas.addEventListener('dblclick', (e) => {
    if (fonte.bypass()) return;
    const caixa = canvas.getBoundingClientRect();
    const alvo = maisProxima(e.clientX - caixa.left, e.clientY - caixa.top);
    if (!alvo) return;
    const banda = sarauEqBanda(alvo.id);
    fonte.defineGanho(alvo.id, 0);
    if (banda) fonte.defineFreq(alvo.id, banda.hz);
    pinta();
  });

  bypass?.addEventListener('click', () => {
    fonte.defineBypass(!fonte.bypass());
    pintaBypass();
    pinta();
  });

  return { liga, pinta, pintaBypass };
}

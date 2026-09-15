/* =========================================================================
 * Pitch shifter — phase vocoder rodando na thread de áudio.
 * =========================================================================
 *
 * Por que existe
 * -------------
 * `audioEl.playbackRate` muda velocidade E tom juntos, e `preservesPitch`
 * só serve pra ANULAR a mudança de tom que a velocidade causou — não dá
 * pra pedir "mesma velocidade, tom mais alto". Por isso o Pitch da sala
 * ficou tanto tempo como um valor sincronizado sem efeito no áudio.
 *
 * Por que NÃO é uma linha de atraso
 * ---------------------------------
 * A primeira versão usava o truque clássico das duas torneiras que se
 * cruzam (o mesmo dos pedais de oitava). É bem mais curto, mas medindo a
 * saída com senos conhecidos o erro dependia da frequência: +13 cents em
 * 440 Hz e -53 cents em 110 Hz. Além de desafinar, desafinava o grave e o
 * agudo em direções diferentes — o que quebra a relação entre o
 * fundamental e os harmônicos e dá aquele timbre metálico. Numa sala onde
 * as pessoas ajustam o tom pra casar com a própria voz, isso não serve.
 *
 * Como funciona agora
 * -------------------
 * Phase vocoder, o método padrão pra separar tom de duração:
 *
 *  1. o sinal é cortado em janelas de 2048 amostras que se sobrepõem 75%;
 *  2. cada janela vira espectro (FFT). Comparando a fase de uma janela com
 *     a da anterior descobre-se a frequência REAL de cada raia — bem mais
 *     precisa que o "centro" da raia;
 *  3. as raias são remapeadas: a energia da raia k vai pra raia k*razão, e
 *     a frequência real também é multiplicada pela razão;
 *  4. a fase de saída é acumulada a partir dessas frequências (é o que
 *     mantém a forma de onda coerente entre janelas) e a IFFT devolve o
 *     trecho, somado por sobreposição.
 *
 * Resultado: TODAS as frequências sobem na mesma proporção, então a
 * relação harmônica se mantém.
 *
 * Custo: uma FFT de 2048 a cada 512 amostras (~94 por segundo) e 32 ms de
 * latência. Os 32 ms só entram no caminho quando o pitch está diferente de
 * zero — em 0 semitom o player desvia deste nó por completo.
 * ====================================================================== */

const TAMANHO_JANELA = 2048;          // amostras por FFT
const SOBREPOSICAO = 4;               // 4 = 75% de sobreposição
const PASSO = TAMANHO_JANELA / SOBREPOSICAO;
const METADE = TAMANHO_JANELA / 2;
const DOIS_PI = 2 * Math.PI;

// Trava de fase entre as raias de um mesmo pico. Fica numa constante
// porque foi ligada depois de MEDIR a diferença: ver o teste
// jstest/pitch.test.js, que compara a estabilidade do envelope com e sem.
const TRAVA_DE_FASE = true;

/* ---------------------------------------------------------------------
 * FFT complexa in-place (Cooley-Tukey radix-2, iterativa).
 * Dados intercalados: [re0, im0, re1, im1, ...]. `sinal` = -1 analisa,
 * +1 sintetiza.
 * ------------------------------------------------------------------ */
function fft(dados, n, sinal) {
  // reordenação por bits invertidos
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const a = i << 1;
      const b = j << 1;
      let tmp = dados[a]; dados[a] = dados[b]; dados[b] = tmp;
      tmp = dados[a + 1]; dados[a + 1] = dados[b + 1]; dados[b + 1] = tmp;
    }
  }

  for (let tamanho = 2; tamanho <= n; tamanho <<= 1) {
    const metade = tamanho >> 1;
    const angulo = (sinal * DOIS_PI) / tamanho;
    const wRe = Math.cos(angulo);
    const wIm = Math.sin(angulo);

    for (let inicio = 0; inicio < n; inicio += tamanho) {
      let curRe = 1;
      let curIm = 0;
      for (let k = 0; k < metade; k++) {
        const i1 = (inicio + k) << 1;
        const i2 = (inicio + k + metade) << 1;

        const re = dados[i2] * curRe - dados[i2 + 1] * curIm;
        const im = dados[i2] * curIm + dados[i2 + 1] * curRe;

        dados[i2] = dados[i1] - re;
        dados[i2 + 1] = dados[i1 + 1] - im;
        dados[i1] += re;
        dados[i1 + 1] += im;

        const proxRe = curRe * wRe - curIm * wIm;
        curIm = curRe * wIm + curIm * wRe;
        curRe = proxRe;
      }
    }
  }
}

/** Estado do vocoder para UM canal. Esquerda e direita são processadas
 *  independentes, cada uma com sua memória de fase. */
class CanalVocoder {
  constructor() {
    this.entrada = new Float32Array(TAMANHO_JANELA);
    this.saida = new Float32Array(TAMANHO_JANELA);
    this.acumulador = new Float32Array(TAMANHO_JANELA + PASSO);
    this.fftBuf = new Float32Array(TAMANHO_JANELA * 2);

    this.faseAnterior = new Float32Array(METADE + 1);
    this.faseAcumulada = new Float32Array(METADE + 1);
    this.magAnalise = new Float32Array(METADE + 1);
    this.freqAnalise = new Float32Array(METADE + 1);
    this.magSintese = new Float32Array(METADE + 1);
    this.freqSintese = new Float32Array(METADE + 1);
    // a qual pico cada raia pertence (ver TRAVA_DE_FASE)
    this.picoDaRaia = new Int32Array(METADE + 1);
  }
}

class PitchShifterProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{
      name: 'pitchRatio',
      defaultValue: 1,
      minValue: 0.25,   // -24 semitons
      maxValue: 4,      // +24 semitons
      automationRate: 'k-rate',
    }];
  }

  constructor() {
    super();
    this.canais = [];
    this.vivo = true;

    // A saída sai atrasada de uma janela menos um passo: é o tempo que o
    // vocoder precisa pra ter contexto antes de reconstruir.
    this.latencia = TAMANHO_JANELA - PASSO;
    this.cursor = this.latencia;

    this.janela = new Float32Array(TAMANHO_JANELA);
    for (let i = 0; i < TAMANHO_JANELA; i++) {
      // Hann: começa e termina em zero, então as janelas somam sem emenda
      this.janela[i] = 0.5 - 0.5 * Math.cos((DOIS_PI * i) / TAMANHO_JANELA);
    }

    // desvio de fase esperado entre janelas, por raia, quando a frequência
    // é exatamente o centro da raia
    this.faseEsperada = (DOIS_PI * PASSO) / TAMANHO_JANELA;
    // 2 = o dobro aplicado na magnitude durante a análise;
    // 1.5 = quanto as janelas Hann ao quadrado somam com 75% de
    // sobreposição. Sem dividir por esse 3, a saída voltava ~9,5 dB mais
    // alta que a entrada — o pitch virava um botão de volume.
    this.ganho = 2 / (METADE * SOBREPOSICAO * 3);

    this.port.onmessage = (e) => {
      if (e.data === 'stop') this.vivo = false;
    };
  }

  _prepara(quantidade) {
    while (this.canais.length < quantidade) this.canais.push(new CanalVocoder());
  }

  /** Uma janela: analisa, transpõe as raias e ressintetiza. */
  _processaJanela(c, razao) {
    const { fftBuf, faseAnterior, faseAcumulada } = c;
    const { magAnalise, freqAnalise, magSintese, freqSintese } = c;

    // --- análise ------------------------------------------------------
    for (let i = 0; i < TAMANHO_JANELA; i++) {
      fftBuf[i << 1] = c.entrada[i] * this.janela[i];
      fftBuf[(i << 1) + 1] = 0;
    }
    fft(fftBuf, TAMANHO_JANELA, -1);

    for (let k = 0; k <= METADE; k++) {
      const re = fftBuf[k << 1];
      const im = fftBuf[(k << 1) + 1];

      const magnitude = 2 * Math.sqrt(re * re + im * im);
      const fase = Math.atan2(im, re);

      // quanto a fase andou ALÉM do esperado revela a frequência real da
      // raia — é isso que dá precisão de fração de raia
      let delta = fase - faseAnterior[k];
      faseAnterior[k] = fase;
      delta -= k * this.faseEsperada;

      // traz a diferença de volta pra faixa [-pi, pi]
      delta -= DOIS_PI * Math.round(delta / DOIS_PI);

      magAnalise[k] = magnitude;
      freqAnalise[k] = k + (SOBREPOSICAO * delta) / DOIS_PI;   // raia "verdadeira"
    }

    // --- transposição -------------------------------------------------
    //
    // O mapeamento é feito ao CONTRÁRIO — pra cada raia de destino, de
    // onde ela vem — em vez de empurrar cada raia de origem pro seu
    // destino arredondado. Empurrando, um seno de 440 Hz (que cai entre
    // raias e ocupa três delas) tinha a energia espalhada em raias não
    // vizinhas, deixavam-se buracos no meio, e o resultado perdia quase
    // 8 dB de volume ao transpor. Puxando com interpolação, o formato do
    // pico é preservado e o volume se mantém.
    for (let j = 0; j <= METADE; j++) {
      const origem = j / razao;
      const k0 = Math.floor(origem);

      if (k0 < 0 || k0 > METADE) {
        magSintese[j] = 0;
        freqSintese[j] = 0;
        continue;
      }

      const k1 = Math.min(k0 + 1, METADE);
      const frac = origem - k0;

      // COMPENSAÇÃO_VOLUME: transpor estica ou comprime o pico no eixo
      // das raias, e com isso o volume subia ao agudo e caía ao grave (-4,7
      // dB numa oitava abaixo). O expoente -0,25 foi escolhido medindo
      // senos de 110 a 1000 Hz em toda a faixa do controle: mantém tudo
      // dentro de ~3 dB. Em material real, que é de banda larga, a variação
      // é bem menor que num seno puro.
      const compensacao = Math.pow(razao, -0.25);
      magSintese[j] = (magAnalise[k0] + (magAnalise[k1] - magAnalise[k0]) * frac) * compensacao;
      const freq = freqAnalise[k0] + (freqAnalise[k1] - freqAnalise[k0]) * frac;
      freqSintese[j] = freq * razao;
    }

    // --- síntese ------------------------------------------------------
    //
    // TRAVA DE FASE.
    //
    // Um vocoder ingênuo acumula a fase de cada raia por conta própria. O
    // problema: uma nota não ocupa UMA raia — ela ocupa um pico com três
    // ou quatro raias em volta, e num sinal real essas raias andam juntas.
    // Deixando cada uma seguir sozinha, elas se desencontram e o som ganha
    // aquele halo de reverb metálico (o "phasiness" clássico).
    //
    // A correção (Puckette, 1995): só as raias de PICO acumulam fase. As
    // vizinhas recebem a fase do pico ao qual pertencem, e assim o pacote
    // inteiro continua rígido de uma janela pra outra.
    if (TRAVA_DE_FASE) {
      // acha os picos: raia mais alta que as duas vizinhas de cada lado
      // (duas, e não uma, pra não confundir ondulação do ruído com pico)
      let ultimoPico = 0;
      for (let k = 0; k <= METADE; k++) {
        const m = magSintese[k];
        const ehPico = m > (magSintese[k - 1] || 0) && m > (magSintese[k + 1] || 0)
          && m > (magSintese[k - 2] || 0) && m > (magSintese[k + 2] || 0);
        if (ehPico) ultimoPico = k;
        c.picoDaRaia[k] = ultimoPico;
      }

      // segunda passada, de trás pra frente: cada raia fica com o pico
      // MAIS PRÓXIMO, e não com o último que apareceu antes dela
      let proximoPico = c.picoDaRaia[METADE];
      for (let k = METADE; k >= 0; k--) {
        const anterior = c.picoDaRaia[k];
        if (magSintese[k] > 0 && k === anterior) proximoPico = k;
        c.picoDaRaia[k] = (Math.abs(k - anterior) <= Math.abs(k - proximoPico))
          ? anterior : proximoPico;
      }
    }

    for (let k = 0; k <= METADE; k++) {
      const magnitude = magSintese[k];
      const pico = TRAVA_DE_FASE ? c.picoDaRaia[k] : k;

      if (!TRAVA_DE_FASE || pico === k) {
        // a fase é ACUMULADA a partir da frequência: é o que mantém a onda
        // coerente de uma janela pra outra (sem isso vira chiado)
        let avanco = freqSintese[k] - k;
        avanco = (DOIS_PI * avanco) / SOBREPOSICAO;
        avanco += k * this.faseEsperada;
        faseAcumulada[k] += avanco;
      }

      const fase = TRAVA_DE_FASE ? faseAcumulada[pico] : faseAcumulada[k];
      fftBuf[k << 1] = magnitude * Math.cos(fase);
      fftBuf[(k << 1) + 1] = magnitude * Math.sin(fase);
    }

    // espelho conjugado: o sinal é real, então a metade de cima do
    // espectro é determinada pela de baixo
    for (let k = METADE + 1; k < TAMANHO_JANELA; k++) {
      fftBuf[k << 1] = fftBuf[(TAMANHO_JANELA - k) << 1];
      fftBuf[(k << 1) + 1] = -fftBuf[((TAMANHO_JANELA - k) << 1) + 1];
    }

    fft(fftBuf, TAMANHO_JANELA, 1);

    for (let i = 0; i < TAMANHO_JANELA; i++) {
      c.acumulador[i] += this.janela[i] * fftBuf[i << 1] * this.ganho;
    }
    for (let i = 0; i < PASSO; i++) c.saida[i] = c.acumulador[i];

    c.acumulador.copyWithin(0, PASSO);
    c.acumulador.fill(0, TAMANHO_JANELA);
    c.entrada.copyWithin(0, PASSO);
  }

  process(inputs, outputs, parametros) {
    if (!this.vivo) return false;

    const entrada = inputs[0];
    const saida = outputs[0];
    if (!saida || saida.length === 0) return true;

    // sem entrada (faixa pausada ou ainda carregando): silêncio, mas o
    // processor continua vivo esperando o áudio voltar
    if (!entrada || entrada.length === 0 || !entrada[0] || entrada[0].length === 0) {
      for (let c = 0; c < saida.length; c++) saida[c].fill(0);
      return true;
    }

    const quantidade = Math.min(entrada.length, saida.length);
    this._prepara(quantidade);

    const razao = parametros.pitchRatio[0];
    const amostras = saida[0].length;
    let cursor = this.cursor;

    for (let i = 0; i < amostras; i++) {
      for (let ch = 0; ch < quantidade; ch++) {
        const c = this.canais[ch];
        c.entrada[cursor] = entrada[ch][i];
        saida[ch][i] = c.saida[cursor - this.latencia];
      }

      cursor++;
      if (cursor >= TAMANHO_JANELA) {
        cursor = this.latencia;
        for (let ch = 0; ch < quantidade; ch++) {
          this._processaJanela(this.canais[ch], razao);
        }
      }
    }

    // canais que a entrada não tem (mono tocando em saída estéreo)
    for (let ch = quantidade; ch < saida.length; ch++) saida[ch].set(saida[0]);

    this.cursor = cursor;
    return true;
  }
}

registerProcessor('sarau-pitch-shifter', PitchShifterProcessor);

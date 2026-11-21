const TAMANHO_JANELA = 2048;
const SOBREPOSICAO = 4;
const PASSO = TAMANHO_JANELA / SOBREPOSICAO;
const METADE = TAMANHO_JANELA / 2;
const DOIS_PI = 2 * Math.PI;

const TRAVA_DE_FASE = true;

function fft(dados, n, sinal) {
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
    this.picoDaRaia = new Int32Array(METADE + 1);
  }
}

class PitchShifterProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{
      name: 'pitchRatio',
      defaultValue: 1,
      minValue: 0.25,
      maxValue: 4,
      automationRate: 'k-rate',
    }];
  }

  constructor() {
    super();
    this.canais = [];
    this.vivo = true;

    this.latencia = TAMANHO_JANELA - PASSO;
    this.cursor = this.latencia;

    this.janela = new Float32Array(TAMANHO_JANELA);
    for (let i = 0; i < TAMANHO_JANELA; i++) {
      this.janela[i] = 0.5 - 0.5 * Math.cos((DOIS_PI * i) / TAMANHO_JANELA);
    }

    this.faseEsperada = (DOIS_PI * PASSO) / TAMANHO_JANELA;
    this.ganho = 2 / (METADE * SOBREPOSICAO * 3);

    this.port.onmessage = (e) => {
      if (e.data === 'stop') this.vivo = false;
    };
  }

  _prepara(quantidade) {
    while (this.canais.length < quantidade) this.canais.push(new CanalVocoder());
  }

  _processaJanela(c, razao) {
    const { fftBuf, faseAnterior, faseAcumulada } = c;
    const { magAnalise, freqAnalise, magSintese, freqSintese } = c;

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

      let delta = fase - faseAnterior[k];
      faseAnterior[k] = fase;
      delta -= k * this.faseEsperada;

      delta -= DOIS_PI * Math.round(delta / DOIS_PI);

      magAnalise[k] = magnitude;
      freqAnalise[k] = k + (SOBREPOSICAO * delta) / DOIS_PI;
    }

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

      const compensacao = Math.pow(razao, -0.25);
      magSintese[j] = (magAnalise[k0] + (magAnalise[k1] - magAnalise[k0]) * frac) * compensacao;
      const freq = freqAnalise[k0] + (freqAnalise[k1] - freqAnalise[k0]) * frac;
      freqSintese[j] = freq * razao;
    }

    if (TRAVA_DE_FASE) {
      let ultimoPico = 0;
      for (let k = 0; k <= METADE; k++) {
        const m = magSintese[k];
        const ehPico = m > (magSintese[k - 1] || 0) && m > (magSintese[k + 1] || 0)
          && m > (magSintese[k - 2] || 0) && m > (magSintese[k + 2] || 0);
        if (ehPico) ultimoPico = k;
        c.picoDaRaia[k] = ultimoPico;
      }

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
        let avanco = freqSintese[k] - k;
        avanco = (DOIS_PI * avanco) / SOBREPOSICAO;
        avanco += k * this.faseEsperada;
        faseAcumulada[k] += avanco;
      }

      const fase = TRAVA_DE_FASE ? faseAcumulada[pico] : faseAcumulada[k];
      fftBuf[k << 1] = magnitude * Math.cos(fase);
      fftBuf[(k << 1) + 1] = magnitude * Math.sin(fase);
    }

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

    for (let ch = quantidade; ch < saida.length; ch++) saida[ch].set(saida[0]);

    this.cursor = cursor;
    return true;
  }
}

registerProcessor('sarau-pitch-shifter', PitchShifterProcessor);

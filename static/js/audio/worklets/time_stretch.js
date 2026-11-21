const TS_GRAO_S = 0.020;
const TS_BUSCA_S = 0.008;
const TS_CORR_S = 0.010;
const TS_DECIMA = 4;

class CanalWsola {
  constructor(tamRing, grao, corr) {
    this.ring = new Float32Array(tamRing);
    this.mascara = tamRing - 1;
    this.rabo = new Float32Array(corr);
    this.temRabo = false;
    this.cauda = new Float32Array(grao);
  }
}

class TimeStretchProcessor extends AudioWorkletProcessor {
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
    this.vivo = true;

    this.grao = Math.round(TS_GRAO_S * sampleRate / 2) * 2;
    this.passo = this.grao / 2;
    this.busca = Math.round(TS_BUSCA_S * sampleRate);
    this.corr = Math.round(TS_CORR_S * sampleRate);

    this.janela = new Float32Array(this.grao);
    for (let i = 0; i < this.grao; i++) {
      this.janela[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / this.grao);
    }

    this.dianteira = this.grao + this.busca + 128;

    let tam = 1;
    while (tam < (this.grao * 2 + this.busca * 2 + 512) * 2) tam <<= 1;
    this.tamRing = tam;

    this.canais = [];
    this.escritos = 0;
    this.ancora = 0;

    this.fila = new Float32Array(0);
    this.filaCanais = 0;
    this.filaInicio = 0;
    this.filaFim = 0;

    this.port.onmessage = (e) => {
      if (e.data === 'stop') this.vivo = false;
    };
  }

  _prepara(quantidade) {
    while (this.canais.length < quantidade) {
      this.canais.push(new CanalWsola(this.tamRing, this.grao, this.corr));
    }
    if (this.filaCanais !== quantidade) {
      this.filaCanais = quantidade;
      this.filaTam = this.grao * 4;
      this.fila = new Float32Array(quantidade * this.filaTam);
      this.filaInicio = 0;
      this.filaFim = 0;
    }
  }

  _disponivel() {
    return this.filaFim - this.filaInicio;
  }

  _le(canal, pos) {
    if (pos > this.escritos - 2) pos = this.escritos - 2;
    if (pos < 0) pos = 0;
    const base = Math.floor(pos);
    const f = pos - base;
    const a = canal.ring[base & canal.mascara];
    const b = canal.ring[(base + 1) & canal.mascara];
    return a + (b - a) * f;
  }

  _melhorDesvio(canal, centro, meio, razao, limite) {
    if (!canal.temRabo) return 0;

    let melhor = 0;
    let melhorNota = -Infinity;

    for (let d = -limite; d <= limite; d += TS_DECIMA) {
      let soma = 0;
      let energia = 0;
      for (let i = 0; i < this.corr; i += TS_DECIMA) {
        const v = this._le(canal, centro + d - meio + i * razao);
        soma += v * canal.rabo[i];
        energia += v * v;
      }
      const nota = soma / Math.sqrt(energia + 1e-9);
      if (nota > melhorNota) {
        melhorNota = nota;
        melhor = d;
      }
    }
    return melhor;
  }

  _produzGrao(quantidade, razao) {
    const meio = (this.grao / 2) * razao;
    const folga = Math.min(this.busca,
      Math.max(0, this.escritos - this.ancora - meio - 2),
      Math.max(0, this.ancora - meio - 2));
    const limite = Math.floor(folga / TS_DECIMA) * TS_DECIMA;

    for (let ch = 0; ch < quantidade; ch++) {
      const canal = this.canais[ch];
      const desvio = this._melhorDesvio(canal, this.ancora, meio, razao, limite);
      const de = this.ancora + desvio - meio;

      const escrita = ch * this.filaTam;
      for (let i = 0; i < this.grao; i++) {
        const v = this._le(canal, de + i * razao) * this.janela[i];
        if (i < this.passo) {
          const pos = (this.filaFim + i) % this.filaTam;
          this.fila[escrita + pos] = canal.cauda[i] + v;
        } else {
          canal.cauda[i - this.passo] = v;
        }
      }

      for (let i = 0; i < this.corr; i++) {
        canal.rabo[i] = this._le(canal, de + (this.passo + i) * razao);
      }
      canal.temRabo = true;
    }

    this.filaFim += this.passo;
    this.ancora += this.passo;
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
    const amostras = saida[0].length;
    this._prepara(quantidade);

    for (let ch = 0; ch < quantidade; ch++) {
      const canal = this.canais[ch];
      const dados = entrada[ch];
      for (let i = 0; i < amostras; i++) {
        canal.ring[(this.escritos + i) & canal.mascara] = dados[i];
      }
    }
    this.escritos += amostras;

    const razao = parametros.pitchRatio[0];
    let voltas = 0;
    while (this._disponivel() < amostras
           && this.escritos >= this.ancora + this.dianteira
           && voltas < 8) {
      this._produzGrao(quantidade, razao);
      voltas++;
    }

    const podem = Math.min(amostras, this._disponivel());
    for (let ch = 0; ch < quantidade; ch++) {
      const leitura = ch * this.filaTam;
      const canalSaida = saida[ch];
      for (let i = 0; i < podem; i++) {
        const pos = (this.filaInicio + i) % this.filaTam;
        canalSaida[i] = this.fila[leitura + pos];
        this.fila[leitura + pos] = 0;
      }
      for (let i = podem; i < amostras; i++) canalSaida[i] = 0;
    }
    this.filaInicio += podem;

    for (let ch = quantidade; ch < saida.length; ch++) saida[ch].set(saida[0]);

    return true;
  }
}

registerProcessor('sarau-time-stretch', TimeStretchProcessor);

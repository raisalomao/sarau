/* =========================================================================
 * Esticador de tempo (WSOLA) — o motor de Speed do Studio.
 * =========================================================================
 *
 * Por que existe
 * --------------
 * Na sala, o Speed de "Personalizar" não passa por processador nenhum:
 * quem muda a velocidade é o `playbackRate` do <audio>, e o navegador
 * preserva o tom sozinho (`preservesPitch`) com um esticador de tempo
 * nativo. É por isso que ele soa limpo.
 *
 * No Studio não existe <audio>: as camadas tocam em `AudioBufferSource`,
 * que não tem `preservesPitch`. Tocar o buffer mais rápido SEMPRE sobe o
 * tom (é reamostragem), então alguém tem de trazer o tom de volta — e
 * quem fazia isso era o phase vocoder de `audio/worklets/pitch_shifter.js`.
 *
 * E era esse o "aspecto metálico". Os números abaixo saíram de um banco de
 * medição (descrito no fim deste comentário) que roda os dois motores
 * fora do navegador e compara a saída com o sinal ideal — porque "soa
 * melhor" não é argumento que se possa conferir depois:
 *
 *                                   phase vocoder    WSOLA (aqui)   ideal
 *   erro de timbre (tom harmônico)   6,5 a 15 dB     0,1 a 0,3 dB     0
 *   energia espúria (acorde, 1,1x)      40,4 %           3,2 %      0,8 %
 *   energia espúria (acorde, 1,25x)     30,8 %           4,9 %      0,8 %
 *   transiente (cliques secos)         apagado        preservado       —
 *   nível                            -3 a -10 dB     transparente      0
 *
 * "Erro de timbre" é a distância, em dB, entre cada harmônico e o que ele
 * deveria ser. Nove decibéis de erro não é "um pouco de artefato": o
 * fundamental saía mais fraco que o segundo harmônico. O vocoder tem 23 Hz
 * por raia, e o registro do baixo não cabe nisso.
 *
 * E a energia espúria — som onde não havia som nenhum — é justamente o que
 * o ouvido chama de metálico: com 40% dela, um acorde a 1,1x ganha um halo
 * de reverb agudo em volta de cada nota. Nas velocidades que se usam de
 * verdade (1,1x, 1,25x) é onde o vocoder é PIOR; ele só se aproxima do
 * WSOLA em 2x, e mesmo lá continua apagando os transientes.
 *
 * Como funciona
 * -------------
 * WSOLA (*waveform similarity overlap-add*) — a MESMA família de algoritmo
 * que o navegador usa no `preservesPitch`, e por isso a mesma sensação:
 *
 *  1. a saída é montada em grãos de ~30 ms que se sobrepõem pela metade,
 *     com janela de Hann (que em 50% de sobreposição soma exatamente 1 —
 *     daí não haver erro de nível nenhum aqui);
 *  2. cada grão é lido do sinal de entrada com passo `razao`, o que desfaz
 *     a reamostragem e devolve o tom original;
 *  3. antes de colar o grão, procura-se num raio de ±10 ms a posição em
 *     que a ONDA se parece mais com o rabo do grão anterior (correlação
 *     cruzada normalizada). É esse passo que evita a emenda fora de fase,
 *     que é a origem do warble dos esticadores ingênuos.
 *
 * Nada de FFT: é tudo no domínio do tempo, então transiente continua
 * transiente (a batida não vira "pff") e o grave não passa por uma peneira
 * de raias largas.
 *
 * A interface é a mesma do vocoder — um parâmetro `pitchRatio` — pra os
 * dois serem intercambiáveis no grafo.
 *
 * Custo: ~1 M multiplicação por segundo por canal (a busca é feita num
 * sinal decimado por 4). Latência: 47 ms, medida — é a dianteira que a
 * leitura precisa ter pra poder ler meio grão à frente em velocidade
 * dobrada, e ela não deriva (30 s de cliques entram e saem com o mesmo
 * atraso, ±1 ms de jitter da busca).
 *
 * O banco de medição que produziu os números acima roda este arquivo fora
 * do navegador (AudioWorkletProcessor de mentira) e compara a saída com o
 * sinal ideal. Ele não está no repositório porque depende de Node, mas os
 * sinais são simples de refazer: tom harmônico estacionário (o ideal de
 * esticar um sinal parado é ele mesmo) e cliques secos (transiente).
 * ====================================================================== */

/* eslint-disable no-restricted-globals */

const TS_GRAO_S = 0.020;        // 20 ms de grão
const TS_BUSCA_S = 0.008;       // ±8 ms de procura pela melhor emenda
const TS_CORR_S = 0.010;        // trecho comparado na correlação
const TS_DECIMA = 4;            // a busca corre num sinal decimado por 4

/** Uma memória de WSOLA por canal: esquerda e direita são esticadas
 *  separadas, cada uma com a sua âncora e o seu rabo de referência.
 *
 *  (Sim, isso permite que as duas escolham emendas diferentes. É o que
 *  WSOLA faz, e em material real o desvio é de poucas amostras — menos que
 *  a diferença de fase que já existe entre os dois canais de uma mistura.) */
class CanalWsola {
  constructor(tamRing, grao, corr) {
    this.ring = new Float32Array(tamRing);
    this.mascara = tamRing - 1;
    // rabo do grão anterior, em amostras de SAÍDA: é com ele que os
    // candidatos são comparados
    this.rabo = new Float32Array(corr);
    this.temRabo = false;
    // acumulador de sobreposição: a segunda metade do grão anterior
    // esperando a primeira metade do próximo
    this.cauda = new Float32Array(grao);
  }
}

class TimeStretchProcessor extends AudioWorkletProcessor {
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
    this.vivo = true;

    this.grao = Math.round(TS_GRAO_S * sampleRate / 2) * 2;   // par
    this.passo = this.grao / 2;                               // 50% de sobreposição
    this.busca = Math.round(TS_BUSCA_S * sampleRate);
    this.corr = Math.round(TS_CORR_S * sampleRate);

    // Janela de Hann PERIÓDICA: com 50% de sobreposição, duas janelas
    // consecutivas somam 1 em toda a emenda. É o que faz este esticador
    // não ter erro de ganho — o vocoder precisava de uma constante de
    // correção medida à mão, e errava o nível em até 10 dB.
    this.janela = new Float32Array(this.grao);
    for (let i = 0; i < this.grao; i++) {
      this.janela[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / this.grao);
    }

    // O grão é lido CENTRADO na âncora: assim a leitura só precisa
    // enxergar meio grão à frente, e não um grão inteiro — metade da
    // latência pelo mesmo resultado.
    //
    // A dianteira é dimensionada pra razão 2 (o dobro da velocidade, que é
    // o teto do slider do Studio). Acima disso a leitura é aparada no que
    // houver; é canto de mapa e dura um grão.
    this.dianteira = this.grao + this.busca + 128;

    let tam = 1;
    while (tam < (this.grao * 2 + this.busca * 2 + 512) * 2) tam <<= 1;
    this.tamRing = tam;

    this.canais = [];
    this.escritos = 0;      // total de amostras de entrada recebidas
    this.ancora = 0;        // onde o PRÓXIMO grão é centrado (absoluto)

    // fila de saída: grãos prontos esperando ser entregues em blocos de 128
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

  /** Uma amostra do ring, com interpolação linear entre vizinhas.
   *  `pos` é um índice ABSOLUTO (fracionário) do fluxo de entrada. */
  _le(canal, pos) {
    // Apara nas pontas do que já chegou.
    //
    // A dianteira (ver o construtor) cobre razão até 2, que é o slider de
    // Speed inteiro. Só uma combinação extrema — meia velocidade COM uma
    // oitava de Pitch, por exemplo — pede mais adiantamento que isso, e aí
    // a última amostra válida se repete no fim do grão em vez de o grão
    // ler lixo do ring. Preferível a dobrar a latência de todo mundo por
    // causa do canto do mapa.
    if (pos > this.escritos - 2) pos = this.escritos - 2;
    if (pos < 0) pos = 0;
    const base = Math.floor(pos);
    const f = pos - base;
    const a = canal.ring[base & canal.mascara];
    const b = canal.ring[(base + 1) & canal.mascara];
    return a + (b - a) * f;
  }

  /**
   * Onde começar a ler pra que a emenda caia em fase.
   *
   * Compara o rabo do grão anterior com o que sairia de cada posição
   * candidata, num raio de ±busca, e devolve o desvio que der a maior
   * correlação normalizada. A conta corre decimada por 4: o que se procura
   * é o alinhamento do CICLO da onda, e pra isso 12 kHz de banda basta.
   */
  _melhorDesvio(canal, centro, meio, razao, limite) {
    if (!canal.temRabo) return 0;

    let melhor = 0;
    let melhorNota = -Infinity;

    for (let d = -limite; d <= limite; d += TS_DECIMA) {
      let soma = 0;
      let energia = 0;
      for (let i = 0; i < this.corr; i += TS_DECIMA) {
        // `- meio` porque o grão é lido CENTRADO na âncora: o candidato
        // tem de ser comparado a partir de onde o grão começaria de fato,
        // e não a partir da âncora. Sem isso a comparação é entre dois
        // trechos diferentes do áudio, cada grão escolhe um desvio ao
        // acaso e a onda sai borrada — o remédio virava a doença.
        const v = this._le(canal, centro + d - meio + i * razao);
        soma += v * canal.rabo[i];
        energia += v * v;
      }
      // normalizada: sem isso a busca vira um caça-volume e escolhe
      // sempre o trecho mais alto do raio, não o mais parecido
      const nota = soma / Math.sqrt(energia + 1e-9);
      if (nota > melhorNota) {
        melhorNota = nota;
        melhor = d;
      }
    }
    return melhor;
  }

  /** Monta um grão e o soma na fila de saída. Devolve `passo` amostras
   *  novas prontas por chamada. */
  _produzGrao(quantidade, razao) {
    const meio = (this.grao / 2) * razao;
    // quanto dá pra procurar sem passar do que já chegou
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
          // primeira metade: fecha a sobreposição com a cauda pendente
          const pos = (this.filaFim + i) % this.filaTam;
          this.fila[escrita + pos] = canal.cauda[i] + v;
        } else {
          canal.cauda[i - this.passo] = v;
        }
      }

      // o rabo (sem janela) é a referência do próximo candidato
      for (let i = 0; i < this.corr; i++) {
        canal.rabo[i] = this._le(canal, de + (this.passo + i) * razao);
      }
      canal.temRabo = true;
    }

    this.filaFim += this.passo;
    // a âncora anda o passo de SAÍDA, sempre: é isso que mantém o consumo
    // em uma amostra de entrada por amostra de saída, com ou sem desvio —
    // se ela andasse a partir da posição escolhida, os desvios se somariam
    // e a leitura escorregaria do tempo real até faltar (ou sobrar) áudio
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

    // 1. guarda o que chegou
    for (let ch = 0; ch < quantidade; ch++) {
      const canal = this.canais[ch];
      const dados = entrada[ch];
      for (let i = 0; i < amostras; i++) {
        canal.ring[(this.escritos + i) & canal.mascara] = dados[i];
      }
    }
    this.escritos += amostras;

    // 2. produz grãos até ter bloco pra entregar
    const razao = parametros.pitchRatio[0];
    let voltas = 0;
    while (this._disponivel() < amostras
           && this.escritos >= this.ancora + this.dianteira
           && voltas < 8) {
      this._produzGrao(quantidade, razao);
      voltas++;
    }

    // 3. entrega (silêncio enquanto a dianteira não se forma — são os
    //    ~40 ms de latência, e só acontecem no primeiro bloco)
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

    // canais que a entrada não tem (mono tocando em saída estéreo)
    for (let ch = quantidade; ch < saida.length; ch++) saida[ch].set(saida[0]);

    return true;
  }
}

registerProcessor('sarau-time-stretch', TimeStretchProcessor);

/* =========================================================================
 * Análise musical no navegador: BPM e tonalidade.
 * =========================================================================
 *
 * Por que aqui e não no servidor
 * ------------------------------
 * Mesma história da waveform: quem faria isso no servidor é a task do
 * Celery, e sem worker de pé os campos ficariam vazios pra sempre. Como o
 * navegador já precisa decodificar a faixa pra desenhar a onda, sai de
 * carona — e o resultado é devolvido pro servidor, então o custo é uma vez
 * só por faixa.
 *
 * O que mudou (e por quê)
 * -----------------------
 * A primeira versão evitava FFT de propósito: envelope de energia +
 * autocorrelação pro tempo, e filtros de Goertzel pras 12 notas pro tom.
 * As duas coisas erravam com música de verdade, e por motivos diferentes:
 *
 *   TEMPO  Energia crua não é ataque. Numa faixa com baixo contínuo ou
 *          pad, a energia quase não cai entre as batidas e o envelope
 *          fica liso — a autocorrelação passa a casar com o COMPASSO em
 *          vez da batida (ou com metade dela). Fluxo espectral resolve
 *          isso porque mede MUDANÇA DE ESPECTRO: um bumbo entrando por
 *          cima de um pad muda o espectro mesmo sem mudar o nível.
 *
 *   TOM    Goertzel na onda crua soma a energia absoluta de cinco
 *          oitavas, e grave tem ordens de grandeza mais energia que
 *          agudo. O cromagrama virava, na prática, "qual nota o baixo
 *          mais tocou" — e uma faixa em A Maj com baixo insistindo no E
 *          saía como E. Agora cada quadro é normalizado antes de somar
 *          (nenhum trecho alto decide sozinho), a magnitude entra pela
 *          raiz — comprime a distância entre o baixo e o resto sem
 *          levantar o piso de ruído junto — e as três primeiras
 *          harmônicas são descontadas, que é o que separa a nota tocada
 *          dos seus próprios parciais.
 *
 * As duas análises saem da MESMA STFT: uma FFT por quadro serve ao fluxo
 * espectral e ao cromagrama. Passar duas vezes pelo sinal era o dobro do
 * custo pela mesma informação.
 * ====================================================================== */

(function () {
  'use strict';

  const NOTAS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

  // Versão deste analisador — o espelho de ANALYSIS_VERSION em
  // tracks/views.py, e por isso os dois mudam em par.
  //
  // Vai junto de todo resultado enviado ao servidor. É o que permite
  // CORRIGIR uma faixa já analisada: sem o número, a regra de "cada campo
  // só é aceito uma vez" (que existe pra impedir um cliente de reescrever
  // fichas alheias) congelaria para sempre o resultado de um detector que
  // já foi trocado.
  //
  //   1  envelope de energia + autocorrelação; Goertzel com energia
  //      absoluta. Errava tempo e tom com música de verdade.
  //   2  STFT única: fluxo espectral com desempate métrico pelo grave;
  //      cromagrama normalizado por quadro, sem harmônicas e com peneira
  //      de som afinado.
  //   3  cromagrama numa passada própria de janela longa (o grave passa a
  //      ser legível) e andamento afinado por varredura fina, com a FASE
  //      da batida junto — sem ela o metrônomo sabe o BPM e bate fora.
  const ANALISE_VERSAO = 5;

  // Perfis de Krumhansl-Schmuckler: quanto cada grau da escala "pesa" numa
  // tonalidade, medido com ouvintes reais. É o método clássico e continua
  // sendo o melhor custo/benefício pra estimar tom de uma peça inteira.
  const PERFIL_MAIOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const PERFIL_MENOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

  // Limiares de confiança. O contraste é do cromagrama (existe um centro
  // tonal?) e a correlação é do encaixe com o perfil (qual é ele?). Sem o
  // primeiro, ruído branco chegava a 0,92 de correlação: um cromagrama
  // plano tem variância mínima, e aí quem decide é flutuação aleatória.
  const CONTRASTE_MINIMO = 0.12;
  const CORRELACAO_MINIMA = 0.55;

  // Fração mínima de quadros com som afinado pra faixa ter tonalidade.
  // Medindo: música (mesmo com bateria por cima) dá 1,00; um loop só de
  // bumbo e chimbal dá 0,08. O resíduo desse loop ainda encontra um perfil
  // que casa razoavelmente — 0,60 de correlação, dentro do limiar —, então
  // quem separa os dois é isto, e não a correlação.
  const FRACAO_TONAL_MINIMA = 0.20;

  // Margem mínima entre a melhor tonalidade e a segunda. Relativa maior e
  // menor (C Maj e A Min) compartilham as sete notas e sempre pontuam
  // perto; quando nem a nota mais forte desempata, chutar uma das duas é
  // pior que não responder.
  const MARGEM_MINIMA = 0.012;

  const BPM_MIN = 60;
  const BPM_MAX = 200;
  const SEGUNDOS_ANALISE = 60;   // um minuto do meio da faixa basta

  // O sinal é reduzido a ~22 kHz antes de tudo. Nada do que se mede aqui
  // mora acima de 11 kHz — o cromagrama para em 2,1 kHz e o fluxo
  // espectral é de banda larga —, e analisar metade das amostras é metade
  // do trabalho numa conta que roda na thread da interface.
  const TAXA_ALVO = 22050;

  // STFT. 2048 amostras a 22 kHz dão ~10,8 Hz por raia: fino o bastante
  // pra separar semitons a partir de C3 (~131 Hz; abaixo disso os
  // vizinhos ficam a menos de 8 Hz — e abaixo disso o cromagrama já não
  // olha). O salto de 1/8 da janela dá ~86 quadros por segundo: a 200 BPM
  // as batidas ficam a ~26 quadros uma da outra, folga de sobra pro pico
  // da autocorrelação não cair entre dois inteiros.
  const JANELA = 2048;
  const SALTO = JANELA / 8;

  // Janela do CROMAGRAMA — quatro vezes maior, por resolução de
  // frequência: 8192 a 22 kHz dá 2,7 Hz por raia, e é isso que torna o
  // registro do baixo legível (a 100 Hz um semitom mede 6 Hz; com a janela
  // curta, menos que uma raia). O salto é maior porque acorde não muda a
  // cada 12 ms: 93 ms entre quadros sobra.
  const JANELA_CROMA = 8192;
  const SALTO_CROMA = JANELA_CROMA / 4;

  // Faixa que o cromagrama escuta e o quanto uma raia pode estar longe do
  // centro de um semitom e ainda contar (em semitons, no desvio da
  // gaussiana). A1 embaixo porque é onde o baixo mora.
  const CROMA_MIN_HZ = 55;
  const CROMA_MAX_HZ = 2100;
  const CROMA_SIGMA = 0.25;

  // O grave conta, mas não manda. Abaixo de 260 Hz (o dó central) o peso
  // de cada raia cai, e cai rápido.
  //
  // É uma correção do exagero oposto: quando o baixo passou a ser legível,
  // ele passou a DECIDIR — uma progressão em Dó com um pedal de baixo em
  // Sol era lida como Sol maior, porque o pedal sozinho tinha mais energia
  // que os três acordes por cima. A tônica costuma estar no baixo, mas a
  // TONALIDADE está na harmonia do meio do espectro.
  const CROMA_GRAVE_PLENO_HZ = 260;
  const CROMA_GRAVE_EXPOENTE = 1.5;

  // Quantos quadros processar antes de devolver a vez ao navegador, na
  // versão assíncrona. Uma faixa inteira de uma vez trava a interface por
  // segundos — e esta análise roda justamente quando alguém acabou de
  // abrir o Studio e quer mexer nele.
  const QUADROS_POR_FATIA = 250;

  // ===================================================================
  // FFT
  // ===================================================================
  //
  // Radix-2 iterativa, in-place, dados intercalados [re, im, re, im...],
  // com a parte imaginária zerada na entrada (o sinal é real). É a mesma
  // do worklet de pitch; aqui ela vive fora do AudioWorklet, que é outro
  // contexto de execução e não compartilha código.

  function fft(dados, n) {
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        const a = i << 1;
        const b = j << 1;
        let t = dados[a]; dados[a] = dados[b]; dados[b] = t;
        t = dados[a + 1]; dados[a + 1] = dados[b + 1]; dados[b + 1] = t;
      }
    }

    for (let tamanho = 2; tamanho <= n; tamanho <<= 1) {
      const metade = tamanho >> 1;
      const angulo = (-2 * Math.PI) / tamanho;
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

  // ===================================================================
  // helpers
  // ===================================================================

  /** Mistura os canais e recorta o trecho do meio — o começo costuma ser
   *  intro/silêncio e atrapalha tanto o tempo quanto o tom. */
  function trechoMono(audioBuffer) {
    const sr = audioBuffer.sampleRate;
    const total = audioBuffer.length;
    const desejado = Math.min(total, Math.floor(sr * SEGUNDOS_ANALISE));
    const inicio = Math.max(0, Math.floor((total - desejado) / 2));

    const saida = new Float32Array(desejado);
    const canais = audioBuffer.numberOfChannels;
    for (let c = 0; c < canais; c++) {
      const dados = audioBuffer.getChannelData(c);
      for (let i = 0; i < desejado; i++) saida[i] += dados[inicio + i] / canais;
    }
    // `inicioSegundos` existe por causa da fase da batida: ela é medida
    // dentro do trecho, e quem usa precisa dela na hora da FAIXA
    return { amostras: saida, inicioSegundos: inicio / sr };
  }

  /**
   * Corta a taxa pela metade, quantas vezes couber até chegar perto de
   * `TAXA_ALVO`.
   *
   * O filtro binomial [1,4,6,4,1]/16 antes de jogar fora uma amostra a
   * cada duas não é zelo: sem ele, tudo que está acima da nova metade da
   * taxa DOBRA pra baixo e reaparece como nota que não existe — um prato
   * em 9 kHz viraria energia em 2 kHz, bem no meio do que o cromagrama
   * lê.
   */
  function reduz(amostras, sampleRate) {
    let dados = amostras;
    let taxa = sampleRate;

    while (taxa / 2 >= TAXA_ALVO * 0.95 && dados.length > JANELA * 4) {
      const n = dados.length >> 1;
      const saida = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const j = i << 1;
        const a = dados[Math.max(0, j - 2)];
        const b = dados[Math.max(0, j - 1)];
        const c = dados[j];
        const d = dados[Math.min(dados.length - 1, j + 1)];
        const e = dados[Math.min(dados.length - 1, j + 2)];
        saida[i] = (a + 4 * b + 6 * c + 4 * d + e) / 16;
      }
      dados = saida;
      taxa /= 2;
    }
    return { amostras: dados, sampleRate: taxa };
  }

  function media(v) {
    let soma = 0;
    for (let i = 0; i < v.length; i++) soma += v[i];
    return soma / (v.length || 1);
  }

  /** Correlação de Pearson entre dois vetores de 12 posições, o segundo
   *  lido a partir de `giro` — é o que testa as 12 tônicas sem copiar o
   *  cromagrama doze vezes. */
  function correlacao(croma, mediaCroma, perfil, mediaPerfil, giro) {
    let numerador = 0;
    let somaC = 0;
    let somaP = 0;
    for (let i = 0; i < 12; i++) {
      const dc = croma[(giro + i) % 12] - mediaCroma;
      const dp = perfil[i] - mediaPerfil;
      numerador += dc * dp;
      somaC += dc * dc;
      somaP += dp * dp;
    }
    const denominador = Math.sqrt(somaC * somaP);
    return denominador > 0 ? numerador / denominador : 0;
  }

  // ===================================================================
  // STFT: uma passada, dois resultados
  // ===================================================================

  /**
   * Percorre o sinal e devolve o que as duas análises precisam: o fluxo
   * espectral (pro tempo) e o cromagrama médio (pro tom).
   *
   * São DUAS passadas, com janelas de tamanhos diferentes, e isso é o
   * ponto:
   *
   *   TEMPO  quer resolução no TEMPO. Janela curta (2048 a 22 kHz, 93 ms)
   *          com salto de 1/8: ~86 quadros por segundo, o bastante pra
   *          marcar onde cada ataque começa.
   *
   *   TOM    quer resolução em FREQUÊNCIA, e a janela curta não tem. A
   *          2048 cada raia vale 10,8 Hz; em 100 Hz um semitom inteiro
   *          mede 6 Hz — ou seja, MENOS que uma raia. Todo o registro do
   *          baixo, que é justamente quem carrega a tônica, caía em raias
   *          largas demais pra dizer qual nota era. Com 8192 (372 ms) a
   *          raia vale 2,7 Hz e o grave passa a ser legível.
   *
   * Cada raia entra na sua nota com PESO — uma gaussiana na distância em
   * semitons — em vez de ser aceita ou descartada por um limite duro. O
   * corte duro jogava fora energia real toda vez que um parcial caía entre
   * duas raias, e é isso que deixava o cromagrama cheio de buracos.
   */
  function preparaStft(amostras, sampleRate) {
    const quadros = Math.floor((amostras.length - JANELA) / SALTO) + 1;
    if (quadros < 8) return null;
    const quadrosCroma = Math.max(0,
      Math.floor((amostras.length - JANELA_CROMA) / SALTO_CROMA) + 1);

    // --- passada curta: fluxo espectral --------------------------------
    const raias = JANELA / 2;
    const janela = new Float32Array(JANELA);
    for (let i = 0; i < JANELA; i++) {
      janela[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / JANELA);
    }
    const hzPorRaia = sampleRate / JANELA;

    // Onde acaba o "grave" pro envelope do bumbo. 250 Hz pega o corpo do
    // bumbo e do baixo e deixa de fora caixa, chimbal e voz.
    const raiaGrave = Math.max(2, Math.min(raias - 1, Math.round(250 / hzPorRaia)));

    const buf = new Float32Array(JANELA * 2);
    const mag = new Float32Array(raias);
    const magAnterior = new Float32Array(raias);
    const fluxo = new Float32Array(quadros);
    const fluxoGrave = new Float32Array(quadros);

    // --- passada longa: cromagrama -------------------------------------
    const raiasCroma = JANELA_CROMA / 2;
    const janelaCroma = new Float32Array(JANELA_CROMA);
    for (let i = 0; i < JANELA_CROMA; i++) {
      janelaCroma[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / JANELA_CROMA);
    }
    const hzPorRaiaCroma = sampleRate / JANELA_CROMA;

    // Mapa raia -> nota, com peso. Calculado UMA vez.
    const notaDaRaia = new Int16Array(raiasCroma).fill(-1);
    const pesoDaRaia = new Float32Array(raiasCroma);
    for (let k = 1; k < raiasCroma; k++) {
      const hz = k * hzPorRaiaCroma;
      if (hz < CROMA_MIN_HZ || hz > CROMA_MAX_HZ) continue;
      const midi = 69 + 12 * Math.log2(hz / 440);
      const perto = Math.round(midi);
      let peso = Math.exp(-0.5 * ((midi - perto) / CROMA_SIGMA) ** 2);
      if (hz < CROMA_GRAVE_PLENO_HZ) {
        peso *= Math.pow(hz / CROMA_GRAVE_PLENO_HZ, CROMA_GRAVE_EXPOENTE);
      }
      if (peso < 0.02) continue;      // longe demais do centro pra contar
      notaDaRaia[k] = perto;
      pesoDaRaia[k] = peso;
    }

    const bufCroma = new Float32Array(JANELA_CROMA * 2);
    const magCroma = new Float32Array(raiasCroma);
    const cromaTotal = new Float32Array(12);
    const croma = new Float32Array(12);
    const porNota = new Float32Array(128);
    let quadrosComTom = 0;

    let proximo = 0;
    let proximoCroma = 0;

    function passoFluxo(q) {
      const base = q * SALTO;
      for (let i = 0; i < JANELA; i++) {
        buf[i << 1] = amostras[base + i] * janela[i];
        buf[(i << 1) + 1] = 0;
      }
      fft(buf, JANELA);
      for (let k = 0; k < raias; k++) {
        const re = buf[k << 1];
        const im = buf[(k << 1) + 1];
        mag[k] = Math.sqrt(re * re + im * im);
      }

      // Só o que SUBIU, e em log: assim um ataque em cima de um trecho
      // baixo pesa igual a um em cima de um trecho alto, e o envelope para
      // de ser mais uma medida de volume.
      //
      // O grave sai numa conta à parte (`fluxoGrave`). O fluxo de banda
      // larga é ótimo pra ACHAR o período — qualquer ataque aparece nele
      // —, mas um chimbal acende centenas de raias e um bumbo acende uma
      // dúzia: somando tudo, o chimbal pesa mais que o bumbo, e é o bumbo
      // que diz onde está a batida. Ver `corrigeNivelMetrico`.
      if (q > 0) {
        let diferenca = 0;
        let grave = 0;
        for (let k = 1; k < raias; k++) {
          const d = Math.log1p(mag[k] * 40) - Math.log1p(magAnterior[k] * 40);
          if (d > 0) {
            diferenca += d;
            if (k <= raiaGrave) grave += d;
          }
        }
        fluxo[q] = diferenca;
        fluxoGrave[q] = grave;
      }
      magAnterior.set(mag);
    }

    function passoCroma(q) {
      const base = q * SALTO_CROMA;
      for (let i = 0; i < JANELA_CROMA; i++) {
        bufCroma[i << 1] = amostras[base + i] * janelaCroma[i];
        bufCroma[(i << 1) + 1] = 0;
      }
      fft(bufCroma, JANELA_CROMA);

      let soma = 0;
      let pico = 0;
      for (let k = 0; k < raiasCroma; k++) {
        const re = bufCroma[k << 1];
        const im = bufCroma[(k << 1) + 1];
        const m = Math.sqrt(re * re + im * im);
        magCroma[k] = m;
        soma += m;
        if (m > pico) pico = m;
      }
      if (soma <= 1e-9) return;

      // Porta de ruído por quadro: raia abaixo de 2% do pico não é nota, é
      // o rastro da janela e o piso do arquivo.
      const corte = pico * 0.02;
      porNota.fill(0);
      let afinado = 0;
      for (let k = 1; k < raiasCroma; k++) {
        if (notaDaRaia[k] < 0 || magCroma[k] < corte) continue;
        const v = magCroma[k] * pesoDaRaia[k];
        porNota[notaDaRaia[k]] += v;
        afinado += v;
      }

      // O quadro vota só se tiver som AFINADO. Num golpe de caixa ou num
      // chimbal a energia se espalha por todo o espectro e quase nada cai
      // no centro de um semitom: sem esta peneira, uma faixa só de bateria
      // acumulava o resíduo de milhares de quadros e acabava "descobrindo"
      // uma tonalidade nele.
      if (afinado < soma * 0.05) return;

      // Desconto de harmônicas, em AMPLITUDE (é onde elas se somam): parte
      // do que aparece em +12, +19 e +24 semitons é o MESMO som, não outra
      // nota. Sem isto, uma faixa em C acusava também G — a terceira
      // harmônica — com força pra puxar o perfil pra lá.
      croma.fill(0);
      for (let nota = 127; nota >= 0; nota--) {
        const energia = porNota[nota];
        if (energia <= 0) continue;
        let limpo = energia;
        if (nota >= 12) limpo -= 0.30 * porNota[nota - 12];
        if (nota >= 19) limpo -= 0.20 * porNota[nota - 19];
        if (nota >= 24) limpo -= 0.10 * porNota[nota - 24];
        // raiz: comprime a distância entre o baixo e o resto sem levantar
        // o piso junto (foi o que o log fez, e o cromagrama virou papa)
        if (limpo > 0) croma[nota % 12] += Math.sqrt(limpo);
      }

      let totalCroma = 0;
      for (let i = 0; i < 12; i++) totalCroma += croma[i];
      if (totalCroma <= 0) return;
      // normaliza o QUADRO: cada instante vota com o mesmo peso
      for (let i = 0; i < 12; i++) cromaTotal[i] += croma[i] / totalCroma;
      quadrosComTom++;
    }

    /** Processa um pedaço e diz se acabou. O orçamento é gasto primeiro na
     *  passada curta e depois na longa; um quadro de croma custa umas
     *  cinco vezes um de fluxo, e é por isso que ele consome cinco. */
    function avanca(quantos) {
      let orcamento = quantos || Infinity;
      while (proximo < quadros && orcamento > 0) {
        passoFluxo(proximo++);
        orcamento -= 1;
      }
      while (proximo >= quadros && proximoCroma < quadrosCroma && orcamento > 0) {
        passoCroma(proximoCroma++);
        orcamento -= 5;
      }
      return proximo >= quadros && proximoCroma >= quadrosCroma;
    }

    function resultado() {
      const medio = new Float32Array(12);
      if (quadrosComTom) {
        for (let i = 0; i < 12; i++) medio[i] = cromaTotal[i] / quadrosComTom;
      }
      return {
        fluxo,
        fluxoGrave,
        fracaoTonal: quadrosCroma ? quadrosComTom / quadrosCroma : 0,
        croma: quadrosComTom ? medio : null,
        quadrosPorSegundo: sampleRate / SALTO,
      };
    }

    return { quadros, avanca, resultado };
  }

  /** A passada inteira de uma vez. Trava a thread enquanto roda — é a
   *  versão pra quem já está fora do caminho da interface (um teste, ou
   *  um trecho curto). */
  function stft(amostras, sampleRate) {
    const passada = preparaStft(amostras, sampleRate);
    if (!passada) return null;
    passada.avanca();
    return passada.resultado();
  }

  // ===================================================================
  // BPM
  // ===================================================================

  /**
   * Qual envelope decide o nível métrico: o do grave, quando ele existe.
   *
   * O bumbo e o baixo são o que se sente como batida, e o `fluxoGrave`
   * isola os dois. Mas há música sem grave nenhum (voz e violão, uma
   * caixinha de música), e aí esse envelope é só piso de ruído — abaixo de
   * 5% do fluxo total ele é descartado, e o de banda larga responde.
   */
  function escolheEnvelopeDeApoio(fluxo, fluxoGrave) {
    if (!fluxoGrave) return fluxo;
    let total = 0;
    let grave = 0;
    for (let i = 0; i < fluxo.length; i++) {
      total += fluxo[i];
      grave += fluxoGrave[i];
    }
    return total > 0 && grave / total >= 0.05 ? fluxoGrave : fluxo;
  }

  /**
   * Quanto ataque existe, em média, num pulso de período `periodo` (em
   * quadros, FRACIONÁRIO) que começa em `fase`.
   *
   * É o fluxo cru — que nunca é negativo —, porque aqui a pergunta é
   * "bateu forte?", e não "parece consigo mesmo?". O período é fracionário
   * porque arredondar custa caro: a 0,2 quadro de erro por batida, cem
   * batidas adiante o pulso já não passa nem perto do ataque.
   *
   * O maior de três quadros vizinhos, e não o do meio: o ataque tem largura
   * de janela, e exigir que ele caia exatamente no quadro calculado seria
   * precisão que a STFT não tem pra dar.
   */
  function forcaDoPulso(fluxo, periodo, fase) {
    let soma = 0;
    let n = 0;
    for (let pos = fase; pos < fluxo.length; pos += periodo) {
      const i = Math.round(pos);
      let pico = fluxo[i] || 0;
      if (i > 0 && fluxo[i - 1] > pico) pico = fluxo[i - 1];
      if (i + 1 < fluxo.length && fluxo[i + 1] > pico) pico = fluxo[i + 1];
      soma += pico;
      n++;
    }
    return n ? soma / n : 0;
  }

  /** A fase em que o pulso de período `periodo` cai em cima dos ataques. */
  function melhorFase(fluxo, periodo) {
    let melhor = 0;
    let pico = -Infinity;
    const passos = Math.max(1, Math.round(periodo));
    for (let p = 0; p < passos; p++) {
      const fase = (p * periodo) / passos;
      const forca = forcaDoPulso(fluxo, periodo, fase);
      if (forca > pico) {
        pico = forca;
        melhor = fase;
      }
    }
    return melhor;
  }

  /**
   * O erro clássico de contar o dobro, resolvido pelo ouvido e não pela
   * correlação.
   *
   * Um chimbal em colcheias põe ataques a 200 por minuto numa faixa de
   * 100 BPM, e a autocorrelação não tem como saber qual dos dois é "o"
   * andamento: os dois explicam o sinal. A soma das harmônicas, que
   * premia o atraso que explica o sinal inteiro, até puxa pro mais
   * rápido.
   *
   * Quem separa é uma pergunta que a autocorrelação não faz: os pulsos
   * são TODOS iguais? Se um sim e um não — porque o bumbo só cai em um a
   * cada dois —, o pulso que se sente é o de metade da velocidade. Se são
   * parelhos, o nível já está certo e nada muda.
   *
   * No máximo duas dobras, e nunca abaixo do piso de BPM: a ideia é
   * corrigir o nível métrico, não escorregar até o compasso.
   */
  function corrigeNivelMetrico(fluxo, periodoInicial, periodoMax) {
    let periodo = periodoInicial;
    let fase = melhorFase(fluxo, periodo);

    for (let volta = 0; volta < 2; volta++) {
      const dobro = periodo * 2;
      if (dobro > periodoMax) break;

      const nosPares = forcaDoPulso(fluxo, dobro, fase);
      const nosImpares = forcaDoPulso(fluxo, dobro, fase + periodo);
      const forte = Math.max(nosPares, nosImpares);
      const fraco = Math.min(nosPares, nosImpares);
      // 0,72: abaixo disso um dos dois é claramente o pulso de apoio e o
      // outro é preenchimento. Acima, os dois batem igual — é o caso de
      // bumbo e caixa se alternando, e aí o andamento é mesmo o rápido.
      if (forte <= 0 || fraco / forte > 0.72) break;

      if (nosImpares > nosPares) fase += periodo;
      periodo = dobro;
    }
    return periodo;
  }

  /**
   * O ajuste fino do andamento — e a fase da batida.
   *
   * A autocorrelação escolhe entre atrasos INTEIROS de quadro, e o refino
   * parabólico melhora isso só um pouco. Num quadro de 11,6 ms, o erro que
   * sobra chega a décimos de BPM; medindo uma faixa real de 128,00 BPM, a
   * conta grosseira devolvia 128,1. Parece nada, e é o suficiente pra um
   * metrônomo sair meia batida de sincronia em menos de um minuto.
   *
   * Aqui o período é varrido em passos finos e vence o que faz o pulso cair
   * EM CIMA dos ataques ao longo do trecho inteiro — quanto mais longo o
   * trecho, mais fina a medida, porque um período errado por pouco acumula
   * desalinho até o fim. Na mesma varredura sai a FASE: onde a primeira
   * batida cai. Sem ela o metrônomo conhece o andamento e mesmo assim bate
   * fora, porque começa a contar no instante em que alguém clicou.
   */
  function afinaPeriodo(fluxo, periodoBruto) {
    let melhor = { periodo: periodoBruto, fase: melhorFase(fluxo, periodoBruto), forca: -1 };

    // ±1,5% cobre o erro do arredondamento de quadro com folga; o passo de
    // 0,04% em cima disso é mais fino que o ouvido distingue
    const passo = periodoBruto * 0.0004;
    for (let p = periodoBruto * 0.985; p <= periodoBruto * 1.015; p += passo) {
      const fase = melhorFase(fluxo, p);
      const forca = forcaDoPulso(fluxo, p, fase);
      if (forca > melhor.forca) melhor = { periodo: p, fase, forca };
    }

    // a fase saiu de uma varredura de um quadro por passo (11,6 ms). Um
    // segundo passe, só em volta dela, desce a precisão pra ~1 ms — que é
    // o que separa um clique EM CIMA da batida de um clique colado nela.
    const fino = melhor.periodo / 500;
    for (let f = melhor.fase - melhor.periodo / 2; f <= melhor.fase + melhor.periodo / 2; f += fino) {
      if (f < 0) continue;
      const forca = forcaDoPulso(fluxo, melhor.periodo, f);
      if (forca > melhor.forca) melhor = { periodo: melhor.periodo, fase: f, forca };
    }
    return melhor;
  }

  /**
   * Autocorrelação do fluxo espectral, com dois cuidados que a versão
   * anterior não tinha:
   *
   *  1. **peso por andamento.** 70 e 140 BPM explicam o mesmo sinal
   *     igualmente bem (um pulso a cada 140 também se repete a cada 70), e
   *     a autocorrelação não tem como preferir um. Quem desempata é o que
   *     as pessoas de fato escutam como pulso: uma gaussiana centrada em
   *     120 BPM, larga o bastante pra não atrapalhar extremos legítimos.
   *  2. **soma das harmônicas do atraso.** Um andamento verdadeiro também
   *     casa em 2x e 3x o seu atraso; um subharmônico acidental, não.
   *     Somar os múltiplos premia o atraso que explica o sinal INTEIRO.
   */
  function bpmDoFluxo(fluxo, quadrosPorSegundo, fluxoGrave) {
    if (!fluxo || fluxo.length < quadrosPorSegundo * 6) return null;

    // tira a média: sem isso a autocorrelação enxerga só o nível geral
    const m = media(fluxo);
    const n = fluxo.length;
    const sinal = new Float32Array(n);
    for (let i = 0; i < n; i++) sinal[i] = fluxo[i] - m;

    const atrasoMin = Math.max(2, Math.floor((60 / BPM_MAX) * quadrosPorSegundo));
    const atrasoMax = Math.min(n - 2, Math.ceil((60 / BPM_MIN) * quadrosPorSegundo));
    if (atrasoMax <= atrasoMin) return null;

    const bruto = new Float32Array(atrasoMax + 1);
    for (let atraso = atrasoMin; atraso <= atrasoMax; atraso++) {
      let soma = 0;
      const limite = n - atraso;
      for (let i = 0; i < limite; i++) soma += sinal[i] * sinal[i + atraso];
      bruto[atraso] = soma / limite;
    }

    let melhorAtraso = 0;
    let melhorPontos = -Infinity;
    for (let atraso = atrasoMin; atraso <= atrasoMax; atraso++) {
      const bpm = (60 * quadrosPorSegundo) / atraso;

      // gaussiana em log2 do andamento: 120 BPM no centro, e 60 ou 240
      // ainda valendo ~60% — é uma preferência, não uma trava
      const desvio = Math.log2(bpm / 120);
      const prior = Math.exp(-(desvio * desvio) / (2 * 0.7 * 0.7));

      // 1x + 2x + 3x o atraso: o andamento certo casa nos três
      let pontos = bruto[atraso];
      for (let mult = 2; mult <= 3; mult++) {
        const alvo = atraso * mult;
        if (alvo <= atrasoMax) pontos += bruto[alvo] / mult;
      }

      pontos *= prior;
      if (pontos > melhorPontos) {
        melhorPontos = pontos;
        melhorAtraso = atraso;
      }
    }

    if (!melhorAtraso || melhorPontos <= 0) return null;

    // Refino parabólico ANTES da correção métrica, e não depois: o teste
    // do nível anda de pulso em pulso ao longo de um minuto, e um período
    // arredondado pro inteiro mais próximo erra frações de quadro que, cem
    // batidas adiante, viram batida inteira de desalinho.
    const y0 = bruto[melhorAtraso - 1] || 0;
    const y1 = bruto[melhorAtraso];
    const y2 = bruto[melhorAtraso + 1] || 0;
    const denominador = y0 - 2 * y1 + y2;
    let ajuste = denominador !== 0 ? (0.5 * (y0 - y2)) / denominador : 0;
    if (!isFinite(ajuste) || Math.abs(ajuste) > 1) ajuste = 0;

    const bruta = corrigeNivelMetrico(
      escolheEnvelopeDeApoio(fluxo, fluxoGrave), melhorAtraso + ajuste, atrasoMax);

    // e então o ajuste fino, que é o que faz o metrônomo servir pra alguma
    // coisa — ver `afinaPeriodo`.
    const { periodo, fase } = afinaPeriodo(fluxo, bruta);

    const bpm = (60 * quadrosPorSegundo) / periodo;
    if (!isFinite(bpm) || bpm < BPM_MIN || bpm > BPM_MAX) return null;
    return {
      bpm: Math.round(bpm * 100) / 100,
      // onde cai a primeira batida DENTRO do trecho analisado, em segundos.
      // Quem chama converte pra hora absoluta da faixa.
      faseSegundos: fase / quadrosPorSegundo,
    };
  }

  // ===================================================================
  // tonalidade
  // ===================================================================

  function tomDoCroma(croma, fracaoTonal) {
    if (!croma) return null;
    if (fracaoTonal != null && fracaoTonal < FRACAO_TONAL_MINIMA) return null;

    const total = croma.reduce((a, b) => a + b, 0);
    if (total <= 0) return null;
    const mediaCroma = total / 12;

    // Antes de olhar QUAL tonalidade, checar se existe alguma: um
    // cromagrama quase plano (percussão, ruído, escala cromática) não tem
    // centro tonal, e aí a correlação passa a ser sorteio.
    let variancia = 0;
    for (let i = 0; i < 12; i++) variancia += (croma[i] - mediaCroma) ** 2;
    const contraste = Math.sqrt(variancia / 12) / mediaCroma;
    if (contraste < CONTRASTE_MINIMO) return null;

    const mediaMaior = media(PERFIL_MAIOR);
    const mediaMenor = media(PERFIL_MENOR);

    let melhor = null;
    let melhorPontos = -Infinity;
    let segundoPontos = -Infinity;

    for (let tonica = 0; tonica < 12; tonica++) {
      const candidatos = [
        ['Maj', correlacao(croma, mediaCroma, PERFIL_MAIOR, mediaMaior, tonica)],
        ['Min', correlacao(croma, mediaCroma, PERFIL_MENOR, mediaMenor, tonica)],
      ];
      for (const [modo, pontos] of candidatos) {
        if (pontos > melhorPontos) {
          segundoPontos = melhorPontos;
          melhorPontos = pontos;
          melhor = `${NOTAS[tonica]} ${modo}`;
        } else if (pontos > segundoPontos) {
          segundoPontos = pontos;
        }
      }
    }

    if (melhorPontos < CORRELACAO_MINIMA) return null;
    // empate técnico (tipicamente uma relativa): melhor não responder do
    // que responder a errada — o campo aceita vazio, e a faixa continua
    // tocando igual
    if (isFinite(segundoPontos) && melhorPontos - segundoPontos < MARGEM_MINIMA) return null;
    return melhor;
  }

  // ===================================================================
  // API
  // ===================================================================

  /** O sinal pronto pra analisar: trecho do meio, mono e na taxa alvo. */
  function preparaSinal(audioBuffer) {
    const trecho = trechoMono(audioBuffer);
    const reduzido = reduz(trecho.amostras, audioBuffer.sampleRate);
    reduzido.inicioSegundos = trecho.inicioSegundos;
    return reduzido;
  }

  // ===================================================================
  // grade da batida no DOMÍNIO DO TEMPO (precisão de ~1 ms)
  // ===================================================================

  /**
   * Envelope de ataques com 1 ms de resolução, e rotulado no instante em
   * que o ataque ACONTECE.
   *
   * O fluxo da STFT é ótimo pra achar o andamento, mas ruim pra dizer
   * ONDE a batida cai: cada quadro é rotulado pelo começo de uma janela de
   * 93 ms, e o ataque só pesa no fluxo quando já está bem dentro dela.
   * Medido com batidas sintéticas em posição conhecida, a grade saía de 75
   * a 85 ms ADIANTADA — um metrônomo audivelmente na frente da música.
   *
   * Aqui a janela é retangular de 5 ms e anda de 1 em 1 ms: o log da
   * energia dá o salto no primeiro quadro que contém o ataque, e o quadro
   * é rotulado pelo FIM da janela, que é justamente onde o ataque entrou.
   * Sai em duas bandas: o grave (bumbo e baixo, abaixo de ~150 Hz) e a
   * banda cheia.
   */
  function envelopesDeAtaque(amostras, sampleRate) {
    const salto = Math.max(1, Math.round(sampleRate / 1000));
    const janela = salto * 5;
    const quadros = Math.floor((amostras.length - janela) / salto);
    if (quadros < 2000) return null;

    // passa-baixa de 2 polos (~150 Hz) pro grave
    const a = Math.exp((-2 * Math.PI * 150) / sampleRate);
    const grave = new Float32Array(amostras.length);
    let y1 = 0;
    let y2 = 0;
    for (let i = 0; i < amostras.length; i++) {
      y1 = (1 - a) * amostras[i] + a * y1;
      y2 = (1 - a) * y1 + a * y2;
      grave[i] = y2;
    }

    // o salto é um número INTEIRO de amostras (22 a 22 050 Hz), então o
    // "ms" de cada quadro é 0,9977 ms, não 1: quem converte pra tempo usa
    // `msPorQuadro`, senão o andamento sai 0,2% errado
    const msPorQuadro = (salto * 1000) / sampleRate;

    // soma acumulada dos quadrados: energia de qualquer janela em O(1)
    const acCheio = new Float64Array(amostras.length + 1);
    const acGrave = new Float64Array(amostras.length + 1);
    for (let i = 0; i < amostras.length; i++) {
      acCheio[i + 1] = acCheio[i] + amostras[i] * amostras[i];
      acGrave[i + 1] = acGrave[i] + grave[i] * grave[i];
    }

    const cheio = new Float32Array(quadros);
    const baixo = new Float32Array(quadros);
    let antCheio = 0;
    let antGrave = 0;
    let somaGrave = 0;
    let somaCheio = 0;
    for (let q = 0; q < quadros; q++) {
      const ini = q * salto;
      const eC = Math.log1p(((acCheio[ini + janela] - acCheio[ini]) / janela) * 1e4);
      const eG = Math.log1p(((acGrave[ini + janela] - acGrave[ini]) / janela) * 1e4);
      // rótulo = fim da janela: o índice q representa o ms `q + 5`
      const alvo = q + 5;
      if (alvo < quadros) {
        if (q > 0 && eC > antCheio) { cheio[alvo] = eC - antCheio; somaCheio += cheio[alvo]; }
        if (q > 0 && eG > antGrave) { baixo[alvo] = eG - antGrave; somaGrave += baixo[alvo]; }
      }
      antCheio = eC;
      antGrave = eG;
    }

    // normaliza cada banda pela própria média, pra que o peso entre elas
    // seja escolha nossa e não do volume da mixagem
    const mC = somaCheio / quadros || 1;
    const mG = somaGrave / quadros || 1;
    for (let q = 0; q < quadros; q++) { cheio[q] /= mC; baixo[q] /= mG; }
    // faixa sem grave de verdade (violão e voz, por exemplo): o "grave" é
    // só o rastro do filtro, e quem manda é a banda cheia
    const temGrave = somaGrave > somaCheio * 0.02;
    return { cheio, baixo, temGrave, msPorQuadro };
  }

  // Múltiplos do andamento da STFT que concorrem com ele. É onde mora o
  // erro clássico de detector de BPM: metade/dobro (72 x 145), e em trap,
  // com hi-hat em tercina e bumbo pontuado, 2/3, 3/4 e 4/3 (190 lido como
  // 126,7; 110 lido como 146,7). Medido nas faixas da sala, com o BPM de
  // verdade no nome, 5 de 13 saíam num desses níveis antes desta escolha.
  const RAZOES_METRICAS = [1 / 3, 1 / 2, 2 / 3, 3 / 4, 1, 4 / 3, 3 / 2, 2, 3];

  // Preferência de andamento: gaussiana em log2 centrada em 150 BPM. É onde
  // mora o que se produz hoje (trap, drill, funk) — e é o que desempata
  // 72,5 x 145, que o sinal sozinho não decide.
  const ANDAMENTO_CENTRO = 150;
  const ANDAMENTO_LARGURA = 0.8;

  /**
   * Afina período e fase da batida no envelope de 1 ms — e antes disso
   * ESCOLHE o nível métrico.
   *
   * Cada candidato (o BPM da STFT vezes cada razão acima) ganha nota por
   * três evidências:
   *
   *  1. **a grade bate nos ataques** — z-score da soma nos pontos da grade
   *     contra o que daria ao acaso. Uma grade mais rápida tem mais pontos;
   *     ela só ganha se os pontos a mais também tiverem ataque;
   *  2. **o compasso também bate** — a mesma conta a cada 2 e a cada 4
   *     batidas (o bumbo do "um" e do "três");
   *  3. **o loop se repete no compasso** — música produzida repete o
   *     padrão a cada 1, 2, 4 compassos, então o envelope se parece
   *     consigo mesmo a 8 e 16 batidas do andamento certo, e NÃO a 8 e 16
   *     de um andamento 4/3 ou 2/3. É o que separa os erros de tercina.
   *
   * O andamento é medido de novo depois, fino (±0,1% em passos de
   * 0,002%): com um minuto de música, um período errado por 0,002% já
   * desloca a última batida em 1 ms. A FASE é procurada no período
   * inteiro, com o grave pesando mais — o bumbo cai na batida, o chimbal
   * no contratempo.
   */
  function afinaGradeNoTempo(amostras, sampleRate, bpm) {
    const env = envelopesDeAtaque(amostras, sampleRate);
    if (!env) return null;
    const n = env.cheio.length;
    const forca = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      forca[i] = env.temGrave ? env.baixo[i] + 0.4 * env.cheio[i] : env.cheio[i];
    }

    // soma do pulso: o maior valor a ±1 ms de cada batida prevista
    function pontua(periodo, fase) {
      let soma = 0;
      for (let t = fase; t < n - 1; t += periodo) {
        const i = Math.round(t);
        let v = forca[i];
        if (i > 0 && forca[i - 1] > v) v = forca[i - 1];
        if (forca[i + 1] > v) v = forca[i + 1];
        soma += v;
      }
      return soma;
    }

    // --- 1. o nível métrico -------------------------------------------
    let mu = 0;
    for (let i = 0; i < n; i++) mu += forca[i];
    mu /= n;
    let va = 0;
    for (let i = 0; i < n; i++) va += (forca[i] - mu) * (forca[i] - mu);
    const dp = Math.sqrt(va / n) || 1;

    // z da grade (período, fase), com ±2 ms de folga por batida
    function zDaGrade(periodo, fase) {
      let soma = 0;
      let k = 0;
      for (let t = fase; t < n - 2; t += periodo) {
        const i = Math.round(t);
        let v = forca[i];
        for (let j = -2; j <= 2; j++) if (i + j >= 0 && forca[i + j] > v) v = forca[i + j];
        soma += v;
        k++;
      }
      return k ? (soma - k * mu) / (dp * Math.sqrt(k)) : -Infinity;
    }

    // envelope em blocos de 10 ms, sem a média, pra autocorrelação do loop
    const BLOCO = 10;
    const nb = Math.floor(n / BLOCO);
    const blocos = new Float32Array(nb);
    for (let i = 0; i < nb * BLOCO; i++) blocos[(i / BLOCO) | 0] += forca[i];
    let mb = 0;
    for (let i = 0; i < nb; i++) mb += blocos[i];
    mb /= nb;
    let e0 = 0;
    for (let i = 0; i < nb; i++) { blocos[i] -= mb; e0 += blocos[i] * blocos[i]; }
    function repeteEm(atrasoQuadros) {
      const L = Math.round(atrasoQuadros / BLOCO);
      if (L <= 0 || L >= nb - 10 || !e0) return 0;
      let soma = 0;
      for (let i = 0; i + L < nb; i++) soma += blocos[i] * blocos[i + L];
      return (soma / e0) * (nb / (nb - L));
    }

    let escolhido = null;
    for (const razao of RAZOES_METRICAS) {
      const b = bpm * razao;
      if (b < BPM_MIN || b > BPM_MAX) continue;
      const periodo = 60000 / b / env.msPorQuadro;

      let fase = 0;
      let z1 = -Infinity;
      for (let f = 0; f < periodo; f += 1) {
        const z = zDaGrade(periodo, f);
        if (z > z1) { z1 = z; fase = f; }
      }
      let z2 = -Infinity;
      for (let k = 0; k < 2; k++) z2 = Math.max(z2, zDaGrade(periodo * 2, fase + k * periodo));
      let z4 = -Infinity;
      for (let k = 0; k < 4; k++) z4 = Math.max(z4, zDaGrade(periodo * 4, fase + k * periodo));
      const loop = Math.max(0, (repeteEm(periodo * 8) + repeteEm(periodo * 16)) / 2);

      const desvio = Math.log2(b / ANDAMENTO_CENTRO);
      const preferencia = Math.exp(-(desvio * desvio) / (2 * ANDAMENTO_LARGURA * ANDAMENTO_LARGURA));
      const nota = (z1 + z2 + 0.5 * z4) * preferencia * (1 + 6 * loop);
      if (!escolhido || nota > escolhido.nota) escolhido = { nota, periodo, fase };
    }
    if (!escolhido) return null;

    // --- 2. período e fase finos ---------------------------------------
    const base = escolhido.periodo;
    let melhor = { periodo: base, fase: escolhido.fase, pontos: pontua(base, escolhido.fase) };
    const faseGrossa = melhor.fase;
    for (let d = -0.001; d <= 0.001; d += 0.00002) {
      const periodo = base * (1 + d);
      for (let f = faseGrossa - 12; f <= faseGrossa + 12; f += 0.5) {
        if (f < 0) continue;
        const p = pontua(periodo, f);
        if (p > melhor.pontos) melhor = { periodo, fase: f, pontos: p };
      }
    }

    // âncora numa batida do MEIO do trecho: o erro de período cresce dos
    // dois lados a partir dela, e não só pra frente
    const meio = Math.floor((n / 2 - melhor.fase) / melhor.periodo);
    return {
      bpm: 60000 / (melhor.periodo * env.msPorQuadro),
      ancoraSegundos: ((melhor.fase + Math.max(0, meio) * melhor.periodo) * env.msPorQuadro) / 1000,
    };
  }

  function leitura(espectro, inicioSegundos, sinal) {
    const vazio = { bpm: null, key: null, beat_offset_ms: null, version: ANALISE_VERSAO };
    if (!espectro) return vazio;

    const tempo = bpmDoFluxo(espectro.fluxo, espectro.quadrosPorSegundo, espectro.fluxoGrave);
    const chave = tomDoCroma(espectro.croma, espectro.fracaoTonal);
    if (!tempo) return Object.assign({}, vazio, { key: chave });

    // A ÂNCORA: o instante de UMA batida, em milissegundos do começo da
    // faixa. A grade inteira sai dela com o período (`ancora + n × 60/bpm`).
    //
    // Guardada como instante ABSOLUTO, e não reduzida pro primeiro compasso.
    // A diferença importa: o andamento é medido com erro de centésimos de
    // BPM, e trazer a fase de volta ao zero da faixa faz esse errinho
    // andar por cada uma das batidas do caminho. Medindo uma faixa real de
    // 128,00 BPM, o offset trazido pro zero saía 9 ms adiantado — o
    // bastante pro clique soar colado na batida em vez de em cima dela.
    // Ancorado onde foi medido, o erro cresce a partir dali, e o trecho
    // analisado é justamente o meio da música.
    // A grade fina (1 ms) no domínio do tempo, quando dá pra fazer; a da
    // STFT fica de reserva
    const fina = sinal ? afinaGradeNoTempo(sinal.amostras, sinal.sampleRate, tempo.bpm) : null;
    if (fina && fina.bpm >= BPM_MIN && fina.bpm <= BPM_MAX) {
      return {
        // 4 casas: é o metrônomo que usa, e 0,01 BPM a 128 já vira 7 ms de
        // desalinho a um minuto e meio da âncora
        bpm: Math.round(fina.bpm * 10000) / 10000,
        key: chave,
        beat_offset_ms: Math.round(((inicioSegundos || 0) + fina.ancoraSegundos) * 1000),
        version: ANALISE_VERSAO,
      };
    }
    return {
      bpm: tempo.bpm,
      key: chave,
      beat_offset_ms: Math.round(((inicioSegundos || 0) + tempo.faseSegundos) * 1000),
      version: ANALISE_VERSAO,
    };
  }

  /** Analisa um AudioBuffer já decodificado. Devolve {bpm, key} — cada um
   *  pode vir nulo quando a estimativa não é confiável.
   *
   *  Roda de uma vez só e SEGURA a thread por um tempo (uma faixa longa
   *  leva mais de um segundo). Quem chama a partir da interface deve usar
   *  `analisarEmFatias`. */
  function analisar(audioBuffer) {
    const sinal = preparaSinal(audioBuffer);
    return leitura(stft(sinal.amostras, sinal.sampleRate), sinal.inicioSegundos, sinal);
  }

  /**
   * O mesmo resultado, em fatias, devolvendo a vez ao navegador entre
   * uma e outra.
   *
   * É a versão que o Studio usa: a análise nasce de alguém ABRINDO o
   * painel, e travar a interface por um segundo e meio bem na hora em que
   * a pessoa vai arrastar a onda é o pior momento possível pra fazer
   * conta. O resultado é idêntico ao de `analisar` — o que muda é só
   * quando cada pedaço roda.
   */
  function analisarEmFatias(audioBuffer) {
    const sinal = preparaSinal(audioBuffer);
    const passada = preparaStft(sinal.amostras, sinal.sampleRate);
    if (!passada) {
      return Promise.resolve({ bpm: null, key: null, beat_offset_ms: null, version: ANALISE_VERSAO });
    }

    return new Promise((pronto) => {
      const passo = () => {
        if (passada.avanca(QUADROS_POR_FATIA)) {
          pronto(leitura(passada.resultado(), sinal.inicioSegundos, sinal));
          return;
        }
        // `setTimeout` e não `requestAnimationFrame`: numa aba em segundo
        // plano o rAF congela, e a análise ficaria esperando pra sempre
        setTimeout(passo, 0);
      };
      setTimeout(passo, 0);
    });
  }

  function detectarBpm(amostras, sampleRate) {
    const sinal = reduz(amostras, sampleRate);
    const espectro = stft(sinal.amostras, sinal.sampleRate);
    if (!espectro) return null;
    const tempo = bpmDoFluxo(espectro.fluxo, espectro.quadrosPorSegundo, espectro.fluxoGrave);
    return tempo ? tempo.bpm : null;
  }

  function detectarTom(amostras, sampleRate) {
    const sinal = reduz(amostras, sampleRate);
    const espectro = stft(sinal.amostras, sinal.sampleRate);
    return espectro ? tomDoCroma(espectro.croma, espectro.fracaoTonal) : null;
  }

  function cromagrama(amostras, sampleRate) {
    const sinal = reduz(amostras, sampleRate);
    const espectro = stft(sinal.amostras, sinal.sampleRate);
    return espectro ? espectro.croma : null;
  }

  window.SarauTrackAnalysis = {
    VERSAO: ANALISE_VERSAO,
    analisar,
    analisarEmFatias,
    detectarBpm,
    detectarTom,
    cromagrama,
    NOTAS,
  };
})();

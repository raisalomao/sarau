(function () {
  'use strict';

  const NOTAS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

  const ANALISE_VERSAO = 5;

  const PERFIL_MAIOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const PERFIL_MENOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

  const CONTRASTE_MINIMO = 0.12;
  const CORRELACAO_MINIMA = 0.55;

  const FRACAO_TONAL_MINIMA = 0.20;

  const MARGEM_MINIMA = 0.012;

  const BPM_MIN = 60;
  const BPM_MAX = 200;
  const SEGUNDOS_ANALISE = 60;

  const TAXA_ALVO = 22050;

  const JANELA = 2048;
  const SALTO = JANELA / 8;

  const JANELA_CROMA = 8192;
  const SALTO_CROMA = JANELA_CROMA / 4;

  const CROMA_MIN_HZ = 55;
  const CROMA_MAX_HZ = 2100;
  const CROMA_SIGMA = 0.25;

  const CROMA_GRAVE_PLENO_HZ = 260;
  const CROMA_GRAVE_EXPOENTE = 1.5;

  const QUADROS_POR_FATIA = 250;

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
    return { amostras: saida, inicioSegundos: inicio / sr };
  }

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

  function preparaStft(amostras, sampleRate) {
    const quadros = Math.floor((amostras.length - JANELA) / SALTO) + 1;
    if (quadros < 8) return null;
    const quadrosCroma = Math.max(0,
      Math.floor((amostras.length - JANELA_CROMA) / SALTO_CROMA) + 1);

    const raias = JANELA / 2;
    const janela = new Float32Array(JANELA);
    for (let i = 0; i < JANELA; i++) {
      janela[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / JANELA);
    }
    const hzPorRaia = sampleRate / JANELA;

    const raiaGrave = Math.max(2, Math.min(raias - 1, Math.round(250 / hzPorRaia)));

    const buf = new Float32Array(JANELA * 2);
    const mag = new Float32Array(raias);
    const magAnterior = new Float32Array(raias);
    const fluxo = new Float32Array(quadros);
    const fluxoGrave = new Float32Array(quadros);

    const raiasCroma = JANELA_CROMA / 2;
    const janelaCroma = new Float32Array(JANELA_CROMA);
    for (let i = 0; i < JANELA_CROMA; i++) {
      janelaCroma[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / JANELA_CROMA);
    }
    const hzPorRaiaCroma = sampleRate / JANELA_CROMA;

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
      if (peso < 0.02) continue;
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

      const corte = pico * 0.02;
      porNota.fill(0);
      let afinado = 0;
      for (let k = 1; k < raiasCroma; k++) {
        if (notaDaRaia[k] < 0 || magCroma[k] < corte) continue;
        const v = magCroma[k] * pesoDaRaia[k];
        porNota[notaDaRaia[k]] += v;
        afinado += v;
      }

      if (afinado < soma * 0.05) return;

      croma.fill(0);
      for (let nota = 127; nota >= 0; nota--) {
        const energia = porNota[nota];
        if (energia <= 0) continue;
        let limpo = energia;
        if (nota >= 12) limpo -= 0.30 * porNota[nota - 12];
        if (nota >= 19) limpo -= 0.20 * porNota[nota - 19];
        if (nota >= 24) limpo -= 0.10 * porNota[nota - 24];
        if (limpo > 0) croma[nota % 12] += Math.sqrt(limpo);
      }

      let totalCroma = 0;
      for (let i = 0; i < 12; i++) totalCroma += croma[i];
      if (totalCroma <= 0) return;
      for (let i = 0; i < 12; i++) cromaTotal[i] += croma[i] / totalCroma;
      quadrosComTom++;
    }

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

  function stft(amostras, sampleRate) {
    const passada = preparaStft(amostras, sampleRate);
    if (!passada) return null;
    passada.avanca();
    return passada.resultado();
  }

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
      if (forte <= 0 || fraco / forte > 0.72) break;

      if (nosImpares > nosPares) fase += periodo;
      periodo = dobro;
    }
    return periodo;
  }

  function afinaPeriodo(fluxo, periodoBruto) {
    let melhor = { periodo: periodoBruto, fase: melhorFase(fluxo, periodoBruto), forca: -1 };

    const passo = periodoBruto * 0.0004;
    for (let p = periodoBruto * 0.985; p <= periodoBruto * 1.015; p += passo) {
      const fase = melhorFase(fluxo, p);
      const forca = forcaDoPulso(fluxo, p, fase);
      if (forca > melhor.forca) melhor = { periodo: p, fase, forca };
    }

    const fino = melhor.periodo / 500;
    for (let f = melhor.fase - melhor.periodo / 2; f <= melhor.fase + melhor.periodo / 2; f += fino) {
      if (f < 0) continue;
      const forca = forcaDoPulso(fluxo, melhor.periodo, f);
      if (forca > melhor.forca) melhor = { periodo: melhor.periodo, fase: f, forca };
    }
    return melhor;
  }

  function bpmDoFluxo(fluxo, quadrosPorSegundo, fluxoGrave) {
    if (!fluxo || fluxo.length < quadrosPorSegundo * 6) return null;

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

      const desvio = Math.log2(bpm / 120);
      const prior = Math.exp(-(desvio * desvio) / (2 * 0.7 * 0.7));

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

    const y0 = bruto[melhorAtraso - 1] || 0;
    const y1 = bruto[melhorAtraso];
    const y2 = bruto[melhorAtraso + 1] || 0;
    const denominador = y0 - 2 * y1 + y2;
    let ajuste = denominador !== 0 ? (0.5 * (y0 - y2)) / denominador : 0;
    if (!isFinite(ajuste) || Math.abs(ajuste) > 1) ajuste = 0;

    const bruta = corrigeNivelMetrico(
      escolheEnvelopeDeApoio(fluxo, fluxoGrave), melhorAtraso + ajuste, atrasoMax);

    const { periodo, fase } = afinaPeriodo(fluxo, bruta);

    const bpm = (60 * quadrosPorSegundo) / periodo;
    if (!isFinite(bpm) || bpm < BPM_MIN || bpm > BPM_MAX) return null;
    return {
      bpm: Math.round(bpm * 100) / 100,
      faseSegundos: fase / quadrosPorSegundo,
    };
  }

  function tomDoCroma(croma, fracaoTonal) {
    if (!croma) return null;
    if (fracaoTonal != null && fracaoTonal < FRACAO_TONAL_MINIMA) return null;

    const total = croma.reduce((a, b) => a + b, 0);
    if (total <= 0) return null;
    const mediaCroma = total / 12;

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
    if (isFinite(segundoPontos) && melhorPontos - segundoPontos < MARGEM_MINIMA) return null;
    return melhor;
  }

  function preparaSinal(audioBuffer) {
    const trecho = trechoMono(audioBuffer);
    const reduzido = reduz(trecho.amostras, audioBuffer.sampleRate);
    reduzido.inicioSegundos = trecho.inicioSegundos;
    return reduzido;
  }

  function envelopesDeAtaque(amostras, sampleRate) {
    const salto = Math.max(1, Math.round(sampleRate / 1000));
    const janela = salto * 5;
    const quadros = Math.floor((amostras.length - janela) / salto);
    if (quadros < 2000) return null;

    const a = Math.exp((-2 * Math.PI * 150) / sampleRate);
    const grave = new Float32Array(amostras.length);
    let y1 = 0;
    let y2 = 0;
    for (let i = 0; i < amostras.length; i++) {
      y1 = (1 - a) * amostras[i] + a * y1;
      y2 = (1 - a) * y1 + a * y2;
      grave[i] = y2;
    }

    const msPorQuadro = (salto * 1000) / sampleRate;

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
      const alvo = q + 5;
      if (alvo < quadros) {
        if (q > 0 && eC > antCheio) { cheio[alvo] = eC - antCheio; somaCheio += cheio[alvo]; }
        if (q > 0 && eG > antGrave) { baixo[alvo] = eG - antGrave; somaGrave += baixo[alvo]; }
      }
      antCheio = eC;
      antGrave = eG;
    }

    const mC = somaCheio / quadros || 1;
    const mG = somaGrave / quadros || 1;
    for (let q = 0; q < quadros; q++) { cheio[q] /= mC; baixo[q] /= mG; }
    const temGrave = somaGrave > somaCheio * 0.02;
    return { cheio, baixo, temGrave, msPorQuadro };
  }

  const RAZOES_METRICAS = [1 / 3, 1 / 2, 2 / 3, 3 / 4, 1, 4 / 3, 3 / 2, 2, 3];

  const ANDAMENTO_CENTRO = 150;
  const ANDAMENTO_LARGURA = 0.8;

  function afinaGradeNoTempo(amostras, sampleRate, bpm) {
    const env = envelopesDeAtaque(amostras, sampleRate);
    if (!env) return null;
    const n = env.cheio.length;
    const forca = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      forca[i] = env.temGrave ? env.baixo[i] + 0.4 * env.cheio[i] : env.cheio[i];
    }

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

    let mu = 0;
    for (let i = 0; i < n; i++) mu += forca[i];
    mu /= n;
    let va = 0;
    for (let i = 0; i < n; i++) va += (forca[i] - mu) * (forca[i] - mu);
    const dp = Math.sqrt(va / n) || 1;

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

    const fina = sinal ? afinaGradeNoTempo(sinal.amostras, sinal.sampleRate, tempo.bpm) : null;
    if (fina && fina.bpm >= BPM_MIN && fina.bpm <= BPM_MAX) {
      return {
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

  function analisar(audioBuffer) {
    const sinal = preparaSinal(audioBuffer);
    return leitura(stft(sinal.amostras, sinal.sampleRate), sinal.inicioSegundos, sinal);
  }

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

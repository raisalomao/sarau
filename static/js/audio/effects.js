/* =========================================================================
 * Efeitos sonoros da sala.
 * =========================================================================
 *
 * Por que são SINTETIZADOS, e não arquivos
 * ----------------------------------------
 * Um airhorn ou um vinyl scratch baixado da internet vem com dono: quase
 * todo pacote de efeitos tem licença, e a maioria proíbe redistribuição.
 * Gerar por Web Audio resolve os dois lados — não há arquivo pra hospedar,
 * nem licença pra respeitar, e a sala não carrega nada a mais.
 *
 * Como toca por cima sem atrapalhar
 * ---------------------------------
 * Cada efeito é ligado DIRETO no destino do contexto, não no grafo da
 * faixa. Isso quer dizer que ele não passa pelo equalizador nem pelo
 * volume da música: os dois sinais se somam na saída, e nada precisa
 * abaixar ou pausar pro efeito ser ouvido.
 * ====================================================================== */

(function () {
  'use strict';

  /** Envelope percussivo padrão: ataque instantâneo, cauda exponencial.
   *  `setValueAtTime` antes da rampa evita o clique de um ganho que muda
   *  de degrau. */
  function envelope(ctx, ganho, inicio, pico, duracao, ataque = 0.005) {
    ganho.gain.setValueAtTime(0.0001, inicio);
    ganho.gain.exponentialRampToValueAtTime(pico, inicio + ataque);
    ganho.gain.exponentialRampToValueAtTime(0.0001, inicio + duracao);
  }

  /** Buffer de ruído branco, base de tudo que é "psss" (prato, vinil,
   *  aplauso, riser). */
  function ruido(ctx, segundos) {
    const amostras = Math.floor(ctx.sampleRate * segundos);
    const buffer = ctx.createBuffer(1, amostras, ctx.sampleRate);
    const dados = buffer.getChannelData(0);
    for (let i = 0; i < amostras; i++) dados[i] = Math.random() * 2 - 1;
    return buffer;
  }

  // =====================================================================
  // os efeitos
  // =====================================================================

  /** Airhorn: três vozes em quinta, onda dente-de-serra e um vibrato leve
   *  — é o vibrato que dá o "uó-uó" característico. */
  function airhorn(ctx, saida, inicio) {
    const duracao = 1.1;
    const notas = [233, 349, 466];   // Bb3, F4, Bb4

    const vibrato = ctx.createOscillator();
    const vibratoGanho = ctx.createGain();
    vibrato.frequency.value = 5.5;
    vibratoGanho.gain.value = 4;
    vibrato.connect(vibratoGanho);
    vibrato.start(inicio);
    vibrato.stop(inicio + duracao);

    notas.forEach((hz, i) => {
      const osc = ctx.createOscillator();
      const ganho = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(hz, inicio);
      vibratoGanho.connect(osc.frequency);

      envelope(ctx, ganho, inicio, 0.22 / (i + 1), duracao, 0.02);
      osc.connect(ganho).connect(saida);
      osc.start(inicio);
      osc.stop(inicio + duracao);
    });

    return duracao;
  }

  /** Riser: ruído filtrado subindo, o "shhhhh" que anuncia a virada. */
  function riser(ctx, saida, inicio) {
    const duracao = 2.0;
    const fonte = ctx.createBufferSource();
    fonte.buffer = ruido(ctx, duracao);

    const filtro = ctx.createBiquadFilter();
    filtro.type = 'bandpass';
    filtro.Q.value = 3;
    filtro.frequency.setValueAtTime(400, inicio);
    filtro.frequency.exponentialRampToValueAtTime(9000, inicio + duracao);

    const ganho = ctx.createGain();
    ganho.gain.setValueAtTime(0.0001, inicio);
    ganho.gain.exponentialRampToValueAtTime(0.28, inicio + duracao * 0.9);
    ganho.gain.exponentialRampToValueAtTime(0.0001, inicio + duracao);

    fonte.connect(filtro).connect(ganho).connect(saida);
    fonte.start(inicio);
    return duracao;
  }

  /** Impacto: seno grave despencando + um estalo de ruído por cima. */
  function impacto(ctx, saida, inicio) {
    const duracao = 1.4;

    const osc = ctx.createOscillator();
    const ganhoOsc = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(120, inicio);
    osc.frequency.exponentialRampToValueAtTime(28, inicio + 0.5);
    envelope(ctx, ganhoOsc, inicio, 0.65, duracao, 0.004);
    osc.connect(ganhoOsc).connect(saida);
    osc.start(inicio);
    osc.stop(inicio + duracao);

    const estalo = ctx.createBufferSource();
    estalo.buffer = ruido(ctx, 0.25);
    const filtro = ctx.createBiquadFilter();
    filtro.type = 'lowpass';
    filtro.frequency.value = 2200;
    const ganhoEstalo = ctx.createGain();
    envelope(ctx, ganhoEstalo, inicio, 0.3, 0.25, 0.002);
    estalo.connect(filtro).connect(ganhoEstalo).connect(saida);
    estalo.start(inicio);

    return duracao;
  }

  /** Scratch: ruído passando por um filtro que vai e volta, imitando o
   *  disco puxado pra trás e empurrado pra frente. */
  function scratch(ctx, saida, inicio) {
    const duracao = 0.75;
    const fonte = ctx.createBufferSource();
    fonte.buffer = ruido(ctx, duracao);
    fonte.playbackRate.setValueAtTime(1.6, inicio);
    fonte.playbackRate.linearRampToValueAtTime(0.5, inicio + 0.25);
    fonte.playbackRate.linearRampToValueAtTime(1.9, inicio + 0.5);
    fonte.playbackRate.linearRampToValueAtTime(0.8, inicio + duracao);

    const filtro = ctx.createBiquadFilter();
    filtro.type = 'bandpass';
    filtro.Q.value = 6;
    filtro.frequency.setValueAtTime(1600, inicio);
    filtro.frequency.linearRampToValueAtTime(600, inicio + 0.25);
    filtro.frequency.linearRampToValueAtTime(2400, inicio + 0.5);
    filtro.frequency.linearRampToValueAtTime(900, inicio + duracao);

    const ganho = ctx.createGain();
    envelope(ctx, ganho, inicio, 0.3, duracao, 0.01);

    fonte.connect(filtro).connect(ganho).connect(saida);
    fonte.start(inicio);
    return duracao;
  }

  /** Palmas: muitos estalinhos curtos com atraso aleatório — é a
   *  irregularidade que faz soar como gente, e não como um chiado só. */
  function palmas(ctx, saida, inicio) {
    const duracao = 1.6;
    for (let i = 0; i < 34; i++) {
      const quando = inicio + Math.random() * duracao * 0.75;
      const fonte = ctx.createBufferSource();
      fonte.buffer = ruido(ctx, 0.06);

      const filtro = ctx.createBiquadFilter();
      filtro.type = 'bandpass';
      filtro.frequency.value = 1200 + Math.random() * 1800;
      filtro.Q.value = 1.4;

      const ganho = ctx.createGain();
      envelope(ctx, ganho, quando, 0.06 + Math.random() * 0.05, 0.09, 0.001);

      fonte.connect(filtro).connect(ganho).connect(saida);
      fonte.start(quando);
    }
    return duracao;
  }

  /** Laser: onda quadrada despencando rápido. */
  function laser(ctx, saida, inicio) {
    const duracao = 0.45;
    const osc = ctx.createOscillator();
    osc.type = 'square';
    osc.frequency.setValueAtTime(1800, inicio);
    osc.frequency.exponentialRampToValueAtTime(120, inicio + duracao);

    const ganho = ctx.createGain();
    envelope(ctx, ganho, inicio, 0.18, duracao, 0.003);

    osc.connect(ganho).connect(saida);
    osc.start(inicio);
    osc.stop(inicio + duracao);
    return duracao;
  }

  /** Sino: seno puro com cauda longa, pra marcar alguma coisa sem
   *  atropelar a música. */
  function sino(ctx, saida, inicio) {
    const duracao = 1.8;
    [880, 1320, 2640].forEach((hz, i) => {
      const osc = ctx.createOscillator();
      const ganho = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = hz;
      envelope(ctx, ganho, inicio, 0.16 / (i + 1), duracao * (1 - i * 0.2), 0.002);
      osc.connect(ganho).connect(saida);
      osc.start(inicio);
      osc.stop(inicio + duracao);
    });
    return duracao;
  }

  /** Rimshot: corpo curto de tom + estalo, o "tá-dum-tss" sem o tss. */
  function rimshot(ctx, saida, inicio) {
    const duracao = 0.3;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(320, inicio);
    osc.frequency.exponentialRampToValueAtTime(180, inicio + 0.12);
    const ganho = ctx.createGain();
    envelope(ctx, ganho, inicio, 0.3, duracao, 0.002);
    osc.connect(ganho).connect(saida);
    osc.start(inicio);
    osc.stop(inicio + duracao);

    const estalo = ctx.createBufferSource();
    estalo.buffer = ruido(ctx, 0.08);
    const filtro = ctx.createBiquadFilter();
    filtro.type = 'highpass';
    filtro.frequency.value = 2500;
    const ganhoEstalo = ctx.createGain();
    envelope(ctx, ganhoEstalo, inicio, 0.22, 0.08, 0.001);
    estalo.connect(filtro).connect(ganhoEstalo).connect(saida);
    estalo.start(inicio);

    return duracao;
  }

  const EFEITOS = [
    { id: 'airhorn', nome: 'Airhorn', emoji: '📢', tocar: airhorn },
    { id: 'impacto', nome: 'Impacto', emoji: '💥', tocar: impacto },
    { id: 'riser', nome: 'Riser', emoji: '🚀', tocar: riser },
    { id: 'scratch', nome: 'Scratch', emoji: '💿', tocar: scratch },
    { id: 'palmas', nome: 'Palmas', emoji: '👏', tocar: palmas },
    { id: 'laser', nome: 'Laser', emoji: '⚡', tocar: laser },
    { id: 'sino', nome: 'Sino', emoji: '🔔', tocar: sino },
    { id: 'rimshot', nome: 'Rimshot', emoji: '🥁', tocar: rimshot },
  ];

  // =====================================================================
  // API
  // =====================================================================

  let mestre = null;
  let contextoDoMestre = null;

  /** Ganho único pra todos os efeitos, ligado DIRETO no destino: fora do
   *  grafo da faixa, então o equalizador e o volume da música não o
   *  alcançam — e ele não precisa abaixar nada pra ser ouvido. */
  function saidaDosEfeitos(ctx) {
    if (mestre && contextoDoMestre === ctx) return mestre;
    mestre = ctx.createGain();
    mestre.gain.value = 0.9;
    mestre.connect(ctx.destination);
    contextoDoMestre = ctx;
    return mestre;
  }

  function tocar(ctx, id) {
    const efeito = EFEITOS.find((e) => e.id === id);
    if (!efeito || !ctx) return 0;

    // um empurrãozinho à frente do relógio: agendar exatamente em
    // `currentTime` às vezes perde a primeira amostra e vira um clique
    const inicio = ctx.currentTime + 0.02;
    return efeito.tocar(ctx, saidaDosEfeitos(ctx), inicio);
  }

  function setVolume(valor) {
    if (mestre) mestre.gain.value = Math.max(0, Math.min(1, valor));
  }

  window.SarauSoundEffects = { EFEITOS, tocar, setVolume };
})();

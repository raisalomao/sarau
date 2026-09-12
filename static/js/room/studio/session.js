/* =========================================================================
 * Studio: a gravação e o que sai daqui pro servidor.
 *
 * O pedaço do motor que fala com o mundo de fora — o microfone (gravar uma
 * camada nova) e a API (abrir a faixa, salvar a receita, subir os takes).
 * O resto do áudio, que é só contas dentro do navegador, está em
 * `studio.js`.
 *
 * A regra que explica a ordem das coisas aqui: **nada sai sem "Salvar"**.
 * O take fica em memória como camada "não salva" e sobe junto com a
 * receita quando a pessoa salva — daí o salvamento apagar, enviar e
 * gravar nessa ordem, numa transação de três passos feita à mão.
 *
 * Parte da sala (static/js/room/). Os arquivos compartilham escopo e são
 * carregados na ordem definida em rooms/partials/room/_scripts.html — a
 * ordem importa: cada um usa o que os anteriores declararam.
 * ====================================================================== */

// Sobra de tempo no fim da mistura: delay e reverb continuam soando
// depois da última nota, e cortar no fim exato comeria a cauda.
const STUDIO_CAUDA_S = 2.5;

/**
 * Latência do esticador de tempo, em amostras — o tanto que a mistura sai
 * atrasada quando o Speed (ou o Pitch) está em jogo.
 *
 * É a "dianteira" que o worklet precisa ter pra ler meio grão à frente
 * (grão de 20 ms + raio de busca de 8 ms + um bloco de 128), mais o meio
 * grão em si. Medida: 1888 a 2336 amostras em 48 kHz, dependendo da razão
 * e do material — a busca de WSOLA move o conteúdo de propósito, então não
 * existe um número exato. Este valor fica no meio da faixa medida, e o que
 * sobra (±8 ms) é um deslocamento igual pra mistura inteira, não um
 * desalinho entre camadas.
 *
 * Se os tamanhos de `audio/worklets/time_stretch.js` mudarem, este número muda
 * com eles.
 */
function STUDIO_ESTICADOR_ATRASO(taxa) {
  return Math.round(0.020 * taxa + 0.008 * taxa + 128 + 0.010 * taxa);
}

// ---------------------------------------------------------------------
// gravação
// ---------------------------------------------------------------------

function studioMimeSuportado() {
  if (!window.MediaRecorder) return null;
  const tentativas = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
  return tentativas.find((t) => MediaRecorder.isTypeSupported(t)) || null;
}

function studioExtensao(mime) {
  if (!mime) return '.webm';
  if (mime.includes('wav')) return '.wav';
  if (mime.includes('ogg')) return '.ogg';
  if (mime.includes('mp4')) return '.mp4';
  return '.webm';
}

function studioCabeMaisCamada() {
  return studio.layers.length + 1 < STUDIO_MAX_CAMADAS;
}

// Eco é opcional: com fones, desligado preserva a voz sem cancelamento.
// A opção fica visível no Studio e é guardada por aparelho.
const STUDIO_ECO_CHAVE = 'sarau:studio:cancelar-eco';

function studioCancelaEco() {
  try {
    return localStorage.getItem(STUDIO_ECO_CHAVE) === '1';
  } catch (e) {
    return false;     // modo privado: a escolha vale só por esta sessão
  }
}

function studioDefineCancelaEco(ligado) {
  try {
    localStorage.setItem(STUDIO_ECO_CHAVE, ligado ? '1' : '0');
  } catch (e) { /* sem armazenamento: segue com o valor em memória */ }
}

/** Captura de voz com ganho automático, sem redução de ruído agressiva. */
async function studioAbreMicrofone() {
  const eco = studioCancelaEco();
  const pedido = {
    echoCancellation: eco,
    noiseSuppression: false,
    autoGainControl: true,
    latency: { ideal: 0.01 },
  };
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: pedido });
  } catch (e) {
    // Alguns drivers permitem acesso, mas recusam o perfil de processamento.
    // Tente o formato nativo uma vez; uma permissão negada nunca é repetida.
    if (['OverconstrainedError', 'NotReadableError', 'AbortError'].includes(e.name)) {
      try {
        return await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: { ideal: eco } },
        });
      } catch (fallbackError) { e = fallbackError; }
    }
    console.warn('Studio: falha ao abrir microfone', e.name, e.message);
    const mensagens = {
      NotAllowedError: 'Microfone bloqueado.',
      NotFoundError: 'Nenhum microfone encontrado.',
      NotReadableError: 'Microfone em uso.',
      AbortError: 'Microfone desconectado.',
      OverconstrainedError: 'Formato não suportado.',
    };
    showToast(mensagens[e.name] || 'Erro ao abrir o microfone.');
    return null;
  }
}

/**
 * O take em UM canal, centralizado.
 *
 * Um buffer mono é espalhado igualmente pelos dois lados pelo Web Audio
 * (é a regra de upmix), então mono é o que soa no meio. O caminho torto
 * era o contrário: um take que chega com dois canais e sinal em um só
 * ficava preso naquele lado, do painel até o arquivo salvo.
 *
 * Somar os dois canais resolveria o lado, mas cortaria pela metade o
 * volume de uma gravação legitimamente mono duplicada. Por isso a conta
 * olha o nível de cada canal: quando um deles é silêncio (mais de 20 dB
 * abaixo do outro), ele é descartado em vez de somado.
 */
function studioParaMono(buffer) {
  if (!buffer || buffer.numberOfChannels <= 1) return buffer;

  const canais = [];
  const niveis = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const dados = buffer.getChannelData(c);
    canais.push(dados);
    let soma = 0;
    // uma amostra a cada 64 basta pro nível: é uma média, não uma medida
    for (let i = 0; i < dados.length; i += 64) soma += dados[i] * dados[i];
    niveis.push(Math.sqrt(soma / Math.max(1, Math.ceil(dados.length / 64))));
  }

  const maior = Math.max(...niveis);
  // 0.1 = -20 dB: abaixo disso o canal não está gravando, está vazando
  const usar = canais.filter((_, c) => niveis[c] >= maior * 0.1);
  const fontes = usar.length ? usar : canais;

  const mono = player.audioContext.createBuffer(1, buffer.length, buffer.sampleRate);
  const saida = mono.getChannelData(0);
  for (let i = 0; i < buffer.length; i++) {
    let soma = 0;
    for (let c = 0; c < fontes.length; c++) soma += fontes[c][i];
    saida[i] = soma / fontes.length;
  }
  // Entradas de uma interface podem vir em oposição de fase. Nesse caso
  // a média apaga a voz; preserve o canal com sinal mais forte.
  let energia = 0;
  for (let i = 0; i < saida.length; i += 64) energia += saida[i] * saida[i];
  const nivelMono = Math.sqrt(energia / Math.max(1, Math.ceil(saida.length / 64)));
  if (nivelMono < maior * 0.5) saida.set(canais[niveis.indexOf(maior)]);
  return mono;
}

// Volume inicial de toda gravação nova (150%). Voz de microfone chega bem
// mais baixa que a faixa produzida; é um ponto de partida salvo na receita
// e ajustável no slider da camada (0 a 200%).
const STUDIO_GANHO_GRAVACAO = 1.5;

/** Ida até o fone + volta do microfone, em segundos de relógio.
 *  São estimativas do navegador; valores ausentes não viram um atraso
 *  arbitrário. O esticador só conta quando está no caminho da prévia. */
function studioLatenciaGravacao(stream) {
  const ctx = player.audioContext;
  const segundos = (valor) => Number.isFinite(valor) && valor > 0 ? valor : 0;
  const entrada = stream.getAudioTracks?.()[0]?.getSettings?.().latency;
  const esticador = studio.esticandoAgora
    ? STUDIO_ESTICADOR_ATRASO(ctx.sampleRate) / ctx.sampleRate : 0;
  return segundos(entrada) + segundos(ctx.baseLatency)
    + segundos(ctx.outputLatency) + segundos(esticador);
}

async function studioGravar() {
  if (studio.recordStarting) return;
  if (studio.recording) return studioPararGravacao();
  if (!studio.canEdit) {
    showToast('Studio desligado.');
    return;
  }
  if (!studioCabeMaisCamada()) {
    showToast(`Limite de ${STUDIO_MAX_CAMADAS} camadas.`);
    return;
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
    showToast('Navegador sem gravação.');
    return;
  }

  const trackId = studio.trackId;
  studio.recordStarting = true;
  let stream;
  try {
    stream = await studioAbreMicrofone();
    if (stream) await player.resumeContext();
  } catch (e) {
    stream?.getTracks().forEach((track) => track.stop());
    showToast('Erro ao iniciar o áudio.');
    return;
  } finally {
    studio.recordStarting = false;
  }
  if (!stream) return;
  if (!studioAberto || studio.trackId !== trackId || !studio.canEdit) {
    stream.getTracks().forEach((track) => track.stop());
    return;
  }
  if (player.audioContext.state !== 'running') {
    stream.getTracks().forEach((track) => track.stop());
    showToast('Não foi possível iniciar o áudio.');
    return;
  }

  const mime = studioMimeSuportado();
  let recorder;
  try {
    recorder = new MediaRecorder(stream, {
      ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: 192000,
    });
  } catch (e) {
    stream.getTracks().forEach((t) => t.stop());
    showToast('Erro ao gravar.');
    return;
  }

  // o take só vira áudio decodificável quando o encoder fecha o arquivo,
  // mas a onda tem de aparecer ENQUANTO se grava: um analisador ligado no
  // microfone dá o pico de cada quadro, e é isso que a onda desenha
  try {
    const fonte = player.audioContext.createMediaStreamSource(stream);
    studio.recordAnalyser = player.audioContext.createAnalyser();
    studio.recordAnalyser.fftSize = 1024;
    fonte.connect(studio.recordAnalyser);   // e para aqui: nada volta pro alto-falante
    studio.recordMonitor = fonte;
  } catch (e) {
    studio.recordAnalyser = null;
  }
  studio.recordPeaks = [];

  const pedacos = [];
  let offsetMs = 0;   // pertence a este take, mesmo se outro começar ao decodificar
  recorder.ondataavailable = (e) => { if (e.data && e.data.size) pedacos.push(e.data); };
  let failed = false;
  recorder.onerror = () => {
    failed = true;
    stream.getTracks().forEach((track) => track.stop());
    showToast('Gravação interrompida.');
  };
  recorder.onstop = async () => {
    stream.getTracks().forEach((t) => t.stop());
    studio.recording = false;
    studio.recorder = null;
    studio.recordMonitor?.disconnect();
    studio.recordAnalyser?.disconnect();
    studio.recordAnalyser = null;
    studio.recordMonitor = null;
    // a mistura CONTINUA tocando: parar de gravar é largar o microfone,
    // não parar a música. (A camada nova já está toda no passado do
    // cursor, então não há o que reagendar.)
    studioPintaTransporte();

    if (failed || !studioAberto || studio.trackId !== trackId) return;
    const blob = new Blob(pedacos, { type: recorder.mimeType || mime || 'audio/webm' });
    if (!blob.size) {
      showToast('Gravação vazia.');
      studioPinta();
      return;
    }
    await studioAdicionaGravacao(blob, recorder.mimeType || mime, offsetMs);
  };

  studio.recorder = recorder;
  studio.recording = true;

  // a base toca junto: gravar por cima só faz sentido ouvindo o que já
  // existe. De fone ela nem chega ao microfone; no alto-falante, quem a
  // tira de dentro do take é o "Cancelar eco" (ver `studioAbreMicrofone`).
  if (!studio.playing) studioTocar(studio.position);
  try {
    // `start` é um evento assíncrono, não o instante da primeira amostra.
    // Ancore no relógio do áudio ao pedir a captura e desconte o percurso
    // que faz a voz chegar depois da base. Preserve o valor negativo:
    // no começo da faixa ele inclui a folga de agendamento do transporte.
    offsetMs = (studioPosicao() - studioLatenciaGravacao(stream) * studioVelocidade()) * 1000;
    studio.recordOffsetMs = offsetMs;
    studio.recordStartedAt = Date.now();
    recorder.start();
  } catch (error) {
    stream.getTracks().forEach((track) => track.stop());
    studio.recordMonitor?.disconnect();
    studio.recordAnalyser?.disconnect();
    studio.recordMonitor = null;
    studio.recordAnalyser = null;
    studio.recording = false;
    studio.recorder = null;
    showToast('Erro ao gravar.');
  }
  studioPintaTransporte();
}

/** Um pico por quadro, guardado em ordem: junto com `recordOffsetMs` e a
 *  posição atual, é a onda da gravação em andamento. */
function studioColhePico() {
  if (!studio.recordAnalyser) return;
  const dados = new Uint8Array(studio.recordAnalyser.fftSize);
  studio.recordAnalyser.getByteTimeDomainData(dados);

  let pico = 0;
  for (let i = 0; i < dados.length; i++) {
    const v = Math.abs(dados[i] - 128) / 128;
    if (v > pico) pico = v;
  }
  studio.recordPeaks.push(pico);
}

function studioPararGravacao() {
  if (!studio.recorder) return;
  try { studio.recorder.stop(); } catch (e) { /* já parou */ }
}

/** Vira camada: decodifica o take, calcula a onda e entra na lista como
 *  "não salva" — o arquivo só sobe no "Salvar". */
async function studioAdicionaGravacao(blob, mime, offsetMs = studio.recordOffsetMs) {
  const trackId = studio.trackId;
  let buffer = null;
  try {
    buffer = await player.audioContext.decodeAudioData(await blob.arrayBuffer());
  } catch (e) {
    buffer = null;
  }
  if (!studioAberto || studio.trackId !== trackId) return;
  if (!buffer) {
    showToast('Erro ao ler a gravação.');
    return;
  }
  // A prévia toca este buffer; normalmente sobe o `blob` original. Se
  // for preciso aparar o começo, o arquivo também é atualizado abaixo.
  // Os dois acabam no meio do estéreo: o
  // buffer por ser mono aqui, o blob por ser remisturado na hora de salvar
  // — que também passa por este buffer, e não pelo arquivo.
  buffer = studioParaMono(buffer);

  // A API só aceita entrada >= 0. Zerar um offset negativo sem aparar
  // o áudio devolveria todo o atraso ao take gravado no início da faixa.
  // Grave o mesmo áudio aparado que a prévia usa, inclusive ao reabrir.
  if (offsetMs < 0) {
    const de = Math.round(-offsetMs * buffer.sampleRate / 1000);
    if (de >= buffer.length) {
      showToast('Gravação encerrada antes do início da faixa.');
      studioPinta();
      return;
    }
    buffer = studioApara(buffer, de, buffer.length - de);
    blob = studioParaWav(buffer);
    mime = 'audio/wav';
    offsetMs = 0;
  }

  const numero = studio.layers.length + 1;
  const camada = {
    id: `nova-${Date.now()}`,
    local: true,
    blob,
    extensao: studioExtensao(mime),
    name: `Gravação ${numero}`,
    buffer,
    peaks: studioPicos(buffer),
    audio_url: null,
    offset_ms: Math.round(offsetMs),
    duration_ms: Math.round(buffer.duration * 1000),
    // gravação nasce a 150%: voz de microfone de notebook/celular chega
    // bem mais baixa que a faixa produzida, e a 100% sumia na mistura
    settings: { ...studioAjustesPadrao(), gain: STUDIO_GANHO_GRAVACAO },
  };

  studio.layers.push(camada);
  studio.selected = camada.id;
  studio.sujo = true;
  studio.recordPeaks = [];
  studioCanal(camada);
  studioPinta();
  showToast('Camada adicionada.');
}

// ---------------------------------------------------------------------
// estado: carregar e salvar
// ---------------------------------------------------------------------

function studioAjustesPadrao() {
  return {
    gain: 1,
    muted: false,
    cuts: [],
    joined_cuts: [],
    // ganho e frequência de cada banda, e o bypass do equalizador inteiro
    // (o espelho de sanitize_clip em rooms/studio.py — mudou lá, muda aqui)
    eq: { low: 0, mid: 0, high: 0 },
    eq_hz: SARAU_EQ_BANDAS.reduce((mapa, banda) => {
      mapa[banda.id] = banda.hz;
      return mapa;
    }, {}),
    eq_bypass: false,
    // sem efeito nenhum: o bypass é o estado inicial e a mistura é zero
    // (o espelho de FX_DEFAULTS em rooms/studio.py — mudou lá, muda aqui)
    fx: {
      delay: { enabled: false, time_ms: 320, feedback: 25, mix: 0 },
      reverb: { enabled: false, size: 45, damping: 50, mix: 0 },
    },
  };
}

/** Prepare off-screen. No live Studio/player state changes before every
 *  audio buffer and the playback worklet are ready. */
async function studioCarrega(trackId) {
  const url = player.trackUrls[trackId];
  const receita = async () => {
    const resp = await fetch(`/api/rooms/${ROOM_ID}/studio/?track=${trackId}`, { signal: AbortSignal.timeout(30000) });
    if (!resp.ok) throw new Error('Não foi possível carregar o Studio desta faixa.');
    const dados = await resp.json();
    if (!dados.can_edit) throw new Error('A colaboração de Studio não está disponível nesta sala.');
    const layers = await Promise.all((dados.layers || []).map(async (camada) => {
      const bruto = await studioDecodifica(camada.audio_url);
      if (!bruto) throw new Error(`Não foi possível carregar a camada "${camada.name}".`);
      const buffer = studioParaMono(bruto);
      return { ...camada, buffer, peaks: studioPicos(buffer), local: false,
        duration_ms: Math.round(buffer.duration * 1000) };
    }));
    return { dados, layers };
  };
  const [preparado, baseBuffer] = await Promise.all([
    receita(), studioDecodifica(url), player.stretchPronto,
  ]);
  if (!baseBuffer) throw new Error('Não foi possível carregar o áudio. Tente abrir o Studio novamente.');
  return { ...preparado, trackId, url, baseBuffer, basePeaks: studioPicos(baseBuffer) };
}

/** Commit only the latest successful opening request. */
function studioAdotaPreparacao(pronto) {
  studioPausar();
  studioDescartaCanais();
  studio.trackId = pronto.trackId;
  studio.selected = STUDIO_BASE_ID;
  studio.position = 0;
  studio.selection = null;
  studio.layers = pronto.layers;
  studio.apagadas = [];
  studio.sujo = false;
  studio.settings = pronto.dados.settings;
  studio.canEdit = pronto.dados.can_edit;
  studio.baseBuffer = pronto.baseBuffer;
  studio.basePeaks = pronto.basePeaks;
  studio.baseDurationMs = Math.round(pronto.baseBuffer.duration * 1000);
  studioAplicaCanais();
}

/** Adota o estado que veio do servidor, preservando as gravações desta
 *  sessão que ainda não subiram — perder um take por causa de um evento
 *  de outra pessoa seria o pior jeito de falhar. */
function studioAplicaPayload(dados) {
  studio.canEdit = !!dados.can_edit;
  studio.settings = dados.settings;

  const naoSalvas = studio.layers.filter((c) => c.local);
  studio.layers = (dados.layers || []).map((camada) => Object.assign({}, camada, {
    buffer: null, peaks: null, local: false,
  }));
  studio.layers.push(...naoSalvas);
  if (!studioClip(studio.selected)) studio.selected = STUDIO_BASE_ID;
  studioAplicaCanais();

  // decodifica as camadas do servidor em segundo plano: a onda de cada uma
  // aparece quando ficar pronta, sem travar a abertura do painel
  studio.layers.forEach((camada) => {
    if (camada.local || !camada.audio_url || camada.buffer) return;
    studioDecodifica(camada.audio_url).then((bruto) => {
      if (!bruto) return;
      // o arquivo guardado é o take CRU, então a centralização (ver
      // `studioParaMono`) vale também pra quem abre a faixa depois — senão
      // a camada voltava presa a um lado na próxima sessão
      const buffer = studioParaMono(bruto);
      camada.buffer = buffer;
      camada.peaks = studioPicos(buffer);
      if (!camada.duration_ms) camada.duration_ms = Math.round(buffer.duration * 1000);
      studioPinta();
    });
  });
}

/**
 * A mistura, renderizada fora do tempo real.
 *
 * O MESMO `studioMontaCanal` que toca na prévia é usado aqui, num
 * `OfflineAudioContext`: se fossem dois caminhos diferentes, o arquivo
 * salvo poderia não ser o que a pessoa ouviu — que é o erro mais caro que
 * um editor de áudio pode cometer.
 *
 * A cauda extra no fim existe porque delay e reverb continuam soando
 * depois da última nota; cortar em cima do fim comeria a reverberação.
 */
async function studioRenderiza() {
  const velocidade = studioVelocidade();
  const taxa = player.audioContext.sampleRate;
  const temCauda = studioClips().some(clip => {
    const fx = clip.settings?.fx;
    return !clip.settings?.muted && ((fx?.delay?.enabled && fx.delay.mix > 0)
      || (fx?.reverb?.enabled && fx.reverb.mix > 0));
  });
  const musicais = studioDuracao() + (temCauda ? STUDIO_CAUDA_S : 0);
  const quadros = Math.ceil((musicais / velocidade) * taxa);

  const razao = Math.pow(2, (studio.settings.pitch_semitones || 0) / 12)
    / (studio.settings.varispeed ? 1 : velocidade);
  const usaEsticador = Math.abs(razao - 1) > 0.001 && !!CTX.timeStretchWorkletUrl;

  // O esticador atrasa a saída (ele precisa de contexto antes de
  // reconstruir). Sem descontar, o arquivo salvo nascia com ~40 ms de
  // silêncio na frente e perdia o mesmo tanto do fim — a cada "Salvar".
  // Então renderiza-se um tanto MAIOR e apara-se o começo.
  const atraso = usaEsticador ? STUDIO_ESTICADOR_ATRASO(taxa) : 0;
  const ctx = new OfflineAudioContext(2, Math.max(1, quadros + atraso), taxa);
  const master = ctx.createGain();

  // O MESMO esticador da prévia (`studioAplicaTom`), e não o phase vocoder
  // que a sala usa no Pitch: se aqui fosse outro motor, o arquivo salvo
  // soaria diferente do que a pessoa ouviu — o erro mais caro que um
  // editor de áudio pode cometer. Sem AudioWorklet (navegador antigo) o
  // arquivo sai com o tom que a velocidade produziu, que também é o que
  // se ouviu naquele navegador.
  //
  // O worklet precisa ser carregado NESTE contexto: `addModule` é por
  // contexto de áudio, e este nasce e morre a cada renderização.
  let esticadorNoGrafo = false;
  if (usaEsticador) {
    try {
      await ctx.audioWorklet.addModule(CTX.timeStretchWorkletUrl);
      const tom = new AudioWorkletNode(ctx, 'sarau-time-stretch', {
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
      });
      tom.parameters.get('pitchRatio').value = razao;
      master.connect(tom);
      tom.connect(ctx.destination);
      esticadorNoGrafo = true;
    } catch (e) {
      master.connect(ctx.destination);
    }
  } else {
    master.connect(ctx.destination);
  }

  studioClips().forEach((clip) => {
    if (!clip.buffer || !clip.settings) return;
    const canal = studioMontaCanal(ctx, master, clip.settings);
    const entra = (clip.offset_ms || 0) / 1000;
    studioSegmentos(clip).forEach((parte) => {
      const fonte = ctx.createBufferSource();
      fonte.buffer = clip.buffer;
      fonte.playbackRate.value = velocidade;
      fonte.connect(canal.entrada);
      fonte.start((entra + parte.inicio) / velocidade, parte.de, parte.ate - parte.de);
    });
  });

  const bruto = await ctx.startRendering();
  // sem esticador não há nada a aparar (e `atraso` é 0)
  if (!esticadorNoGrafo || !atraso) return bruto;
  return studioApara(bruto, atraso, quadros);
}

/** Corta `de` amostras do começo e devolve `quantas` amostras. Usado no
 *  início das gravações e na compensação do esticador da mistura salva. */
function studioApara(buffer, de, quantas) {
  const canais = buffer.numberOfChannels;
  const total = Math.max(1, Math.min(quantas, buffer.length - de));
  const saida = new AudioBuffer({
    length: total,
    numberOfChannels: canais,
    sampleRate: buffer.sampleRate,
  });
  for (let c = 0; c < canais; c++) {
    saida.copyToChannel(buffer.getChannelData(c).subarray(de, de + total), c);
  }
  return saida;
}

/** WAV de 16 bits. É o único formato que o navegador escreve sem um
 *  codificador embarcado — e é sem perda, o que importa quando o arquivo
 *  vai VIRAR a faixa da sala. */
function studioParaWav(buffer) {
  const canais = Math.min(2, buffer.numberOfChannels);
  const quadros = buffer.length;
  const bytes = 44 + quadros * canais * 2;
  const saida = new DataView(new ArrayBuffer(bytes));

  const texto = (pos, valor) => {
    for (let i = 0; i < valor.length; i++) saida.setUint8(pos + i, valor.charCodeAt(i));
  };
  texto(0, 'RIFF');
  saida.setUint32(4, bytes - 8, true);
  texto(8, 'WAVEfmt ');
  saida.setUint32(16, 16, true);          // tamanho do bloco fmt
  saida.setUint16(20, 1, true);           // PCM
  saida.setUint16(22, canais, true);
  saida.setUint32(24, buffer.sampleRate, true);
  saida.setUint32(28, buffer.sampleRate * canais * 2, true);
  saida.setUint16(32, canais * 2, true);
  saida.setUint16(34, 16, true);
  texto(36, 'data');
  saida.setUint32(40, quadros * canais * 2, true);

  const dados = [];
  for (let c = 0; c < canais; c++) dados.push(buffer.getChannelData(c));

  let pos = 44;
  for (let i = 0; i < quadros; i++) {
    for (let c = 0; c < canais; c++) {
      // corta em ±1 antes de converter: somar camadas pode passar de 1, e
      // o que passa vira estalo se der a volta no inteiro
      const v = Math.max(-1, Math.min(1, dados[c][i]));
      saida.setInt16(pos, v < 0 ? v * 0x8000 : v * 0x7fff, true);
      pos += 2;
    }
  }
  return new Blob([saida.buffer], { type: 'audio/wav' });
}

/**
 * "Salvar": a mistura VIRA a faixa da sala.
 *
 * Três passos, nesta ordem de propósito:
 *
 *  1. **guarda o material bruto** — apaga as camadas marcadas, sobe os
 *     takes que ainda não subiram e grava a receita. É a rede de
 *     segurança: renderizar acontece no navegador e pode falhar (memória,
 *     aba fechada), e o trabalho não pode morrer junto;
 *  2. **mistura** tudo num arquivo só;
 *  3. **troca o arquivo da faixa** e avisa a sala. O servidor então joga
 *     a receita fora, porque ela agora está DENTRO do áudio — mantê-la
 *     faria o Studio aplicar tudo de novo por cima na próxima abertura.
 */
async function studioSalva() {
  if (!studio.canEdit || !studio.trackId) return false;

  // Enquanto salva, o que chega pelo WebSocket é ignorado (ver
  // `player.onStudioUpdate`). Subir uma camada avisa a sala na hora, e esse
  // aviso carrega a receita como ela está NO SERVIDOR — ou seja, ainda sem
  // os cortes e ajustes que só vão no passo seguinte.
  studio.salvando = true;
  const pronto = (ok) => { studio.salvando = false; return ok; };

  for (const id of studio.apagadas) {
    await apiRequest(
      `/api/rooms/${ROOM_ID}/studio-layers/?track=${studio.trackId}&layer=${id}`, 'DELETE');
  }
  studio.apagadas = [];

  for (const camada of studio.layers.filter((c) => c.local)) {
    const corpo = new FormData();
    corpo.append('track', studio.trackId);
    corpo.append('audio', camada.blob, `take${camada.extensao}`);
    corpo.append('name', camada.name);
    corpo.append('offset_ms', String(camada.offset_ms));
    corpo.append('duration_ms', String(camada.duration_ms));
    corpo.append('settings', JSON.stringify(camada.settings));

    const resp = await fetch(`/api/rooms/${ROOM_ID}/studio-layers/`, {
      method: 'POST',
      headers: { 'X-CSRFToken': CSRF_TOKEN },
      body: corpo,
    });
    if (!resp.ok) {
      const erro = await resp.json().catch(() => ({}));
      studioErro(Object.values(erro).flat()[0] || 'Não foi possível enviar a gravação.');
      return pronto(false);
    }
    camada.local = false;
    camada.blob = null;
  }

  const receita = await postJson(`/api/rooms/${ROOM_ID}/studio/`, {
    track: studio.trackId,
    settings: studio.settings,
    layers: studio.layers.filter((c) => !c.local).map((c) => ({
      id: c.id, name: c.name, offset_ms: c.offset_ms, settings: c.settings,
    })),
  });
  if (!receita.ok) {
    studioErro(Object.values(receita.data || {}).flat()[0] || 'Não foi possível salvar.');
    return pronto(false);
  }

  let mistura;
  try {
    mistura = await studioRenderiza();
  } catch (e) {
    studioErro('Não foi possível misturar a faixa neste navegador.');
    return pronto(false);
  }

  const corpo = new FormData();
  corpo.append('track', studio.trackId);
  corpo.append('audio', studioParaWav(mistura), 'mix.wav');
  corpo.append('duration_ms', String(Math.round(studioDuracao() * 1000 / studioVelocidade())));
  // o BPM e o tom que o arquivo novo TEM — os mesmos dos chips lá em cima
  // (ver studioPintaChipsMusicais). O servidor guarda os dois e só a
  // âncora da batida é medida de novo.
  if (typeof studioFichaOriginal !== 'undefined') {
    if (studioFichaOriginal.bpm) {
      corpo.append('bpm', String(Math.round(studioFichaOriginal.bpm * studioVelocidade() * 10000) / 10000));
    }
    if (studioFichaOriginal.key) {
      corpo.append('key', studioTransporTom(studioFichaOriginal.key, studioTom()));
    }
  }

  const resp = await fetch(`/api/rooms/${ROOM_ID}/studio-render/`, {
    method: 'POST',
    headers: { 'X-CSRFToken': CSRF_TOKEN },
    body: corpo,
  });
  if (!resp.ok) {
    const erro = await resp.json().catch(() => ({}));
    studioErro(Object.values(erro).flat()[0] || 'Não foi possível substituir a faixa.');
    return pronto(false);
  }

  const dados = await resp.json();
  player.trackUrls[dados.track_id] = dados.file_url;
  // a ficha guardada era do áudio anterior: na próxima abertura ela vem do
  // servidor, já com o BPM e o tom novos
  esqueceAnalise(dados.track_id);
  studio.sujo = false;
  return pronto(true);
}

// o Studio de uma faixa mudou em outro dispositivo (ou por outra pessoa,
// com a colaboração ligada): adota o estado novo em vez de continuar
// editando um que já não existe
player.onStudioUpdate = (trackId, payload, autor) => {
  if (!payload || studio.trackId !== trackId) return;
  // no meio de um "Salvar", a verdade é a resposta do POST — e não o aviso
  // que a própria subida de camada acabou de espalhar pela sala
  if (studio.salvando) return;
  // o próprio eco (o autor recebe a mensagem junto com a sala, e uma
  // gravação enviada já chega aqui antes da resposta do POST): adota calado
  if (autor === CURRENT_USER_ID) {
    studioAplicaPayload(payload);
    studioPinta();
    return;
  }
  if (studio.sujo) {
    showToast('Outra pessoa salvou esta faixa.');
    return;
  }
  studioAplicaPayload(payload);
  studioPinta();
};

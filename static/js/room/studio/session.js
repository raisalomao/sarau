const STUDIO_CAUDA_S = 2.5;

function STUDIO_ESTICADOR_ATRASO(taxa) {
  return Math.round(0.020 * taxa + 0.008 * taxa + 128 + 0.010 * taxa);
}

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

const STUDIO_ECO_CHAVE = 'sarau:studio:cancelar-eco';

function studioCancelaEco() {
  try {
    return localStorage.getItem(STUDIO_ECO_CHAVE) === '1';
  } catch (e) {
    return false;
  }
}

function studioDefineCancelaEco(ligado) {
  try {
    localStorage.setItem(STUDIO_ECO_CHAVE, ligado ? '1' : '0');
  } catch (e) {  }
}

const STUDIO_MIC_CHAVE = 'sarau:studio:microfone';

function studioMicrofoneEscolhido() {
  try {
    return localStorage.getItem(STUDIO_MIC_CHAVE) || '';
  } catch (e) {
    return '';
  }
}

function studioGuardaMicrofone(id) {
  try {
    localStorage.setItem(STUDIO_MIC_CHAVE, id || '');
  } catch (e) {  }
}

const STUDIO_PERGUNTAR_MIC_CHAVE = 'sarau:studio:perguntar-microfone';

function studioPerguntaMicrofone() {
  try {
    return localStorage.getItem(STUDIO_PERGUNTAR_MIC_CHAVE) === '1';
  } catch (e) {
    return false;
  }
}

function studioDefinePerguntaMicrofone(ligado) {
  try {
    localStorage.setItem(STUDIO_PERGUNTAR_MIC_CHAVE, ligado ? '1' : '0');
  } catch (e) {  }
}

function studioAvisaFalhaMic(e) {
  console.warn('Studio: falha ao abrir microfone', e?.name, e?.message);
  const mensagens = {
    NotAllowedError: 'Microfone bloqueado.',
    NotFoundError: 'Nenhum microfone encontrado.',
    NotReadableError: 'Microfone em uso.',
    AbortError: 'Microfone desconectado.',
    OverconstrainedError: e?.constraint === 'deviceId' ? 'Microfone desconectado.' : 'Formato não suportado.',
  };
  showToast(mensagens[e?.name] || 'Erro ao abrir o microfone.');
}

async function studioListaMicrofones() {
  const entradas = async () => (await navigator.mediaDevices.enumerateDevices())
    .filter((d) => d.kind === 'audioinput' && d.deviceId !== 'communications');
  let lista = await entradas();
  if (!lista.length || lista.some((d) => !d.label || !d.deviceId)) {
    const teste = await navigator.mediaDevices.getUserMedia({ audio: true });
    teste.getTracks().forEach((track) => track.stop());
    lista = await entradas();
  }
  return lista
    .filter((d) => d.deviceId)
    .map((d, i) => ({ id: d.deviceId, nome: d.label || `Microfone ${i + 1}` }));
}

async function studioAbreMicrofone(deviceId) {
  const eco = studioCancelaEco();
  const dispositivo = deviceId ? { deviceId: { exact: deviceId } } : {};
  const pedido = {
    ...dispositivo,
    echoCancellation: eco,
    noiseSuppression: false,
    autoGainControl: true,
    latency: { ideal: 0.01 },
  };
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: pedido });
  } catch (e) {
    if (['OverconstrainedError', 'NotReadableError', 'AbortError'].includes(e.name) && e.constraint !== 'deviceId') {
      try {
        return await navigator.mediaDevices.getUserMedia({
          audio: { ...dispositivo, echoCancellation: { ideal: eco } },
        });
      } catch (fallbackError) { e = fallbackError; }
    }
    studioAvisaFalhaMic(e);
    return null;
  }
}

function studioParaMono(buffer) {
  if (!buffer || buffer.numberOfChannels <= 1) return buffer;

  const canais = [];
  const niveis = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const dados = buffer.getChannelData(c);
    canais.push(dados);
    let soma = 0;
    for (let i = 0; i < dados.length; i += 64) soma += dados[i] * dados[i];
    niveis.push(Math.sqrt(soma / Math.max(1, Math.ceil(dados.length / 64))));
  }

  const maior = Math.max(...niveis);
  const usar = canais.filter((_, c) => niveis[c] >= maior * 0.1);
  const fontes = usar.length ? usar : canais;

  const mono = player.audioContext.createBuffer(1, buffer.length, buffer.sampleRate);
  const saida = mono.getChannelData(0);
  for (let i = 0; i < buffer.length; i++) {
    let soma = 0;
    for (let c = 0; c < fontes.length; c++) soma += fontes[c][i];
    saida[i] = soma / fontes.length;
  }
  let energia = 0;
  for (let i = 0; i < saida.length; i += 64) energia += saida[i] * saida[i];
  const nivelMono = Math.sqrt(energia / Math.max(1, Math.ceil(saida.length / 64)));
  if (nivelMono < maior * 0.5) saida.set(canais[niveis.indexOf(maior)]);
  return mono;
}

const STUDIO_GANHO_GRAVACAO = 1.5;

function studioLatenciaGravacao(stream) {
  const ctx = player.audioContext;
  const segundos = (valor) => Number.isFinite(valor) && valor > 0 ? valor : 0;
  const entrada = stream.getAudioTracks?.()[0]?.getSettings?.().latency;
  const esticador = studio.esticandoAgora
    ? STUDIO_ESTICADOR_ATRASO(ctx.sampleRate) / ctx.sampleRate : 0;
  return segundos(entrada) + segundos(ctx.baseLatency)
    + segundos(ctx.outputLatency) + segundos(esticador);
}

function studioPodeGravar() {
  if (!studio.canEdit) {
    showToast('Studio desligado.');
    return false;
  }
  if (!studioCabeMaisCamada()) {
    showToast(`Limite de ${STUDIO_MAX_CAMADAS} camadas.`);
    return false;
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
    showToast('Navegador sem gravação.');
    return false;
  }
  return true;
}

async function studioGravar(deviceId) {
  if (studio.recordStarting) return;
  if (studio.recording) return studioPararGravacao();
  if (!studioPodeGravar()) return;

  const trackId = studio.trackId;
  studio.recordStarting = true;
  let stream;
  try {
    stream = await studioAbreMicrofone(deviceId);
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

  try {
    const fonte = player.audioContext.createMediaStreamSource(stream);
    studio.recordAnalyser = player.audioContext.createAnalyser();
    studio.recordAnalyser.fftSize = 1024;
    fonte.connect(studio.recordAnalyser);
    studio.recordMonitor = fonte;
  } catch (e) {
    studio.recordAnalyser = null;
  }
  studio.recordPeaks = [];

  const pedacos = [];
  let offsetMs = 0;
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

  if (!studio.playing) studioTocar(studio.position);
  try {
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
  try { studio.recorder.stop(); } catch (e) {  }
}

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
  buffer = studioParaMono(buffer);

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

function studioAjustesPadrao() {
  return {
    gain: 1,
    muted: false,
    cuts: [],
    joined_cuts: [],
    eq: { low: 0, mid: 0, high: 0 },
    eq_hz: SARAU_EQ_BANDAS.reduce((mapa, banda) => {
      mapa[banda.id] = banda.hz;
      return mapa;
    }, {}),
    eq_bypass: false,
    fx: {
      delay: { enabled: false, time_ms: 320, feedback: 25, mix: 0 },
      reverb: { enabled: false, size: 45, damping: 50, pre_delay_ms: 20, width: 80, mix: 0 },
    },
  };
}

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

  studio.layers.forEach((camada) => {
    if (camada.local || !camada.audio_url || camada.buffer) return;
    studioDecodifica(camada.audio_url).then((bruto) => {
      if (!bruto) return;
      const buffer = studioParaMono(bruto);
      camada.buffer = buffer;
      camada.peaks = studioPicos(buffer);
      if (!camada.duration_ms) camada.duration_ms = Math.round(buffer.duration * 1000);
      studioPinta();
    });
  });
}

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

  const atraso = usaEsticador ? STUDIO_ESTICADOR_ATRASO(taxa) : 0;
  const ctx = new OfflineAudioContext(2, Math.max(1, quadros + atraso), taxa);
  const master = ctx.createGain();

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
  if (!esticadorNoGrafo || !atraso) return bruto;
  return studioApara(bruto, atraso, quadros);
}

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
  saida.setUint32(16, 16, true);
  saida.setUint16(20, 1, true);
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
      const v = Math.max(-1, Math.min(1, dados[c][i]));
      saida.setInt16(pos, v < 0 ? v * 0x8000 : v * 0x7fff, true);
      pos += 2;
    }
  }
  return new Blob([saida.buffer], { type: 'audio/wav' });
}

async function studioSalva() {
  if (!studio.canEdit || !studio.trackId) return false;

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
  esqueceAnalise(dados.track_id);
  studio.sujo = false;
  return pronto(true);
}

player.onStudioUpdate = (trackId, payload, autor) => {
  if (!payload || studio.trackId !== trackId) return;
  if (studio.salvando) return;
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

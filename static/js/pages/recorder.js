(function () {
  const CHAVE_METRONOMO = 'sarau:gravar:metronomo';
  const BPM_PADRAO = 140;
  const CLIQUE_FORTE_TAXA = 1.26;
  const LIMITE_MS = 30 * 60 * 1000;
  const BARRA_MS = 50;
  const BPM_MIN = 40;
  const BPM_MAX = 240;

  function lerLocal(chave) {
    try {
      return localStorage.getItem(chave);
    } catch (e) {
      return null;
    }
  }

  function guardarLocal(chave, valor) {
    try {
      localStorage.setItem(chave, valor);
    } catch (e) {
      return;
    }
  }

  function doisDigitos(n) {
    return String(n).padStart(2, '0');
  }

  function formataRelogio(ms) {
    const total = Math.max(0, Math.floor(ms / 10));
    const centesimos = total % 100;
    const segundos = Math.floor(total / 100) % 60;
    const minutos = Math.floor(total / 6000) % 60;
    const horas = Math.floor(total / 360000);
    return `${doisDigitos(horas)}:${doisDigitos(minutos)}:${doisDigitos(segundos)}.${doisDigitos(centesimos)}`;
  }

  function tituloDaGravacao(data) {
    return `Gravação de ${doisDigitos(data.getDate())}/${doisDigitos(data.getMonth() + 1)}, ${doisDigitos(data.getHours())}:${doisDigitos(data.getMinutes())}`;
  }

  function nomeDoArquivo(data) {
    return `Gravação de ${doisDigitos(data.getDate())}-${doisDigitos(data.getMonth() + 1)} ${doisDigitos(data.getHours())}h${doisDigitos(data.getMinutes())}.wav`;
  }

  function normaliza(texto) {
    return String(texto || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
  }

  function mimeSuportado() {
    if (!window.MediaRecorder) return null;
    const tentativas = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
    return tentativas.find((t) => MediaRecorder.isTypeSupported(t)) || null;
  }

  function paraMono(buffer) {
    if (buffer.numberOfChannels === 1) return buffer.getChannelData(0);
    const saida = new Float32Array(buffer.length);
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const canal = buffer.getChannelData(c);
      for (let i = 0; i < canal.length; i++) saida[i] += canal[i] / buffer.numberOfChannels;
    }
    return saida;
  }

  function paraWav(amostras, taxa) {
    const bytes = 44 + amostras.length * 2;
    const saida = new DataView(new ArrayBuffer(bytes));
    const texto = (pos, valor) => {
      for (let i = 0; i < valor.length; i++) saida.setUint8(pos + i, valor.charCodeAt(i));
    };
    texto(0, 'RIFF');
    saida.setUint32(4, bytes - 8, true);
    texto(8, 'WAVEfmt ');
    saida.setUint32(16, 16, true);
    saida.setUint16(20, 1, true);
    saida.setUint16(22, 1, true);
    saida.setUint32(24, taxa, true);
    saida.setUint32(28, taxa * 2, true);
    saida.setUint16(32, 2, true);
    saida.setUint16(34, 16, true);
    texto(36, 'data');
    saida.setUint32(40, amostras.length * 2, true);
    let pos = 44;
    for (let i = 0; i < amostras.length; i++) {
      const v = Math.max(-1, Math.min(1, amostras[i]));
      saida.setInt16(pos, v < 0 ? v * 0x8000 : v * 0x7fff, true);
      pos += 2;
    }
    return new Blob([saida.buffer], { type: 'audio/wav' });
  }

  let bytesDoClique = null;

  function baixaClique(src) {
    if (!src) return Promise.resolve(null);
    if (!bytesDoClique) {
      bytesDoClique = fetch(src)
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error('clique'))))
        .catch(() => {
          bytesDoClique = null;
          return null;
        });
    }
    return bytesDoClique;
  }

  function ataqueDoClique(buffer) {
    let pico = 0;
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const d = buffer.getChannelData(c);
      for (let i = 0; i < d.length; i++) if (Math.abs(d[i]) > pico) pico = Math.abs(d[i]);
    }
    let primeiro = buffer.length;
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const d = buffer.getChannelData(c);
      for (let i = 0; i < primeiro; i++) {
        if (Math.abs(d[i]) > pico * 0.05) { primeiro = i; break; }
      }
    }
    return primeiro < buffer.length ? primeiro / buffer.sampleRate : 0;
  }

  window.SarauGravador = {
    mount(root, { csrfToken, showToast }) {
      const byId = (id) => root.querySelector(`[data-sarau-id="${id}"], #${id}`);
      const deviceModal = byId('recDeviceModal');
      const recModal = byId('recModal');
      const saveModal = byId('recSaveModal');
      if (!deviceModal || !recModal || !saveModal) return { abrir() {}, dispose() {} };

      const deviceList = byId('recDeviceList');
      const deviceEmpty = byId('recDeviceEmpty');
      const openBtn = byId('recOpenBtn');
      const deviceCancel = byId('recDeviceCancel');
      const recCard = recModal.querySelector('.rec-card');
      const recTitle = byId('recTitle');
      const metroBtn = byId('recMetroBtn');
      const beats = Array.from(byId('recBeats').children);
      const bpmInput = byId('recBpm');
      const expandBtn = byId('recExpandBtn');
      const pauseBtn = byId('recPauseBtn');
      const listenBtn = byId('recListenBtn');
      const stage = byId('recStage');
      const clock = byId('recClock');
      const clockText = byId('recClockText');
      const canvas = byId('recWave');
      const cancelBtn = byId('recCancelBtn');
      const saveBtn = byId('recSaveBtn');
      const retryBtn = byId('recRetryBtn');
      const saveSub = byId('recSaveSub');
      const saveBack = byId('recSaveBack');
      const saveSearch = byId('recSaveSearch');
      const saveEmpty = byId('recSaveEmpty');
      const roomList = byId('recRoomList');

      let ctx = null;
      let stream = null;
      let fonte = null;
      let analisador = null;
      let amostra = null;
      let dispositivo = '';
      let medidorQuadro = 0;
      let medidorSinalEm = 0;
      let recorder = null;
      let pedacos = [];
      let descartar = false;
      let fase = 'fechado';
      let pausado = false;
      let pausadoEm = 0;
      let revisao = null;
      let revisaoQuadro = 0;
      let arraste = null;
      let inicio = 0;
      let decorrido = 0;
      let picos = [];
      let picoAtual = 0;
      let ultimaBarra = 0;
      let quadro = 0;
      let agenda = 0;
      let proximaBatida = 0;
      let indiceBatida = 0;
      let batidas = [];
      let gravacao = null;
      let enviando = false;
      let metronomoLigado = lerLocal(CHAVE_METRONOMO) === '1';
      let bpm = BPM_PADRAO;
      let clique = null;

      bpmInput.value = String(bpm);
      metroBtn.setAttribute('aria-pressed', String(metronomoLigado));

      function garanteContexto() {
        if (!ctx || ctx.state === 'closed') {
          ctx = new (window.AudioContext || window.webkitAudioContext)();
          clique = null;
          carregaClique(ctx);
        }
        if (ctx.state === 'suspended') ctx.resume().catch(() => {});
        return ctx;
      }

      async function carregaClique(contexto) {
        const bytes = await baixaClique(metroBtn.dataset.clickSrc);
        if (!bytes || contexto !== ctx) return;
        try {
          const buffer = await contexto.decodeAudioData(bytes.slice(0));
          if (contexto === ctx) clique = { buffer, ataque: ataqueDoClique(buffer) };
        } catch (e) {
          clique = null;
        }
      }

      function soltaEntrada() {
        if (fonte) {
          try { fonte.disconnect(); } catch (e) { fonte = null; }
        }
        fonte = null;
        analisador = null;
        if (stream) stream.getTracks().forEach((t) => t.stop());
        stream = null;
      }

      async function abreEntrada(id) {
        soltaEntrada();
        const audio = id ? { deviceId: { exact: id } } : true;
        stream = await navigator.mediaDevices.getUserMedia({ audio });
        const contexto = garanteContexto();
        fonte = contexto.createMediaStreamSource(stream);
        analisador = contexto.createAnalyser();
        analisador.fftSize = 2048;
        amostra = new Float32Array(analisador.fftSize);
        fonte.connect(analisador);
      }

      function picoDaEntrada() {
        if (!analisador) return 0;
        analisador.getFloatTimeDomainData(amostra);
        let maior = 0;
        for (let i = 0; i < amostra.length; i++) {
          const v = Math.abs(amostra[i]);
          if (v > maior) maior = v;
        }
        return maior;
      }

      function mostra(overlay) {
        window.SarauUI.closeAll();
        overlay.classList.remove('is-closing');
        overlay.hidden = false;
      }

      function esconde(overlay) {
        overlay.hidden = true;
      }

      function mensagemDoErro(e) {
        if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) return 'Permita o acesso ao microfone no navegador para gravar.';
        if (e && e.name === 'NotFoundError') return 'Nenhum microfone encontrado.';
        if (e && e.name === 'NotReadableError') return 'O microfone está sendo usado por outro programa.';
        return 'Não deu para abrir o microfone.';
      }

      async function listaMicrofones() {
        let lista = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
        if (lista.length && lista.every((d) => !d.label)) {
          const teste = await navigator.mediaDevices.getUserMedia({ audio: true });
          teste.getTracks().forEach((t) => t.stop());
          lista = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
        }
        return lista.filter((d) => d.deviceId !== 'communications');
      }

      function pintaMedidor() {
        const item = deviceList.querySelector('.rec-device.is-selected');
        const barra = item && item.querySelector('.rec-meter-fill');
        const rotulo = item && item.querySelector('.rec-meter-label');
        const pico = picoDaEntrada();
        const agora = performance.now();
        if (pico > 0.02) medidorSinalEm = agora;
        if (barra) barra.style.width = `${Math.round(Math.min(1, pico * 1.6) * 100)}%`;
        if (rotulo) {
          const captando = agora - medidorSinalEm < 1500;
          rotulo.textContent = captando ? 'Captando' : 'Sem sinal';
          rotulo.classList.toggle('is-on', captando);
        }
        medidorQuadro = requestAnimationFrame(pintaMedidor);
      }

      function paraMedidor() {
        cancelAnimationFrame(medidorQuadro);
        medidorQuadro = 0;
      }

      async function escolheDispositivo(id) {
        dispositivo = id;
        deviceList.querySelectorAll('.rec-device').forEach((el) => {
          el.classList.toggle('is-selected', el.dataset.device === id);
        });
        paraMedidor();
        openBtn.disabled = true;
        try {
          await abreEntrada(id);
          if (fase !== 'dispositivo' || dispositivo !== id) return;
          deviceEmpty.hidden = true;
          openBtn.disabled = false;
          medidorSinalEm = 0;
          pintaMedidor();
        } catch (e) {
          deviceEmpty.textContent = mensagemDoErro(e);
          deviceEmpty.hidden = false;
        }
      }

      function linhaDoDispositivo(d, indice) {
        const rotulo = document.createElement('label');
        rotulo.className = 'rec-device';
        rotulo.dataset.device = d.deviceId;
        const topo = document.createElement('span');
        topo.className = 'rec-device-top';
        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = 'rec-device';
        radio.value = d.deviceId;
        radio.checked = indice === 0;
        radio.addEventListener('change', () => escolheDispositivo(d.deviceId));
        const textos = document.createElement('span');
        textos.className = 'rec-device-text';
        const nome = document.createElement('span');
        nome.className = 'rec-device-name';
        nome.textContent = (d.label || `Microfone ${indice + 1}`).replace(/^(Padrão|Default)\s*-\s*/i, '');
        textos.append(nome);
        if (d.deviceId === 'default') {
          const sub = document.createElement('span');
          sub.className = 'rec-device-meta';
          sub.textContent = 'Padrão do sistema';
          textos.append(sub);
        }
        topo.append(radio, textos);
        const medidor = document.createElement('span');
        medidor.className = 'rec-meter';
        medidor.innerHTML = '<span class="rec-meter-track" aria-hidden="true"><span class="rec-meter-fill"></span></span><span class="rec-meter-label">Sem sinal</span>';
        rotulo.append(topo, medidor);
        return rotulo;
      }

      async function abrir() {
        if (fase !== 'fechado') return;
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !mimeSuportado()) {
          showToast('Este navegador não consegue gravar áudio.');
          return;
        }
        fase = 'dispositivo';
        bpm = BPM_PADRAO;
        bpmInput.value = String(bpm);
        garanteContexto();
        deviceList.replaceChildren();
        deviceEmpty.textContent = 'Procurando microfones…';
        deviceEmpty.hidden = false;
        openBtn.disabled = true;
        mostra(deviceModal);
        let lista = [];
        try {
          lista = await listaMicrofones();
        } catch (e) {
          if (fase !== 'dispositivo') return;
          deviceEmpty.textContent = mensagemDoErro(e);
          return;
        }
        if (fase !== 'dispositivo') return;
        if (!lista.length) {
          deviceEmpty.textContent = 'Nenhum microfone encontrado.';
          return;
        }
        deviceEmpty.hidden = true;
        deviceList.replaceChildren(...lista.map(linhaDoDispositivo));
        escolheDispositivo(lista[0].deviceId);
        requestAnimationFrame(() => deviceList.querySelector('input:checked')?.focus());
      }

      function pintaBatidas() {
        const agora = ctx ? ctx.currentTime : 0;
        let atual = -1;
        for (let i = batidas.length - 1; i >= 0; i--) {
          if (batidas[i].t <= agora) { atual = batidas[i].n; break; }
        }
        while (batidas.length > 8 && batidas[1].t <= agora) batidas.shift();
        beats.forEach((el, i) => el.classList.toggle('is-on', metronomoLigado && fase === 'gravando' && !pausado && i === atual));
      }

      function tocaClique(tempo, forte) {
        const ganho = ctx.createGain();
        let fonte;
        let inicio = tempo;
        if (clique) {
          fonte = ctx.createBufferSource();
          fonte.buffer = clique.buffer;
          const taxa = forte ? CLIQUE_FORTE_TAXA : 1;
          fonte.playbackRate.value = taxa;
          ganho.gain.value = forte ? 1.4 : 1.0;
          inicio = Math.max(ctx.currentTime, tempo - clique.ataque / taxa);
        } else {
          fonte = ctx.createOscillator();
          fonte.type = 'square';
          fonte.frequency.value = forte ? 1600 : 1000;
          ganho.gain.setValueAtTime(0.0001, tempo);
          ganho.gain.exponentialRampToValueAtTime(forte ? 0.5 : 0.28, tempo + 0.002);
          ganho.gain.exponentialRampToValueAtTime(0.0001, tempo + 0.045);
        }
        fonte.connect(ganho);
        ganho.connect(ctx.destination);
        fonte.onended = () => {
          fonte.disconnect();
          ganho.disconnect();
        };
        fonte.start(inicio);
        if (!clique) fonte.stop(tempo + 0.06);
      }

      function agendaBatidas() {
        if (!ctx) return;
        while (proximaBatida < ctx.currentTime + 0.25) {
          const n = indiceBatida % 4;
          if (metronomoLigado) tocaClique(proximaBatida, n === 0);
          batidas.push({ t: proximaBatida, n });
          proximaBatida += 60 / bpm;
          indiceBatida += 1;
        }
      }

      function ajustaCanvas() {
        const escala = window.devicePixelRatio || 1;
        const largura = Math.round(canvas.clientWidth * escala);
        const altura = Math.round(canvas.clientHeight * escala);
        if (canvas.width !== largura || canvas.height !== altura) {
          canvas.width = largura;
          canvas.height = altura;
        }
        return escala;
      }

      function desenhaOnda() {
        const escala = ajustaCanvas();
        const g = canvas.getContext('2d');
        const largura = canvas.width;
        const altura = canvas.height;
        g.clearRect(0, 0, largura, altura);
        const passo = 4 * escala;
        const espessura = 2 * escala;
        const centro = Math.round(largura / 2);
        const meio = altura / 2;
        const cursor = revisao ? revisao.posicao / (BARRA_MS / 1000) : picos.length;
        const de = Math.max(0, Math.floor(cursor - centro / passo) - 1);
        const ate = Math.min(picos.length, Math.ceil(cursor + (largura - centro) / passo) + 1);
        for (let i = de; i < ate; i++) {
          const x = centro + (i - cursor) * passo;
          const h = Math.max(2 * escala, Math.min(1, Math.sqrt(picos[i]) * 1.15) * altura * 0.86);
          g.fillStyle = i < cursor ? '#ff3b30' : 'rgba(255, 59, 48, 0.38)';
          g.fillRect(x, meio - h / 2, espessura, h);
        }
      }

      function duracaoGravada() {
        return picos.length * (BARRA_MS / 1000);
      }

      function pintaRevisao() {
        if (!revisao) return;
        clockText.textContent = formataRelogio(revisao.posicao * 1000);
        listenBtn.setAttribute('aria-pressed', String(!!revisao.fonte));
        listenBtn.setAttribute('aria-label', revisao.fonte ? 'Parar de ouvir' : 'Ouvir o que foi gravado');
        listenBtn.disabled = !revisao.buffer;
        desenhaOnda();
      }

      function paraDeOuvir() {
        cancelAnimationFrame(revisaoQuadro);
        revisaoQuadro = 0;
        if (!revisao || !revisao.fonte) return;
        const fonte = revisao.fonte;
        revisao.fonte = null;
        fonte.onended = null;
        try { fonte.stop(); } catch (e) { fonte.disconnect(); }
        fonte.disconnect();
      }

      function quadroDaRevisao() {
        if (!revisao || !revisao.fonte) return;
        revisao.posicao = Math.min(revisao.limite, revisao.de + (ctx.currentTime - revisao.t0));
        pintaRevisao();
        revisaoQuadro = requestAnimationFrame(quadroDaRevisao);
      }

      function ouve() {
        if (!revisao || !revisao.buffer || revisao.fonte) return;
        if (revisao.posicao >= revisao.limite - 0.05) revisao.posicao = 0;
        const fonte = ctx.createBufferSource();
        fonte.buffer = revisao.buffer;
        fonte.connect(ctx.destination);
        revisao.fonte = fonte;
        revisao.de = revisao.posicao;
        revisao.t0 = ctx.currentTime;
        fonte.onended = () => {
          if (!revisao || revisao.fonte !== fonte) return;
          revisao.fonte = null;
          revisao.posicao = revisao.limite;
          cancelAnimationFrame(revisaoQuadro);
          pintaRevisao();
        };
        fonte.start(0, Math.min(revisao.posicao, revisao.buffer.duration), Math.max(0, revisao.limite - revisao.posicao));
        pintaRevisao();
        revisaoQuadro = requestAnimationFrame(quadroDaRevisao);
      }

      function alternaOuvir() {
        if (!revisao) return;
        if (revisao.fonte) {
          paraDeOuvir();
          pintaRevisao();
        } else {
          ouve();
        }
      }

      function fechaRevisao() {
        paraDeOuvir();
        revisao = null;
        arraste = null;
        stage.classList.remove('is-arrastando');
        recCard.classList.remove('is-revisao');
        stage.removeAttribute('tabindex');
        listenBtn.hidden = true;
      }

      function coletaAteAgora() {
        return new Promise((resolve) => {
          if (!recorder || recorder.state === 'inactive') {
            resolve();
            return;
          }
          const pronto = () => resolve();
          recorder.addEventListener('dataavailable', pronto, { once: true });
          try {
            recorder.requestData();
          } catch (e) {
            recorder.removeEventListener('dataavailable', pronto);
            resolve();
          }
        });
      }

      async function abreRevisao() {
        const atual = { buffer: null, posicao: duracaoGravada(), limite: duracaoGravada(), fonte: null };
        revisao = atual;
        recCard.classList.add('is-revisao');
        stage.tabIndex = 0;
        listenBtn.hidden = false;
        pintaRevisao();
        await coletaAteAgora();
        if (revisao !== atual || !pedacos.length) return;
        try {
          const tipo = (recorder && recorder.mimeType) || pedacos[0].type || 'audio/webm';
          const bytes = await new Blob(pedacos, { type: tipo }).arrayBuffer();
          const buffer = await ctx.decodeAudioData(bytes);
          if (revisao !== atual) return;
          atual.buffer = buffer;
          atual.limite = Math.min(buffer.duration, Math.max(atual.limite, buffer.duration));
          atual.posicao = Math.min(atual.posicao, atual.limite);
          pintaRevisao();
        } catch (e) {
          if (revisao === atual) showToast('Não deu para ouvir a gravação agora.');
        }
      }

      function moveRevisao(segundos) {
        if (!revisao) return;
        const tocando = !!revisao.fonte;
        if (tocando) paraDeOuvir();
        revisao.posicao = Math.max(0, Math.min(revisao.limite, segundos));
        pintaRevisao();
        if (tocando) ouve();
      }

      function aoApertarPalco(e) {
        if (!revisao || e.button > 0) return;
        arraste = { x: e.clientX, posicao: revisao.posicao, tocava: !!revisao.fonte };
        if (arraste.tocava) paraDeOuvir();
        stage.classList.add('is-arrastando');
        try { stage.setPointerCapture(e.pointerId); } catch (erro) { arraste.semCaptura = true; }
        e.preventDefault();
      }

      function aoArrastarPalco(e) {
        if (!arraste || !revisao) return;
        const segundos = ((arraste.x - e.clientX) / 4) * (BARRA_MS / 1000);
        revisao.posicao = Math.max(0, Math.min(revisao.limite, arraste.posicao + segundos));
        pintaRevisao();
      }

      function aoSoltarPalco() {
        if (!arraste) return;
        const tocava = arraste.tocava;
        arraste = null;
        stage.classList.remove('is-arrastando');
        if (tocava) ouve();
      }

      function aoTeclarNoPalco(e) {
        if (!revisao) return;
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          moveRevisao(revisao.posicao + (e.key === 'ArrowLeft' ? -1 : 1));
        } else if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault();
          alternaOuvir();
        } else if (e.key === 'Home') {
          e.preventDefault();
          moveRevisao(0);
        } else if (e.key === 'End') {
          e.preventDefault();
          moveRevisao(revisao.limite);
        }
      }

      function quadroDaGravacao() {
        if (fase !== 'gravando' || pausado) return;
        const agora = performance.now();
        decorrido = agora - inicio;
        picoAtual = Math.max(picoAtual, picoDaEntrada());
        while (agora - ultimaBarra >= BARRA_MS) {
          picos.push(picoAtual);
          picoAtual = 0;
          ultimaBarra += BARRA_MS;
        }
        if (picos.length > 4000) picos.splice(0, picos.length - 4000);
        clockText.textContent = formataRelogio(decorrido);
        desenhaOnda();
        pintaBatidas();
        if (decorrido >= LIMITE_MS) {
          showToast('A gravação chegou ao limite de 30 minutos.');
          salvar();
          return;
        }
        quadro = requestAnimationFrame(quadroDaGravacao);
      }

      function pintaFase() {
        const gravando = fase === 'gravando';
        if (!gravando) recTitle.textContent = 'Gravação pronta';
        else recTitle.textContent = pausado ? 'Pausado' : 'Gravando';
        clock.classList.toggle('is-live', gravando && !pausado);
        recCard.classList.toggle('is-parado', !gravando);
        pauseBtn.setAttribute('aria-pressed', String(gravando && pausado));
        pauseBtn.setAttribute('aria-label', gravando && pausado ? 'Continuar gravando' : 'Pausar');
        pintaBatidas();
      }

      function pausa() {
        if (fase !== 'gravando' || pausado || !recorder) return;
        try {
          recorder.pause();
        } catch (e) {
          return;
        }
        pausado = true;
        pausadoEm = performance.now();
        decorrido = pausadoEm - inicio;
        clockText.textContent = formataRelogio(decorrido);
        clearInterval(agenda);
        agenda = 0;
        cancelAnimationFrame(quadro);
        quadro = 0;
        pintaFase();
        abreRevisao();
      }

      function continua() {
        if (fase !== 'gravando' || !pausado || !recorder) return;
        fechaRevisao();
        try {
          recorder.resume();
        } catch (e) {
          return;
        }
        const agora = performance.now();
        inicio += agora - pausadoEm;
        ultimaBarra = agora;
        picoAtual = 0;
        pausado = false;
        batidas = [];
        proximaBatida = ctx.currentTime + 0.1;
        agendaBatidas();
        agenda = setInterval(agendaBatidas, 25);
        pintaFase();
        quadro = requestAnimationFrame(quadroDaGravacao);
      }

      function alternaPausa() {
        if (pausado) continua();
        else pausa();
      }

      function comecaGravacao() {
        pedacos = [];
        descartar = false;
        picos = [];
        picoAtual = 0;
        gravacao = null;
        const mime = mimeSuportado();
        recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
        recorder.addEventListener('dataavailable', (e) => { if (e.data && e.data.size) pedacos.push(e.data); });
        recorder.start(1000);
        inicio = performance.now();
        ultimaBarra = inicio;
        decorrido = 0;
        fase = 'gravando';
        pausado = false;
        fechaRevisao();
        batidas = [];
        indiceBatida = 0;
        proximaBatida = ctx.currentTime + 0.1;
        clearInterval(agenda);
        agendaBatidas();
        agenda = setInterval(agendaBatidas, 25);
        pintaFase();
        cancelAnimationFrame(quadro);
        quadro = requestAnimationFrame(quadroDaGravacao);
      }

      function paraGravador() {
        clearInterval(agenda);
        agenda = 0;
        cancelAnimationFrame(quadro);
        quadro = 0;
        const atual = recorder;
        recorder = null;
        if (!atual || atual.state === 'inactive') return Promise.resolve(null);
        return new Promise((resolve) => {
          atual.addEventListener('stop', () => {
            const tipo = atual.mimeType || (pedacos[0] && pedacos[0].type) || 'audio/webm';
            resolve(descartar ? null : new Blob(pedacos, { type: tipo }));
          }, { once: true });
          try {
            atual.stop();
          } catch (e) {
            resolve(null);
          }
        });
      }

      async function abreGravador() {
        if (!stream) return;
        paraMedidor();
        esconde(deviceModal);
        fase = 'gravando';
        recCard.classList.remove('is-cheio');
        expandBtn.setAttribute('aria-pressed', 'false');
        mostra(recModal);
        garanteContexto();
        comecaGravacao();
      }

      function fechaTudo() {
        descartar = true;
        paraGravador();
        paraMedidor();
        soltaEntrada();
        fase = 'fechado';
        pausado = false;
        fechaRevisao();
        gravacao = null;
        picos = [];
        enviando = false;
        esconde(deviceModal);
        esconde(recModal);
        esconde(saveModal);
        if (ctx && ctx.state !== 'closed') ctx.close().catch(() => {});
        ctx = null;
      }

      async function refazer() {
        if (fase !== 'gravando' && fase !== 'parado') return;
        descartar = true;
        await paraGravador();
        if (!stream) {
          try {
            await abreEntrada(dispositivo);
          } catch (e) {
            showToast(mensagemDoErro(e));
            return;
          }
        }
        comecaGravacao();
      }

      function filtraSalas() {
        const termo = normaliza(saveSearch.value);
        let visiveis = 0;
        roomList.querySelectorAll('[data-rec-room-item]').forEach((item) => {
          const mostrar = !termo || normaliza(item.dataset.search).includes(termo);
          item.hidden = !mostrar;
          if (mostrar) visiveis += 1;
        });
        const novaSala = roomList.querySelector('[data-rec-new-room-item]');
        if (novaSala) novaSala.hidden = Boolean(termo);
        const nada = Boolean(termo) && visiveis === 0;
        roomList.hidden = nada;
        saveEmpty.hidden = !nada;
      }

      function abreDestino() {
        esconde(recModal);
        saveSearch.value = '';
        filtraSalas();
        mostra(saveModal);
        requestAnimationFrame(() => saveSearch.focus());
      }

      async function salvar() {
        if (fase === 'parado' && gravacao) {
          abreDestino();
          return;
        }
        if (fase !== 'gravando') return;
        saveBtn.disabled = true;
        const duracaoMs = pausado ? decorrido : performance.now() - inicio;
        pausado = false;
        fechaRevisao();
        const quando = new Date();
        fase = 'parado';
        pintaFase();
        const bruto = await paraGravador();
        soltaEntrada();
        try {
          if (!bruto || !bruto.size) throw new Error('vazio');
          const buffer = await ctx.decodeAudioData(await bruto.arrayBuffer());
          gravacao = {
            wav: paraWav(paraMono(buffer), buffer.sampleRate),
            duracaoMs: Math.round(buffer.duration * 1000) || Math.round(duracaoMs),
            titulo: tituloDaGravacao(quando),
            arquivo: nomeDoArquivo(quando),
          };
        } catch (e) {
          gravacao = null;
          showToast('Não deu para ler a gravação. Tente gravar de novo.');
          return;
        } finally {
          saveBtn.disabled = false;
        }
        abreDestino();
      }

      function voltaParaGravacao() {
        if (enviando) return;
        esconde(saveModal);
        mostra(recModal);
        desenhaOnda();
      }

      function travaLista(travar, botao) {
        enviando = travar;
        roomList.querySelectorAll('button').forEach((b) => {
          if (travar) {
            b.dataset.estavaDesligado = b.disabled ? '1' : '';
            b.disabled = true;
          } else {
            b.disabled = b.dataset.estavaDesligado === '1';
          }
        });
        saveBack.disabled = travar;
        if (botao) botao.classList.toggle('is-sending', travar);
      }

      async function respostaJson(resp) {
        return resp.json().catch(() => ({}));
      }

      function erroDaResposta(dados, padrao) {
        const campo = dados && (dados.detail || dados.file || dados.room || dados.name);
        return (Array.isArray(campo) ? campo[0] : campo) || padrao;
      }

      async function enviaPara(roomId, botao, nomeDaSala) {
        if (!gravacao || enviando) return;
        travaLista(true, botao);
        const meta = botao.querySelector('.rec-room-meta');
        const textoAntes = meta ? meta.textContent : '';
        if (meta) meta.textContent = 'Salvando…';
        try {
          let destino = roomId;
          if (!destino) {
            const criada = await fetch('/api/rooms/', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-CSRFToken': csrfToken },
              body: JSON.stringify({ name: 'default', is_public: true }),
            });
            const dadosSala = await respostaJson(criada);
            if (!criada.ok) throw new Error(erroDaResposta(dadosSala, 'Não deu para criar a sala.'));
            destino = dadosSala.id;
          }
          const corpo = new FormData();
          corpo.append('file', gravacao.wav, gravacao.arquivo);
          corpo.append('title', gravacao.titulo);
          corpo.append('room', destino);
          const resp = await fetch('/api/tracks/', { method: 'POST', headers: { 'X-CSRFToken': csrfToken }, body: corpo });
          const dados = await respostaJson(resp);
          if (!resp.ok) throw new Error(erroDaResposta(dados, 'Não deu para salvar a gravação.'));
          fechaTudo();
          showToast(nomeDaSala ? `Gravação salva em ${nomeDaSala}.` : 'Sala criada com a gravação.');
          window.SarauUI.navigate(`/rooms/${destino}/`);
        } catch (e) {
          if (meta) meta.textContent = textoAntes;
          travaLista(false, botao);
          showToast(e.message || 'Não deu para salvar a gravação.');
        }
      }

      function alternaMetronomo() {
        metronomoLigado = !metronomoLigado;
        metroBtn.setAttribute('aria-pressed', String(metronomoLigado));
        guardarLocal(CHAVE_METRONOMO, metronomoLigado ? '1' : '0');
        pintaBatidas();
      }

      function aplicaBpm() {
        const valor = Math.round(Number(bpmInput.value));
        if (!Number.isFinite(valor) || valor < BPM_MIN || valor > BPM_MAX) return false;
        bpm = valor;
        return true;
      }

      function confirmaBpm() {
        if (!aplicaBpm()) bpmInput.value = String(bpm);
      }

      function alternaTelaCheia() {
        const cheio = !recCard.classList.contains('is-cheio');
        recCard.classList.toggle('is-cheio', cheio);
        expandBtn.setAttribute('aria-pressed', String(cheio));
        expandBtn.setAttribute('aria-label', cheio ? 'Sair da tela cheia' : 'Tela cheia');
        requestAnimationFrame(desenhaOnda);
      }

      function aoTeclar(e) {
        if (e.key !== 'Escape') return;
        if (!deviceModal.hidden) {
          e.preventDefault();
          fechaTudo();
        } else if (!saveModal.hidden) {
          e.preventDefault();
          voltaParaGravacao();
        }
      }

      function avisaAoSair(e) {
        if (fase !== 'gravando' && !(fase === 'parado' && gravacao)) return;
        e.preventDefault();
        e.returnValue = '';
      }

      function aoRedimensionar() {
        if (!recModal.hidden) desenhaOnda();
      }

      function aoClicarNaLista(e) {
        const botao = e.target.closest('button');
        if (!botao || botao.disabled) return;
        if (botao.hasAttribute('data-rec-new-room')) {
          enviaPara(null, botao, '');
        } else if (botao.dataset.recRoom) {
          enviaPara(botao.dataset.recRoom, botao, botao.querySelector('.rec-room-name')?.textContent || '');
        }
      }

      openBtn.addEventListener('click', abreGravador);
      deviceCancel.addEventListener('click', fechaTudo);
      deviceModal.addEventListener('click', (e) => { if (e.target === deviceModal) fechaTudo(); });
      metroBtn.addEventListener('click', alternaMetronomo);
      bpmInput.addEventListener('input', aplicaBpm);
      bpmInput.addEventListener('change', confirmaBpm);
      bpmInput.addEventListener('blur', confirmaBpm);
      bpmInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') bpmInput.blur(); });
      expandBtn.addEventListener('click', alternaTelaCheia);
      pauseBtn.addEventListener('click', alternaPausa);
      listenBtn.addEventListener('click', alternaOuvir);
      stage.addEventListener('pointerdown', aoApertarPalco);
      stage.addEventListener('pointermove', aoArrastarPalco);
      stage.addEventListener('pointerup', aoSoltarPalco);
      stage.addEventListener('pointercancel', aoSoltarPalco);
      stage.addEventListener('keydown', aoTeclarNoPalco);
      cancelBtn.addEventListener('click', fechaTudo);
      saveBtn.addEventListener('click', salvar);
      retryBtn.addEventListener('click', refazer);
      saveBack.addEventListener('click', voltaParaGravacao);
      saveModal.addEventListener('click', (e) => { if (e.target === saveModal) voltaParaGravacao(); });
      saveSearch.addEventListener('input', filtraSalas);
      roomList.addEventListener('click', aoClicarNaLista);
      root.addEventListener('keydown', aoTeclar);
      window.addEventListener('beforeunload', avisaAoSair);
      window.addEventListener('resize', aoRedimensionar);

      return {
        abrir,
        dispose() {
          fechaTudo();
          root.removeEventListener('keydown', aoTeclar);
          window.removeEventListener('beforeunload', avisaAoSair);
          window.removeEventListener('resize', aoRedimensionar);
        },
      };
    },
  };
})();

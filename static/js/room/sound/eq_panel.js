const SARAU_EQ_FREQ_MIN = 20;
const SARAU_EQ_FREQ_MAX = 20000;
const SARAU_EQ_DB_PAINEL = 18;
const SARAU_EQ_RAIO = 9;

function sarauEqFormataHz(hz) {
  if (hz >= 1000) {
    const k = hz / 1000;
    return `${(Math.round(k * 10) / 10).toString().replace('.0', '')} kHz`;
  }
  return `${Math.round(hz)} Hz`;
}

function criaPainelEq({ canvas, ficha, bypass, fonte }) {
  if (!canvas) return { liga() {}, pinta() {} };

  const ctx = canvas.getContext('2d');
  let largura = 0;
  let altura = 0;
  let frequencias = null;
  let rodando = false;
  let arrastando = null;
  let pontos = [];

  let foco = SARAU_EQ_BANDAS[0].id;

  function ajusta() {
    const escala = window.devicePixelRatio || 1;
    const caixa = canvas.getBoundingClientRect();
    if (!caixa.width) return false;

    largura = Math.round(caixa.width);
    altura = Math.round(caixa.height);
    canvas.width = Math.round(largura * escala);
    canvas.height = Math.round(altura * escala);
    ctx.setTransform(escala, 0, 0, escala, 0, 0);

    frequencias = new Float32Array(largura);
    for (let x = 0; x < largura; x++) {
      const t = x / (largura - 1 || 1);
      frequencias[x] = SARAU_EQ_FREQ_MIN * Math.pow(SARAU_EQ_FREQ_MAX / SARAU_EQ_FREQ_MIN, t);
    }
    return true;
  }

  const freqParaX = (hz) => (Math.log(hz / SARAU_EQ_FREQ_MIN)
    / Math.log(SARAU_EQ_FREQ_MAX / SARAU_EQ_FREQ_MIN)) * largura;
  const xParaFreq = (x) => SARAU_EQ_FREQ_MIN
    * Math.pow(SARAU_EQ_FREQ_MAX / SARAU_EQ_FREQ_MIN, Math.max(0, Math.min(1, x / (largura || 1))));
  const dbParaY = (db) => ((SARAU_EQ_DB_PAINEL - db) / (SARAU_EQ_DB_PAINEL * 2)) * altura;
  const yParaDb = (y) => SARAU_EQ_DB_PAINEL - (y / altura) * (SARAU_EQ_DB_PAINEL * 2);

  const OITAVA_DA_MEDIA = 1 / 6;
  const RAIO_DO_ALISAMENTO = 6;
  const PASSO_DO_TRACO = 4;
  let espectroSuave = null;
  let somaRaias = null;

  function desenhaEspectro(analisador, dados) {
    analisador.getByteFrequencyData(dados);
    const n = dados.length;
    const hzPorRaia = player.audioContext.sampleRate / 2 / n;

    if (!somaRaias || somaRaias.length !== n + 1) somaRaias = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) somaRaias[i + 1] = somaRaias[i] + dados[i];

    if (!espectroSuave || espectroSuave.length !== largura) espectroSuave = new Float32Array(largura);
    const bruto = new Float32Array(largura);
    const meiaFaixa = Math.pow(2, OITAVA_DA_MEDIA / 2);
    for (let x = 0; x < largura; x++) {
      const f = frequencias[x];
      let de = Math.floor(f / meiaFaixa / hzPorRaia);
      let ate = Math.ceil(f * meiaFaixa / hzPorRaia);
      de = Math.max(0, Math.min(n - 1, de));
      ate = Math.max(de + 1, Math.min(n, ate));
      const alvo = (somaRaias[ate] - somaRaias[de]) / (ate - de) / 255;
      const atual = espectroSuave[x];
      espectroSuave[x] = atual + (alvo - atual) * (alvo > atual ? 0.35 : 0.12);
    }

    for (let x = 0; x < largura; x++) {
      let soma = 0;
      let k = 0;
      for (let j = x - RAIO_DO_ALISAMENTO; j <= x + RAIO_DO_ALISAMENTO; j++) {
        if (j < 0 || j >= largura) continue;
        soma += espectroSuave[j];
        k++;
      }
      bruto[x] = k ? soma / k : 0;
    }

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(0, altura);
    const y = (x) => altura - bruto[Math.min(largura - 1, x)] * altura;
    let px = 0;
    let py = y(0);
    ctx.lineTo(px, py);
    for (let x = PASSO_DO_TRACO; x < largura + PASSO_DO_TRACO; x += PASSO_DO_TRACO) {
      const nx = Math.min(x, largura);
      const ny = y(nx);
      ctx.quadraticCurveTo(px, py, (px + nx) / 2, (py + ny) / 2);
      px = nx;
      py = ny;
    }
    ctx.lineTo(largura, py);
    ctx.lineTo(largura, altura);
    ctx.closePath();

    const tinta = ctx.createLinearGradient(0, 0, 0, altura);
    tinta.addColorStop(0, 'rgba(255, 255, 255, 0.20)');
    tinta.addColorStop(1, 'rgba(255, 255, 255, 0.04)');
    ctx.fillStyle = tinta;
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.lineWidth = 1;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.restore();
  }

  function desenhaLinhaZero() {
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([1.5, 6]);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0, dbParaY(0));
    ctx.lineTo(largura, dbParaY(0));
    ctx.stroke();
    ctx.restore();
  }

  function desenhaCurva(resposta, mudo) {
    ctx.save();
    ctx.strokeStyle = mudo ? 'rgba(255, 255, 255, 0.35)' : '#ffffff';
    ctx.lineWidth = 1;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let x = 0; x < largura; x++) {
      const y = dbParaY(resposta[x]);
      if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.restore();
  }

  function desenhaBolinhas(resposta, mudo) {
    pontos = SARAU_EQ_BANDAS.map((banda) => {
      const x = Math.max(0, Math.min(largura - 1, Math.round(freqParaX(fonte.freq(banda.id)))));
      return { id: banda.id, x, y: dbParaY(resposta[x]) };
    });

    ctx.save();
    pontos.forEach((ponto) => {
      const emFoco = foco === ponto.id;
      const ativa = arrastando === ponto.id;
      ctx.beginPath();
      ctx.arc(ponto.x, ponto.y, SARAU_EQ_RAIO + (ativa ? 2 : 0), 0, Math.PI * 2);
      ctx.fillStyle = mudo
        ? 'rgba(255, 255, 255, 0.4)'
        : (emFoco ? '#fde047' : '#ffffff');
      ctx.fill();
      if (ativa) {
        ctx.strokeStyle = emFoco ? 'rgba(253, 224, 71, 0.35)' : 'rgba(255, 255, 255, 0.35)';
        ctx.lineWidth = 6;
        ctx.stroke();
      }
    });
    ctx.restore();
  }

  function pinta() {
    if (!ficha) return;
    const banda = sarauEqBanda(foco);
    if (!banda) return;

    const db = fonte.ganho(banda.id) || 0;
    if (ficha.nome) ficha.nome.textContent = banda.rotulo;
    if (ficha.hz) ficha.hz.textContent = sarauEqFormataHz(fonte.freq(banda.id));
    if (ficha.db) {
      ficha.db.textContent = `${db > 0 ? '+' : ''}${db.toFixed(1)} dB`;
      ficha.db.classList.toggle('is-ativo', Math.abs(db) >= 0.1);
    }
    if (ficha.q) {
      ficha.q.hidden = !banda.q;
      if (banda.q) ficha.q.textContent = `Q: ${banda.q.toFixed(1)}`;
    }
  }

  function pintaBypass() {
    if (!bypass) return;
    const ligado = !!fonte.bypass();
    bypass.classList.toggle('active', ligado);
    bypass.setAttribute('aria-pressed', String(ligado));
  }

  function liga() {
    if (rodando) return;
    if (!ajusta()) return;
    rodando = true;

    const dados = new Uint8Array(2048);
    (function desenha() {
      const analisador = fonte.analisador();
      if (!fonte.ativo() || !analisador) {
        rodando = false;
        return;
      }
      requestAnimationFrame(desenha);

      const caixaAtual = canvas.getBoundingClientRect();
      if (Math.round(caixaAtual.width) !== largura
          || Math.round(caixaAtual.height) !== altura) ajusta();

      const mudo = !!fonte.bypass();
      ctx.clearRect(0, 0, largura, altura);
      desenhaEspectro(analisador, dados.subarray(0, analisador.frequencyBinCount));
      desenhaLinhaZero();
      const resposta = fonte.resposta(frequencias);
      desenhaCurva(resposta, mudo);
      desenhaBolinhas(resposta, mudo);
      pinta();
      pintaBypass();
    })();
  }

  function maisProxima(x, y) {
    let melhor = null;
    let perto = Infinity;
    pontos.forEach((ponto) => {
      const d = Math.hypot(ponto.x - x, ponto.y - y);
      if (d < perto) { perto = d; melhor = ponto; }
    });
    return perto <= SARAU_EQ_RAIO * 3 ? melhor : null;
  }

  function escreve(id, x, y) {
    const banda = sarauEqBanda(id);
    if (!banda) return;
    fonte.defineGanho(id, Math.max(-SARAU_EQ_DB_LIMITE, Math.min(SARAU_EQ_DB_LIMITE, yParaDb(y))));
    fonte.defineFreq(id, Math.round(Math.max(banda.min, Math.min(banda.max, xParaFreq(x)))));
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (fonte.bypass() || !pontos.length) return;
    const caixa = canvas.getBoundingClientRect();
    const alvo = maisProxima(e.clientX - caixa.left, e.clientY - caixa.top);
    if (!alvo) return;
    e.preventDefault();
    arrastando = alvo.id;
    foco = alvo.id;
    pinta();
    canvas.setPointerCapture(e.pointerId);
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!arrastando) return;
    e.preventDefault();
    const caixa = canvas.getBoundingClientRect();
    escreve(arrastando, e.clientX - caixa.left, e.clientY - caixa.top);
  });

  function solta(e) {
    if (!arrastando) return;
    arrastando = null;
    try { canvas.releasePointerCapture(e.pointerId); } catch (err) {  }
  }

  canvas.addEventListener('pointerup', solta);
  canvas.addEventListener('pointercancel', solta);

  canvas.addEventListener('dblclick', (e) => {
    if (fonte.bypass()) return;
    const caixa = canvas.getBoundingClientRect();
    const alvo = maisProxima(e.clientX - caixa.left, e.clientY - caixa.top);
    if (!alvo) return;
    const banda = sarauEqBanda(alvo.id);
    fonte.defineGanho(alvo.id, 0);
    if (banda) fonte.defineFreq(alvo.id, banda.hz);
    pinta();
  });

  bypass?.addEventListener('click', () => {
    fonte.defineBypass(!fonte.bypass());
    pintaBypass();
    pinta();
  });

  return { liga, pinta, pintaBypass };
}

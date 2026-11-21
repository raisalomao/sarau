// Sincronização sob redes simuladas: cada navegador passa por um proxy do Toxiproxy com um perfil de rede.
// Rodar: browser_server.py, toxiproxy-server e node --test (vars PERFIS, RODADAS, CANAL); saída em artifacts/test-results/rede.json.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');

const SERVIDOR = '127.0.0.1:8765';
const TOXIPROXY = process.env.TOXIPROXY || 'http://127.0.0.1:8474';
const PORTA = { host: 18765, convidado: 28765 };
const SALA = 'São João';            // a outra sala é usada pelo room_sync (1,5x)
const TOLERANCIA_MS = 60;           // SEEK_TOLERANCE / DRIFT_TOLERANCE do player

// Atraso em um sentido (ms): ida = navegador -> servidor, volta = servidor -> navegador; jitter em ±jitter.
const FIBRA = { ida: 5, volta: 5, jitter: 1 };
const PERFIS = [
  { nome: 'referencia', descricao: 'Sem proxy de atraso', host: null, convidado: null },
  { nome: 'fibra', descricao: 'Fibra, mesma cidade', host: FIBRA, convidado: FIBRA },
  { nome: '4g_bom', descricao: '4G bom', host: FIBRA, convidado: { ida: 25, volta: 25, jitter: 8 } },
  { nome: '4g_ruim', descricao: '4G ruim', host: FIBRA, convidado: { ida: 60, volta: 60, jitter: 25 } },
  { nome: '3g', descricao: '3G', host: FIBRA, convidado: { ida: 150, volta: 150, jitter: 50 } },
  { nome: 'satelite', descricao: 'Satélite geoestacionário', host: FIBRA, convidado: { ida: 300, volta: 300, jitter: 20 } },
  { nome: 'assimetrico', descricao: 'Assimétrico (envio rápido, recepção lenta)', host: FIBRA,
    convidado: { ida: 20, volta: 150, jitter: 10 } },
  { nome: '4g_banda_curta', descricao: '4G com banda de 96 KB/s', host: FIBRA,
    convidado: { ida: 25, volta: 25, jitter: 8, bandaKBs: 96 } },
];

// ------------------------------------------------------------- Toxiproxy

async function api(metodo, caminho, corpo) {
  const resp = await fetch(TOXIPROXY + caminho, {
    method: metodo,
    headers: { 'Content-Type': 'application/json' },
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  if (!resp.ok && !(metodo === 'DELETE' && resp.status === 404)) {
    throw new Error(`Toxiproxy ${metodo} ${caminho}: ${resp.status} ${await resp.text()}`);
  }
}

async function montaProxy(nome, porta, rede) {
  await api('DELETE', `/proxies/${nome}`);
  await api('POST', '/proxies', { name: nome, listen: `127.0.0.1:${porta}`, upstream: SERVIDOR, enabled: true });
  if (!rede) return;
  const toxico = (sentido, atraso) => api('POST', `/proxies/${nome}/toxics`, {
    name: `atraso_${sentido}`, type: 'latency', stream: sentido, toxicity: 1,
    attributes: { latency: atraso, jitter: rede.jitter },
  });
  await toxico('upstream', rede.ida);
  await toxico('downstream', rede.volta);
  if (rede.bandaKBs) {
    await api('POST', `/proxies/${nome}/toxics`, {
      name: 'banda', type: 'bandwidth', stream: 'downstream', toxicity: 1,
      attributes: { rate: rede.bandaKBs },
    });
  }
}

// --------------------------------------------------------- dentro da página

// Instalado nas duas páginas. `agora()` é o relógio do sistema em ms, com a
// resolução de performance.now(): o mesmo para as duas abas e o servidor.
function instrumenta() {
  window.__agora = () => performance.timeOrigin + performance.now();
  window.__eventos = [];
  for (const tipo of ['pause', 'playing']) {
    player.audioEl.addEventListener(tipo, () => {
      window.__eventos.push({ tipo, t: window.__agora(), pos: player.audioEl.currentTime * 1000 });
    });
  }
  // posição que o servidor manda tocar agora, calculada com o relógio REAL
  // (e não com a estimativa do player): é a verdade do teste
  window.__ideal = (t) => {
    const s = player.state;
    if (!s || !s.is_playing) return s ? s.position_ms : null;
    return s.position_ms + (t - s.server_timestamp * 1000) * (s.speed || 1);
  };
  window.__amostra = (duracaoMs, passoMs) => new Promise((resolve) => {
    const saida = [];
    const fim = performance.now() + duracaoMs;
    const id = setInterval(() => {
      const t = window.__agora();
      saida.push({ t, pos: player.audioEl.currentTime * 1000, pausado: player.audioEl.paused,
        ideal: window.__ideal(t) });
      if (performance.now() >= fim) { clearInterval(id); resolve(saida); }
    }, passoMs);
  });
  window.__relogio = () => ({
    rttMs: player.roundTripMs ?? null,
    // o servidor está nesta máquina: o deslocamento verdadeiro entre o
    // relógio do player e o do servidor é Date.now() - performance.now()
    erroRelogioMs: player.clockOffsetMs - (Date.now() - performance.now()),
  });
}

// ------------------------------------------------------------- estatística

const ordena = (v) => [...v].sort((a, b) => a - b);
const quantil = (v, q) => {
  if (!v.length) return null;
  const o = ordena(v);
  const i = (o.length - 1) * q;
  const a = Math.floor(i);
  return o[a] + (o[Math.min(a + 1, o.length - 1)] - o[a]) * (i - a);
};
const r1 = (x) => (x == null ? null : Math.round(x * 10) / 10);
const resumo = (v) => ({
  amostras: v.length,
  mediana: r1(quantil(v.map(Math.abs), 0.5)),
  p95: r1(quantil(v.map(Math.abs), 0.95)),
  max: r1(v.length ? Math.max(...v.map(Math.abs)) : null),
});

/** Posição do convidado interpolada no instante t. */
function interpola(amostras, t) {
  for (let i = 1; i < amostras.length; i++) {
    const a = amostras[i - 1];
    const b = amostras[i];
    if (a.t <= t && t <= b.t) {
      if (a.pausado || b.pausado || b.t === a.t) return null;
      return a.pos + (b.pos - a.pos) * (t - a.t) / (b.t - a.t);
    }
  }
  return null;
}

/** Diferença convidado - host (ms) em cada amostra do host, só com os dois tocando. */
function diferencas(amostrasHost, amostrasConvidado) {
  const saida = [];
  for (const h of amostrasHost) {
    if (h.pausado) continue;
    const g = interpola(amostrasConvidado, h.t);
    if (g != null) saida.push({ t: h.t, dif: g - h.pos });
  }
  return saida;
}

const erroIdeal = (amostras) => amostras
  .filter((a) => !a.pausado && a.ideal != null)
  .map((a) => a.pos - a.ideal);

const primeiro = (eventos, tipo, depois) => eventos.find((e) => e.tipo === tipo && e.t >= depois) || null;

// ------------------------------------------------------------------ teste

async function login(pagina, base, usuario) {
  await pagina.goto(`${base}/rooms/`);
  await pagina.locator('#showFormBtn').click();
  await pagina.locator('#loginForm [name=username]').fill(usuario);
  await pagina.locator('#loginForm [name=password]').fill('browser-test-password');
  await pagina.locator('#loginForm button[type=submit]').click();
  await pagina.waitForSelector('#sarauPage');
}

async function medePerfil(navegador, perfil) {
  await montaProxy('sarau_host', PORTA.host, perfil.host);
  await montaProxy('sarau_convidado', PORTA.convidado, perfil.convidado);
  const baseHost = `http://127.0.0.1:${PORTA.host}`;
  const baseConvidado = `http://127.0.0.1:${PORTA.convidado}`;

  // contextos separados: cookies não dependem da porta, e as duas contas
  // precisam de sessões próprias
  const ctxHost = await navegador.newContext();
  const ctxConvidado = await navegador.newContext();
  const host = await ctxHost.newPage();
  const convidado = await ctxConvidado.newPage();
  const erros = [];
  for (const p of [host, convidado]) p.on('pageerror', (e) => erros.push(e.message));
  host.setDefaultTimeout(45000);
  convidado.setDefaultTimeout(45000);

  try {
    await login(host, baseHost, 'browser-test');
    await host.locator('.room-card').filter({ hasText: SALA }).click();
    await host.waitForFunction(() => typeof player !== 'undefined' && player._clockSamples.length === 5);
    await host.evaluate(() => {
      player.setVarispeed(false);
      player.setSpeed(1);
      playTrackId(QUEUE[0].track_id);
    });
    await host.waitForFunction(() => !player.audioEl.paused && player.state.speed === 1);
    await host.evaluate(instrumenta);

    await login(convidado, baseConvidado, 'browser-guest');
    const salaUrl = new URL(host.url());
    salaUrl.port = String(PORTA.convidado);
    const entrouEm = Date.now();
    await convidado.goto(salaUrl.toString());
    await convidado.waitForFunction(() => typeof player !== 'undefined'
      && player._clockSamples.length === 5 && !player.audioEl.paused);
    const entradaMs = Date.now() - entrouEm;
    await convidado.evaluate(instrumenta);

    // deixa a entrada assentar (correção de início, monitor de desvio)
    await convidado.waitForTimeout(3000);

    const relogio = {
      host: await host.evaluate(() => window.__relogio()),
      convidado: await convidado.evaluate(() => window.__relogio()),
    };

    // 1. regime: 10 s tocando, sem comandos
    const [regH, regC] = await Promise.all([
      host.evaluate(() => window.__amostra(10000, 50)),
      convidado.evaluate(() => window.__amostra(10000, 50)),
    ]);

    // 2. pausa: quanto tempo cada um leva para parar, e onde param
    const tPausa = await host.evaluate(() => { const t = window.__agora(); player.pause(); return t; });
    await Promise.all([host, convidado].map((p) => p.waitForFunction(() => player.audioEl.paused)));
    await convidado.waitForTimeout(1500);
    const evH = await host.evaluate(() => window.__eventos);
    const evC = await convidado.evaluate(() => window.__eventos);
    const posParadas = {
      host: await host.evaluate(() => player.audioEl.currentTime * 1000),
      convidado: await convidado.evaluate(() => player.audioEl.currentTime * 1000),
    };
    const pausaH = primeiro(evH, 'pause', tPausa);
    const pausaC = primeiro(evC, 'pause', tPausa);

    // 3. retomada
    const tPlay = await host.evaluate(() => { const t = window.__agora(); player.play(); return t; });
    await Promise.all([host, convidado].map((p) => p.waitForFunction(() => !player.audioEl.paused)));
    await convidado.waitForTimeout(2000);
    const evH2 = await host.evaluate(() => window.__eventos);
    const evC2 = await convidado.evaluate(() => window.__eventos);
    const playH = primeiro(evH2, 'playing', tPlay);
    const playC = primeiro(evC2, 'playing', tPlay);
    const [retH, retC] = await Promise.all([
      host.evaluate(() => window.__amostra(5000, 50)),
      convidado.evaluate(() => window.__amostra(5000, 50)),
    ]);

    // 4. seek: amostragem densa começando antes do comando
    const amostrasSeek = Promise.all([
      host.evaluate(() => window.__amostra(6000, 20)),
      convidado.evaluate(() => window.__amostra(6000, 20)),
    ]);
    await host.waitForTimeout(300);
    const tSeek = await host.evaluate(() => { const t = window.__agora(); player.seek(60000); return t; });
    const [seekH, seekC] = await amostrasSeek;
    const difSeek = diferencas(seekH, seekC).filter((d) => d.t >= tSeek);
    // convergência: a partir de quando a diferença fica dentro da tolerância
    // até o fim da janela (null se não chegou a ficar)
    let convergiu = null;
    for (let i = difSeek.length - 1; i >= 0; i--) {
      if (Math.abs(difSeek[i].dif) >= TOLERANCIA_MS) break;
      convergiu = difSeek[i].t;
    }

    const difRegime = diferencas(regH, regC).map((d) => d.dif);
    const difRetomada = diferencas(retH, retC).map((d) => d.dif);
    const fimSeek = difSeek.filter((d) => d.t >= tSeek + 4000).map((d) => d.dif);

    return {
      perfil: perfil.nome,
      descricao: perfil.descricao,
      redeConvidado: perfil.convidado,
      rttMs: { host: r1(relogio.host.rttMs), convidado: r1(relogio.convidado.rttMs) },
      erroRelogioMs: { host: r1(relogio.host.erroRelogioMs), convidado: r1(relogio.convidado.erroRelogioMs) },
      entradaMs,
      regime: {
        entreClientes: resumo(difRegime),
        mediaEntreClientes: r1(difRegime.reduce((a, b) => a + b, 0) / Math.max(1, difRegime.length)),
        erroHost: resumo(erroIdeal(regH)),
        erroConvidado: resumo(erroIdeal(regC)),
      },
      pausa: {
        hostParouMs: pausaH ? r1(pausaH.t - tPausa) : null,
        convidadoParouMs: pausaC ? r1(pausaC.t - tPausa) : null,
        intervaloEntreParadasMs: pausaH && pausaC ? r1(pausaC.t - pausaH.t) : null,
        diferencaPosicaoFinalMs: r1(posParadas.convidado - posParadas.host),
      },
      retomada: {
        hostTocouMs: playH ? r1(playH.t - tPlay) : null,
        convidadoTocouMs: playC ? r1(playC.t - tPlay) : null,
        intervaloEntreInicioMs: playH && playC ? r1(playC.t - playH.t) : null,
        entreClientesDepois: resumo(difRetomada),
      },
      seek: {
        convergenciaMs: convergiu == null ? null : r1(convergiu - tSeek),
        entreClientesDepois: resumo(fimSeek),
      },
      erros,
    };
  } finally {
    await ctxHost.close();
    await ctxConvidado.close();
  }
}

function imprimeTabela(resultados) {
  const linhas = resultados.map((r) => (r.falha ? {
    perfil: r.perfil, rodada: r.rodada, falha: r.falha,
  } : {
    perfil: r.perfil,
    rodada: r.rodada,
    'RTT conv. (ms)': r.rttMs.convidado,
    'erro relógio conv. (ms)': r.erroRelogioMs.convidado,
    'regime: mediana (ms)': r.regime.entreClientes.mediana,
    'regime: p95 (ms)': r.regime.entreClientes.p95,
    'pausa: intervalo (ms)': r.pausa.intervaloEntreParadasMs,
    'retomada: p95 (ms)': r.retomada.entreClientesDepois.p95,
    'seek: converge (ms)': r.seek.convergenciaMs,
  }));
  console.table(linhas);
}

test('sincronização entre host e convidado sob perfis de rede simulados', { timeout: 60 * 60 * 1000 }, async () => {
  try {
    await api('GET', '/version');
  } catch (e) {
    assert.fail(`Toxiproxy não respondeu em ${TOXIPROXY}. Rode "toxiproxy-server" em outro terminal.`);
  }

  const filtro = (process.env.PERFIS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const perfis = filtro.length ? PERFIS.filter((p) => filtro.includes(p.nome)) : PERFIS;
  assert.ok(perfis.length, `nenhum perfil com esses nomes: ${filtro.join(', ')}`);
  const rodadas = Math.max(1, parseInt(process.env.RODADAS || '1', 10));
  const canal = process.env.CANAL || 'chrome';

  const navegador = await chromium.launch({
    ...(canal === 'chromium' ? {} : { channel: canal }),
    headless: true,
    args: ['--autoplay-policy=no-user-gesture-required'],
  });
  const resultados = [];
  try {
    for (let rodada = 1; rodada <= rodadas; rodada++) {
      for (const perfil of perfis) {
        process.stdout.write(`  medindo ${perfil.nome} (rodada ${rodada})...\n`);
        try {
          resultados.push({ rodada, ...(await medePerfil(navegador, perfil)) });
        } catch (e) {
          // um perfil que falha não derruba os outros: fica registrado
          resultados.push({ rodada, perfil: perfil.nome, falha: e.message.split('\n')[0] });
        }
        fs.mkdirSync('artifacts/test-results', { recursive: true });
        fs.writeFileSync('artifacts/test-results/rede.json', JSON.stringify({
          geradoEm: new Date().toISOString(), toleranciaMs: TOLERANCIA_MS, perfis: PERFIS, resultados,
        }, null, 2));
      }
    }
  } finally {
    await navegador.close();
    await api('DELETE', '/proxies/sarau_host').catch(() => {});
    await api('DELETE', '/proxies/sarau_convidado').catch(() => {});
  }

  imprimeTabela(resultados);
  // o teste é uma MEDIÇÃO: só falha se nenhum perfil conseguiu ser medido
  assert.ok(resultados.some((r) => !r.falha), 'nenhum perfil foi medido');
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// Faixa sintética com batida em posição CONHECIDA: bumbo na batida e
// chimbal no contratempo (o caso que fazia a grade travar no contratempo).
function faixa(bpm, primeira, segundos, sr = 44100) {
  const n = Math.floor(segundos * sr);
  const d = new Float32Array(n);
  const periodo = 60 / bpm;
  let semente = 1;
  const ruido = () => ((semente = (semente * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let t = primeira; t < segundos; t += periodo) {
    const s = Math.round(t * sr);
    for (let i = 0; i < sr * 0.15 && s + i < n; i++) {
      const tt = i / sr;
      d[s + i] += Math.sin(2 * Math.PI * (50 + 100 * Math.exp(-tt * 30)) * tt) * Math.exp(-tt * 18) * 0.8;
    }
    const h = Math.round((t + periodo / 2) * sr);
    for (let i = 0; i < sr * 0.03 && h + i < n; i++) d[h + i] += ruido() * Math.exp(-(i / sr) * 150) * 0.15;
  }
  return { sampleRate: sr, length: n, numberOfChannels: 1, getChannelData: () => d };
}

function analisador() {
  const ctx = vm.createContext({ window: {}, Math, Float32Array, Float64Array, setTimeout, Promise });
  vm.runInContext(fs.readFileSync('static/js/audio/analysis.js', 'utf8'), ctx);
  return ctx.window.SarauTrackAnalysis;
}

// Andamentos na faixa em que o nível métrico não é ambíguo. Abaixo de ~100
// BPM, com chimbal no contratempo, metade e dobro explicam a faixa igual e
// quem desempata é a convenção (ver ANDAMENTO_CENTRO em analysis.js) —
// isso é assunto do teste de nível métrico, não da precisão da grade.
for (const [bpm, primeira] of [[128, 0.237], [141.5, 0.5]]) {
  test(`grade da batida em ${bpm} BPM cai a poucos ms da batida real`, () => {
    const r = analisador().analisar(faixa(bpm, primeira, 120));
    const periodo = 60 / bpm;
    // BPM a menos de 0,005% do real
    assert.ok(Math.abs(r.bpm - bpm) / bpm < 0.00005, `bpm ${r.bpm}`);
    // a âncora cai em cima de uma batida (não adiantada, nem no contratempo)
    let erro = (((r.beat_offset_ms / 1000 - primeira) % periodo) + periodo) % periodo;
    if (erro > periodo / 2) erro -= periodo;
    assert.ok(Math.abs(erro) < 0.004, `erro de fase ${(erro * 1000).toFixed(1)} ms`);
  });
}

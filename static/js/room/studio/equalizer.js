function studioEqCanal() {
  const clip = studioSelecionado();
  return (clip && studioCanais.get(String(clip.id))) || null;
}

function studioEqEscreve(altera) {
  const clip = studioSelecionado();
  if (!clip || !clip.settings) return;
  altera(clip.settings);
  studio.sujo = true;
  studioAplicaCanal(clip);
}

const studioEqPainel = criaPainelEq({
  canvas: document.getElementById('studioEq'),
  ficha: {
    nome: document.getElementById('studioEqBanda'),
    hz: document.getElementById('studioEqHz'),
    db: document.getElementById('studioEqDb'),
    q: document.getElementById('studioEqQ'),
  },
  bypass: document.getElementById('studioEqBypass'),
  fonte: {
    ativo: () => studioAberto && studioFxAberto === 'eq' && !!studioEqCanal(),
    analisador: () => {
      const canal = studioEqCanal();
      return (canal && canal.analyser) || null;
    },

    resposta: (freqs) => {
      const n = freqs.length;
      const db = new Float32Array(n);
      const canal = studioEqCanal();
      if (!canal) return db;

      const mag = new Float32Array(n);
      const fase = new Float32Array(n);
      const total = new Float32Array(n).fill(1);
      SARAU_EQ_BANDAS.forEach((banda) => {
        canal.eq[banda.id].getFrequencyResponse(freqs, mag, fase);
        for (let i = 0; i < n; i++) total[i] *= mag[i];
      });
      for (let i = 0; i < n; i++) db[i] = 20 * Math.log10(Math.max(1e-6, total[i]));
      return db;
    },

    ganho: (id) => {
      const clip = studioSelecionado();
      return (clip && clip.settings && clip.settings.eq && clip.settings.eq[id]) || 0;
    },
    defineGanho: (id, valor) => studioEqEscreve((ajustes) => {
      if (!ajustes.eq) ajustes.eq = { low: 0, mid: 0, high: 0 };
      ajustes.eq[id] = Math.max(-SARAU_EQ_DB_LIMITE, Math.min(SARAU_EQ_DB_LIMITE, valor));
    }),

    freq: (id) => {
      const clip = studioSelecionado();
      const guardado = clip && clip.settings && clip.settings.eq_hz && clip.settings.eq_hz[id];
      return guardado || (sarauEqBanda(id) || {}).hz || 1000;
    },
    defineFreq: (id, hz) => studioEqEscreve((ajustes) => {
      const banda = sarauEqBanda(id);
      if (!banda) return;
      if (!ajustes.eq_hz) ajustes.eq_hz = {};
      ajustes.eq_hz[id] = Math.round(Math.max(banda.min, Math.min(banda.max, hz)));
    }),

    bypass: () => {
      const clip = studioSelecionado();
      return !!(clip && clip.settings && clip.settings.eq_bypass);
    },
    defineBypass: (ligado) => studioEqEscreve((ajustes) => {
      ajustes.eq_bypass = !!ligado;
    }),
  },
});

function studioEqLiga() {
  studioEqPainel.liga();
}

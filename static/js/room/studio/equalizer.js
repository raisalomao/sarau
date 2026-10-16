/* =========================================================================
 * Studio: o equalizador da camada.
 *
 * É o MESMO painel de "Personalizar" — espectro ao vivo, curva tirada dos
 * próprios filtros, três bolinhas que se arrastam pelos dois eixos, a ficha
 * da banda em foco e o bypass. O painel inteiro mora em `eq_panel.js`; aqui
 * só se diz de onde vêm os números e pra onde eles vão.
 *
 * A diferença que vale a pena registrar: **é da CAMADA, não dos seus
 * fones.** O equalizador de "Personalizar" ajusta o que VOCÊ ouve e não é
 * persistido; este vai junto da camada e entra no arquivo quando a faixa é
 * salva. É por isso que os valores NÃO são compartilhados entre os dois:
 * são o mesmo controle medindo coisas diferentes.
 *
 * (Os knobs de "Personalizar" eram a outra diferença. Saíram: lá também é
 * a bolinha que manda, e os dois painéis agora são iguais no gesto.)
 *
 * A curva NÃO é desenhada à mão: sai do `getFrequencyResponse` dos biquads
 * da própria camada, então o que se vê é exatamente o que se ouve.
 *
 * Parte da sala (static/js/room/). Os arquivos compartilham escopo e são
 * carregados na ordem definida em rooms/partials/room/_scripts.html — a
 * ordem importa: cada um usa o que os anteriores declararam.
 * ====================================================================== */

/** O canal de áudio da camada selecionada, se ele já estiver montado. */
function studioEqCanal() {
  const clip = studioSelecionado();
  return (clip && studioCanais.get(String(clip.id))) || null;
}

/** Escreve um ajuste do equalizador na camada selecionada.
 *
 *  Escreve no MESMO lugar que o arquivo salvo lê (`clip.settings`), então o
 *  que se arrasta aqui é o que vai pra faixa — e marca a sessão como suja,
 *  porque a partir daqui existe coisa pra salvar. */
function studioEqEscreve(altera) {
  const clip = studioSelecionado();
  if (!clip || !clip.settings) return;
  altera(clip.settings);
  studio.sujo = true;
  studioAplicaCanal(clip);      // muda o filtro que já está tocando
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
    // o laço sai sozinho quando o modal fecha ou quando se troca de aba,
    // sem ninguém precisar desligá-lo
    ativo: () => studioAberto && studioFxAberto === 'eq' && !!studioEqCanal(),
    analisador: () => {
      const canal = studioEqCanal();
      return (canal && canal.analyser) || null;
    },

    /** A resposta dos filtros DESTA camada, em dB, pixel a pixel. */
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
        for (let i = 0; i < n; i++) total[i] *= mag[i];   // em série: multiplica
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

    // Na falta do valor guardado vale a frequência de fábrica da banda: uma
    // camada salva antes do arraste horizontal existir não tem `eq_hz`, e
    // ela precisa continuar soando igual ao que soava.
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

/** Liga o desenho do painel da camada. */
function studioEqLiga() {
  studioEqPainel.liga();
}

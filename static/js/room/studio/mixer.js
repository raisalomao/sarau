const studioLayersEl = document.getElementById('studioLayers');
const studioSaveBtn = document.getElementById('studioSaveBtn');
const studioLayersSlot = document.getElementById('studioLayersSlot');
const studioLayersCurtain = document.getElementById('studioLayersCurtain');
const studioLayersHandle = document.getElementById('studioLayersHandle');

let studioCamadasAltura = 0;
let studioCamadasNivel = 0;
let studioCamadasFaixa = null;
let studioCamadasArraste = null;
let studioCamadasArrastou = false;

function studioLimitesCamadas() {
  const minimo = studioLayersSlot.clientHeight;
  const linhas = studioLayersEl.children;
  const conteudo = linhas.length
    ? linhas[linhas.length - 1].getBoundingClientRect().bottom - linhas[0].getBoundingClientRect().top : 0;
  const colunaEl = studioLayersSlot.closest('.studio-col');
  const coluna = colunaEl.getBoundingClientRect();
  const efeito = colunaEl.querySelector('.studio-fx-body.active .studio-eq-stage')
    || colunaEl.querySelector('.studio-fx-panels');
  const painelFx = colunaEl.querySelector('.studio-fx-panels');
  const topo = studioLayersSlot.getBoundingClientRect().top;
  const painel = studioLayersSlot.closest('.studio-card').getBoundingClientRect();
  const disponivel = Math.min(coluna.bottom, painel.bottom, window.innerHeight) - topo - 24;
  const alturaAte = (elemento) => Math.max(minimo,
    Math.min(disponivel, (elemento?.getBoundingClientRect().top || coluna.bottom) - topo - 24));
  const primeiro = alturaAte(painelFx);
  const segundo = Math.max(primeiro, alturaAte(efeito));
  return { alturas: [minimo, primeiro, segundo], temMais: conteudo > minimo + 1 };
}

function studioAtualizaCortina(nivel = studioCamadasNivel, alturaArraste = null) {
  if (!studioLayersSlot?.clientWidth) return;
  if (studioCamadasFaixa !== studio.trackId) {
    studioCamadasFaixa = studio.trackId;
    nivel = 0;
  }
  const { alturas, temMais } = studioLimitesCamadas();
  studioCamadasNivel = temMais ? Math.max(0, Math.min(2, nivel)) : 0;
  studioCamadasAltura = alturaArraste == null ? alturas[studioCamadasNivel]
    : Math.max(alturas[0], Math.min(alturas[2], alturaArraste));
  const aberta = studioCamadasAltura > alturas[0] + 1;
  studioLayersCurtain.style.setProperty('--studio-layers-open-height', `${studioCamadasAltura}px`);
  studioLayersCurtain.classList.toggle('is-expanded', aberta);
  studioLayersCurtain.dataset.level = String(studioCamadasNivel);
  studioLayersHandle.hidden = !temMais || alturas[2] <= alturas[0] + 1;
  studioLayersHandle.setAttribute('aria-expanded', String(aberta));
  studioLayersHandle.setAttribute('aria-label', [
    'Expandir camadas: primeiro nível', 'Expandir camadas: segundo nível', 'Recolher camadas',
  ][studioCamadasNivel]);
}

studioLayersHandle?.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || studioCamadasArraste) return;
  e.preventDefault();
  studioLayersHandle.focus({ preventScroll: true });
  studioCamadasArrastou = false;
  studioCamadasArraste = { id: e.pointerId, y: e.clientY, altura: studioLayersEl.clientHeight,
    nivel: studioCamadasNivel };
  studioLayersHandle.setPointerCapture(e.pointerId);
  studioLayersCurtain.classList.add('is-dragging');
});

studioLayersHandle?.addEventListener('pointermove', (e) => {
  if (!studioCamadasArraste || e.pointerId !== studioCamadasArraste.id) return;
  const delta = e.clientY - studioCamadasArraste.y;
  if (Math.abs(delta) > 3) studioCamadasArrastou = true;
  studioAtualizaCortina(studioCamadasNivel, studioCamadasArraste.altura + delta);
});

function studioTerminaArrasteCamadas(e) {
  if (!studioCamadasArraste || e.pointerId !== studioCamadasArraste.id) return;
  const arraste = studioCamadasArraste;
  studioCamadasArraste = null;
  studioLayersCurtain.classList.remove('is-dragging');
  if (e.type === 'pointercancel' || !studioCamadasArrastou) {
    studioAtualizaCortina(arraste.nivel);
  } else {
    const { alturas } = studioLimitesCamadas();
    const nivel = alturas.reduce((melhor, altura, i) =>
      Math.abs(altura - studioCamadasAltura) < Math.abs(alturas[melhor] - studioCamadasAltura) ? i : melhor, 0);
    studioAtualizaCortina(nivel);
  }
  if (studioLayersHandle.hasPointerCapture(e.pointerId)) studioLayersHandle.releasePointerCapture(e.pointerId);
}
for (const evento of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  studioLayersHandle?.addEventListener(evento, studioTerminaArrasteCamadas);
}

studioLayersHandle?.addEventListener('click', (e) => {
  if (e.detail && studioCamadasArrastou) return;
  studioAtualizaCortina((studioCamadasNivel + 1) % 3);
});

studioLayersHandle?.addEventListener('keydown', (e) => {
  const niveis = { ArrowDown: studioCamadasNivel + 1, ArrowUp: studioCamadasNivel - 1,
    Home: 0, End: 2, Escape: 0 };
  if (!(e.key in niveis)) return;
  e.preventDefault();
  e.stopPropagation();
  if (studioCamadasArraste) studioTerminaArrasteCamadas({ pointerId: studioCamadasArraste.id });
  studioAtualizaCortina(niveis[e.key]);
});

if (studioLayersSlot && window.ResizeObserver) {
  const observaCamadas = new ResizeObserver(() => studioAtualizaCortina());
  observaCamadas.observe(studioLayersSlot);
  observaCamadas.observe(studioLayersSlot.closest('.studio-col'));
}
studioLayersSlot?.closest('.studio-card').addEventListener('scroll', () => studioAtualizaCortina(), { passive: true });

const STUDIO_ROTULO_SALVAR = 'Salvar';

let studioFxAberto = 'eq';

const STUDIO_FX_ROTULOS = {
  eq: 'Equalizador', gain: 'Volume', delay: 'Delay', reverb: 'Reverb',
};

const STUDIO_ICONE_LIXEIRA = '<svg class="icone-lixeira" viewBox="0 0 20 20" width="15" height="15" fill="currentColor" aria-hidden="true">'
  + '<path d="M6.39844 18.8734C5.13281 18.8734 4.34375 18.139 4.28906 16.8812L3.76562 5.70154H2.96094C2.53125 5.70154 2.1875 5.37341 2.1875 4.93591C2.1875 4.50623 2.53125 4.1781 2.96094 4.1781H6.35938V3.02966C6.35938 1.78748 7.14062 1.06091 8.5 1.06091H11.4766C12.8359 1.06091 13.625 1.78748 13.625 3.02966V4.1781H17.0312C17.4688 4.1781 17.8047 4.50623 17.8047 4.93591C17.8047 5.37341 17.4688 5.70154 17.0312 5.70154H16.2266L15.7031 16.8734C15.6484 18.139 14.8516 18.8734 13.5938 18.8734H6.39844ZM7.95312 3.09216V4.1781H12.0312V3.09216C12.0312 2.71716 11.7734 2.48279 11.3594 2.48279H8.61719C8.21094 2.48279 7.95312 2.71716 7.95312 3.09216ZM6.59375 17.3344H13.3906C13.8281 17.3344 14.1172 17.0375 14.1328 16.5687L14.6328 5.70154H5.33594L5.85156 16.5687C5.875 17.0297 6.16406 17.3344 6.59375 17.3344ZM7.70312 16.1312C7.36719 16.1312 7.13281 15.9125 7.125 15.5765L6.89062 7.51404C6.88281 7.18591 7.10938 6.95935 7.46094 6.95935C7.79688 6.95935 8.03125 7.1781 8.03906 7.51404L8.27344 15.5687C8.28125 15.8969 8.05469 16.1312 7.70312 16.1312ZM10 16.1312C9.64844 16.1312 9.41406 15.9047 9.41406 15.5765V7.51404C9.41406 7.1781 9.64844 6.95935 10 6.95935C10.3438 6.95935 10.5781 7.1781 10.5781 7.51404V15.5765C10.5781 15.9047 10.3438 16.1312 10 16.1312ZM12.2891 16.1312C11.9375 16.1312 11.7109 15.9047 11.7188 15.5687L11.9531 7.51404C11.9609 7.1781 12.1953 6.95935 12.5312 6.95935C12.8828 6.95935 13.1094 7.18591 13.1016 7.51404L12.8672 15.5765C12.8594 15.9125 12.625 16.1312 12.2891 16.1312Z"></path></svg>';

function studioAlinhaCamadas() {
  if (!studioLayersEl) return;
  let maior = 0;
  const faixa = document.createRange();
  studioLayersEl.querySelectorAll('.studio-layer-name, .studio-layer-meta').forEach((el) => {
    faixa.selectNodeContents(el);
    maior = Math.max(maior, faixa.getBoundingClientRect().width);
  });
  const meta = studioLayersEl.querySelector('.studio-layer-meta');
  if (meta && maior > 0) {
    const estilo = getComputedStyle(meta);
    const ctx = (studioAlinhaCamadas.canvas ||= document.createElement('canvas')).getContext('2d');
    ctx.font = `${estilo.fontWeight} ${estilo.fontSize} ${estilo.fontFamily}`;
    maior = Math.max(maior, ctx.measureText('00:00 · entra em 00:00').width);
  }
  if (maior > 0) {
    studioLayersEl.style.setProperty('--studio-nome-camada', `${Math.ceil(maior) + 2}px`);
  } else {
    studioLayersEl.style.removeProperty('--studio-nome-camada');
  }
}

function studioPintaCamadas() {
  if (!studioLayersEl) return;

  const clips = studioClips();
  const linhas = clips.map((clip) => {
    const ehBase = clip.id === STUDIO_BASE_ID;
    const ajustes = clip.settings || {};
    const selecionada = String(clip.id) === String(studio.selected);
    const cortes = (ajustes.cuts || []).length;

    const etiquetas = [formatTime(studioTempoReal(studioDuracaoEditada(clip) / 1000))];
    if (cortes) etiquetas.push(`${cortes} corte${cortes > 1 ? 's' : ''}`);
    if (!ehBase) etiquetas.push(`entra em ${formatTime(studioTempoReal((clip.offset_ms || 0) / 1000))}`);

    return `
      <div class="studio-layer${selecionada ? ' is-selected' : ''}${ehBase ? ' is-base' : ''}"
           data-layer="${escapeHtml(clip.id)}">
        <button type="button" class="studio-layer-pick" data-studio-pick="${escapeHtml(clip.id)}">
          <span class="studio-layer-name">${escapeHtml(clip.name)}</span>
          <span class="studio-layer-meta">${escapeHtml(etiquetas.join(' · '))}</span>
        </button>
        <input type="range" class="studio-layer-vol" min="0" max="200" step="1"
               value="${Math.round((ajustes.gain == null ? 1 : ajustes.gain) * 100)}"
               data-studio-vol="${escapeHtml(clip.id)}" aria-label="Volume de ${escapeHtml(clip.name)}">
        <span class="studio-layer-vol-val" title="Clique duas vezes pra digitar">${Math.round((ajustes.gain == null ? 1 : ajustes.gain) * 100)}%</span>
        ${ehBase ? '<span class="studio-layer-btn is-vazio" aria-hidden="true"></span>' : ''}
        <button type="button" class="studio-layer-btn${ajustes.muted ? ' is-on' : ''}"
                data-studio-mute="${escapeHtml(clip.id)}" aria-label="Mudo">M</button>
        ${ehBase ? '' : `<button type="button" class="studio-layer-btn is-danger"
                data-studio-del="${escapeHtml(clip.id)}"
                aria-label="Apagar camada">${STUDIO_ICONE_LIXEIRA}</button>`}
      </div>`;
  });

  studioLayersEl.innerHTML = linhas.join('');
  studioAlinhaCamadas();
  studioAtualizaCortina();

  const contador = document.getElementById('studioLayerCount');
  if (contador) {
    contador.textContent = clips.length > 1 ? `${clips.length} de ${STUDIO_MAX_CAMADAS}` : '';
  }

  const restaurar = document.getElementById('studioRestoreBtn');
  if (restaurar) {
    const selecionado = studioSelecionado();
    restaurar.hidden = !(selecionado && selecionado.settings
                         && (selecionado.settings.cuts || []).length);
  }

  studioLayersEl.querySelectorAll('[data-studio-pick]').forEach((botao) => {
    botao.addEventListener('click', () => {
      studio.selected = botao.dataset.studioPick;
      studio.selection = null;
      studioPinta();
    });
  });

  studioLayersEl.querySelectorAll('[data-studio-vol]').forEach((slider) => {
    slider.addEventListener('input', () => {
      const clip = studioClip(slider.dataset.studioVol);
      if (!clip || !clip.settings) return;
      const porcento = parseFloat(slider.value);
      clip.settings.gain = porcento / 100;
      const rotulo = slider.nextElementSibling;
      if (rotulo) rotulo.textContent = `${Math.round(porcento)}%`;
      studioAjustou(clip);
    });
  });

  studioLayersEl.querySelectorAll('.studio-layer-vol-val').forEach((rotulo) => {
    rotulo.addEventListener('dblclick', () => {
      const slider = rotulo.previousElementSibling;
      if (!slider || rotulo.querySelector('input')) return;
      const campo = document.createElement('input');
      campo.type = 'number';
      campo.min = '0';
      campo.max = '200';
      campo.step = '1';
      campo.className = 'studio-layer-vol-campo';
      campo.value = slider.value;
      campo.setAttribute('aria-label', slider.getAttribute('aria-label') || 'Volume');
      const anterior = rotulo.textContent;
      rotulo.textContent = '';
      rotulo.appendChild(campo);
      campo.focus();
      campo.select();

      let feito = false;
      const termina = (aplicar) => {
        if (feito) return;
        feito = true;
        const numero = parseFloat(String(campo.value).replace(',', '.'));
        if (aplicar && Number.isFinite(numero)) {
          const porcento = Math.round(Math.max(0, Math.min(200, numero)));
          slider.value = String(porcento);
          rotulo.textContent = `${porcento}%`;
          const clip = studioClip(slider.dataset.studioVol);
          if (clip && clip.settings) {
            clip.settings.gain = porcento / 100;
            studioAjustou(clip);
          }
        } else {
          rotulo.textContent = anterior;
        }
      };
      campo.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); termina(true); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); termina(false); }
      });
      campo.addEventListener('blur', () => termina(true));
    });
  });

  studioLayersEl.querySelectorAll('[data-studio-mute]').forEach((botao) => {
    botao.addEventListener('click', () => {
      const clip = studioClip(botao.dataset.studioMute);
      if (!clip || !clip.settings) return;
      clip.settings.muted = !clip.settings.muted;
      studioAplicaCanal(clip);
      studio.sujo = true;
      studioPintaCamadas();
      studioDesenha();
    });
  });

  studioLayersEl.querySelectorAll('[data-studio-del]').forEach((botao) => {
    botao.addEventListener('click', async () => {
      const clip = studioClip(botao.dataset.studioDel);
      if (!clip) return;
      const confirmado = await askConfirm({
        title: 'Apagar camada?',
        message: `"${clip.name}" sai desta faixa. A faixa original não é alterada.`,
        confirmLabel: 'Apagar camada',
      });
      if (!confirmado) return;

      if (!clip.local) studio.apagadas.push(clip.id);
      studio.layers = studio.layers.filter((c) => String(c.id) !== String(clip.id));
      if (String(studio.selected) === String(clip.id)) studio.selected = STUDIO_BASE_ID;
      studio.sujo = true;
      studioReagenda();
      studioPinta();
    });
  });
}

const studioTituloEl = document.getElementById('studioTrackTitle');
const STUDIO_TITULO_MAX = 200;

function studioNomeDoProjeto() {
  const titulo = document.getElementById('roomNameEditable');
  const nome = titulo ? titulo.textContent.trim() : '';
  if (nome) return nome;
  return typeof lastSavedName === 'string' ? lastSavedName : '';
}

function studioLegendaDaFaixa(item) {
  if (!item) return '';
  return [
    studioNomeDoProjeto(),
    item.added_by_username || 'desconhecido',
  ].filter(Boolean).join(' · ');
}

function studioNomeDaFaixa() {
  const item = QUEUE.find((q) => q.track_id === studio.trackId);
  return (item && item.title) || '';
}

studioTituloEl?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    studioTituloEl.blur();
    return;
  }
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    studioTituloEl.textContent = studioNomeDaFaixa();
    studioTituloEl.blur();
    return;
  }
  const navegacao = ['Backspace', 'Delete', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Tab'];
  if (studioTituloEl.textContent.length >= STUDIO_TITULO_MAX
      && !navegacao.includes(e.key) && !e.ctrlKey && !e.metaKey) {
    e.preventDefault();
  }
});

studioTituloEl?.addEventListener('paste', (e) => {
  e.preventDefault();
  const texto = (e.clipboardData || window.clipboardData).getData('text/plain');
  const selecao = window.getSelection();
  if (!selecao.rangeCount) return;
  selecao.deleteFromDocument();
  const cabe = STUDIO_TITULO_MAX - studioTituloEl.textContent.length;
  if (cabe > 0) {
    selecao.getRangeAt(0).insertNode(document.createTextNode(texto.slice(0, cabe)));
    selecao.collapseToEnd();
  }
});

studioTituloEl?.addEventListener('blur', async () => {
  const novo = studioTituloEl.textContent.trim();
  const atual = studioNomeDaFaixa();
  if (!studio.trackId || novo === atual) {
    studioTituloEl.textContent = atual;
    return;
  }
  if (!novo) {
    studioTituloEl.textContent = atual;
    showToast('Dê um nome à faixa.');
    return;
  }

  const erro = await salvaNomeDaFaixa(studio.trackId, novo);
  if (erro) {
    studioTituloEl.textContent = atual;
    showToast(erro);
  }
});

document.getElementById('studioRestoreBtn')?.addEventListener('click', () => {
  const clip = studioSelecionado();
  if (!clip || !clip.settings) return;
  clip.settings.cuts = [];
  clip.settings.joined_cuts = [];
  studio.sujo = true;
  studioReagenda();
  studioPinta();
  showToast('Cortes desfeitos.');
});

document.querySelectorAll('.studio-fx-tab').forEach((botao) => {
  botao.addEventListener('click', () => {
    studioFxAberto = botao.dataset.studioFx;
    document.querySelectorAll('.studio-fx-tab').forEach((b) => b.classList.toggle('active', b === botao));
    document.querySelectorAll('.studio-fx-body').forEach((corpo) => {
      corpo.classList.toggle('active', corpo.id === `studio-fx-${studioFxAberto}`);
    });
    studioPintaFx();
    studioAtualizaCortina();
    if (studioFxAberto === 'eq') requestAnimationFrame(studioEqLiga);
  });
});

function studioFxAtual() {
  const clip = studioSelecionado();
  if (!clip || !clip.settings || studioFxAberto === 'gain' || studioFxAberto === 'eq') return null;
  if (!clip.settings.fx) clip.settings.fx = studioAjustesPadrao().fx;
  return clip.settings.fx[studioFxAberto] || null;
}

function studioPintaFx() {
  const clip = studioSelecionado();
  if (!clip || !clip.settings) return;
  const fx = clip.settings.fx || (clip.settings.fx = studioAjustesPadrao().fx);

  const alvo = document.getElementById('studioFxTarget');
  if (alvo) alvo.textContent = clip.name;
  const alvoGanho = document.getElementById('studioGainTarget');
  if (alvoGanho) alvoGanho.textContent = clip.name;

  const ganho = Math.round((clip.settings.gain == null ? 1 : clip.settings.gain) * 100);
  studioValor('studioGain', ganho, `${ganho} %`);

  studioValor('studioDelayTime', fx.delay.time_ms, `${Math.round(fx.delay.time_ms)} ms`);
  studioValor('studioDelayFeedback', fx.delay.feedback, `${Math.round(fx.delay.feedback)} %`);
  studioValor('studioReverbSize', fx.reverb.size, `${Math.round(fx.reverb.size)} %`);
  studioValor('studioReverbDamping', fx.reverb.damping, `${Math.round(fx.reverb.damping)} %`);
  if (fx.reverb.pre_delay_ms == null) fx.reverb.pre_delay_ms = 20;
  if (fx.reverb.width == null) fx.reverb.width = 80;
  studioValor('studioReverbPreDelay', fx.reverb.pre_delay_ms, `${Math.round(fx.reverb.pre_delay_ms)} ms`);
  studioValor('studioReverbWidth', fx.reverb.width, `${Math.round(fx.reverb.width)} %`);

  const rodape = document.getElementById('studioFxFoot');
  const nota = document.getElementById('studioFxNote');
  const atual = studioFxAtual();
  if (!atual) {
    if (rodape) rodape.hidden = true;
    if (nota) {
      nota.textContent = studioFxAberto === 'eq'
        ? `Equalizador de "${clip.name}". Arraste as bolinhas — vale só pra esta camada.`
        : '';
    }
    studioPintaAjustes();
    return;
  }

  if (rodape) rodape.hidden = false;
  const ligado = !!atual.enabled;
  const bypass = document.getElementById('studioFxBypass');
  bypass.classList.toggle('active', !ligado);
  bypass.setAttribute('aria-pressed', String(!ligado));
  studioValor('studioFxMix', atual.mix, `${Math.round(atual.mix)} %`);
  if (nota) {
    nota.textContent = ligado
      ? `${STUDIO_FX_ROTULOS[studioFxAberto]} vale só em "${clip.name}".`
      : `${STUDIO_FX_ROTULOS[studioFxAberto]} está em bypass nesta camada.`;
  }
}

function studioPintaAjustes() {
  if (!studio.settings) return;
  if (typeof studioPintaChipsMusicais === 'function') studioPintaChipsMusicais();
  const velocidade = studioVelocidade();
  const tom = studioTom();

  studioValor('studioSpeed', sliderDaVelocidade(velocidade), `${velocidade.toFixed(2)}x`);
  studioValor('studioPitch', tom,
    sarauFormataSemitons(tom));

  const chave = document.getElementById('studioVarispeed');
  const ligado = !!studio.settings.varispeed;
  chave.classList.toggle('is-on', ligado);
  chave.setAttribute('aria-checked', String(ligado));

  const eco = document.getElementById('studioCancelaEco');
  if (eco) {
    const ecoLigado = studioCancelaEco();
    eco.classList.toggle('is-on', ecoLigado);
    eco.setAttribute('aria-checked', String(ecoLigado));
  }
  document.getElementById('studioPitch').step = ligado ? 'any' : '1';
}

document.getElementById('studioSpeed')?.addEventListener('input', (e) => {
  const valor = velocidadeDoSlider(e.target.value);
  studio.sujo = true;
  studioMudaVelocidade(valor);
  studioPintaAjustes();
  studioPintaCamadas();
  studioDesenha();
});

document.getElementById('studioPitch')?.addEventListener('input', (e) => {
  if (!studio.settings) return;
  const valor = parseFloat(e.target.value);
  studio.sujo = true;

  if (studio.settings.varispeed) {
    studioMudaVelocidade(Math.min(2, Math.max(0.5, Math.pow(2, valor / 12))));
    studioPintaCamadas();
    studioDesenha();
  } else {
    studio.settings.pitch_semitones = valor;
    studioAplicaTom();
  }
  studioPintaAjustes();
});

document.getElementById('studioCancelaEco')?.addEventListener('click', () => {
  const chave = document.getElementById('studioCancelaEco');
  const ligado = !chave.classList.contains('is-on');
  studioDefineCancelaEco(ligado);
  chave.classList.toggle('is-on', ligado);
  chave.setAttribute('aria-checked', String(ligado));
  if (studio.recording) {
    showToast('Vale na próxima gravação.');
  }
});

document.getElementById('studioVarispeed')?.addEventListener('click', () => {
  if (!studio.settings) return;
  studio.settings.varispeed = !studio.settings.varispeed;
  studio.sujo = true;
  studioAplicaTom();
  studioPintaAjustes();
});

function studioTempoReal(segundos) {
  return segundos / (studioVelocidade() || 1);
}

function studioValor(id, valor, rotulo) {
  const el = document.getElementById(id);
  if (!el) return;
  if (document.activeElement !== el) el.value = valor;
  const numero = document.getElementById(`${id}Val`);
  if (numero) numero.textContent = rotulo;
}

function studioAjustou(clip) {
  studio.sujo = true;
  studioAplicaCanal(clip);
  studioDesenha();
}

document.getElementById('studioGain')?.addEventListener('input', (e) => {
  const clip = studioSelecionado();
  if (!clip || !clip.settings) return;
  const porcento = parseFloat(e.target.value);
  clip.settings.gain = porcento / 100;
  document.getElementById('studioGainVal').textContent = `${Math.round(porcento)} %`;
  studioAjustou(clip);
});

function studioLigaSliderDeFx(id, efeito, campo, formata) {
  document.getElementById(id)?.addEventListener('input', (e) => {
    const clip = studioSelecionado();
    if (!clip || !clip.settings) return;
    const fx = clip.settings.fx[efeito];
    fx[campo] = parseFloat(e.target.value);
    if (fx.mix > 0) fx.enabled = true;
    document.getElementById(`${id}Val`).textContent = formata(fx[campo]);
    studioAjustou(clip);
  });
}

studioLigaSliderDeFx('studioDelayTime', 'delay', 'time_ms', (v) => `${Math.round(v)} ms`);
studioLigaSliderDeFx('studioDelayFeedback', 'delay', 'feedback', (v) => `${Math.round(v)} %`);
studioLigaSliderDeFx('studioReverbSize', 'reverb', 'size', (v) => `${Math.round(v)} %`);
studioLigaSliderDeFx('studioReverbDamping', 'reverb', 'damping', (v) => `${Math.round(v)} %`);
studioLigaSliderDeFx('studioReverbPreDelay', 'reverb', 'pre_delay_ms', (v) => `${Math.round(v)} ms`);
studioLigaSliderDeFx('studioReverbWidth', 'reverb', 'width', (v) => `${Math.round(v)} %`);

document.getElementById('studioFxMix')?.addEventListener('input', (e) => {
  const fx = studioFxAtual();
  const clip = studioSelecionado();
  if (!fx || !clip) return;
  fx.mix = parseFloat(e.target.value);
  if (fx.mix > 0) fx.enabled = true;
  studioAjustou(clip);
  studioPintaFx();
});

document.getElementById('studioFxBypass')?.addEventListener('click', () => {
  const fx = studioFxAtual();
  const clip = studioSelecionado();
  if (!fx || !clip) return;
  fx.enabled = !fx.enabled;
  if (fx.enabled && !fx.mix) fx.mix = 35;
  studioAjustou(clip);
  studioPintaFx();
});

studioSaveBtn?.addEventListener('click', async () => {
  studioErro('');
  if (!studio.canEdit) {
    studioErro('A colaboração de studio está desligada nesta sala.');
    return;
  }

  const item = QUEUE.find((q) => q.track_id === studio.trackId);
  const nome = (item && item.title) || 'esta faixa';
  const confirmado = await askConfirm({
    title: 'Substituir a faixa?',
    message: `As mudanças realizadas em "${nome}" passarão a valer para todos na sala. `
      + '\nO áudio anterior não volta.',
    confirmLabel: 'Substituir faixa',
  });
  if (!confirmado) return;

  studioSaveBtn.disabled = true;
  studioSaveBtn.textContent = 'Salvando...';
  const ok = await studioSalva();
  studioSaveBtn.disabled = false;
  studioSaveBtn.textContent = STUDIO_ROTULO_SALVAR;
  if (!ok) return;

  showToast('Faixa salva.');
  fechaStudio();
});

document.getElementById('studioCancelBtn')?.addEventListener('click', async () => {
  if (studio.sujo) {
    const confirmado = await askConfirm({
      title: 'Descartar as mudanças?',
      message: 'As gravações, os cortes e os ajustes que você não salvou serão descartados.',
      confirmLabel: 'Descartar',
    });
    if (!confirmado) return;
  }
  fechaStudio();
});

function studioPinta() {
  if (!studioModal) return;

  const item = QUEUE.find((q) => q.track_id === studio.trackId);
  if (document.activeElement !== studioTituloEl) {
    studioTituloEl.textContent =
      (item && item.title) || (studio.trackId ? 'Faixa' : 'Nenhuma faixa');
  }
  document.getElementById('studioTrackSub').textContent = studioLegendaDaFaixa(item);

  studioModal.querySelector('.studio-card')?.classList.toggle('is-readonly', !studio.canEdit);
  studioPintaCamadas();
  studioPintaFx();
  studioPintaTransporte();
  studioDesenha();
  if (studioFxAberto === 'eq') studioEqLiga();
}

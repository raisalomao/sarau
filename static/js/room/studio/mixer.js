/* =========================================================================
 * Studio: camadas, efeitos e salvar.
 *
 * A parte do painel que mexe numa camada SÓ: escolher, mudar, apagar,
 * desfazer os cortes e girar volume, delay e reverb. Mais o
 * "Salvar"/"Cancelar", que é o único caminho de saída daqui pro servidor.
 *
 * Separado de `room/studio/timeline.js` (onda e transporte) porque são dois assuntos:
 * lá se ouve a faixa inteira, aqui se trabalha uma camada. Os dois leem e
 * escrevem o mesmo objeto `studio` de `studio.js`.
 *
 * Duas regras que explicam as decisões abaixo:
 *
 *  * **A camada selecionada é o assunto** — nenhum controle deste arquivo
 *    toca na mistura, sempre só naquela camada. É o que o Studio tem e a
 *    aba "Equalizador" não: lá se ajusta o seu par de fones, aqui a faixa.
 *  * **Mexer num controle não para a música.** Todo slider escreve no nó
 *    que já está tocando (`studioAplicaCanal`) e repinta só a onda; quem
 *    reagenda é o que muda a ESTRUTURA — um corte, uma camada nova.
 *
 * Parte da sala (static/js/room/). Os arquivos compartilham escopo e são
 * carregados na ordem definida em rooms/partials/room/_scripts.html — a
 * ordem importa: cada um usa o que os anteriores declararam.
 * ====================================================================== */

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

/** Recolhida + dois níveis: cobrir as abas; cobrir também a ficha do EQ.
 *  O rodapé opaco de 24px entra na conta para nunca cobrir o gráfico. */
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

// "Salvar" aqui não guarda uma preferência: mistura, regrava a faixa e
// DEVOLVE a pessoa ao sincronismo da sala (abrir o Studio tirou dele). O
// rótulo conta as duas metades, senão o retorno ao transporte comum é uma
// surpresa. Fica numa constante porque o botão vira "Salvando..." no
// meio do caminho e precisa saber pra onde voltar.
const STUDIO_ROTULO_SALVAR = 'Salvar';

// qual efeito está aberto (o bypass e a mistura do rodapé valem pra ele)
let studioFxAberto = 'eq';

const STUDIO_FX_ROTULOS = {
  eq: 'Equalizador', gain: 'Volume', delay: 'Delay', reverb: 'Reverb',
};

const STUDIO_ICONE_LIXEIRA = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" '
  + 'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" '
  + 'aria-hidden="true"><polyline points="3 6 5 6 21 6"></polyline>'
  + '<path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2">'
  + '</path><line x1="10" y1="11" x2="10" y2="17"></line>'
  + '<line x1="14" y1="11" x2="14" y2="17"></line></svg>';

// ---------------------------------------------------------------------
// lista de camadas
// ---------------------------------------------------------------------

/** Coluna do nome com a largura do texto mais longo entre as camadas: os
 *  sliders de volume ficam alinhados e ganham todo o espaço que sobra.
 *  Com o painel ainda escondido (largura zero), fica o padrão do CSS. */
function studioAlinhaCamadas() {
  if (!studioLayersEl) return;
  // Mede o TEXTO (um Range em volta dele), não a caixa: a caixa tem a
  // largura que esta mesma função deu na pintura anterior, e medir por ela
  // fazia a coluna crescer um pouco a cada repintura — cada clique no M
  // repinta a lista, e o slider ia encolhendo.
  let maior = 0;
  const faixa = document.createRange();
  studioLayersEl.querySelectorAll('.studio-layer-name, .studio-layer-meta').forEach((el) => {
    faixa.selectNodeContents(el);
    maior = Math.max(maior, faixa.getBoundingClientRect().width);
  });
  // Piso: a largura de uma linha de gravação típica ("00:00 · entra em
  // 00:00"). Sem ele, com a faixa original sozinha a coluna ficava do
  // tamanho de "Faixa original" e o slider nascia maior — e encolhia na
  // hora em que a primeira gravação entrava.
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
  // o contador só diz algo quando há camada além da faixa original;
  // "1 de 3" com a faixa sozinha era ruído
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
      studio.selection = null;      // a seleção era do trecho de OUTRA camada
      studioPinta();
    });
  });

  // Volume na linha da camada: mexer escreve no nó que já está tocando,
  // sem redesenhar a lista (redesenhar tiraria o slider da mão no meio do
  // arraste) e sem trocar a camada selecionada.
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

  // Duplo clique na porcentagem vira um campo: digita-se o valor exato
  // (0 a 200). Enter ou sair do campo aplica; Esc desiste.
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
      // mudo é ganho zero no nó que já está tocando: nada de reagendar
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

      // camada do servidor só é apagada de fato no "Salvar": até lá o
      // "Cancelar" ainda a traz de volta
      if (!clip.local) studio.apagadas.push(clip.id);
      studio.layers = studio.layers.filter((c) => String(c.id) !== String(clip.id));
      if (String(studio.selected) === String(clip.id)) studio.selected = STUDIO_BASE_ID;
      studio.sujo = true;
      studioReagenda();
      studioPinta();
    });
  });
}

// ---------------------------------------------------------------------
// renomear a faixa no próprio título
// ---------------------------------------------------------------------
//
// Igual ao nome da sala lá em cima: clica no texto e edita ali. Um lápis
// ao lado seria um alvo a mais pra acertar pra fazer o que o próprio
// título já diz que é. Enter salva, Esc desfaz, sair do campo salva.
//
// Quem pode editar é `pintaPermissoesDaFaixa` quem decide (liga e desliga
// o `contenteditable`): nascer editável no HTML prometeria a um convidado
// sem permissão uma edição que o servidor vai recusar.

const studioTituloEl = document.getElementById('studioTrackTitle');
const STUDIO_TITULO_MAX = 200;

/** O nome do PROJETO, que aqui é o da sala: um Studio aberto é sempre o
 *  de uma faixa dentro de uma sala, e é esse par que identifica o que se
 *  está editando. Sai do título da sala (que é o campo de renomear), e não
 *  de uma cópia guardada — assim renomear a sala corrige a legenda no
 *  próximo repaint, sem um segundo caminho de atualização. */
function studioNomeDoProjeto() {
  const titulo = document.getElementById('roomNameEditable');
  const nome = titulo ? titulo.textContent.trim() : '';
  if (nome) return nome;
  return typeof lastSavedName === 'string' ? lastSavedName : '';
}

/** "projeto · quem subiu". Cada pedaço só entra se existir —
 *  uma legenda com separadores soltos é pior que uma legenda curta. */
function studioLegendaDaFaixa(item) {
  if (!item) return '';
  return [
    studioNomeDoProjeto(),
    item.added_by_username || 'desconhecido',
  ].filter(Boolean).join(' · ');
}

/** O nome que está valendo — pra onde o Esc (e um erro do servidor)
 *  devolve o texto. */
function studioNomeDaFaixa() {
  const item = QUEUE.find((q) => q.track_id === studio.trackId);
  return (item && item.title) || '';
}

studioTituloEl?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    studioTituloEl.blur();        // o blur é que salva
    return;
  }
  if (e.key === 'Escape') {
    // desfaz a edição e para o Esc AQUI: mais acima ele fecharia o Studio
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

// colar entra como TEXTO: sem isto vem a formatação (e às vezes o HTML)
// de onde a pessoa copiou, dentro de um título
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
    studioTituloEl.textContent = atual;    // tira espaços e quebras de linha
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
  // deu certo: o `queue.update` traz o nome novo e repinta o cabeçalho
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

// ---------------------------------------------------------------------
// efeitos da camada selecionada
// ---------------------------------------------------------------------

document.querySelectorAll('.studio-fx-tab').forEach((botao) => {
  botao.addEventListener('click', () => {
    studioFxAberto = botao.dataset.studioFx;
    document.querySelectorAll('.studio-fx-tab').forEach((b) => b.classList.toggle('active', b === botao));
    document.querySelectorAll('.studio-fx-body').forEach((corpo) => {
      corpo.classList.toggle('active', corpo.id === `studio-fx-${studioFxAberto}`);
    });
    studioPintaFx();
    studioAtualizaCortina();
    // o painel do EQ mede o canvas: só dá pra desenhar com ele visível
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

  // o rodapé (bypass + mistura) é do efeito ABERTO; no Volume não há o que
  // misturar, então ele sai de cena em vez de ficar ali sem função
  const rodape = document.getElementById('studioFxFoot');
  const nota = document.getElementById('studioFxNote');
  const atual = studioFxAtual();
  if (!atual) {
    // Equalizador e Ajustes não têm o que misturar nem o que colocar em
    // bypass: o rodapé sai de cena em vez de ficar ali sem função
    if (rodape) rodape.hidden = true;
    if (nota) {
      // Ajustes não tem legenda: os rótulos dos sliders já dizem o que é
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

/** Os três controles da MISTURA (não da camada): velocidade, tom e o
 *  interruptor que faz um seguir o outro. */
function studioPintaAjustes() {
  if (!studio.settings) return;
  // tom e BPM lá em cima acompanham Speed, Pitch e Varispeed
  if (typeof studioPintaChipsMusicais === 'function') studioPintaChipsMusicais();
  const velocidade = studioVelocidade();
  const tom = studioTom();

  // o slider de Speed guarda o EXPOENTE da velocidade (é o que põe o
  // 1,00x no meio do curso — ver `sliderDaVelocidade`, em room/context.js)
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
  // em varispeed o tom é contínuo (vem da velocidade); fora dele anda de
  // semitom em semitom, como o controle da sala
  document.getElementById('studioPitch').step = ligado ? 'any' : '1';
}

document.getElementById('studioSpeed')?.addEventListener('input', (e) => {
  const valor = velocidadeDoSlider(e.target.value);
  studio.sujo = true;
  studioMudaVelocidade(valor);        // sem parar a música (ver studio.js)
  studioPintaAjustes();
  studioPintaCamadas();               // a duração de cada camada muda junto
  studioDesenha();                    // ...e o relógio (studioPintaRelogio)
});

document.getElementById('studioPitch')?.addEventListener('input', (e) => {
  if (!studio.settings) return;
  const valor = parseFloat(e.target.value);
  studio.sujo = true;

  // Em varispeed, Pitch e Speed são o MESMO ajuste — é o que uma fita faz.
  // Arrastar o tom é arrastar a velocidade, e o slider de cima acompanha.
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

// "Cancelar eco": preferência do aparelho (localStorage), não da sala.
// Repintado ao abrir o painel junto com o resto de Ajustes.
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

/** Segundos da linha do tempo -> segundos que se OUVEM.
 *
 *  A linha do tempo (posição, cortes, entrada das camadas) é medida no
 *  material original, pra um corte não "andar" quando o Speed muda. Mas o
 *  que a pessoa quer ler no relógio é quanto a faixa DURA na velocidade
 *  atual: 3:00 a 1,50x toca em 2:00 — que é também a duração do arquivo
 *  que o "Salvar" gera (ver `duration_ms` em session.js). Só a EXIBIÇÃO
 *  passa por aqui; as contas continuam no tempo original. */
function studioTempoReal(segundos) {
  return segundos / (studioVelocidade() || 1);
}

/** Escreve um slider e o número ao lado — sem roubar o controle de quem
 *  está com o dedo nele (repintar durante o arraste faria o slider pular
 *  de volta pro valor do quadro anterior). */
function studioValor(id, valor, rotulo) {
  const el = document.getElementById(id);
  if (!el) return;
  if (document.activeElement !== el) el.value = valor;
  const numero = document.getElementById(`${id}Val`);
  if (numero) numero.textContent = rotulo;
}

/** Uma mudança de ajuste: escreve no nó que já está tocando e repinta só o
 *  que é barato. NÃO reagenda — é isso que mantém a música rodando
 *  enquanto se arrasta um slider. */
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

/** Liga um slider ao campo do efeito. Mexer também LIGA o efeito: senão o
 *  controle se mexia e nada acontecia até alguém achar o bypass. */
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

document.getElementById('studioFxMix')?.addEventListener('input', (e) => {
  const fx = studioFxAtual();
  const clip = studioSelecionado();
  if (!fx || !clip) return;
  fx.mix = parseFloat(e.target.value);
  if (fx.mix > 0) fx.enabled = true;
  studioAjustou(clip);
  // repinta o rodapé: subir a mistura LIGA o efeito, e o bypass e a nota
  // ao lado precisam contar a mesma história que o som
  studioPintaFx();
});

document.getElementById('studioFxBypass')?.addEventListener('click', () => {
  const fx = studioFxAtual();
  const clip = studioSelecionado();
  if (!fx || !clip) return;
  fx.enabled = !fx.enabled;
  // ligar um efeito com a mistura em zero não faria som nenhum: um valor
  // de partida audível é mais útil que um controle que parece quebrado
  if (fx.enabled && !fx.mix) fx.mix = 35;
  studioAjustou(clip);
  studioPintaFx();
});

// ---------------------------------------------------------------------
// salvar e cancelar (as duas únicas saídas)
// ---------------------------------------------------------------------

studioSaveBtn?.addEventListener('click', async () => {
  studioErro('');
  if (!studio.canEdit) {
    studioErro('A colaboração de studio está desligada nesta sala.');
    return;
  }

  // Salvar aqui não guarda uma preferência: REGRAVA o arquivo da faixa
  // pra sala inteira, e o áudio anterior não volta. É a única ação
  // destrutiva do Studio, então é a única que pergunta.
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
      message: 'As gravações, os cortes e os ajustes que você não salvou somem. '
        + 'O que já estava salvo continua.',
      confirmLabel: 'Descartar',
    });
    if (!confirmado) return;
  }
  fechaStudio();
});

// ---------------------------------------------------------------------
// pintura geral
// ---------------------------------------------------------------------

function studioPinta() {
  if (!studioModal) return;

  const item = QUEUE.find((q) => q.track_id === studio.trackId);
  // enquanto se digita no título, o repaint não escreve por cima: o texto
  // do campo é do dedo de quem está editando, não do último quadro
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

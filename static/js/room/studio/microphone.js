const studioMicMenu = document.getElementById('studioMicMenu');
const studioMicLista = document.getElementById('studioMicLista');
let studioMicPedido = 0;

const STUDIO_ICONE_MIC = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"></rect><path d="M5 11a7 7 0 0 0 14 0"></path><line x1="12" y1="18" x2="12" y2="21"></line></svg>';
const STUDIO_ICONE_CHECK = '<svg class="studio-mic-check" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>';

function studioMicMenuAberto() {
  return !!studioMicMenu && !studioMicMenu.hidden;
}

function studioFechaMicrofones() {
  studioMicPedido++;
  studioRecBtn?.setAttribute('aria-expanded', 'false');
  if (studioMicMenuAberto()) window.SarauUI.close(studioMicMenu);
}

function studioPintaMicrofones(lista) {
  const escolhido = studioMicrofoneEscolhido();
  const marcado = lista.some((m) => m.id === escolhido) ? escolhido : lista[0].id;
  studioMicLista.replaceChildren(...lista.map((mic) => {
    const item = document.createElement('button');
    item.type = 'button';
    item.setAttribute('role', 'menuitemradio');
    item.setAttribute('aria-checked', String(mic.id === marcado));
    item.dataset.deviceId = mic.id;
    item.innerHTML = `${STUDIO_ICONE_MIC}<span class="studio-mic-nome"></span>${STUDIO_ICONE_CHECK}`;
    item.querySelector('.studio-mic-nome').textContent = mic.nome;
    item.title = mic.nome;
    return item;
  }));
}

function studioAvisoDosMicrofones(texto) {
  const aviso = document.createElement('p');
  aviso.className = 'studio-mic-aviso';
  aviso.textContent = texto;
  studioMicLista.replaceChildren(aviso);
}

async function studioCarregaMicrofones(focar) {
  const pedido = studioMicPedido;
  let lista;
  try {
    lista = await studioListaMicrofones();
  } catch (e) {
    if (pedido !== studioMicPedido) return;
    studioFechaMicrofones();
    studioAvisaFalhaMic(e);
    return;
  }
  if (pedido !== studioMicPedido || !studioMicMenuAberto()) return;
  if (!lista.length) {
    studioAvisoDosMicrofones('Nenhum microfone encontrado.');
  } else {
    studioPintaMicrofones(lista);
  }
  window.SarauUI.place(studioMicMenu, studioRecBtn, { align: 'end' });
  if (focar) (studioMicLista.querySelector('[aria-checked="true"]') || studioMicLista.querySelector('button'))?.focus();
}

function studioAbreMicrofones() {
  if (!studioMicMenu || !studioPodeGravar()) return;
  studioMicPedido++;
  studioAvisoDosMicrofones('Procurando microfones…');
  window.SarauUI.open(studioMicMenu, studioRecBtn, { align: 'end' });
  studioRecBtn.setAttribute('aria-expanded', 'true');
  studioCarregaMicrofones(true);
}

async function studioMicrofoneSalvo() {
  const id = studioMicrofoneEscolhido();
  if (!id) return '';
  try {
    const lista = await navigator.mediaDevices.enumerateDevices();
    return lista.some((d) => d.kind === 'audioinput' && d.deviceId === id) ? id : null;
  } catch (e) {
    return null;
  }
}

studioRecBtn?.addEventListener('click', async () => {
  if (studio.recording || studio.recordStarting) return studioGravar();
  if (studioMicMenuAberto()) return studioFechaMicrofones();
  studioFechaConfigMic();
  if (studioPerguntaMicrofone()) return studioAbreMicrofones();
  const id = await studioMicrofoneSalvo();
  if (id === null) return studioAbreMicrofones();
  studioGravar(id || undefined);
});

studioMicLista?.addEventListener('click', (e) => {
  const item = e.target.closest('[data-device-id]');
  if (!item) return;
  const id = item.dataset.deviceId;
  studioGuardaMicrofone(id);
  studioFechaMicrofones();
  studioGravar(id);
});

document.addEventListener('click', (e) => {
  if (studioMicMenuAberto() && !studioMicMenu.contains(e.target) && !studioRecBtn?.contains(e.target)) {
    e.preventDefault();
    e.stopPropagation();
    studioFechaMicrofones();
    return;
  }
  if (studioMicConfigAberto() && !studioMicConfig.contains(e.target) && !studioMicConfigBtn?.contains(e.target)) {
    e.preventDefault();
    e.stopPropagation();
    studioFechaConfigMic();
  }
}, true);

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && studioMicConfigAberto()) {
    e.preventDefault();
    e.stopImmediatePropagation();
    studioFechaConfigMic();
    studioMicConfigBtn?.focus();
    return;
  }
  if (!studioMicMenuAberto()) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopImmediatePropagation();
    studioFechaMicrofones();
    studioRecBtn?.focus();
    return;
  }
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const itens = [...studioMicLista.querySelectorAll('button')];
  if (!itens.length) return;
  e.preventDefault();
  const atual = itens.indexOf(document.activeElement);
  const passo = e.key === 'ArrowDown' ? 1 : -1;
  itens[(atual + passo + itens.length) % itens.length].focus();
}, true);

navigator.mediaDevices?.addEventListener?.('devicechange', () => {
  if (studioMicMenuAberto()) studioCarregaMicrofones(false);
  if (studioMicConfigAberto()) studioCarregaConfigMic();
});

const studioMicConfigBtn = document.getElementById('studioMicConfigBtn');
const studioMicConfig = document.getElementById('studioMicConfig');
const studioMicSelect = document.getElementById('studioMicSelect');
const studioMicPerguntar = document.getElementById('studioMicPerguntar');
const studioMicNivelTexto = document.getElementById('studioMicNivelTexto');
const studioMicNivelBarras = [...document.querySelectorAll('#studioMicNivel span')];
let studioMicConfigPedido = 0;
let studioMedidor = null;

function studioMicConfigAberto() {
  return !!studioMicConfig && !studioMicConfig.hidden;
}

function studioPintaPerguntar() {
  if (!studioMicPerguntar) return;
  const ligado = studioPerguntaMicrofone();
  studioMicPerguntar.classList.toggle('is-on', ligado);
  studioMicPerguntar.setAttribute('aria-checked', String(ligado));
}

function studioPintaNivel(acesas, texto) {
  studioMicNivelBarras.forEach((barra, i) => barra.classList.toggle('is-on', i < acesas));
  if (studioMicNivelTexto) studioMicNivelTexto.textContent = texto;
}

function studioParaMedidor() {
  const medidor = studioMedidor;
  studioMedidor = null;
  if (!medidor) return;
  cancelAnimationFrame(medidor.quadro);
  medidor.stream.getTracks().forEach((track) => track.stop());
  medidor.fonte.disconnect();
  studioPintaNivel(0, '');
}

async function studioLigaMedidor(id) {
  studioParaMedidor();
  if (!id) return;
  if (studio.recording) {
    studioPintaNivel(0, 'Gravando');
    return;
  }
  const pedido = studioMicConfigPedido;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { deviceId: { exact: id } },
    });
    await player.resumeContext();
  } catch (e) {
    stream?.getTracks().forEach((track) => track.stop());
    if (pedido === studioMicConfigPedido) studioPintaNivel(0, 'Sem sinal');
    return;
  }
  if (pedido !== studioMicConfigPedido || !studioMicConfigAberto()) {
    stream.getTracks().forEach((track) => track.stop());
    return;
  }
  const fonte = player.audioContext.createMediaStreamSource(stream);
  const analisador = player.audioContext.createAnalyser();
  analisador.fftSize = 1024;
  fonte.connect(analisador);
  const amostras = new Float32Array(analisador.fftSize);
  const medidor = { stream, fonte, quadro: 0, nivel: 0, ultimoSinal: -Infinity };
  studioMedidor = medidor;
  const passo = () => {
    if (studioMedidor !== medidor) return;
    if (!studioMicConfigAberto()) {
      studioParaMedidor();
      return;
    }
    analisador.getFloatTimeDomainData(amostras);
    let pico = 0;
    for (let i = 0; i < amostras.length; i++) pico = Math.max(pico, Math.abs(amostras[i]));
    const db = 20 * Math.log10(pico || 1e-6);
    const agora = performance.now();
    const acesas = Math.max(0, Math.min(studioMicNivelBarras.length, Math.round((db + 60) / 6)));
    medidor.nivel = Math.max(acesas, medidor.nivel - 0.35);
    if (acesas) medidor.ultimoSinal = agora;
    studioPintaNivel(Math.round(medidor.nivel), agora - medidor.ultimoSinal < 1500 ? 'Captando' : 'Sem sinal');
    medidor.quadro = requestAnimationFrame(passo);
  };
  passo();
}

function studioPreencheSelectMic(lista) {
  if (!lista.length) {
    studioMicSelect.replaceChildren(new Option('Nenhum microfone encontrado', ''));
    studioMicSelect.disabled = true;
    return;
  }
  const escolhido = studioMicrofoneEscolhido();
  studioMicSelect.replaceChildren(...lista.map((mic) => new Option(mic.nome, mic.id, false, mic.id === escolhido)));
  if (!lista.some((mic) => mic.id === escolhido)) studioMicSelect.value = lista[0].id;
  studioMicSelect.disabled = false;
}

async function studioCarregaConfigMic() {
  const pedido = studioMicConfigPedido;
  let lista;
  try {
    lista = await studioListaMicrofones();
  } catch (e) {
    if (pedido !== studioMicConfigPedido) return;
    studioMicSelect.replaceChildren(new Option('Sem acesso ao microfone', ''));
    studioMicSelect.disabled = true;
    studioAvisaFalhaMic(e);
    return;
  }
  if (pedido !== studioMicConfigPedido || !studioMicConfigAberto()) return;
  const anterior = studioMicSelect.value;
  studioPreencheSelectMic(lista);
  window.SarauUI.place(studioMicConfig, studioMicConfigBtn, { align: 'end' });
  if (studioMicSelect.value !== anterior || !studioMedidor) studioLigaMedidor(studioMicSelect.value);
}

function studioAbreConfigMic() {
  if (!studioMicConfig) return;
  studioFechaMicrofones();
  studioMicConfigPedido++;
  studioPintaPerguntar();
  studioPintaNivel(0, '');
  studioMicSelect.replaceChildren(new Option('Procurando microfones…', ''));
  studioMicSelect.disabled = true;
  window.SarauUI.open(studioMicConfig, studioMicConfigBtn, { align: 'end' });
  studioMicConfigBtn.setAttribute('aria-expanded', 'true');
  studioCarregaConfigMic();
}

function studioFechaConfigMic() {
  studioMicConfigPedido++;
  studioParaMedidor();
  studioMicConfigBtn?.setAttribute('aria-expanded', 'false');
  if (studioMicConfigAberto()) window.SarauUI.close(studioMicConfig);
}

function studioFechaPaineisDoMicrofone() {
  studioFechaMicrofones();
  studioFechaConfigMic();
}

studioMicConfigBtn?.addEventListener('click', () => {
  if (studioMicConfigAberto()) studioFechaConfigMic(); else studioAbreConfigMic();
});

studioMicSelect?.addEventListener('change', () => {
  studioGuardaMicrofone(studioMicSelect.value);
  studioLigaMedidor(studioMicSelect.value);
});

studioMicPerguntar?.addEventListener('click', () => {
  studioDefinePerguntaMicrofone(!studioPerguntaMicrofone());
  studioPintaPerguntar();
});

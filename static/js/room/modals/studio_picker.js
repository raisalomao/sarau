const studioPickerModal = document.getElementById('studioPickerModal');
const studioPickerList = document.getElementById('studioPickerList');
const studioPickerSearch = document.getElementById('studioPickerSearch');
const studioPickerEmpty = document.getElementById('studioPickerEmpty');
const soundStudioLink = document.getElementById('soundStudioLink');
let escolhaVeioDoSom = false;

function escolhaNormaliza(texto) {
  return String(texto || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

function escolhaDuracao(ms) {
  const segundos = Math.round((Number(ms) || 0) / 1000);
  return `${Math.floor(segundos / 60)}:${String(segundos % 60).padStart(2, '0')}`;
}

function escolhaLinha(faixa, tocando) {
  const item = document.createElement('li');
  item.dataset.search = escolhaNormaliza(faixa.title);
  const botao = document.createElement('button');
  botao.type = 'button';
  botao.className = 'rec-room';
  botao.dataset.trackId = faixa.track_id;
  if (tocando) botao.classList.add('is-playing');
  const capa = document.createElement('span');
  capa.className = 'rec-room-cover';
  capa.setAttribute('aria-hidden', 'true');
  capa.style.background = ROOM_COVER_URL
    ? `center / cover no-repeat url('${encodeURI(ROOM_COVER_URL)}')`
    : `linear-gradient(145deg, hsl(${ROOM_COVER_HUE} 45% 24%), hsl(${ROOM_COVER_HUE} 25% 9%))`;
  const textos = document.createElement('span');
  textos.className = 'rec-room-text';
  const nome = document.createElement('span');
  nome.className = 'rec-room-name';
  nome.textContent = faixa.title || 'Sem título';
  const detalhe = document.createElement('span');
  detalhe.className = 'rec-room-meta';
  detalhe.textContent = tocando ? `Tocando agora · ${escolhaDuracao(faixa.duration_ms)}` : escolhaDuracao(faixa.duration_ms);
  textos.append(nome, detalhe);
  botao.append(capa, textos);
  botao.insertAdjacentHTML('beforeend', '<svg class="studio-picker-chevron" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 6 15 12 9 18"></polyline></svg>');
  item.append(botao);
  return item;
}

function pintaEscolhaDoStudio() {
  const tocando = !player.audioEl.paused && !player.audioEl.ended;
  const atual = tocando ? QUEUE.find((q) => q.track_id === CURRENT_TRACK_ID) : null;
  const outras = QUEUE.filter((q) => q !== atual);
  const linhas = outras.map((faixa) => escolhaLinha(faixa, false));
  if (atual) {
    const divisoria = document.createElement('li');
    divisoria.className = 'studio-picker-sep';
    divisoria.setAttribute('role', 'separator');
    linhas.unshift(escolhaLinha(atual, true), divisoria);
  }
  studioPickerList.replaceChildren(...linhas);
  filtraEscolhaDoStudio();
}

function filtraEscolhaDoStudio() {
  const termo = escolhaNormaliza(studioPickerSearch.value);
  let visiveis = 0;
  studioPickerList.querySelectorAll('li:not(.studio-picker-sep)').forEach((item) => {
    const mostrar = !termo || item.dataset.search.includes(termo);
    item.hidden = !mostrar;
    if (mostrar) visiveis += 1;
  });
  const divisoria = studioPickerList.querySelector('.studio-picker-sep');
  if (divisoria) {
    const tocandoVisivel = !divisoria.previousElementSibling?.hidden;
    const outraVisivel = Array.from(studioPickerList.querySelectorAll('.studio-picker-sep ~ li')).some((li) => !li.hidden);
    divisoria.hidden = !(tocandoVisivel && outraVisivel);
  }
  studioPickerList.hidden = visiveis === 0;
  studioPickerEmpty.hidden = visiveis > 0;
}

function abreEscolhaDoStudio() {
  studioPickerSearch.value = '';
  pintaEscolhaDoStudio();
  openModal(studioPickerModal, studioPickerSearch);
}

function pintaAtalhoDoStudio() {
  if (!soundStudioLink) return;
  soundStudioLink.hidden = !podeUsarStudio() || !QUEUE.length || !!window.SarauNavigation?.isHome;
}

function voltaProSom() {
  if (!escolhaVeioDoSom) return;
  escolhaVeioDoSom = false;
  requestAnimationFrame(() => document.getElementById('soundSettingsBtn')?.click());
}

soundStudioLink?.addEventListener('click', () => {
  closeModal(soundSettingsModal);
  abreEscolhaDoStudio();
  escolhaVeioDoSom = true;
});

studioPickerModal?.querySelector('[data-close-modal]')?.addEventListener('click', voltaProSom);

studioPickerModal?.addEventListener('click', (e) => {
  if (e.target === studioPickerModal) voltaProSom();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !studioPickerModal.hidden) voltaProSom();
}, true);

document.getElementById('soundSettingsBtn')?.addEventListener('click', pintaAtalhoDoStudio);

studioPickerSearch?.addEventListener('input', filtraEscolhaDoStudio);

studioPickerList?.addEventListener('click', (e) => {
  const linha = e.target.closest('button[data-track-id]');
  if (!linha) return;
  escolhaVeioDoSom = false;
  closeModal(studioPickerModal);
  abreStudio(Number(linha.dataset.trackId));
});

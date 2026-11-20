// Diagnóstico temporário: por que o modal de perfil não abre na home do servidor de teste.
// Rode com o servidor de teste ligado:  node tests\browser\diag_home.cjs
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const erros = [];
  page.on('pageerror', e => erros.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') erros.push('console: ' + m.text()); });
  page.on('requestfailed', r => erros.push('falhou: ' + r.url()));
  page.on('response', r => { if (r.status() >= 400) erros.push(r.status() + ': ' + r.url()); });
  try {
    await page.goto('http://127.0.0.1:8765/rooms/');
    await page.locator('#showFormBtn').click();
    await page.locator('#loginForm [name=username]').fill('browser-test');
    await page.locator('#loginForm [name=password]').fill('browser-test-password');
    await page.locator('#loginForm button[type=submit]').click();
    await page.waitForSelector('.room-card');
    await page.waitForLoadState('load');
    const antes = await page.evaluate(() => ({
      url: location.pathname,
      sarauProfile: typeof window.SarauProfile,
      sarauUI: typeof window.SarauUI,
      modais: [...document.querySelectorAll('[id$=profileModal]')].map(m => ({ id: m.id, montado: m.dataset.profileMounted || null })),
      botoes: [...document.querySelectorAll('[id$=profileBtn]')].map(b => b.id),
      scripts: [...document.scripts].map(s => (s.src || 'inline').split('/').pop().split('?')[0]),
    }));
    await page.locator('#profileBtn').click();
    await page.waitForTimeout(800);
    const depois = await page.evaluate(() => {
      const m = document.querySelector('#profileModal');
      const r = m && m.getBoundingClientRect();
      const t = document.querySelector('#profileModal [data-theme-toggle]');
      const cadeia = [];
      for (let e = t; e && e !== document.body; e = e.parentElement) {
        const cs = getComputedStyle(e), b = e.getBoundingClientRect();
        cadeia.push({ el: e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (e.className ? '.' + String(e.className).split(' ').join('.') : ''),
          display: cs.display, visibility: cs.visibility, opacity: cs.opacity, hidden: e.hidden,
          tamanho: [Math.round(b.width), Math.round(b.height)] });
      }
      const card = m && m.querySelector('.profile-card');
      return { escondido: m ? m.hidden : 'sem modal', classes: m && m.className,
        display: m && getComputedStyle(m).display, tamanho: r && [Math.round(r.width), Math.round(r.height)],
        cartao: card && { display: getComputedStyle(card).display, filhos: [...card.children].map(c => (c.className || c.tagName) + ':' + getComputedStyle(c).display) },
        botaoTema: cadeia };
    });
    console.log(JSON.stringify({ antes, depois, erros }, null, 2));
  } finally {
    await browser.close();
  }
})();

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync } = require('node:fs');
const { chromium } = require('playwright');

async function entraEAbreStudio(page) {
  await page.goto('http://127.0.0.1:8765/rooms/');
  await page.locator('#showFormBtn').click();
  await page.locator('#loginForm [name=username]').fill('browser-test');
  await page.locator('#loginForm [name=password]').fill('browser-test-password');
  await page.locator('#loginForm button[type=submit]').click();
  await page.locator('.room-card').filter({ hasText: 'Estúdio da Praça' }).click();
  await page.waitForFunction(() => typeof player !== 'undefined' && player.socket?.readyState === 1);
  await page.evaluate(() => abreStudio(QUEUE[0].track_id));
  await page.waitForFunction(() => studio.baseBuffer !== null);
}

async function confereAlinhamento(page) {
  const medidas = await page.evaluate(() => {
    const caixa = (s) => document.querySelector(s).getBoundingClientRect();
    return { studio: caixa('.studio-head'), notas: caixa('.studio-notes-head'),
      salvar: caixa('#studioSaveBtn'), titulo: caixa('#studioNotesTitulo') };
  });
  assert.ok(Math.abs(medidas.studio.bottom - medidas.notas.bottom) < 1, 'as linhas dos cabeçalhos se alinham');
  const meio = (r) => r.top + r.height / 2;
  assert.ok(Math.abs(meio(medidas.salvar) - meio(medidas.titulo)) < 2, 'o título fica na altura do Salvar');
}

test('Anotações abrem sozinhas no desktop, guardam tarefas e conversa e o botão alterna', async () => {
  mkdirSync('artifacts/test-results', { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: true,
    args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await entraEAbreStudio(page);
    assert.equal(await page.locator('#studioNotes').isVisible(), true);
    assert.equal(await page.locator('#studioNotesBtn').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#studioNotesTitulo').textContent(), 'Anotações');

    const card = await page.locator('.studio-card').boundingBox();
    const notas = await page.locator('#studioNotes').boundingBox();
    assert.ok(notas.x >= card.x + card.width, 'o painel fica à direita do Studio');
    assert.ok(Math.abs(notas.y - card.y) < 2 && Math.abs(notas.height - card.height) < 2);
    await confereAlinhamento(page);
    assert.equal(await page.locator('#studioNotesFechar').count(), 0);

    await page.locator('#studioTarefaAdd').click();
    await page.locator('#studioTarefaTexto').fill('Regravar o refrão');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('#studioTarefas li').length === 1);
    await page.locator('#studioTarefaTexto').fill('Subir a voz no fim');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('#studioTarefas li').length === 2);
    await page.locator('#studioTarefas input[type=checkbox]').first().check();
    await page.waitForFunction(() => document.getElementById('studioTarefasConta').textContent === '· 1 de 2');

    assert.equal(await page.locator('#studioMensagemTexto').getAttribute('placeholder'), 'Digite sua anotação');
    assert.equal(await page.locator('#studioMensagemConta').textContent(), '0/250');
    await page.locator('#studioMensagemTexto').fill('x'.repeat(300));
    assert.equal(await page.locator('#studioMensagemConta').textContent(), '250/250');
    await page.locator('#studioMensagemTexto').fill('   ');
    assert.equal(await page.locator('#studioMensagemForm button[type=submit]').isDisabled(), true);
    await page.locator('#studioMensagemTexto').fill('Ficou ótimo o take 2');
    assert.equal(await page.locator('#studioMensagemForm button[type=submit]').isEnabled(), true);
    assert.equal(await page.locator('#studioMensagemConta').textContent(), '20/250');
    await page.locator('#studioMensagemForm button[type=submit]').click();
    await page.waitForFunction(() => document.querySelectorAll('#studioConversa li').length === 1);
    assert.equal(await page.locator('#studioMensagemConta').textContent(), '0/250');
    assert.equal(await page.locator('#studioMensagemForm button[type=submit]').isDisabled(), true);
    assert.equal(await page.locator('#studioConversa .studio-mensagem-autor strong').textContent(), 'Você');
    assert.equal(await page.locator('#studioConversaVazia').isHidden(), true);
    await page.locator('#studioMensagemTexto').fill('Essa vai sumir');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('#studioConversa li').length === 2);
    await page.locator('#studioConversa li').nth(1).hover();
    await page.locator('#studioConversa [data-apagar-mensagem]').nth(1).click();
    await page.waitForFunction(() => document.querySelectorAll('#studioConversa li').length === 1);
    await page.setViewportSize({ width: 1366, height: 600 });
    await confereAlinhamento(page);
    const linhas = await page.locator('#studioTarefas li').evaluateAll(itens => itens.map(li => li.getBoundingClientRect()));
    const lista = await page.locator('#studioTarefas').evaluate(el => el.getBoundingClientRect());
    assert.ok(linhas.length >= 2 && linhas[1].bottom <= lista.bottom + 1, 'dá para ver pelo menos duas tarefas inteiras');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({ path: 'artifacts/test-results/studio-anotacoes-desktop.png' });

    await page.locator('#studioNotesBtn').click();
    assert.equal(await page.locator('#studioNotes').isHidden(), true);
    assert.equal(await page.locator('#studioNotesBtn').getAttribute('aria-pressed'), 'false');
    await page.locator('#studioNotesBtn').click();
    assert.equal(await page.locator('#studioNotes').isVisible(), true);

    await page.evaluate(() => fechaStudio());
    await page.waitForFunction(() => document.getElementById('studioModal').hidden);
    await page.evaluate(() => abreStudio(QUEUE[0].track_id));
    await page.waitForFunction(() => document.querySelectorAll('#studioTarefas li').length === 2
      && document.querySelectorAll('#studioConversa li').length === 1);

    await page.locator('#studioTarefas li').first().hover();
    await page.locator('#studioTarefas [data-apagar]').first().click();
    await page.waitForFunction(() => document.querySelectorAll('#studioTarefas li').length === 1);
    await page.reload();
    await page.waitForFunction(() => typeof player !== 'undefined' && player.socket?.readyState === 1);
    await page.evaluate(() => abreStudio(QUEUE[0].track_id));
    await page.waitForFunction(() => document.querySelectorAll('#studioTarefas li').length === 1);

    await page.locator('#studioMensagemTexto').focus();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#studioModal').isVisible(), true);
    await page.locator('#studioNotesTitulo').click();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#studioModal').isVisible(), true);
    await page.mouse.click(5, 5);
    assert.equal(await page.locator('#studioModal').isVisible(), true);
    await page.locator('#studioCancelBtn').click();
    await page.waitForFunction(() => document.getElementById('studioModal').hidden);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('No celular as anotações começam fechadas e abrem como folha por cima do Studio', async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true,
    args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await entraEAbreStudio(page);
    assert.equal(await page.locator('#studioNotes').isHidden(), true);
    assert.equal(await page.locator('#studioNotesBtn').getAttribute('aria-pressed'), 'false');

    await page.locator('#studioNotesBtn').click();
    assert.equal(await page.locator('#studioNotes').isVisible(), true);
    assert.equal(await page.locator('#studioNotes').evaluate(el => el.classList.contains('is-folha')), true);
    const folha = await page.locator('#studioNotes').boundingBox();
    assert.ok(folha.y + folha.height <= 844 && folha.width <= 390);
    await page.waitForFunction(() => document.querySelectorAll('#studioTarefas li').length >= 1);
    await page.screenshot({ path: 'artifacts/test-results/studio-anotacoes-celular.png' });

    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#studioNotes').isHidden(), true);
    assert.equal(await page.locator('#studioModal').isVisible(), true);

    await page.locator('#studioNotesBtn').click();
    assert.equal(await page.locator('#studioNotes').isVisible(), true);
    await page.locator('#studioNotesBtn').click();
    assert.equal(await page.locator('#studioNotes').isHidden(), true);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

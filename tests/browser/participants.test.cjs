const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync } = require('node:fs');
const { chromium } = require('playwright');

test('Participantes abre pelo menu da sala e mostra quem está na sala, sem expulsar', async () => {
  mkdirSync('artifacts/test-results', { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto('http://127.0.0.1:8765/rooms/');
    await page.locator('#showFormBtn').click();
    await page.locator('#loginForm [name=username]').fill('browser-test');
    await page.locator('#loginForm [name=password]').fill('browser-test-password');
    await page.locator('#loginForm button[type=submit]').click();
    await page.locator('.room-card').filter({ hasText: 'Estúdio da Praça' }).click();
    await page.waitForFunction(() => typeof player !== 'undefined' && player.socket?.readyState === 1);
    await page.waitForFunction(() => document.getElementById('roomParticipantsCount').textContent !== '');

    await page.locator('#roomOptionsBtn').click();
    await page.locator('#roomParticipantsBtn').click();
    await page.waitForFunction(() => !document.getElementById('participantsModal').hidden);
    assert.equal(await page.locator('#roomMenu').isHidden(), true);
    await page.waitForFunction(() => document.querySelectorAll('#participantsOnline li').length >= 1);

    const eu = page.locator('#participantsOnline li').filter({ hasText: 'browser-test' });
    assert.equal(await eu.count(), 1);
    assert.ok((await eu.textContent()).includes('Host'));
    assert.equal(await eu.locator('.participants-online').count(), 1);
    assert.equal(await page.locator('#participantsSub').count(), 0);
    assert.equal(await page.locator('#participantsModal button', { hasText: 'Expulsar' }).count(), 0);
    await page.screenshot({ path: 'artifacts/test-results/participantes.png' });

    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('participantsModal').hidden);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

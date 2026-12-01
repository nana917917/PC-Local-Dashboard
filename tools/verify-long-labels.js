'use strict';
// 端末固有情報を使わず、長いアプリ名・フォルダ名の実ブラウザー表示を確認。
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createFixture, insertSample } = require('../tests/fixtures');
const { DatabaseSync } = require('node:sqlite');
const root = path.resolve(__dirname, '..');
const dir = path.join(root, '_scratch', `long-labels-${Date.now()}`);
const fixture = createFixture(dir, 'today');
const db = new DatabaseSync(fixture.dbPath);
const longName = 'terraria_' + 'VeryLongApplicationName'.repeat(50) + '.exe';
for (const age of [1000, 72000]) insertSample(db, { ts: Date.now() - age, watts: 230, apps: [{ name: longName, watts: 80 }] });
db.close();
const children = [];
let browser;
const start = (script, env) => children.push(spawn(process.execPath, [script], { cwd: root, env: { ...process.env, PC_POWER_NO_BROWSER: '1', ...env }, stdio: 'ignore' }));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function ready(port, endpoint) {
  for (let n = 0; n < 80; n++) { try { if ((await fetch(`http://127.0.0.1:${port}${endpoint}`)).ok) return; } catch (_) {} await wait(100); }
  throw new Error('server not ready');
}
(async () => {
  start('app/server.js', { PC_POWER_DB: fixture.dbPath, PC_POWER_CONFIG: fixture.configPath, PC_POWER_LOG_DIR: path.join(dir, 'logs'), PC_POWER_PID: path.join(dir, 'dashboard.pid'), PC_POWER_PORT: '18931', PC_POWER_READONLY_PORT: '18933' });
  start('app/storage-map/server.js', { PC_STORAGE_PORT: '18932', PC_STORAGE_DATA: path.join(dir, 'storage'), PC_STORAGE_PID: path.join(dir, 'storage.pid') });
  await ready(18931, '/api/ping'); await ready(18932, '/api/status');
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  for (const width of [390, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
    await page.goto('http://127.0.0.1:18931/');
    await page.locator('[data-view="sessions"]').click();
    await page.waitForFunction((name) => document.getElementById('activityApps').textContent.includes(name), longName.toLowerCase());
    await page.locator('#activityApps').evaluate((table) => { table.closest('details').open = true; });
    const longRow = page.locator('#activityApps tr').filter({ hasText: longName.toLowerCase() });
    assert.ok((await longRow.boundingBox()).height < 100, 'long name must not create a very tall row');
    await page.waitForFunction((name) => document.getElementById('gameSessions').textContent.includes(name.toLowerCase()), longName);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `long app ${width}px`);
    await page.screenshot({ path: path.join(dir, `apps-${width}.png`), fullPage: true });
    await page.goto('http://127.0.0.1:18932/');
    await page.locator('#scanFeedback').evaluate((element) => { element.textContent = 'E:\\' + '長いフォルダ名'.repeat(100); });
    await page.locator('#savedScans').evaluate((element) => { element.classList.remove('hidden'); });
    await page.locator('#savedScanSelect').evaluate((element) => { element.options[0].textContent = 'E:\\' + 'LongFolder'.repeat(100); });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `long folder ${width}px`);
    await page.screenshot({ path: path.join(dir, `folders-${width}.png`), fullPage: true });
    await page.close();
  }
  console.log(JSON.stringify({ directory: dir, passed: ['390px/1440px long application names from DB to UI', 'long folder feedback and saved selection'] }));
})().catch((error) => { console.error(error); process.exitCode = 1; }).finally(async () => { await browser?.close(); for (const child of children) child.kill(); });

'use strict';

// 開発用。個人DBを利用せず、実ブラウザー・API・保存結果・更新処理を確認する。
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { createFixture, insertSample } = require('../tests/fixtures');
const { openTelemetry, observation } = require('../app/lib/telemetry-store');
const { formatDateInput } = require('../app/lib/time');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '..');
const baseline = process.argv.includes('--baseline');
const sourceRoot = baseline ? path.join(root, '_scratch', 'baseline-rc2') : root;
const collectorPids = String(process.env.VERIFY_COLLECTOR_PIDS || '').split(',').map(Number);
const dir = path.join(root, '_scratch', `verification-${Date.now()}`);
fs.mkdirSync(dir, { recursive: true });
const fixture = createFixture(path.join(dir, 'data'), 'today');
const db = new DatabaseSync(fixture.dbPath);
const first = Date.now();
for (let minute = 10; minute >= 1; minute--) {
  insertSample(db, { ts: first - minute * 60000, watts: 85 + (minute % 3) * 20, periodSeconds: 1,
    usage: { cpu_data: minute * 3, gpu_data: minute * 6, ram_data: 35 + minute },
    apps: [{ name: 'terraria.exe', watts: 45 }, { name: 'steamwebhelper.exe', watts: 2 }] });
}
db.exec(`UPDATE network_data SET download_speed_mb_s=(id % 13) * 0.27,upload_speed_mb_s=(id % 7) * 0.1;
  UPDATE disk_data SET read_usage_mb_s=(id % 19) * 0.3,write_usage_mb_s=(id % 12) * 0.23`);
db.close();
if (!baseline) {
  const mock = openTelemetry(path.join(path.dirname(fixture.configPath), 'telemetry.db'), true);
  const state = mock.prepare('INSERT INTO activity VALUES (?, ?, ?, ?)');
  const today = new Date(first).setHours(0, 0, 0, 0);
  const spanMinutes = Math.max(1000, Math.min(60000, Math.floor((first - today) / 40)));
  state.run(first - 38 * spanMinutes, first - 27 * spanMinutes, 'active', 'example-editor.exe');
  state.run(first - 27 * spanMinutes, first - 12 * spanMinutes, 'away', null);
  state.run(first - 12 * spanMinutes, first - 7 * spanMinutes, 'locked', null);
  state.run(first - 7 * spanMinutes, first - 500, 'active', 'terraria.exe');
  for (let n = 30; n >= 1; n -= 2) {
    observation(mock, 'sensors', first - n * 60000, { cpuTemp: 50 + (n % 7), gpuTemp: 42 + (n % 11), cpuClock: 3100 + n * 20, gpuClock: 1210 + n * 30 });
    observation(mock, 'wifi', first - n * 60000, { connected: n !== 20, bandGHz: 5, signalPercent: 88 - (n % 16), receiveMbps: 720, sendMbps: 480 });
    const router = { sent: 8, received: 8, lossPercent: 0, medianMs: 2, p95Ms: 4, jitterMs: 0.5 };
    if (n % 4 === 2) observation(mock, 'latency', first - n * 60000, {
      router, external: { ...router, medianMs: 18, p95Ms: n === 10 ? 115 : 20 + n, lossPercent: n === 10 ? 12.5 : 0 },
    });
  }
  for (let days = 8; days >= 1; days--) {
    observation(mock, 'drives', first - days * 86400000, { drives: [{ drive: 'C:', total: 536870912000, free: 193273528320 - (8 - days) * 2147483648 }] });
  }
  mock.close();
}
const port = Number(process.env.VERIFY_PORT || 18911);
const reader = port + 2;
const storagePort = port + 1;
const children = [];
let browser;
const fixtureCollector = new DatabaseSync(fixture.dbPath);
fixtureCollector.exec('PRAGMA journal_mode=WAL');
const fixtureTimer = setInterval(() => insertSample(fixtureCollector, { ts: Date.now(), watts: 210, periodSeconds: 2, apps: [{ name: 'valorant.exe', watts: 60 }] }), 2000);
const report = { checks: [], errors: [], performance: [], response: [] };
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const start = (script, env) => {
  const log = fs.openSync(path.join(dir, `${path.basename(path.dirname(script))}-server.log`), 'a');
  const child = spawn(process.execPath, [path.join(sourceRoot, script)], { cwd: sourceRoot, env: { ...process.env, PC_POWER_NO_BROWSER: '1', ...env }, stdio: ['ignore', log, log] });
  fs.closeSync(log); children.push(child); return child;
};
async function waitPort(number) {
  for (let attempt = 0; attempt < 80; attempt++) {
    try { const response = await fetch(`http://127.0.0.1:${number}/api/${number === storagePort ? 'status' : 'ping'}`); if (response.ok) return; } catch (_) {}
    await pause(100);
  }
  throw new Error(`server start failed: ${number}`);
}
function sample(pid) {
  const selected = [pid, ...collectorPids].filter((id) => Number.isSafeInteger(id) && id > 0);
  const command = `$all=@(Get-CimInstance Win32_Process);
    $ids=@(${selected.join(',')});
    $browser=@($all | Where-Object { $_.ParentProcessId -eq ${process.pid} -and $_.Name -match '^(msedge|chrome)\\.exe$' } | ForEach-Object ProcessId);
    foreach($pass in 1..4) { $browser+=@($all | Where-Object { $browser -contains $_.ParentProcessId } | ForEach-Object ProcessId) }
    $rows=@($all | Where-Object { $ids -contains $_.ProcessId -or $browser -contains $_.ProcessId -or $_.ParentProcessId -eq ${pid} } | ForEach-Object {
    [pscustomobject]@{pid=$_.ProcessId; group=if($browser -contains $_.ProcessId){'browser'}elseif($_.ParentProcessId -eq ${pid}){'dashboard-child'}elseif($_.ProcessId -eq ${pid}){'dashboard'}else{'wattseal'};
      cpuMs=([double]$_.KernelModeTime+[double]$_.UserModeTime)/10000;
      memory=[double]$_.WorkingSetSize; read=[double]$_.ReadTransferCount; write=[double]$_.WriteTransferCount}
  }); ConvertTo-Json -InputObject $rows -Compress`;
  const text = execFileSync('powershell.exe', ['-NoProfile', '-Command', command], { encoding: 'utf8' });
  return JSON.parse(text);
}
async function measure(label, pid) {
  if (process.argv.includes('--quick')) return;
  const size = () => [fixture.dbPath, `${fixture.dbPath}-wal`, `${fixture.dbPath}-shm`].reduce((total, file) => total + (fs.statSync(file, { throwIfNoEntry: false })?.size || 0), 0);
  const started = Date.now();
  const before = sample(pid);
  const initialBytes = size();
  await pause(10000);
  const after = sample(pid);
  const elapsed = Date.now() - started;
  const rows = after.flatMap((current) => {
    const prior = before.find((row) => row.pid === current.pid);
    if (!prior) return [];
    return [{ process: current.group,
      cpuPercentOneCore: +((current.cpuMs - prior.cpuMs) / elapsed * 100).toFixed(2),
      memoryMiB: +(current.memory / 1048576).toFixed(1), readBytes: current.read - prior.read, writeBytes: current.write - prior.write }];
  });
  report.performance.push({ label, elapsedMs: elapsed, rows, fixtureDbBytes: size(), fixtureDbDeltaBytes: size() - initialBytes });
}
async function noOverflow(page, label) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${label}: horizontal overflow`);
}
async function main() {
  const server = start('app/server.js', { PC_POWER_DB: fixture.dbPath, PC_POWER_CONFIG: fixture.configPath, PC_POWER_LOG_DIR: path.join(dir, 'logs'), PC_POWER_PID: path.join(dir, 'dashboard.pid'), PC_POWER_PORT: String(port), PC_POWER_READONLY_PORT: String(reader), PC_STORAGE_PORT: String(storagePort), PC_STORAGE_DATA: path.join(dir, 'storage-data') });
  await waitPort(port); await waitPort(reader);
  await measure('idle', server.pid);
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await desktop.newPage();
  page.on('pageerror', (error) => report.errors.push(error.message));
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.waitForFunction(() => document.getElementById('periodCost').textContent !== '--円');
  await page.waitForFunction(() => document.getElementById('homeCpu').textContent.includes('%'));
  await noOverflow(page, 'desktop');
  await page.screenshot({ path: path.join(dir, 'desktop-home.png'), fullPage: true });
  await measure('desktop-one-tab', server.pid);
  const second = await desktop.newPage(); await second.goto(`http://127.0.0.1:${port}/`);
  await measure('desktop-two-tabs', server.pid);
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  const phone = await mobile.newPage(); phone.on('pageerror', (error) => report.errors.push(error.message));
  await phone.goto(`http://127.0.0.1:${reader}/`);
  await phone.waitForFunction(() => document.getElementById('homeMemory').textContent.includes('GB'));
  await measure('desktop-two-tabs-and-mobile', server.pid);
  for (const route of ['summary?range=today&light=1', 'history?range=30d', 'activity?brief=1']) {
    const ms = [];
    for (let index = 0; index < 4; index++) {
      const start = performance.now();
      const response = await fetch(`http://127.0.0.1:${port}/api/${route}`);
      assert.ok(response.ok, route);
      await response.arrayBuffer();
      ms.push(+(performance.now() - start).toFixed(1));
    }
    report.response.push({ route, firstMs: ms[0], repeatedMs: ms.slice(1).sort((a, b) => a - b)[1] });
  }
  if (baseline) return;
  const maskDrives = (rows) => (rows || []).map((row, index) => ({ ...row, label: `サンプル ${index + 1}` }));
  await desktop.route('**/api/system?*', async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    if (data.cpu) data.cpu.name = 'Example CPU';
    if (data.gpu) data.gpu.name = 'Example GPU';
    data.drives = maskDrives(data.drives);
    data.hardware = { system: { os: 'Windows 11（サンプル）' } };
    await route.fulfill({ response, json: data });
  });
  await desktop.route('**/api/storage-status', async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    data.currentDrives = maskDrives(data.currentDrives);
    await route.fulfill({ response, json: data });
  });
  await desktop.route('**/api/drives', async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    data.drives = maskDrives(data.drives);
    await route.fulfill({ response, json: data });
  });
  await page.getByRole('button', { name: '電力・料金', exact: true }).click();
  await page.waitForFunction(() => document.getElementById('historyBrief').textContent.includes('平均'));
  await page.locator('#historyZoomIn').click();
  await page.locator('#historyChart').tap({ position: { x: 200, y: 110 } }).catch(() => page.locator('#historyChart').click({ position: { x: 200, y: 110 } }));
  await page.locator('#sampleStatsButton').click();
  await page.waitForFunction(() => document.getElementById('sampleStatsResult').textContent.includes('P95'));
  await page.screenshot({ path: path.join(dir, 'desktop-history.png'), fullPage: true });
  const day = formatDateInput(Date.now() - 86400000);
  const experiment = page.locator('#experimentForm');
  await page.getByText('任意の2期間を比較', { exact: true }).click();
  for (const field of ['beforeFrom', 'beforeTo', 'afterFrom', 'afterTo']) await experiment.locator(`[name="${field}"]`).fill(day);
  await experiment.getByRole('button').click();
  await page.locator('#experimentResult tbody tr').last().waitFor();
  await page.locator('#experimentSave [name="note"]').fill('動作確認用の比較');
  await page.locator('#experimentSave button').click();
  await page.locator('#savedExperimentRows summary').first().waitFor();
  await page.locator('#savingsForm').locator('..').locator('summary').click();
  await page.locator('#savingsForm button').click();
  assert.match(await page.locator('#savingsResult').textContent(), /12か月/);
  await page.getByRole('button', { name: '使用状況', exact: true }).click();
  await page.waitForFunction(() => document.getElementById('activitySummary').textContent.includes('今日'));
  await page.locator('#recordedUsage > summary').click();
  await page.waitForFunction(() => document.getElementById('recordedUsageBody').textContent.includes('前面アプリ・ゲーム'));
  await page.locator('#recordedUsageBody summary').first().click();
  assert.match(await page.locator('#recordedUsageBody').textContent(), /example-editor.exe/);
  await page.screenshot({ path: path.join(dir, 'desktop-activity.png'), fullPage: true });
  report.checks.push('desktop home, history zoom/tap, two custom periods, savings simulation, activity');
  await page.locator('[data-view="system"]').click();
  await page.locator('#systemItems dd').first().waitFor();
  await page.screenshot({ path: path.join(dir, 'desktop-system.png'), fullPage: true });
  await page.locator('[data-view="analysis"]').click();
  await page.locator('#analysisValues').waitFor();
  await page.locator('#analysisStateStrip button.away').click();
  assert.match(await page.locator('#analysisActivity').textContent(), /無操作/);
  await page.locator('#inspectBackground').click();
  await page.waitForFunction(() => !document.getElementById('analysisBackground').textContent.includes('集計中'));
  const powerChart = page.locator('#analysisCharts canvas').first();
  await powerChart.click({ position: { x: 180, y: 50 } });
  assert.ok(await page.locator('#analysisCharts .chart-crosshair:not(.hidden)').count() >= 2);
  await page.locator('#analysisLoadEvents').click();
  await page.locator('#analysisEvents h3').waitFor();
  assert.doesNotMatch(await page.locator('#analysisEvents').textContent(), /取得できませんでした/);
  await page.locator('#observationEvents button').first().click();
  await noOverflow(page, 'desktop analysis');
  await page.screenshot({ path: path.join(dir, 'desktop-analysis.png'), fullPage: true });
  await page.locator('#settingsButton').click();
  await page.locator('[data-settings-view="recording"]').click();
  assert.equal(await page.locator('#activityTracking').isChecked(), false);
  await page.getByText('記録の内訳', { exact: true }).click();
  await page.locator('#recordingPreview').click();
  await page.locator('#recordingInventory table').waitFor();
  await page.screenshot({ path: path.join(dir, 'desktop-recording.png'), fullPage: true });
  await page.locator('#closeSettings').click();
  report.checks.push('shared chart cursor and on-demand Windows events');
  await phone.waitForFunction(() => document.body.classList.contains('read-only'));
  await phone.waitForFunction(() => document.getElementById('homeMemory').textContent.includes('GB'));
  assert.equal(await phone.locator('#settingsButton').isVisible(), false);
  await noOverflow(phone, 'phone home');
  const nav = await phone.locator('#mainTabs').boundingBox(); assert.ok(nav.y > 730 && nav.y < 844, 'bottom navigation');
  await phone.screenshot({ path: path.join(dir, 'mobile-home.png'), fullPage: true });
  assert.equal(await phone.locator('#liveChart').evaluate((canvas) => canvas.style.height), '240px');
  assert.equal(await phone.locator('#liveChart').evaluate((canvas) => canvas.height), 720);
  for (const view of ['history', 'sessions', 'system', 'analysis', 'storage']) {
    await phone.locator(`[data-view="${view}"]`).click(); await phone.waitForTimeout(view === 'system' ? 3000 : 1000);
    if (view === 'analysis') {
      await phone.locator('#analysisValues').waitFor();
      assert.equal(await phone.locator('#analysisLoadEvents').isVisible(), false);
      assert.equal(await phone.locator('#analysisStateStrip').isVisible(), false);
      assert.equal(await phone.locator('#diagnoseNetwork').isVisible(), false);
    }
    await noOverflow(phone, `phone ${view}`);
    await phone.screenshot({ path: path.join(dir, `mobile-${view}.png`), fullPage: true });
  }
  report.checks.push('390px six views, touch chart, read-only controls');
  const snapshots = await Promise.all([1, 2, 3].map(() => fetch(`http://127.0.0.1:${reader}/api/system`).then((response) => response.json())));
  assert.equal(new Set(snapshots.map((value) => value.generatedAt)).size, 1);
  report.checks.push('three simultaneous system requests share snapshot');
  await phone.route('**/api/**', (route) => route.abort());
  await phone.locator('[data-view="home"]').click();
  await phone.waitForFunction(() => document.getElementById('homeHeading').textContent === 'PCに接続できません');
  assert.ok((await phone.locator('#currentWatts').textContent()).includes('--'));
  await phone.screenshot({ path: path.join(dir, 'mobile-disconnected.png'), fullPage: true });
  await phone.unroute('**/api/**'); report.checks.push('communication loss clears current watts');
  const storage = start('app/storage-map/server.js', { PC_STORAGE_PORT: String(storagePort), PC_STORAGE_DATA: path.join(dir, 'storage-data'), PC_STORAGE_PID: path.join(dir, 'storage.pid') });
  await waitPort(storagePort);
  const emptyResponse = await fetch(`http://127.0.0.1:${storagePort}/api/result`);
  assert.equal(emptyResponse.status, 200);
  assert.equal((await emptyResponse.json()).empty, true);
  report.checks.push('empty storage result returns 200, not 404');
  const folders = [path.join(dir, 'folder-a'), path.join(dir, 'folder-b')];
  for (const [index, folder] of folders.entries()) {
    fs.mkdirSync(path.join(folder, 'child'), { recursive: true }); fs.writeFileSync(path.join(folder, 'child', 'sample.bin'), Buffer.alloc((index + 1) * 2048));
    await fetch(`http://127.0.0.1:${storagePort}/api/scan`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: folder }) });
    for (let index = 0; index < 100; index++) { const state = await fetch(`http://127.0.0.1:${storagePort}/api/status`).then((response) => response.json()); if (state.status === 'ready') break; assert.notEqual(state.status, 'error'); await pause(100); }
  }
  for (const [index, folder] of folders.entries()) { const result = await fetch(`http://127.0.0.1:${storagePort}/api/result?path=${encodeURIComponent(folder)}`).then((response) => response.json()); assert.equal(result.summary.scannedBytes, (index + 1) * 2048); }
  const storagePage = await desktop.newPage(); await storagePage.goto(`http://127.0.0.1:${storagePort}/`); await storagePage.waitForTimeout(1000); await storagePage.screenshot({ path: path.join(dir, 'storage-saved-scans.png'), fullPage: true });
  await page.locator('[data-view="storage"]').click();
  await page.locator('#storageFrame').waitFor();
  await page.locator('#storageTrend summary').click();
  await page.locator('#recordStorage').click();
  await page.waitForFunction(() => document.getElementById('storageTrendStatus').textContent.includes('日分'));
  await page.screenshot({ path: path.join(dir, 'desktop-storage.png'), fullPage: true });
  storage.kill(); report.checks.push('two real folder scans and cached selection');
  const target = path.join(dir, '日本語 更新先'); const targetApp = path.join(target, 'app'); fs.mkdirSync(targetApp, { recursive: true });
  fs.writeFileSync(path.join(targetApp, 'config.json'), '{"electricityRate":42,"unknownKey":"keep"}');
  fs.writeFileSync(path.join(targetApp, 'power_monitoring.db'), 'retained-db'); fs.writeFileSync(path.join(targetApp, 'WattSeal.exe'), 'retained-engine');
  const fakeServer = path.join(targetApp, 'server.js');
  fs.writeFileSync(fakeServer, 'setInterval(() => {}, 1000);');
  const owned = spawn(process.execPath, [fakeServer], { stdio: 'ignore' }); children.push(owned);
  fs.writeFileSync(path.join(targetApp, 'dashboard.pid'), String(owned.pid));
  await pause(200);
  execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'tools/update-app.ps1'), '-TargetRoot', target, '-NoStart'], { stdio: 'pipe' });
  await pause(200);
  assert.throws(() => process.kill(owned.pid, 0), 'owned node process must stop');
  // 古いPIDが別プロセスに再利用されていても終了しない。
  const foreign = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); children.push(foreign);
  fs.writeFileSync(path.join(targetApp, 'dashboard.pid'), String(foreign.pid));
  await pause(200);
  execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'tools/update-app.ps1'), '-TargetRoot', target, '-NoStart'], { stdio: 'pipe' });
  assert.equal(process.kill(foreign.pid, 0), true, 'foreign node process must survive');
  foreign.kill();
  report.checks.push('owned node stops; stale PID does not terminate foreign node');
  assert.equal(fs.readFileSync(path.join(targetApp, 'power_monitoring.db'), 'utf8'), 'retained-db'); assert.equal(fs.readFileSync(path.join(targetApp, 'WattSeal.exe'), 'utf8'), 'retained-engine'); assert.equal(JSON.parse(fs.readFileSync(path.join(targetApp, 'config.json'), 'utf8')).unknownKey, 'keep');
  assert.ok(fs.existsSync(path.join(targetApp, 'lib/activity.js'))); report.checks.push('PowerShell 5.1 update retains config DB and engine in Japanese path');
  assert.deepEqual(report.errors, []);
}
main().catch((error) => { report.failure = error.stack; process.exitCode = 1; }).finally(async () => {
  await browser?.close(); for (const child of children) if (!child.killed) child.kill();
  clearInterval(fixtureTimer); fixtureCollector.close();
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ directory: dir, ...report }, null, 2));
});

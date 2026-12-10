'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { MODERN_SCHEMA, insertSample } = require('./fixtures');
const { openTelemetry, createActivityWriter, readActivity, observation, readObservations, prune } = require('../app/lib/telemetry-store');
const { usageReport, analysisObservations, driveHistory, archivePreviousDay, usageHistory, nextUsageArchive } = require('../app/lib/telemetry-analysis');
const { parseWifi } = require('../app/lib/telemetry-probes');
const { startTasks } = require('../app/telemetry');
const { normalizeConfig } = require('../app/lib/config');

const DAY = 86400000;
const t0 = 1796200000000;
const active = { state: 'active', app: 'fictional-editor.exe' };
const away = { state: 'away', app: null };
const locked = { state: 'locked', app: null };

test('集計済みの日と記録のない日を飛ばして、欠けた日だけを再集計する', () => {
  const db = openTelemetry(':memory:', true);
  const now = new Date(2026, 11, 10, 10).getTime();
  const start = new Date(2026, 11, 7).getTime();
  const end = new Date(2026, 11, 8).getTime();
  db.prepare('INSERT INTO activity VALUES (?, ?, ?, ?)').run(start + 5000, start + 10000, 'away', null);
  assert.equal(nextUsageArchive(db, now), end + 60000);
  observation(db, 'usageDaily', end + 60000, { day: '2026-12-07' });
  assert.equal(nextUsageArchive(db, now), null);
  db.close();
});

test('記録間隔は安全な範囲で保存し、最新の取得状態だけを保持する', () => {
  const settings = normalizeConfig({ pingIntervalSeconds: 30, sensorIntervalSeconds: 15, wifiIntervalSeconds: 300 });
  assert.equal(settings.pingIntervalSeconds, 30);
  assert.equal(settings.sensorIntervalSeconds, 60);
  assert.equal(settings.wifiIntervalSeconds, 300);
  const db = openTelemetry(':memory:', true);
  observation(db, 'status:latency', 100, { ok: false });
  observation(db, 'status:latency', 200, { ok: true });
  const rows = readObservations(db, 'status:latency', 0, 300);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].ok, true);
  db.close();
});

test('操作・離席・ロックを結合し、休止・取得失敗・時計逆行で記録を補わない', () => {
  const db = openTelemetry(':memory:', true);
  const writer = createActivityWriter(db);
  for (const [offset, sample] of [[0, active], [5000, active], [10000, away], [15000, away], [20000, locked],
    [25000, locked], [100000, away], [105000, away], [110000, null], [45000, active], [50000, active]]) {
    writer.observe(t0 + offset, sample);
  }
  writer.flush();
  const result = readActivity(db, t0, t0 + 120000);
  assert.deepEqual(result.spans.map((row) => [row.state, row.start - t0, row.end - t0, row.app]), [
    ['active', 0, 10000, active.app], ['away', 10000, 20000, null],
    ['locked', 20000, 25000, null], ['away', 100000, 105000, null],
  ]);
  db.close();
});

test('前面時間と重複しない詳細電力を突き合わせる。時間平均と欠損は料金に加えない', () => {
  const db = openTelemetry(':memory:', true);
  db.prepare('INSERT INTO activity VALUES (?, ?, ?, ?)').run(t0, t0 + 2500, 'active', 'example.exe');
  db.prepare('INSERT INTO activity VALUES (?, ?, ?, ?)').run(t0 + 2500, t0 + 5000, 'away', null);
  const power = new DatabaseSync(':memory:');
  power.exec(MODERN_SCHEMA);
  for (const [offset, watts, rollup] of [[0, 50], [0, 600], [2000, 100], [3000, null], [4000, 100, true]]) {
    insertSample(power, { ts: t0 + offset, watts, periodSeconds: rollup ? 3600 : 1, rollup });
  }
  const report = usageReport(power, db, t0, t0 + 6000, { electricityRate: 36, idleWatts: 75 });
  assert.equal(report.activity.active.seconds, 2.5);
  assert.equal(report.activity.active.powerSeconds, 1.5);
  assert.equal(report.activity.active.lowSeconds, 1);
  assert.equal(report.activity.away.powerSeconds, .5);
  assert.equal(report.activity.away.averageWatts, 100);
  assert.ok(Math.abs(report.activity.away.cost - .0005) < 1e-12);
  assert.equal(report.activity.locked.averageWatts, null);
  assert.equal(report.applications[0].app, 'example.exe');
  db.close();
  power.close();
});

test('前日を日次保存し、離席時の基準は観測が十分な過去の複数日から求める', () => {
  const db = openTelemetry(':memory:', true);
  const power = new DatabaseSync(':memory:');
  power.exec(MODERN_SCHEMA);
  const yesterday = new Date(2026, 11, 1, 20).getTime();
  const now = new Date(2026, 11, 2, 1).getTime();
  db.prepare('INSERT INTO activity VALUES (?, ?, ?, ?)').run(yesterday, yesterday + 900000, 'away', null);
  insertSample(power, { ts: yesterday, watts: 100 });
  const archive = archivePreviousDay(power, db, now, { electricityRate: 31 });
  assert.equal(archive.day, '2026-12-01');
  assert.equal(archive.activity.away.seconds, 900);
  assert.equal(archive.activity.away.averageWatts, 100);
  const fakePast = { ...archive, activity: { ...archive.activity, away: { seconds: 1800, powerSeconds: 1800, averageWatts: 52 } } };
  for (let d = 1; d <= 3; d++) observation(db, 'usageDaily', now - d * DAY, fakePast);
  const result = usageHistory(db, { activity: { away: { powerSeconds: 1800, averageWatts: 75 } } }, now);
  assert.equal(result.baseline, 52);
  assert.equal(result.elevated, true);
  db.close();
  power.close();
});

test('Wi-Fiの解析結果には名前やアドレスを入れず、Ping・構成変更を時刻で表示する', () => {
  const wifi = parseWifi(`
    State : connected
    SSID : sample-private-network
    BSSID : 11:22:33:44:55:66
    Band : 5 GHz
    Signal : 78%
    Receive rate (Mbps) : 480.5
    Transmit rate (Mbps) : 120
  `);
  assert.deepEqual(wifi, { connected: true, bandGHz: 5, signalPercent: 78, receiveMbps: 480.5, sendMbps: 120 });
  assert.deepEqual(parseWifi('    状態 : 切断されました'), { connected: false });
  assert.equal(parseWifi('Access denied'), null);
  const db = openTelemetry(':memory:', true);
  observation(db, 'wifi', t0, wifi);
  observation(db, 'wifi', t0 + 1000, { connected: false });
  observation(db, 'latency', t0 + 1000, { router: { p95Ms: 4, lossPercent: 0 }, external: { p95Ms: 120, lossPercent: 25 } });
  observation(db, 'inventory', t0 - 1000, { powerPlan: 'first' });
  observation(db, 'inventory', t0 + 5000, { powerPlan: 'second' });
  const result = analysisObservations(db, t0, t0 + 10000);
  assert.equal(result.events.length, 3);
  assert.match(result.events[0].label, /電源プラン/);
  assert.ok(result.events.some((event) => event.label.includes('Wi-Fi 切断')));
  assert.doesNotMatch(JSON.stringify(result), /private-network|11:22:33/);
  db.close();
});

test('自動収集は無効時に実行せず、容量は日単位、構成は変化時だけ保存する', async () => {
  const db = openTelemetry(':memory:', true);
  let now = t0;
  let options = {};
  let powerPlan = 'first';
  let drives = 0;
  const services = {
    createInputProbe: () => ({ close() {}, sample() { throw new Error('not enabled'); } }),
    driveSnapshot: () => { drives++; return { drives: [{ drive: 'C:', total: 1000, free: 500 }] }; },
    inventorySnapshot: () => ({ powerPlan }),
  };
  const collector = startTasks({ db, store: { load: () => options }, services, now: () => now });
  assert.deepEqual(collector.tick(), []);
  options = { driveTracking: true, inventoryTracking: true };
  await Promise.all(collector.tick());
  await Promise.all(collector.tick());
  now += 6 * 3600000;
  await Promise.all(collector.tick());
  assert.equal(drives, 1);
  assert.equal(readObservations(db, 'inventory', t0, now + 1).length, 1);
  powerPlan = 'second';
  now += DAY;
  await Promise.all(collector.tick());
  await Promise.all(collector.tick());
  assert.equal(drives, 2);
  assert.equal(readObservations(db, 'inventory', t0, now + 1).length, 2);
  assert.equal(driveHistory(db, [], now).length, 2);
  observation(db, 'latency', now - 180 * DAY, { test: true });
  observation(db, 'latency', now - 179 * DAY, { test: true });
  prune(db, now);
  assert.equal(readObservations(db, 'latency', 0, now).length, 1);
  collector.stop();
  db.close();
});

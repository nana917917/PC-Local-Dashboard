'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { MODERN_SCHEMA, insertSample } = require('./fixtures');
const { activityReport } = require('../app/lib/activity');
const { publicData } = require('../app/lib/public-data');
const { recentSessions } = require('../app/lib/sessions');
const { readAnalysis } = require('../app/lib/analysis');
const { categoryFor, intervalPowerPercentiles, periodTotals } = require('../app/lib/aggregate');
const { summarizeLatency } = require('../app/lib/latency');
const { advanceProfiles, rateAt } = require('../app/lib/power-profiles');
const { oneSecondStatistics, idleReference } = require('../app/lib/power-statistics');
const config = { electricityRate: 30, sensorFactor: 1, wallCalibration: 1, baseWatts: 25, monitorWatts: 0, idleWatts: 60, gameKeywords: ['valorant'] };

test('プロセスの重複行・併用アプリ・時間平均を混同せずPC全体の記録を集計', () => {
  const db = new DatabaseSync(':memory:'); db.exec(MODERN_SCHEMA);
  const now = Date.now(); const start = now - 10 * 60000;
  insertSample(db, { ts: start, watts: 20, periodSeconds: 60, apps: [{ name: 'valorant.exe', watts: 2 }, { name: 'valorant.exe', watts: 3 }, { name: 'chrome.exe', watts: 1 }] });
  insertSample(db, { ts: start + 60000, watts: 175, periodSeconds: 60, apps: [{ name: 'valorant.exe', watts: 40 }] });
  insertSample(db, { ts: start - 3600000, watts: 1000, periodSeconds: 3600, rollup: true, apps: [{ name: 'valorant.exe', watts: 999 }] });
  const report = activityReport(db, config, 7, now);
  assert.equal(report.summary.seconds, 120);
  assert.equal(report.summary.idleSeconds, 60);
  assert.equal(report.applications.find((app) => app.name === 'valorant.exe').seconds, 120);
  assert.equal(report.applications.find((app) => app.name === 'chrome.exe').seconds, 60);
  assert.equal(report.games.length, 1);
  assert.ok(Math.abs(report.games[0].averageWatts - 122.5) < 1e-9);
  assert.equal(report.games[0].maxWatts, 200);
  assert.ok(Math.abs(report.games[0].cost - (45 + 200) * 60 / 3600000 * 30) < 1e-9);
  db.close();
});

test('時間平均しかない期間からアプリイベントや低負荷時間を生成しない', () => {
  const db = new DatabaseSync(':memory:'); db.exec(MODERN_SCHEMA);
  insertSample(db, { ts: Date.now() - 3600000, watts: 0, periodSeconds: 3600, rollup: true, apps: [] });
  const report = activityReport(db, config);
  assert.equal(report.summary.seconds, 0); assert.deepEqual(report.timeline, []); db.close();
});

test('閲覧用の許可項目からパス・PC名・設定原文・アプリ名が消える', () => {
  const malicious = { database: { path: 'C:\\Users\\private\\secret.db' }, hardware: { system: { hostname: 'PERSONAL-PC' } }, config: { electricityRate: 31, lanAllowedNetworks: ['private'], appCategoryMap: { 'private.exe': 'game' } }, sessions: [{ topApps: [{ name: 'private.exe' }], topApp: 'private.exe', start: 1 }], warnings: [{ text: 'C:\\Users\\private' }] };
  const output = JSON.stringify(publicData('/api/summary', malicious, config));
  for (const secret of ['secret.db', 'PERSONAL-PC', 'private.exe', 'C:\\Users']) assert.ok(!output.includes(secret), secret);
  const system = publicData('/api/system', { generatedAt: 1, drives: [{ path: 'C:\\', label: 'PERSONAL', total: 100, free: 50 }], gpu: { name: 'PRIVATE', usagePercent: 4 }, hardware: { hostname: 'SECRET' } });
  assert.equal(system.drives[0].label, undefined); assert.equal(system.gpu.name, undefined);
});

test('ランチャーをゲームから除外し、短い動作だけをゲーム履歴から省く', () => {
  const db = new DatabaseSync(':memory:'); db.exec(MODERN_SCHEMA);
  const now = Date.now();
  const selected = { ...config, gameKeywords: ['steam', 'riotclient', 'valorant'], appCategoryMap: { 'steam.exe': 'game' } };
  const apps = [{ name: 'STEAM.EXE', watts: 2 }, { name: 'steamwebhelper.exe', watts: 3 }, { name: 'riotclientservices.exe', watts: 1 }];
  insertSample(db, { ts: now - 300000, watts: 30, apps: [...apps, { name: 'valorant-helper.exe', watts: 1 }] });
  for (const [secondsAgo, name] of [[130, 'Valorant.exe'], [60, 'valorant.exe']]) {
    insertSample(db, { ts: now - secondsAgo * 1000, watts: 30, apps: [...apps, { name, watts: 20 }] });
  }
  const report = activityReport(db, selected, 7, now);
  assert.equal(categoryFor('D:\\Games\\steamwebhelper.exe', selected).key, 'system');
  assert.deepEqual(report.games.map((game) => [game.name, game.seconds]), [['valorant.exe', 2]]);
  assert.equal(report.applications.find((app) => app.name === 'valorant-helper.exe').seconds, 1);
  assert.equal(report.applications.find((app) => app.name === 'steam.exe').category, 'system');
  assert.deepEqual(activityReport(db, selected, 1, now, { brief: true }).applications, []);
  db.close();
});

test('低負荷の判定は補正後の電力で統一し、欠損サンプルは記録時間に加えない', () => {
  const db = new DatabaseSync(':memory:'); db.exec(MODERN_SCHEMA);
  const now = Date.now();
  for (const [minutesAgo, watts] of [[5, 20], [4, 40], [3, null]]) {
    insertSample(db, { ts: now - minutesAgo * 60000, watts });
  }
  const selected = { ...config, sensorFactor: 2, idleWatts: 70 };
  const activity = activityReport(db, selected, 7, now);
  const { sessions } = recentSessions(db, selected);
  assert.equal(activity.summary.minWatts, 65);
  assert.equal(activity.summary.idleSeconds, 1);
  assert.equal(sessions[0].idleSeconds, 1);
  assert.equal(sessions[0].activeSeconds, 2);
  db.close();
});

test('瞬間の最小・最大に時間平均を混ぜず、欠損の秒を平均電力の分母に加えない', () => {
  const db = new DatabaseSync(':memory:'); db.exec(MODERN_SCHEMA);
  const start = new Date(2026, 6, 1).getTime();
  insertSample(db, { ts: start, watts: 1000, periodSeconds: 3600, rollup: true });
  insertSample(db, { ts: start + 3600000, watts: 50 });
  insertSample(db, { ts: start + 3601000, watts: null });
  const { totals } = periodTotals(db, { start, end: start + 7200000 }, 'day', 86400, config);
  assert.equal(totals.maxWatts, 75);
  assert.equal(totals.minWatts, 75);
  assert.equal(totals.activeSeconds, 3601);
  assert.equal(totals.maxWattsPartial, true);
  db.close();
});

test('時系列の同じ区間へ電力と通信速度を割り当て、0と欠損を分ける', () => {
  const db = new DatabaseSync(':memory:'); db.exec(MODERN_SCHEMA);
  const start = 1800000000000;
  insertSample(db, { ts: start, watts: 1000, periodSeconds: 3600, rollup: true });
  insertSample(db, { ts: start + 1000, watts: 0, usage: { cpu_data: 0, gpu_data: 25 } });
  db.exec('UPDATE network_data SET download_speed_mb_s = 5');
  const report = readAnalysis(db, start, start + 30000, 15000, config);
  assert.equal(report.points[0].watts, 25);
  assert.equal(report.points[0].cpu, 0);
  assert.equal(report.points[0].gpu, 25);
  assert.equal(report.points[0].receive, 5);
  assert.equal(report.points[1].watts, null);
  assert.equal(report.points[1].receive, undefined);
  const payload = publicData('/api/analysis', { ...report, windowsEvents: ['PRIVATE'], points: [{ ...report.points[0], hostname: 'PRIVATE' }] });
  assert.doesNotMatch(JSON.stringify(payload), /PRIVATE/);
  db.close();
});

test('P95を記録秒数で重み付けし、Pingの損失と0msを区別する', () => {
  assert.deepEqual(intervalPowerPercentiles([
    { activeSeconds: 99, averageWatts: 50 },
    { activeSeconds: 1, averageWatts: 120 },
    { activeSeconds: 3600, missing: true, averageWatts: 0 },
  ]), { medianWatts: 50, p95Watts: 50 });
  assert.deepEqual(summarizeLatency([0, 2, null, 9]), { sent: 4, received: 3, lossPercent: 25, medianMs: 2, p95Ms: 9, jitterMs: 2 });
  assert.equal(summarizeLatency([null]).p95Ms, null);
});

test('校正・単価の境界と深夜の別単価を同じ日バケットで適用する', () => {
  const db = new DatabaseSync(':memory:'); db.exec(MODERN_SCHEMA);
  const start = new Date(2026, 6, 1, 0).getTime();
  const after = { ...config, electricityRate: 40, offPeakFrom: 23, offPeakTo: 6, offPeakRate: 20, wallCalibration: 2 };
  const updated = { ...after, powerProfiles: advanceProfiles(config, after, start + 1000) };
  const cutoff = updated.powerProfiles[1].effectiveAt;
  insertSample(db, { ts: start + 2000, watts: 25 });
  insertSample(db, { ts: cutoff + 1000, watts: 25 });
  insertSample(db, { ts: start + 6 * 3600000 + 2000, watts: 25 });
  const bounds = { start, end: start + 7 * 3600000 };
  const { totals } = periodTotals(db, bounds, 'day', 86400, updated);
  assert.equal(rateAt(updated, cutoff - 1), 30);
  assert.equal(rateAt(updated, cutoff + 1), 20);
  assert.equal(rateAt(updated, start + 6 * 3600000), 40);
  assert.ok(Math.abs(totals.kwh - (50 + 75 + 75) / 3600000) < 1e-10);
  assert.ok(Math.abs(totals.cost - (50 * 30 + 75 * 20 + 75 * 40) / 3600000) < 1e-10);
  const activity = activityReport(db, updated, 7, bounds.end);
  assert.ok(Math.abs(activity.today.cost - totals.cost) < 1e-10);
  assert.equal(totals.minWatts, 50);
  assert.equal(totals.maxWatts, 75);
  db.close();
});

test('1秒値のP95は0 Wを採用し、時間平均・欠損・1秒以外を除外する', () => {
  const db = new DatabaseSync(':memory:'); db.exec(MODERN_SCHEMA);
  const start = 1800000000000;
  const raw = { ...config, baseWatts: 0 };
  for (let i = 0; i < 20; i++) insertSample(db, { ts: start + i * 1000, watts: i === 19 ? 300 : 0 });
  insertSample(db, { ts: start + 21000, watts: 900, periodSeconds: 3600, rollup: true });
  insertSample(db, { ts: start + 22000, watts: 600, periodSeconds: 2 });
  insertSample(db, { ts: start + 24000, watts: null });
  assert.deepEqual(oneSecondStatistics(db, { start, end: start + 30000 }, raw),
    { samples: 20, medianWatts: 0, p95Watts: 0, p10Watts: 0 });
  assert.equal(idleReference(db, raw, start + 30000).suggestedWatts, null);
  db.close();
});

test('低負荷の基準はCPU・GPU双方の有効な1秒記録が30分以上ある場合に出す', () => {
  const db = new DatabaseSync(':memory:'); db.exec(MODERN_SCHEMA);
  const start = 1800000000000;
  const stamps = db.prepare('INSERT INTO timestamp (timestamp, period_type) VALUES (?, 1)');
  const power = db.prepare("INSERT INTO total_data (timestamp_id, total_power_watts, period_type) VALUES (?, 50, 'second')");
  const cpu = db.prepare('INSERT INTO cpu_data (timestamp_id, usage_percent) VALUES (?, 3)');
  const gpu = db.prepare('INSERT INTO gpu_data (timestamp_id, usage_percent) VALUES (?, 0)');
  db.exec('BEGIN');
  for (let i = 0; i < 1800; i++) {
    const id = stamps.run(start + i * 1000).lastInsertRowid;
    power.run(id); cpu.run(id); gpu.run(id);
  }
  cpu.run(1);
  db.exec('COMMIT');
  const result = idleReference(db, config, start + 1800000);
  assert.equal(result.samples, 1800);
  assert.equal(result.referenceWatts, 75);
  assert.equal(result.suggestedWatts, 85);
  db.exec('DELETE FROM gpu_data WHERE timestamp_id=1');
  assert.equal(idleReference(db, config, start + 1800000).suggestedWatts, null);
  db.close();
});

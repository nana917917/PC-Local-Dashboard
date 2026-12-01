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

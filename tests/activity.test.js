'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { MODERN_SCHEMA, insertSample } = require('./fixtures');
const { activityReport } = require('../app/lib/activity');
const { publicData } = require('../app/lib/public-data');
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

'use strict';

// 画面が使うAPIの検証。空DB・1日・7日・30日・400日・旧形式・欠損・0W・
// 古い値・境界などを、実際にサーバーを起動して確認する。

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { after, before, describe, it } = require('node:test');

const { createFixture } = require('./fixtures');
const { collectLocalNetworks } = require('../app/lib/security');
const { formatDateInput } = require('../app/lib/time');
const { openTelemetry, observation } = require('../app/lib/telemetry-store');

const root = path.resolve(__dirname, '..');
const scratch = path.join(root, '_scratch'); fs.mkdirSync(scratch, { recursive: true });
process.env.TEMP = scratch; process.env.TMP = scratch;
const workDir = fs.mkdtempSync(path.join(scratch, 'pc-dashboard-tests-'));
const adminTokens = new Map();
let portCursor = 19500 + Math.floor(Math.random() * 300);

function request(port, pathname, options = {}) {
  return new Promise((resolve, reject) => {
    const requestOptions = {
      hostname: options.hostname || '127.0.0.1',
      port,
      path: pathname,
      method: options.method || 'GET',
      headers: { ...(adminTokens.has(port) && !options.noAuth ? { 'X-PC-Admin-Token': adminTokens.get(port) } : {}), ...(options.body ? { 'Content-Length': Buffer.byteLength(options.body) } : {}), ...options.headers },
    };
    const req = http.request(requestOptions, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve({
        statusCode: response.statusCode,
        headers: response.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

async function waitForServer(port) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await request(port, '/api/ping');
      if (response.statusCode === 200) return;
    } catch (_) {}
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  throw new Error(`サーバーが起動しませんでした (port ${port})`);
}

async function withServer(scenario, run, options = {}) {
  const dir = path.join(workDir, scenario);
  const fixture = createFixture(dir, scenario, options);
  const port = portCursor++;
  const readOnlyPort = port + 1000;
  const child = spawn(process.execPath, ['app/server.js'], {
    cwd: root,
    env: {
      ...process.env,
      PC_POWER_DB: fixture.dbPath,
      PC_POWER_CONFIG: fixture.configPath,
      PC_POWER_LOG_DIR: path.join(dir, 'logs'),
      PC_POWER_PORT: String(port),
      PC_POWER_PID: path.join(dir, 'dashboard.pid'),
      PC_POWER_READONLY_PORT: String(readOnlyPort),
      PC_POWER_HOST: options.host || '127.0.0.1',
      PC_POWER_NO_BROWSER: '1',
    },
    stdio: 'ignore',
  });
  try {
    await waitForServer(port);
    await waitForServer(readOnlyPort);
    adminTokens.set(port, JSON.parse((await request(port, '/api/admin-session')).body).token);
    await run(port, fixture, readOnlyPort);
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 3000);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
  }
}

async function summary(port, query = 'range=today') {
  const response = await request(port, `/api/summary?${query}`);
  assert.equal(response.statusCode, 200, response.body);
  return JSON.parse(response.body);
}

async function history(port, query = 'range=today') {
  const response = await request(port, `/api/history?${query}`);
  assert.equal(response.statusCode, 200, response.body);
  return JSON.parse(response.body);
}

after(() => {
  const archive = path.resolve(root, '../_archive/PC-Local-Dashboard-tests');
  fs.mkdirSync(archive, { recursive: true });
  try { fs.renameSync(workDir, path.join(archive, path.basename(workDir))); } catch (_) {}
});

describe('リバースプロキシ用の読取専用入口', () => {
  it('管理側だけが追加記録DBを保全できる', async () => {
    await withServer('today', async (port, fixture, reader) => {
      const db = openTelemetry(path.join(path.dirname(fixture.configPath), 'telemetry.db'), true);
      try {
        observation(db, 'wifi', Date.now(), { connected: true });
        const snapshot = await request(port, '/api/backup/telemetry');
        const inventory = await request(port, '/api/recording-inventory?days=30');
        assert.equal(snapshot.statusCode, 200);
        assert.match(snapshot.body, /^SQLite format 3/);
        assert.equal(inventory.statusCode, 200);
        assert.equal(JSON.parse(inventory.body).rows.find((row) => row.kind === 'wifi').older, 0);
        assert.equal((await request(port, '/api/backup/telemetry', { noAuth: true })).statusCode, 403);
        assert.equal((await request(reader, '/api/backup/telemetry')).statusCode, 403);
        assert.equal((await request(reader, '/api/recording-inventory')).statusCode, 403);
      } finally { db.close(); }
    });
  });
  it('許可された全GET APIで端末固有のパス・設定原文・ネットワークを返さない', async () => {
    await withServer('today', async (_port, fixture, reader) => {
      const end = Date.now();
      const day = formatDateInput(end - 86400000);
      const routes = ['ping', 'summary', 'summary?range=today&light=1&home=1', 'history', 'realtime', 'realtime?current=1', 'system', 'data-status', 'breakdown', 'sessions', 'activity', 'access-info', 'settings', 'storage-status',
        'power-statistics?range=today', 'idle-reference',
        `analysis?start=${end - 900000}&end=${end}`,
        `energy-comparison?beforeFrom=${day}&beforeTo=${day}&afterFrom=${day}&afterTo=${day}`];
      for (const route of routes) {
        const response = await request(reader, `/api/${route}`);
        assert.equal(response.statusCode, 200, route);
        assert.ok(!response.body.includes(fixture.dbPath), route);
        assert.ok(!response.body.includes(os.hostname()), route);
        assert.doesNotMatch(response.body, /[a-z]:\\\\|"(?:databasePath|logDirectory|hardware|appCategoryMap|lanAllowedNetworks|rootPath)":/i, route);
        const payload = JSON.parse(response.body);
        if (route === 'activity' || route === 'breakdown') assert.deepEqual(payload.applications, []);
        if (route.startsWith('analysis?')) assert.ok(payload.points.length >= 60);
        if (route.startsWith('energy-comparison?')) {
          assert.deepEqual(payload.before, payload.after);
          assert.equal(payload.sameLength, true);
        }
      }
    });
  });
  it('全変更メソッド・管理GET・偽装ヘッダーを拒否し、静的ファイルからも情報を漏らさない', async () => {
    await withServer('readonly-method-matrix', async (port, fixture, reader) => {
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
        for (const route of ['/api/settings', '/api/restart', '/api/open-storage', '/api/clear-storage-cache', '/api/clear-power-history', '/api/delete-range', '/api/windows-events', '/api/network-diagnostic',
          '/api/drive-reliability', '/api/storage-history', '/api/experiments', '/api/experiments/remove']) {
          const response = await request(reader, route, { method, body: '{}', headers: { Host: '127.0.0.1', Forwarded: 'for=127.0.0.1', 'X-Forwarded-For': '127.0.0.1', 'Tailscale-User-Login': 'test@example.invalid' } });
          assert.equal(response.statusCode, 403, `${method} ${route}`);
        }
      }
      for (const route of ['/api/admin-session', '/api/backup/db', '/api/backup/telemetry', '/api/logs', '/api/export', '/api/export.json', '/api/open-storage',
        '/api/experiments', '/api/storage-history', '/api/latency-history', '/api/recording-status',
        '/api/observations', '/api/recorded-usage', '/api/background-apps']) assert.equal((await request(reader, route)).statusCode, 403, route);
      for (const route of ['/../server.js', '/%2e%2e/%2e%2e/server.js', '/js/../../config.json']) {
        const response = await request(reader, route); assert.notEqual(response.statusCode, 200, route); assert.ok(!response.body.includes(fixture.dbPath));
      }
      const config = JSON.parse((await request(reader, '/api/settings')).body);
      assert.equal(config.appCategoryMap, undefined); assert.equal(config.lanAllowedNetworks, undefined);
      assert.equal(config.activityTracking, undefined);
      assert.equal((await request(reader, '/api/recording/start', { method: 'POST', body: '{}' })).statusCode, 403);
      assert.equal((await request(port, '/api/recording/start', { method: 'POST', noAuth: true, body: '{}' })).statusCode, 403);
      const html = await request(reader, '/'); assert.ok(!html.body.includes('href="/api/backup/db"'));
      assert.equal((await request(port, '/api/settings', { method: 'POST', noAuth: true, body: '{}' })).statusCode, 403);
      assert.equal((await request(port, '/api/backup/db', { noAuth: true })).statusCode, 403);
      for (const route of ['/api/windows-events', '/api/network-diagnostic']) {
        assert.equal((await request(port, route, { method: 'POST', noAuth: true, body: '{}' })).statusCode, 403);
      }
      assert.equal((await request(port, '/api/settings', { method: 'POST', body: '{}' })).statusCode, 200);
    });
  });
  it('localhost 経由でも閲覧権限に固定し、管理APIとDBバックアップを拒否する', async () => {
    await withServer('readonly-gateway', async (_adminPort, _fixture, readOnlyPort) => {
      const access = await request(readOnlyPort, '/api/access-info');
      assert.equal(access.statusCode, 200, access.body);
      assert.equal(JSON.parse(access.body).canWrite, false);
      assert.equal(JSON.parse(access.body).client, 'lan');
      assert.deepEqual(JSON.parse(access.body).addresses, []);

      const summaryResponse = await request(readOnlyPort, '/api/summary?range=today');
      assert.equal(summaryResponse.statusCode, 200, summaryResponse.body);

      const logs = await request(readOnlyPort, '/api/logs');
      assert.equal(logs.statusCode, 403);

      for (const [pathname, method, body] of [
        ['/api/settings', 'POST', '{}'],
        ['/api/clear-power-history', 'POST', '{"confirmation":"DELETE_POWER_HISTORY"}'],
        ['/api/backup/db', 'GET', undefined],
      ]) {
        const response = await request(readOnlyPort, pathname, { method, body });
        assert.equal(response.statusCode, 403, `${method} ${pathname}: ${response.body}`);
      }
    });
  });

  it('Serve風ヘッダーまたは外部Hostが本体ポートへ来ても管理権限へ昇格しない', async () => {
    await withServer('readonly-proxy-guard', async (adminPort) => {
      const withIdentity = await request(adminPort, '/api/access-info', {
        headers: { 'Tailscale-User-Login': 'test@example.invalid' },
      });
      assert.equal(JSON.parse(withIdentity.body).canWrite, false);

      const externalHost = await request(adminPort, '/api/access-info', {
        headers: { Host: 'dashboard.example.invalid' },
      });
      assert.equal(JSON.parse(externalHost.body).canWrite, false);

      const write = await request(adminPort, '/api/settings', {
        method: 'POST',
        headers: { 'Tailscale-User-Login': 'test@example.invalid' },
        body: '{}',
      });
      assert.equal(write.statusCode, 403, write.body);
    });
  });
});

describe('空のDB', () => {
  it('0件でもエラーにならず、記録なしとして返す', async () => {
    await withServer('empty', async (port) => {
      const data = await summary(port);
      assert.equal(data.totals.samples, 0);
      assert.equal(data.totals.cost, 0);
      assert.equal(data.current.watts, null);
      assert.equal(data.current.stale, true);
      assert.ok(data.warnings.some((warning) => warning.key === 'no-current'));
      const table = await history(port, 'range=7d');
      assert.ok(table.buckets.length >= 7);
      assert.ok(table.buckets.every((bucket) => bucket.missing));
      assert.equal(table.buckets[0].cost, null);
    });
  });
});

describe('1件だけの記録', () => {
  it('現在値は25W＋計測値で計算し、比較はしない', async () => {
    await withServer('single', async (port) => {
      const data = await summary(port);
      assert.equal(Math.round(data.current.watts), Math.round(77.5 * 1.1 + 25));
      assert.equal(data.current.stale, false);
      assert.equal(data.comparison.comparable, false);
      assert.match(data.comparison.reason, /記録がありません|比較/);
      const table = await history(port);
      assert.equal(table.buckets.filter((bucket) => !bucket.missing).length, 1);
    });
  });
});

describe('今日（欠損あり・前日あり）', () => {
  it('欠損区間は0ではなく missing として返し、前日比較を出す', async () => {
    await withServer('today', async (port) => {
      const data = await summary(port);
      assert.ok(data.totals.cost > 0);
      assert.ok(data.totals.coveragePercent < 100);
      const table = await history(port, 'range=today&granularity=hour');
      const missing = table.buckets.filter((bucket) => bucket.missing);
      const incomplete = table.buckets.filter((bucket) => bucket.missing || bucket.coveragePercent < 100);
      assert.ok(incomplete.length >= 1, '欠損または一部欠損のバケットがある');
      for (const bucket of missing) {
        assert.equal(bucket.cost, null);
        assert.equal(bucket.kwh, null);
        assert.equal(bucket.averageWatts, null);
      }
      assert.ok(table.totals.missingSeconds > 0, '欠損時間を合計に含める');
      // 日付直後は同じ欠損で記録率が低くなり、比較を見送る。
      if (table.totals.coveragePercent < 80) {
        assert.equal(table.comparison.status, 'insufficient-current-data');
        assert.equal(table.comparison.comparable, false);
      } else {
        assert.equal(table.comparison.status, 'ok');
        assert.ok(typeof table.comparison.percentCost === 'number');
      }
      const granularity = await history(port, 'range=7d');
      assert.equal(granularity.granularity, 'hour', '7日は時間単位');
      const daily = await history(port, 'range=30d');
      assert.equal(daily.granularity, 'day', '30日は日単位');
    });
  });

  it('期間タブを切り替えると粒度と比較対象が変わる', async () => {
    await withServer('week', async (port) => {
      const week = await history(port, 'range=7d');
      assert.equal(week.granularity, 'hour');
      assert.ok(week.totals.rollupBuckets > 0, '1時間ロールアップを含む');
      assert.ok(week.buckets.some((bucket) => bucket.rollup));
      const month = await history(port, 'range=month');
      assert.equal(month.granularity, 'day');
      assert.ok(month.comparison.label.includes('前月'));
      assert.equal(month.buckets[0].granularity, 'day');
    });
  });
});

describe('古い値・0W・欠損の区別', () => {
  it('古い記録は現在値として扱わない', async () => {
    await withServer('stale', async (port) => {
      const data = await summary(port);
      assert.equal(data.current.stale, true);
      assert.ok(data.current.ageSeconds > 1000);
      assert.ok(data.warnings.some((warning) => warning.key === 'stale-current'));
      assert.equal(data.insights.runningCostPerHour > 0, true);
    });
  });

  it('0W記録は欠損と区別する', async () => {
    await withServer('zero', async (port) => {
      const table = await history(port, 'range=yesterday&granularity=hour');
      assert.ok(table.totals.zeroSamples > 0);
      const zeroBucket = table.buckets.find((bucket) => bucket.quality === 'zero');
      assert.ok(zeroBucket, '0Wとして記録された区間がある');
      assert.equal(zeroBucket.missing, false);
      assert.equal(zeroBucket.rawKwh, 0, '生の記録は0kWh');
      assert.ok(zeroBucket.zeroSamples > 0);
      assert.ok(table.buckets.some((bucket) => !bucket.missing && bucket.cost > 0), '0W以外の区間は通常どおり集計する');
    });
  });

  it('大きな欠損はギャップとして返す', async () => {
    await withServer('gaps', async (port) => {
      const table = await history(port, 'range=yesterday&granularity=hour');
      assert.ok(table.gaps.length >= 1);
      assert.ok(table.gaps[0].seconds >= 4 * 3600, `欠損が4時間以上: ${table.gaps[0].seconds}`);
      assert.ok(table.warnings.some((warning) => warning.key === 'partial'));
      const missing = table.buckets.filter((bucket) => bucket.missing);
      assert.ok(missing.length >= 4);
      assert.ok(missing.every((bucket) => bucket.cost === null));
      assert.ok(table.totals.missingSeconds > 4 * 3600);
    });
  });
});

describe('長期データ', () => {
  it('400日分でも日単位で集計でき、重くならない', async () => {
    await withServer('days400', async (port) => {
      const started = Date.now();
      const table = await history(port, 'range=all');
      const elapsed = Date.now() - started;
      assert.equal(table.granularity, 'day');
      assert.ok(table.buckets.length > 300);
      assert.ok(elapsed < 8000, `集計が遅すぎる: ${elapsed}ms`);
      assert.ok(table.heatmap.cells.length > 0);
      const profile = table.hourlyProfile;
      assert.equal(profile.length, 24);
      const year = await history(port, 'range=year');
      assert.ok(year.buckets.length >= 300);
    });
  });

  it('30日分のデータで日別の表が作れる', async () => {
    await withServer('days30', async (port) => {
      const table = await history(port, 'range=30d');
      assert.equal(table.granularity, 'day');
      assert.equal(table.buckets.length, 30);
      assert.ok(table.buckets.every((bucket) => bucket.expectedSeconds > 0));
      assert.ok(table.buckets.some((bucket) => bucket.maxWatts != null));
    });
  });
});

describe('旧形式DBと境界', () => {
  it('旧WattSeal形式（エネルギー列）でも集計できる', async () => {
    await withServer('legacy', async (port) => {
      const data = await summary(port);
      assert.ok(data.totals.kwh > 0);
      assert.ok(data.current.watts > 0);
      const table = await history(port);
      assert.ok(table.buckets.some((bucket) => !bucket.missing));
      assert.equal(data.database.path !== '', true);
    });
  });

  it('月末・月初・年始をまたいでも期間を混ぜない', async () => {
    await withServer('boundary', async (port) => {
      const month = await history(port, 'range=month');
      const previous = await history(port, 'range=lastMonth');
      const thisYear = await history(port, 'range=thisYear');
      assert.ok(month.bounds.start <= month.bounds.end);
      assert.ok(previous.bounds.start < previous.bounds.end);
      assert.ok(thisYear.bounds.start <= month.bounds.start);
      assert.equal(new Date(thisYear.bounds.start).getMonth(), 0);
      assert.equal(new Date(thisYear.bounds.start).getDate(), 1);
    });
  });
});

describe('入力の検証と安全性', () => {
  it('不正な期間・不正な数値は既定値かエラーで返す', async () => {
    await withServer('today', async (port) => {
      const fallback = await summary(port, 'range=does-not-exist');
      assert.equal(fallback.range, 'today');
      const badCustom = await request(port, '/api/summary?range=custom&from=2026-13-99&to=abc');
      assert.equal(badCustom.statusCode, 400);
      assert.equal((await request(port, '/api/analysis?start=1&end=2e20')).statusCode, 400);
      assert.equal((await request(port, '/api/energy-comparison?beforeFrom=xxx')).statusCode, 400);
      const realtime = await request(port, '/api/realtime?minutes=9999');
      assert.equal(realtime.statusCode, 200);
      assert.equal(JSON.parse(realtime.body).minutes, 15);
      const logs = await request(port, '/api/logs?limit=999999');
      assert.equal(logs.statusCode, 200);
    });
  });

  it('パストラバーサル・不明ファイル・不正JSON・過大入力を拒否する', async () => {
    await withServer('today', async (port) => {
      const traversal = await request(port, '/../server.js');
      assert.ok([403, 404].includes(traversal.statusCode));
      assert.ok(!traversal.body.includes('createServer'));
      const missing = await request(port, '/does-not-exist.js');
      assert.equal(missing.statusCode, 404);
      const badJson = await request(port, '/api/settings', { method: 'POST', body: '{oops' });
      assert.equal(badJson.statusCode, 400);
      const tooBig = await request(port, '/api/settings', { method: 'POST', body: JSON.stringify({ gameKeywords: 'x'.repeat(40000) }) });
      assert.equal(tooBig.statusCode, 413);
      const foreignOrigin = await request(port, '/api/settings', {
        method: 'POST',
        headers: { Origin: 'http://evil.example' },
        body: JSON.stringify({ electricityRate: 1 }),
      });
      assert.equal(foreignOrigin.statusCode, 403);
    });
  });

  it('設定は既存キーを保ったまま保存できる', async () => {
    await withServer('today', async (port) => {
      const before = JSON.parse((await request(port, '/api/settings')).body);
      const response = await request(port, '/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ electricityRate: 27.5, appCategoryMap: { 'chrome.exe': 'browser', 'unknown.exe': 'not-a-category' } }),
      });
      assert.equal(response.statusCode, 200);
      const saved = JSON.parse(response.body);
      assert.equal(saved.electricityRate, 27.5);
      assert.equal(saved.sensorFactor, before.sensorFactor);
      assert.deepEqual(saved.appCategoryMap, { 'chrome.exe': 'browser' });
    });
  });

  it('エクスポート（CSV/JSON/DBバックアップ）が壊れていない', async () => {
    await withServer('today', async (port) => {
      const csv = await request(port, '/api/export?range=today');
      assert.equal(csv.statusCode, 200);
      assert.ok(csv.body.startsWith('\uFEFF'));
      assert.match(csv.body, /平均電力\(W\)/);
      assert.match(csv.body, /データ品質/);
      const json = await request(port, '/api/export.json?range=today');
      assert.equal(json.statusCode, 200);
      const parsed = JSON.parse(json.body);
      assert.ok(Array.isArray(parsed.buckets));
      assert.match(parsed.note, /推定値/);
      const backup = await request(port, '/api/backup/db');
      assert.equal(backup.statusCode, 200);
      assert.ok(Number(backup.headers['content-length']) > 1000);
    });
  });

  it('期間削除のAPIは、テスト用DBのような標準外の場所では実行しない', async () => {
    // 実インストール先（%LOCALAPPDATA%\PCPowerHistory\app\power_monitoring.db）以外では
    // 削除系APIが必ず拒否されることを確認する（テストで実DBを消さないための安全確認）
    await withServer('gaps', async (port) => {
      const before = await request(port, '/api/data-status');
      const beforeSamples = JSON.parse(before.body).samples;

      const wrongConfirmation = await request(port, '/api/delete-range', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: '2026-01-01', to: '2026-01-02', confirmation: 'DELETE' }),
      });
      assert.equal(wrongConfirmation.statusCode, 400);
      assert.match(wrongConfirmation.body, /確認文字列/);

      const invalidDates = await request(port, '/api/delete-range', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: '2026-02-30', to: 'abc', confirmation: 'DELETE_RANGE' }),
      });
      assert.equal(invalidDates.statusCode, 400);

      const notStandardPath = await request(port, '/api/delete-range', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: '2026-01-01', to: '2026-01-02', confirmation: 'DELETE_RANGE' }),
      });
      assert.equal(notStandardPath.statusCode, 400);
      assert.match(notStandardPath.body, /標準|Windows/, '標準の保存場所以外では削除しない');

      const after = await request(port, '/api/data-status');
      assert.equal(JSON.parse(after.body).samples, beforeSamples, '拒否された削除で記録は変わらない');
    });
  });
});

describe('LANからのアクセス制御', () => {
  function lanAddress() {
    return collectLocalNetworks().find((network) => network.family === 'ipv4')?.address || null;
  }

  it('LAN側は読み取り専用で、設定変更は拒否される', async (t) => {
    const address = lanAddress();
    if (!address) {
      t.skip('LANアドレスが無いため未確認');
      return;
    }
    await withServer('today', async (port) => {
      let readResponse;
      try {
        readResponse = await request(port, '/api/summary?range=today', { hostname: address });
      } catch (error) {
        t.skip(`LAN経由の接続を確認できないため未確認: ${error.message}`);
        return;
      }
      if (readResponse.statusCode === 403) {
        t.skip(`LAN経由の接続が拒否されたため未確認: ${readResponse.body}`);
        return;
      }
      assert.equal(readResponse.statusCode, 200);
      // LAN側へ絶対パス・PC名・ボリューム名を返さない
      const lanSummary = JSON.parse(readResponse.body);
      assert.equal(lanSummary.database, undefined, 'DB情報自体をLANへ返さない');
      const lanStatus = JSON.parse((await request(port, '/api/data-status', { hostname: address })).body);
      assert.equal(lanStatus.databasePath, undefined);
      assert.equal(lanStatus.logDirectory, undefined);
      assert.equal(lanStatus.redactedForLan, true);
      const lanSystem = JSON.parse((await request(port, '/api/system?range=15m', { hostname: address })).body);
      assert.ok((lanSystem.drives || []).every((drive) => drive.label === undefined), 'ボリューム名をLANへ返さない');
      // 画面のファイル自体はLAN側にも配信する（読み取り専用のため）
      const pageResponse = await request(port, '/', { hostname: address });
      assert.equal(pageResponse.statusCode, 200);
      assert.match(pageResponse.body, /PC Local Dashboard/);
      const scriptResponse = await request(port, '/js/app.js', { hostname: address });
      assert.equal(scriptResponse.statusCode, 200);
      const blockedApi = await request(port, '/api/backup/db', { hostname: address });
      assert.equal(blockedApi.statusCode, 403);
      const blockedStorage = await request(port, '/api/open-storage', {
        hostname: address,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      assert.equal(blockedStorage.statusCode, 403, '容量マップはLANから開けない');
      const writeResponse = await request(port, '/api/settings', {
        hostname: address,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ electricityRate: 1 }),
      });
      assert.equal(writeResponse.statusCode, 403);
      assert.match(writeResponse.body, /変更できません/);
      const deleteResponse = await request(port, '/api/clear-power-history', {
        hostname: address,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmation: 'DELETE_POWER_HISTORY' }),
      });
      assert.equal(deleteResponse.statusCode, 403);
      const accessInfo = await request(port, '/api/access-info', { hostname: address });
      const info = JSON.parse(accessInfo.body);
      assert.equal(info.readOnlyForLan, true);
      assert.equal(info.matchedNetwork, undefined, 'ネットワーク情報はLANへ返さない');
      assert.deepEqual(info.allowedNetworks, []);
      assert.equal(typeof info.serverState.uptimeSeconds, 'number');
      assert.equal(info.idleExitMinutes, 10);
    }, { host: '0.0.0.0' });
  });
});

describe('ログ', () => {
  it('通常ログと詳細ログを分けて保存する', async () => {
    await withServer('today', async (port) => {
      await summary(port);
      const normal = JSON.parse((await request(port, '/api/logs?kind=normal')).body);
      assert.ok(normal.lines.some((line) => line.includes('ダッシュボードを起動しました')));
      assert.ok(normal.lines.every((line) => !line.includes(workDir)), '通常ログにローカルパスを出さない');
      assert.ok(normal.lines.every((line) => !/at Object\.|node_modules/.test(line)), '通常ログにスタックトレースを出さない');
      const detail = JSON.parse((await request(port, '/api/logs?kind=detail')).body);
      assert.ok(detail.entries.some((entry) => entry.event === 'http' && entry.path === '/api/summary'));
      const detailText = JSON.stringify(detail);
      assert.ok(!detailText.includes(os.hostname()), '詳細ログでもPC名は置き換える');
    });
  });
});

describe('価格と単位の整合', () => {
  it('単価変更は次の正時に予約し、すでに記録された料金を変えない', async () => {
    await withServer('today', async (port, _fixture, reader) => {
      const before = await summary(port, 'range=yesterday');
      const expected = before.totals.kwh * before.config.electricityRate;
      assert.ok(Math.abs(before.totals.cost - expected) < 0.01);
      const response = await request(port, '/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ electricityRate: 62 }),
      });
      assert.equal(response.statusCode, 200);
      const { powerProfiles } = JSON.parse(response.body);
      assert.equal(powerProfiles[0].electricityRate, before.config.electricityRate);
      assert.equal(powerProfiles[1].electricityRate, 62);
      assert.equal(powerProfiles[1].effectiveAt % 3600000, 0);
      const after = await summary(port, 'range=yesterday');
      assert.ok(Math.abs(after.totals.cost - before.totals.cost) < 1e-8);
      assert.equal(JSON.parse((await request(reader, '/api/settings')).body).powerProfiles, undefined);
    });
  });
  it('比較メモをローカルへ保存し、閲覧口にはメモも条件も返さない', async () => {
    await withServer('today', async (port, _fixture, reader) => {
      const day = formatDateInput(Date.now() - 86400000);
      const periods = { beforeFrom: day, beforeTo: day, afterFrom: day, afterTo: day };
      const url = '/api/experiments';
      const input = { method: 'POST', body: JSON.stringify({ periods, note: 'TEST-LOCAL-MEMO' }) };
      assert.equal((await request(reader, url, input)).statusCode, 403);
      assert.equal((await request(port, url, { ...input, noAuth: true })).statusCode, 403);
      const saved = await request(port, url, input);
      assert.equal(saved.statusCode, 201);
      const { id, result, profiles } = JSON.parse(saved.body);
      assert.deepEqual(result.before, result.after);
      assert.equal(profiles.length, 1);
      assert.match((await request(port, url)).body, /TEST-LOCAL-MEMO/);
      assert.doesNotMatch((await request(reader, url)).body, /TEST-LOCAL-MEMO/);
      assert.equal((await request(port, `${url}/remove`, { method: 'POST', body: JSON.stringify({ id }) })).statusCode, 200);
      assert.deepEqual(JSON.parse((await request(port, url)).body).experiments, []);
    });
  });
});

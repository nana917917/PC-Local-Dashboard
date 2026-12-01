'use strict';

const { hasTable, hasTimestampTable, wattsExpression, periodSecondsExpression, aggregatedExpression } = require('./db');
const { adjustedWattsExpression, categoryFor, idleThreshold, processWindow, processSampleFilter } = require('./aggregate');
const { sqlPowerTerms } = require('./power-profiles');

const MIN_GAME_SPAN_MS = 60000;

function activityReport(db, config, days = 7, now = Date.now(), { brief = false } = {}) {
  const today = new Date(now).setHours(0, 0, 0, 0);
  const month = new Date(new Date(now).getFullYear(), new Date(now).getMonth(), 1).getTime();
  const firstDay = new Date(today);
  const start = firstDay.setDate(firstDay.getDate() - (Math.min(90, Math.max(1, days)) - 1));
  const low = idleThreshold(config);
  const empty = { seconds: 0, kwh: 0, cost: 0, idleSeconds: 0, idleKwh: 0, idleCost: 0, highSeconds: 0, averageWatts: null, minWatts: null };
  const result = { generatedAt: now, days, idleThresholdWatts: low, summary: { ...empty }, today: { ...empty }, month: { ...empty }, idleRuns: [], timeline: [], applications: [], games: [], note: 'アプリの確認時間はプロセス記録に基づき、同時に動くアプリ間では重複します。低負荷は1秒記録の推定電力を基準に集計します。', truncated: false };
  if (!hasTimestampTable(db) || !hasTable(db, 'total_data')) return result;
  const watts = wattsExpression(db, 'total_data');
  if (!watts) return result;
  const seconds = periodSecondsExpression(db, 't');
  const rollup = aggregatedExpression(db);
  const scanStart = brief ? today : Math.min(start, month);
  const bounds = { start: scanStart, end: now };
  const adjusted = adjustedWattsExpression(watts, config, bounds);
  const { rate } = sqlPowerTerms(config, bounds);
  const clippedSeconds = `MIN(${seconds}, MAX(0, (${now} - t.timestamp) / 1000.0))`;
  const rows = db.prepare(`SELECT CAST(t.timestamp / 60000 AS INTEGER) * 60000 AS stamp,
    SUM(${clippedSeconds}) AS seconds, SUM(${adjusted} * ${clippedSeconds}) AS ws,
    SUM(${adjusted} * ${clippedSeconds} * ${rate}) / 3600000.0 AS cost,
    MIN(${adjusted}) AS min_watts,
    SUM(CASE WHEN ${adjusted} <= ? THEN ${clippedSeconds} ELSE 0 END) AS idle,
    SUM(CASE WHEN ${adjusted} <= ? THEN ${adjusted} * ${clippedSeconds} ELSE 0 END) AS idle_ws,
    SUM(CASE WHEN ${adjusted} <= ? THEN ${adjusted} * ${clippedSeconds} * ${rate} ELSE 0 END) / 3600000.0 AS idle_cost,
    SUM(CASE WHEN ${adjusted} >= 200 THEN ${clippedSeconds} ELSE 0 END) AS high,
    MIN(t.timestamp) AS first, MAX(t.timestamp + ${clippedSeconds} * 1000) AS last
    FROM timestamp t JOIN total_data d ON d.timestamp_id=t.id
    WHERE t.timestamp >= ? AND t.timestamp < ? AND NOT (${rollup}) AND ${watts} IS NOT NULL
    GROUP BY stamp ORDER BY stamp`).all(low, low, low, scanStart, now);
  const add = (target, row) => {
    target.seconds += Number(row.seconds);
    target.kwh += Number(row.ws) / 3600000;
    target.idleSeconds += Number(row.idle);
    target.idleKwh += Number(row.idle_ws) / 3600000;
    target.cost += row.cost;
    target.idleCost += row.idle_cost;
    target.highSeconds += Number(row.high);
    target.minWatts = target.minWatts == null ? row.min_watts : Math.min(target.minWatts, row.min_watts);
  };
  let run = null;
  for (const row of rows) {
    if (row.stamp >= today) add(result.today, row);
    if (row.stamp >= month) add(result.month, row);
    if (row.stamp < start) continue;
    add(result.summary, row);
    const kind = row.seconds > 0 && row.idle >= row.seconds * .8 ? 'idle' : row.high >= row.seconds * .8 ? 'high' : 'recording';
    if (run && row.first - run.end > 5 * 60000) {
      result.timeline.push(run, { kind: 'gap', start: run.end, end: row.first, seconds: (row.first - run.end) / 1000 }); run = null;
    }
    if (run && run.kind !== kind) { result.timeline.push(run); run = null; }
    if (!run) run = { kind, start: row.first, end: row.last, seconds: 0, kwh: 0 };
    run.end = row.last; run.seconds += row.seconds; run.kwh += row.ws / 3600000;
  }
  if (run) result.timeline.push(run);
  for (const target of [result.summary, result.today, result.month]) {
    target.averageWatts = target.seconds > 0 ? target.kwh * 3600000 / target.seconds : null;
    target.idleAverageWatts = target.idleSeconds > 0 ? target.idleKwh * 3600000 / target.idleSeconds : null;
    target.normalAverageWatts = target.seconds > target.idleSeconds ? (target.kwh - target.idleKwh) * 3600000 / (target.seconds - target.idleSeconds) : null;
  }
  result.idleRuns = result.timeline.filter((item) => item.kind === 'idle' && item.seconds >= 30 * 60).slice(-20).reverse();
  result.timeline = result.timeline.slice(-120).reverse();
  if (brief || !hasTable(db, 'process_data')) return result;
  const window = processWindow(db, { start, end: now }, { maxRows: 80000, maxDays: 30, now });
  if (!window.rows) return result;
  result.truncated = window.step > 1 || window.bounds.start > start;
  const apps = db.prepare(`WITH observed AS (
    SELECT DISTINCT t.id, LOWER(TRIM(p.app_name)) AS name, t.timestamp AS stamp, ${clippedSeconds} AS seconds,
      ${adjusted} AS watts, ${rate} AS rate
    FROM timestamp t JOIN total_data d ON d.timestamp_id=t.id JOIN process_data p ON p.timestamp_id=t.id
    WHERE t.timestamp >= ? AND t.timestamp < ? AND NOT (${rollup}) AND ${watts} IS NOT NULL
      ${processSampleFilter('p', window.step)}
  ) SELECT name, CAST(stamp / 60000 AS INTEGER) * 60000 AS bucket, SUM(seconds) AS seconds,
    SUM(watts * seconds) AS ws, SUM(watts * seconds * rate) / 3600000.0 AS cost,
    MAX(watts) AS max_watts, MIN(stamp) AS first, MAX(stamp + seconds * 1000) AS last
    FROM observed GROUP BY name,bucket ORDER BY bucket`).all(window.bounds.start, now);
  const byApp = new Map();
  const gameRuns = new Map();
  for (const row of apps) {
    const name = String(row.name || '不明').split(/[\\/]/).pop();
    const category = categoryFor(name, config).key;
    const app = byApp.get(name) || { name, category, seconds: 0, kwh: 0, cost: 0, maxWatts: null };
    app.seconds += row.seconds; app.kwh += row.ws / 3600000;
    app.cost += row.cost;
    app.maxWatts = app.maxWatts == null ? row.max_watts : Math.max(app.maxWatts, row.max_watts);
    byApp.set(name, app);
    if (category !== 'game') continue;
    let game = gameRuns.get(name);
    if (game && row.first - game.end > 2 * 60000) { result.games.push(game); game = null; }
    if (!game) game = { name, category, start: row.first, end: row.last, seconds: 0, kwh: 0, cost: 0, maxWatts: null };
    game.end = Math.max(game.end, row.last); game.seconds += row.seconds; game.kwh += row.ws / 3600000;
    game.cost += row.cost;
    game.maxWatts = game.maxWatts == null ? row.max_watts : Math.max(game.maxWatts, row.max_watts);
    gameRuns.set(name, game);
  }
  const finish = (app) => ({ ...app, averageWatts: app.seconds ? app.kwh * 3600000 / app.seconds : null });
  result.applications = [...byApp.values()].sort((a, b) => b.seconds - a.seconds).slice(0, 50).map(finish);
  result.games.push(...gameRuns.values());
  result.games = result.games.filter((game) => game.end - game.start >= MIN_GAME_SPAN_MS)
    .sort((a, b) => b.start - a.start).slice(0, 20).map(finish);
  if (result.truncated) result.note += ' データ量に応じて抽出しているため、アプリの時間・電力量は確認できた記録だけの下限値です。';
  return result;
}

module.exports = { activityReport };

'use strict';
const { summarizeLatency } = require('./latency');

const { formatDateInput } = require('./time');
const { categoryFor, adjustedWattsExpression, idleThreshold } = require('./aggregate');
const { sqlPowerTerms } = require('./power-profiles');
const { hasTable, wattsExpression, aggregatedExpression, periodSecondsExpression } = require('./db');
const { DAY, readActivity, readObservations, latest } = require('./telemetry-store');

function usageReport(powerDb, telemetryDb, start, end, config) {
  const { spans, truncated } = readActivity(telemetryDb, start, end);
  const activity = Object.fromEntries(['active', 'away', 'locked'].map((state) =>
    [state, { seconds: 0, powerSeconds: 0, lowSeconds: 0, kwh: 0, cost: 0 }]));
  const ranking = new Map();
  for (const span of spans) {
    const seconds = (span.end - span.start) / 1000;
    activity[span.state].seconds += seconds;
    if (span.app) ranking.set(span.app, (ranking.get(span.app) || 0) + seconds);
  }
  if (spans.length && powerDb && hasTable(powerDb, 'timestamp') && hasTable(powerDb, 'total_data')) {
    const raw = wattsExpression(powerDb, 'total_data');
    if (raw) {
      const bounds = { start, end };
      const corrected = adjustedWattsExpression(raw, config, bounds);
      const { rate } = sqlPowerTerms(config, bounds);
      const rows = powerDb.prepare(`SELECT t.timestamp AS stamp, ${corrected} AS watts, ${rate} AS rate
        FROM timestamp t JOIN total_data d ON d.timestamp_id=t.id
        WHERE t.timestamp>=? AND t.timestamp<? AND NOT (${aggregatedExpression(powerDb)})
          AND ${periodSecondsExpression(powerDb)}=1 AND ${raw} IS NOT NULL
        ORDER BY t.timestamp`).iterate(start, end);
      let index = 0;
      let coveredThrough = start;
      for (const row of rows) {
        const from = Math.max(coveredThrough, row.stamp);
        const to = Math.min(end, row.stamp + 1000);
        coveredThrough = Math.max(coveredThrough, to);
        while (index < spans.length && spans[index].end <= from) index++;
        if (index >= spans.length) break;
        for (let i = index; i < spans.length && spans[i].start < to; i++) {
          const span = spans[i];
          const seconds = Math.max(0, Math.min(to, span.end) - Math.max(from, span.start)) / 1000;
          const summary = activity[span.state];
          summary.powerSeconds += seconds;
          if (row.watts <= idleThreshold(config)) summary.lowSeconds += seconds;
          const energy = row.watts * seconds / 3600000;
          summary.kwh += energy;
          summary.cost += energy * row.rate;
        }
      }
    }
  }
  for (const value of Object.values(activity)) {
    value.averageWatts = value.powerSeconds ? value.kwh * 3600000 / value.powerSeconds : null;
  }
  const applications = [...ranking.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30)
    .map(([app, seconds]) => ({ app, seconds, category: categoryFor(app, config).key }));
  return { activity, applications, spans: spans.slice(-120).reverse(), truncated };
}

function analysisObservations(db, start, end) {
  const sensors = readObservations(db, 'sensors', start, end);
  const wifi = readObservations(db, 'wifi', start, end);
  const latency = readObservations(db, 'latency', start, end);
  const diskHealth = readObservations(db, 'diskHealth', start, end);
  const inventory = readObservations(db, 'inventory', start, end);
  const previousWifi = readObservations(db, 'wifi', start - 300000, start).at(-1);
  const events = [];
  let priorConnection = previousWifi?.connected;
  for (const row of wifi) {
    if (priorConnection != null && row.connected !== priorConnection) {
      events.push({ stamp: row.stamp, label: row.connected ? 'Wi-Fi 接続を確認' : 'Wi-Fi 切断を確認' });
    }
    priorConnection = row.connected;
  }
  for (const row of latency) {
    for (const [target, label] of [['router', 'ゲートウェイ'], ['external', '外部']]) {
      const data = row[target];
      if (data?.lossPercent > 0 || data?.p95Ms >= 80) events.push({ stamp: row.stamp, label: `${label} Ping · 損失 ${data.lossPercent}% · バッチ最大 ${data.p95Ms ?? '—'} ms` });
    }
  }
  for (const row of sensors) {
    if (row.cpuTemp >= 85 || row.gpuTemp >= 85) events.push({ stamp: row.stamp, label: `高温を観測 · CPU ${row.cpuTemp ?? '—'} / GPU ${row.gpuTemp ?? '—'} ℃` });
  }
  const inventoryBefore = db?.prepare("SELECT payload FROM readings WHERE kind='inventory' AND stamp<? ORDER BY stamp DESC LIMIT 1").get(start);
  let priorInventory = inventoryBefore ? JSON.parse(inventoryBefore.payload) : null;
  const parts = { cpu: 'CPU', gpu: 'GPU・ドライバー', memory: 'RAM', monitorPorts: 'モニター接続', powerPlan: '電源プラン' };
  for (const [index, row] of inventory.entries()) {
    const changes = Object.keys(parts).filter((key) => priorInventory && JSON.stringify(row[key]) !== JSON.stringify(priorInventory[key]));
    const names = changes.map((key) => parts[key]).join('、');
    events.push({ stamp: row.stamp, label: names ? `構成の変化 · ${names}` : index === 0 && !inventoryBefore ? 'PC構成を記録' : 'PC構成の記録' });
    priorInventory = row;
  }
  const activity = readActivity(db, start, end);
  const spans = activity.spans.length > 5000 ? activity.spans.slice(-5000) : activity.spans;
  return { sensors, wifi, latency, latencyTotals: latencyTotals(latency), diskHealth, inventory, spans, truncated: activity.truncated || spans.length !== activity.spans.length,
    events: events.sort((a, b) => b.stamp - a.stamp).slice(0, 100) };
}

function driveHistory(db, manual, now = Date.now()) {
  const rows = new Map(manual.map((row) => [`${row.day}:${row.drive}`, row]));
  for (const row of readObservations(db, 'drives', now - 730 * DAY, now + 1)) {
    const day = formatDateInput(row.stamp);
    for (const drive of row.drives) {
      const key = `${day}:${drive.drive}`;
      if (!rows.has(key) || rows.get(key).stamp < row.stamp) rows.set(key, { ...drive, stamp: row.stamp, day });
    }
  }
  return [...rows.values()].sort((a, b) => a.stamp - b.stamp || a.drive.localeCompare(b.drive));
}

function recordingStatus(db) {
  return {
    activity: db?.prepare('SELECT MAX(end) AS stamp FROM activity').get().stamp ?? null,
    ...Object.fromEntries(['latency', 'wifi', 'sensors', 'drives', 'diskHealth', 'inventory'].map((kind) => [kind, latest(db, kind)?.stamp ?? null])),
  };
}

function recordingAttempts(db) {
  return Object.fromEntries(['latency', 'wifi', 'sensors', 'drives', 'diskHealth', 'inventory']
    .map((kind) => [kind, latest(db, `status:${kind}`)]));
}

function latencyTotals(rows) {
  return Object.fromEntries(['router', 'external'].map((target) => {
    const samples = rows.flatMap((row) => row.samples?.[target] || []);
    const { sent, received, p95Ms, medianMs, lossPercent } = summarizeLatency(samples);
    return [target, { sent, received, p95Ms, medianMs, lossPercent }];
  }));
}

function usageHistory(db, current, now) {
  const days = readObservations(db, 'usageDaily', now - 30 * DAY, now + 1).filter((row) => row.activity);
  const prior = days.map((row) => row.activity.away).filter((row) => row.powerSeconds >= 900)
    .map((row) => row.averageWatts).sort((a, b) => a - b);
  const center = Math.floor(prior.length / 2);
  const baseline = prior.length >= 3 ? (prior[center] + prior[Math.floor((prior.length - 1) / 2)]) / 2 : null;
  const today = current?.activity.away;
  const elevated = baseline != null && today?.powerSeconds >= 900 && today.averageWatts >= Math.max(baseline + 15, baseline * 1.25);
  return { days, baseline, elevated, baselineDays: prior.length };
}

function archivePreviousDay(power, telemetry, now, config) {
  const end = new Date(now);
  end.setHours(0, 0, 0, 0);
  if (now - +end < 60000) return null;
  const start = new Date(end);
  start.setDate(start.getDate() - 1);
  const report = usageReport(power, telemetry, +start, +end, config);
  if (!Object.values(report.activity).some((state) => state.seconds)) return null;
  return { day: formatDateInput(+start), activity: report.activity, applications: report.applications, truncated: report.truncated };
}

function nextUsageArchive(db, now) {
  const end = new Date(now);
  end.setHours(0, 0, 0, 0);
  if (now - +end < 60000) return null;
  const archived = new Set(readObservations(db, 'usageDaily', +end - 8 * DAY, now + 1).map((row) => row.day));
  const hasActivity = db.prepare('SELECT 1 FROM activity WHERE end>? AND start<? LIMIT 1');
  for (let i = 0; i < 7; i++) {
    const start = new Date(end);
    start.setDate(start.getDate() - 1);
    if (!archived.has(formatDateInput(+start)) && hasActivity.get(+start, +end)) return +end + 60000;
    end.setDate(end.getDate() - 1);
  }
  return null;
}

module.exports = { usageReport, analysisObservations, driveHistory, recordingStatus, recordingAttempts, usageHistory, archivePreviousDay, nextUsageArchive };

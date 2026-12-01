'use strict';

const { aggregatedExpression, hasTable, periodSecondsExpression, tableColumns, wattsExpression } = require('./db');
const { adjustedWattsExpression } = require('./aggregate');
const { execFileText } = require('./system');

const METRICS = {
  cpu_data: { cpu: 'usage_percent', cpuWatts: 'total_power_watts' },
  gpu_data: { gpu: 'usage_percent', gpuWatts: 'total_power_watts' },
  ram_data: { ram: 'usage_percent' },
  network_data: { receive: 'download_speed_mb_s', send: 'upload_speed_mb_s' },
  disk_data: { read: 'read_usage_mb_s', write: 'write_usage_mb_s' },
};

function readAnalysis(db, start, end, stepMs, config) {
  if (!hasTable(db, 'timestamp') || !hasTable(db, 'total_data')) return { start, end, stepMs, points: [] };
  const watts = wattsExpression(db, 'total_data');
  if (!watts) return { start, end, stepMs, points: [] };
  const seconds = periodSecondsExpression(db);
  const adjusted = adjustedWattsExpression(watts, config, { start, end });
  const bucket = 'CAST(t.timestamp / ? AS INTEGER) * ?';
  const filter = `WHERE t.timestamp >= ? AND t.timestamp < ? AND NOT (${aggregatedExpression(db)})`;
  const totalJoin = 'timestamp t JOIN total_data d ON d.timestamp_id = t.id';
  const args = [stepMs, stepMs, start, end];
  const power = db.prepare(`SELECT ${bucket} AS timestamp,
      SUM(${adjusted} * ${seconds}) / SUM(${seconds}) AS watts, MAX(${adjusted}) AS peakWatts
    FROM ${totalJoin} ${filter} AND ${watts} IS NOT NULL GROUP BY timestamp ORDER BY timestamp`).all(...args);
  const points = [];
  const byStamp = new Map(power.map((point) => [point.timestamp, point]));
  for (let stamp = Math.floor(start / stepMs) * stepMs; stamp < end; stamp += stepMs) {
    const point = byStamp.get(stamp) || { timestamp: stamp, watts: null, peakWatts: null };
    points.push(point);
    byStamp.set(stamp, point);
  }
  for (const [table, metrics] of Object.entries(METRICS)) {
    const columns = tableColumns(db, table);
    const supported = Object.entries(metrics).filter(([, column]) => columns.has(column));
    if (!supported.length) continue;
    const fields = supported.map(([key, column]) => `AVG(CASE WHEN m.${column} >= 0 THEN m.${column} END) AS ${key}`);
    const rows = db.prepare(`SELECT ${bucket} AS timestamp, ${fields.join(', ')} FROM ${totalJoin}
      JOIN ${table} m ON m.timestamp_id = t.id ${filter} GROUP BY timestamp`).all(...args);
    for (const { timestamp, ...values } of rows) Object.assign(byStamp.get(timestamp), values);
  }
  return { start, end, stepMs, points };
}

const WINDOWS_EVENTS = Object.freeze({
  'Microsoft-Windows-Kernel-General': { 12: 'Windows起動', 13: 'Windows終了' },
  'Microsoft-Windows-Kernel-Power': { 41: '正常な終了を伴わない再起動', 42: 'スリープ開始', 107: 'スリープから復帰' },
  'Microsoft-Windows-Power-Troubleshooter': { 1: 'スリープから復帰（電源診断）' },
  'Microsoft-Windows-WindowsUpdateClient': { 19: 'Windows Updateのインストール成功' },
  EventLog: { 6008: '予期しないシャットダウン' },
});

async function readWindowsEvents(start, end) {
  // 呼び出し元で時刻を検証済み。ログの本文と端末名はPowerShell側で除外する。
  const predicates = Object.entries(WINDOWS_EVENTS).map(([provider, events]) =>
    `(Provider[@Name='${provider}'] and (${Object.keys(events).map((id) => `EventID=${id}`).join(' or ')}))`);
  const xpath = `*[System[TimeCreated[@SystemTime >= '${new Date(start).toISOString()}' and @SystemTime < '${new Date(end).toISOString()}'] and (${predicates.join(' or ')})]]`;
  const script = `$ErrorActionPreference='Stop'; try {
    $items=@(Get-WinEvent -LogName System -FilterXPath "${xpath}" -MaxEvents 101 |
      ForEach-Object { [pscustomobject]@{ provider=$_.ProviderName; id=$_.Id; timestamp=([DateTimeOffset]$_.TimeCreated).ToUnixTimeMilliseconds() } });
    ConvertTo-Json -InputObject $items -Compress
  } catch { if ($_.FullyQualifiedErrorId -like 'NoMatchingEventsFound*') { '[]' } else { exit 1 } }`;
  const output = await execFileText('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]);
  if (!output) return { available: false, events: [] };
  const rows = JSON.parse(output);
  return {
    available: true,
    truncated: rows.length > 100,
    events: rows.slice(0, 100).map((row) => ({ timestamp: row.timestamp, label: WINDOWS_EVENTS[row.provider]?.[row.id] }))
      .filter((row) => row.label && Number.isSafeInteger(row.timestamp)),
  };
}

module.exports = { readAnalysis, readWindowsEvents };

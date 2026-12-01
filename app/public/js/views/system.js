// PC状態画面: 取得できている値と、取得できない理由を必ずセットで表示する。

import { getJson, postJson } from '../api.js';
import { drawLineChart } from '../chart.js';
import { bytes, dateTime, duration, escapeHtml, integer, statusLabel, watts } from '../format.js';
import { renderDriveList } from './storage.js';

const byId = (id) => document.getElementById(id);

export function createSystemView(state) {
  const diagnose = byId('diagnoseNetwork');
  const host = byId('networkDiagnosticResult');
  const value = (number) => Number.isFinite(number) ? number.toFixed(1) : '—';
  const latencyCells = (stats) => `<td>${stats.received} / ${stats.sent}</td><td>${value(stats.lossPercent)}</td><td>${value(stats.medianMs)}</td>
    <td>${value(stats.p95Ms)}</td><td>${value(stats.jitterMs)}</td>`;
  const latencyColumns = '<th>応答</th><th>損失 %</th><th>中央値 ms</th><th>P95 ms</th><th>ジッター ms</th>';
  byId('showLatencyHistory').addEventListener('click', async () => {
    try {
      const { rows } = await getJson('/api/latency-history');
      host.innerHTML = rows.length ? `<div class="table-wrap"><table><thead><tr><th>測定時刻</th><th>宛先</th>${latencyColumns}</tr></thead><tbody>
        ${rows.flatMap(({ stamp, router, external }) => [[router, 'ゲートウェイ'], [external, '外部']].map(([stats, label]) =>
          `<tr><td>${dateTime(stamp, { short: true })}</td><th scope="row">${label}</th>${latencyCells(stats)}</tr>`)).join('')}</tbody></table></div>`
        : '<p>保存したPing測定はありません。</p>';
    } catch (error) { if (error.name !== 'AbortError') host.textContent = error.message; }
  });
  diagnose.addEventListener('click', async () => {
    diagnose.disabled = true;
    host.textContent = '測定中…';
    try {
      const data = await postJson('/api/network-diagnostic', { record: byId('recordLatency').checked });
      if (!data.available) throw new Error('通信品質を測定できませんでした。');
      const rows = [['ゲートウェイ', data.router], ['1.1.1.1', data.external]]
        .map(([label, stats]) => `<tr><th scope="row">${label}</th>${latencyCells(stats)}</tr>`).join('');
      host.innerHTML = `<div class="table-wrap"><table><thead><tr><th>宛先</th>${latencyColumns}</tr></thead>
        <tbody>${rows}</tbody></table></div><p class="chart-note">ジッターは連続して応答したPingの遅延差の平均です。宛先がPingに応答しない場合もあります。</p>`;
    } catch (error) {
      host.textContent = error.message;
    } finally {
      diagnose.disabled = false;
    }
  });

  async function load() {
    if (!state.system) {
      byId('systemUpdated').textContent = '読み込み中…';
      byId('systemItems').innerHTML = '<p class="muted">PCの状態を取得しています…</p>';
    }
    const range = state.systemRange;
    const data = await getJson('/api/system', { range });
    if (state.view === 'system' && state.systemRange === range) render(data);
  }

  function render(data) {
    state.system = data;
    byId('systemUpdated').textContent = `取得 ${dateTime(data.generatedAt, { timeOnly: true })}${data.cached ? '（キャッシュ）' : ''}`;

    const groups = new Map();
    const names = { cpu: 'CPU', gpu: 'GPU', memory: 'メモリ', network: '通信', fan: '冷却', uptime: 'システム', collector: 'システム' };
    for (const item of data.items || []) {
      if (item.group === 'storage') continue;
      const group = names[item.group] || 'システム';
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group).push(item);
    }
    byId('systemItems').innerHTML = [...groups].map(([label, items]) => `<section><h3>${label}</h3><dl class="detail-list">`
      + items.map((item) => `<div title="${escapeHtml([item.source, item.note].filter(Boolean).join('。'))}"><dt>${escapeHtml(item.label)}</dt><dd>${escapeHtml(formatItemValue(item))}</dd></div>`).join('')
      + '</dl></section>').join('');

    const availability = data.usageAvailability || {};
    const available = ['cpu', 'gpu', 'ram'].filter((key) => availability[key]?.available);
    byId('usageAvailability').textContent = available.length
      ? `%・履歴あり: ${available.join(' / ').toUpperCase()}`
      : '使用率の履歴はありません（現在値のみ）';
    const model = drawLineChart(byId('systemChart'), {
      points: data.usageHistory || [],
      series: [
        { key: 'cpu', label: 'CPU', color: '#4aa8ff' },
        { key: 'gpu', label: 'GPU', color: '#56e0a0' },
        { key: 'ram', label: 'RAM', color: '#ffb65b' },
      ],
      height: 260,
      minimumMax: 100,
      xMode: 'time',
      gapMs: state.systemRange === 'today' ? 20 * 60000 : 90000,
      formatValue: (value) => `${Math.round(value)}%`,
      xLabel: (point) => dateTime(point.timestamp, { timeOnly: true }),
    });
    byId('systemChartEmpty').classList.toggle('hidden', Boolean(model));

    renderDriveList(byId('driveList'), data.drives);
    byId('driveHealth').textContent = `物理ディスクの状態 ${data.driveStatus?.health || '未取得'}`;

    const hardware = data.hardware || {};
    const rows = [
      ['CPU', data.cpu?.name || '--'],
      ['CPUコア', data.cpu?.cores ? `${integer(data.cpu.cores)} スレッド` : '--'],
      ['GPU', data.gpu?.name || '未取得'],
      ['メモリ', data.ram?.totalBytes ? `${bytes(data.ram.totalBytes)}（使用 ${bytes(data.ram.usedBytes)}）` : '--'],
      ['OS', hardware.system?.os || '--'],
      ['PC稼働時間', duration(data.uptimeSeconds)],
      ['WattSeal', data.wattseal?.running ? '記録中' : '停止中'],
      ['最終記録', data.wattseal?.latestSample ? `${dateTime(data.wattseal.latestSample)}（${Math.round(data.wattseal.ageSeconds ?? 0)}秒前）` : '--'],
      ['GPU温度', data.gpu?.temperatureC != null ? `${data.gpu.temperatureC} ℃` : '未取得'],
      ['GPU電力', data.gpu?.powerWatts != null ? `${watts(data.gpu.powerWatts)} W` : '未取得'],
    ];
    byId('hardwareList').innerHTML = rows.map(([label, value]) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(String(value))}</dd></div>`).join('');
  }

  function formatItemValue(item) {
    if (item.text) return item.text;
    if (item.value == null) return statusLabel(item.status);
    if (item.key === 'uptime') return duration(item.value);
    if (item.key === 'wattseal') return `${statusLabel(item.status)}（最終 ${Math.round(item.value)}秒前）`;
    if (item.unit === '%') return `${Number(item.value).toFixed(1)} %`;
    if (item.unit === '℃') return `${Number(item.value).toFixed(0)} ℃`;
    if (item.unit === 'MHz') return `${integer(item.value)} MHz`;
    return `${Number(item.value).toFixed(1)} ${item.unit || ''}`.trim();
  }

  return { load, render };
}

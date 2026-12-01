// 容量画面: 既存の容量マップをそのまま使い、実行状態と最終スキャンだけを上部に要約する。

import { getJson, postJson } from '../api.js';
import { drawLineChart } from '../chart.js';
import { bytes, dateTime, duration, escapeHtml, percent } from '../format.js';

const byId = (id) => document.getElementById(id);

export function renderDriveList(host, drives = []) {
  const types = { partition: 'パーティションあり', removable: 'リムーバブル', network: 'ネットワーク', unmapped: '仮想・種類未確認' };
  host.innerHTML = drives.map((drive, index) => {
    const available = drive.total != null && drive.free != null;
    const used = available && drive.total > 0 ? Math.max(0, Math.min(100, 100 - drive.free / drive.total * 100)) : 0;
    const name = [drive.path, drive.label].filter(Boolean).join(' ') || `ドライブ${index + 1}`;
    return `<div class="bar-item"><span class="bar-label">${escapeHtml(name)}${types[drive.kind] ? ` <small>${types[drive.kind]}</small>` : ''}</span>`
      + `<span class="bar-value">${available ? `空き ${bytes(drive.free)} / ${bytes(drive.total)}（使用 ${percent(used, 0)}）` : '容量未取得'}</span>`
      + (available ? `<div class="bar-track"><div class="bar-fill" style="width:${used}%"></div></div>` : '')
      + '</div>';
  }).join('') || '<p class="muted">現在のドライブ容量を取得できませんでした。</p>';
}

export function createStorageView(state) {
  const reliabilityButton = byId('driveReliabilityButton');
  reliabilityButton.addEventListener('click', async () => {
    const result = byId('driveReliabilityResult');
    const number = (value, suffix = '') => Number.isFinite(value) ? `${value.toLocaleString('ja-JP')}${suffix}` : '—';
    reliabilityButton.disabled = true;
    result.textContent = '取得しています…';
    try {
      const { rows } = await postJson('/api/drive-reliability', {});
      const body = rows.map((row) => `<tr><th scope="row">${escapeHtml(row.model || '物理ディスク')}</th><td>${escapeHtml(row.media || '—')}</td>
        <td>${escapeHtml(row.health === 'Healthy' ? '正常' : row.health || '—')}</td>
        <td>${number(row.temperature, ' ℃')}</td><td>${number(row.wear, ' %')}</td><td>${number(row.powerOnHours, ' h')}</td>
        <td>${number(row.readErrors)} / ${number(row.writeErrors)}</td></tr>`).join('');
      result.innerHTML = body ? `<div class="table-wrap"><table><thead><tr><th>ドライブ</th><th>種類</th><th>状態</th><th>温度</th><th>消耗度</th><th>通電時間</th><th>読込 / 書込エラー</th></tr></thead><tbody>${body}</tbody></table></div>`
        : '<p>物理ディスクの情報を取得できませんでした。</p>';
    } catch (error) { result.textContent = error.message; }
    finally { reliabilityButton.disabled = false; }
  });
  const trend = byId('storageTrend');
  const trendDrive = byId('storageTrendDrive');
  const trendStatus = byId('storageTrendStatus');
  const trendChart = byId('storageTrendChart');
  let records = [];
  function drawTrend() {
    if (!trend.open || state.view !== 'storage') return;
    const rows = records.filter((row) => row.drive === trendDrive.value);
    trendChart.parentElement.hidden = rows.length < 2;
    if (rows.length < 2) {
      trendStatus.textContent = rows.length ? `最新の空き容量 ${bytes(rows[0].free)}。別の日に記録すると推移を表示できます。` : '保存した容量記録はありません。';
      return;
    }
    const latest = rows.at(-1);
    trendStatus.textContent = `最新 ${bytes(latest.free)} 空き / ${bytes(latest.total)} · ${rows.length}日分`;
    drawLineChart(trendChart, {
      points: rows.map((row) => ({ timestamp: row.stamp, free: row.free })),
      series: [{ key: 'free', label: '空き容量', color: '#4aa8ff' }], height: 160, xMode: 'time',
      gapMs: 1.6 * 86400000, formatValue: bytes, xLabel: (row) => dateTime(row.timestamp, { short: true }),
    });
  }
  function setTrend(rows) {
    records = rows;
    const previous = trendDrive.value;
    const drives = [...new Set(rows.map((row) => row.drive))].sort();
    trendDrive.replaceChildren(...drives.map((drive) => new Option(drive, drive)));
    trendDrive.disabled = !drives.length;
    if (drives.includes(previous)) trendDrive.value = previous;
    const ranking = drives.map((drive) => {
      const history = rows.filter((row) => row.drive === drive);
      if (history.length < 2 || history[0].total !== history.at(-1).total) return null;
      const first = history[0];
      const last = history.at(-1);
      return { drive, diff: first.free - last.free, from: first.day, to: last.day };
    }).filter(Boolean).sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
    byId('storageGrowth').innerHTML = ranking.length
      ? `<details class="saved-comparison"><summary>容量の増減</summary><div class="table-wrap"><table><thead><tr><th>ドライブ</th><th>使用量の増減</th><th>記録範囲</th></tr></thead><tbody>
        ${ranking.map((row) => `<tr><th scope="row">${escapeHtml(row.drive)}</th><td>${row.diff < 0 ? '−' : row.diff ? '+' : ''}${bytes(Math.abs(row.diff))}</td><td>${escapeHtml(row.from)} 〜 ${escapeHtml(row.to)}</td></tr>`).join('')}
        </tbody></table></div></details>` : '';
    drawTrend();
  }
  trendDrive.addEventListener('change', drawTrend);
  trend.addEventListener('toggle', async () => {
    if (!trend.open) return;
    try { setTrend((await getJson('/api/storage-history')).rows); }
    catch (error) { if (error.name !== 'AbortError') trendStatus.textContent = error.message; }
  });
  const recordStorage = byId('recordStorage');
  recordStorage.addEventListener('click', async () => {
    recordStorage.disabled = true;
    trendStatus.textContent = '容量を記録しています…';
    try {
      const data = await postJson('/api/storage-history', {});
      setTrend(data.rows);
      if (!data.saved) trendStatus.textContent = '記録できるドライブがありません。';
    } catch (error) { trendStatus.textContent = error.message; }
    finally { recordStorage.disabled = false; }
  });
  window.addEventListener('message', (event) => {
    const frame = byId('storageFrame');
    if (event.source !== frame.contentWindow || !frame.src) return;
    if (event.origin !== new URL(frame.src).origin || event.data?.type !== 'storage-height') return;
    byId('storageLoading').classList.add('hidden');
    frame.classList.remove('hidden');
    const height = Number(event.data.height);
    if (Number.isFinite(height) && height > 0) frame.style.height = `${Math.min(24000, Math.max(600, height + 8))}px`;
  });
  async function loadStatus() {
    try {
      const status = await getJson('/api/storage-status');
      renderDriveList(byId('storageCurrentDrives'), status.currentDrives);
      const scanning = status.scanState === 'scanning' || status.scanning;
      byId('storageState').textContent = scanning ? 'スキャン中' : status.scanState === 'error' ? 'スキャン失敗' : status.running ? '準備完了' : '待機中';
      byId('storageStateDetail').textContent = scanning
        ? `${status.scannedFiles || 0}ファイル・${duration(status.elapsedSeconds || 0)}経過 / ${bytes(status.scannedBytes || 0)}`
        : status.running ? 'ドライブかフォルダを選んでスキャンできます' : '保存済みの結果を表示しています';
      byId('storageLastScan').textContent = status.lastScanAt ? dateTime(status.lastScanAt) : '--';
      byId('storageLastScanDetail').textContent = status.rootPath ? `対象 ${status.rootPath}` : status.lastScanAt ? '保存済みのスキャン結果' : 'まだスキャンしていません';
      byId('storageCacheSize').textContent = status.lastScanBytes != null ? bytes(status.lastScanBytes) : '--';
      byId('storageCacheDetail').textContent = status.skipped ? `スキップした項目 ${status.skipped}` : '最後に完了したスキャンの合計';
      byId('storageDiff').textContent = status.deltaBytes == null ? '比較記録なし' : `${status.deltaBytes >= 0 ? '+' : '−'}${bytes(Math.abs(status.deltaBytes))}`;
      byId('storageDiffDetail').textContent = '同じ場所の前回スキャンとの差';
    } catch (error) {
      if (error.name === 'AbortError') return;
      byId('storageState').textContent = '確認できません';
      byId('storageStateDetail').textContent = error.message;
      renderDriveList(byId('storageCurrentDrives'));
    }
  }

  async function open(force = false) {
    // 容量マップはフォルダ名・パスを扱うため、PC側（書き込み可能な接続）でのみ開く
    if (state.access && state.access.canWrite === false) {
      byId('storageLocalOnly').classList.remove('hidden');
      byId('storageLoading').classList.add('hidden');
      byId('storageFrame').classList.add('hidden');
      state.storageStarted = false;
      return;
    }
    byId('storageLocalOnly').classList.add('hidden');
    if (state.storageStarted && !force) return;
    state.storageStarted = true;
    const frame = byId('storageFrame');
    const loading = byId('storageLoading');
    frame.classList.add('hidden');
    loading.classList.remove('hidden');
    loading.textContent = '容量画面を起動しています…';
    try {
      const result = await postJson('/api/open-storage', {});
      const ready = await waitForStorageServer(10);
      if (!ready) throw new Error('容量サーバーから応答がありません。「容量画面を再読込」で再試行できます。');
      const storageOrigin = new URL(result.url).origin;
      frame.onload = () => frame.contentWindow.postMessage({ type: 'dashboard-storage-init' }, storageOrigin);
      frame.src = `${storageOrigin}/?embedded=1&t=${Date.now()}`;
      const expectedUrl = frame.src;
      setTimeout(() => {
        if (frame.src !== expectedUrl || loading.classList.contains('hidden')) return;
        state.storageStarted = false;
        loading.textContent = '容量画面を読み込めませんでした。「容量画面を再読込」で再試行できます。';
      }, 10000);
      setTimeout(loadStatus, 800);
    } catch (error) {
      loading.textContent = `容量画面を開けませんでした: ${error.message}`;
      state.storageStarted = false;
    }
  }

  async function waitForStorageServer(seconds) {
    const deadline = Date.now() + seconds * 1000;
    while (Date.now() < deadline) {
      try {
        const status = await getJson('/api/storage-status');
        if (status.running) return true;
      } catch (error) { if (error.name === 'AbortError') throw error; }
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    return false;
  }

  async function reload() {
    state.storageStarted = false;
    await open(true);
    await loadStatus();
  }

  return { loadStatus, open, reload, drawTrend };
}

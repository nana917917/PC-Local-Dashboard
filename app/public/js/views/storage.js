// 容量画面: 既存の容量マップをそのまま使い、実行状態と最終スキャンだけを上部に要約する。

import { getJson, postJson } from '../api.js';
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
      byId('storageState').textContent = scanning ? 'スキャン中' : status.running ? '準備完了' : '待機中';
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
      frame.src = `${result.url}/?embedded=1&t=${Date.now()}`;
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

  return { loadStatus, open, reload };
}

// サーバーとのやり取り。エラーはサーバーが返す日本語メッセージをそのまま使う。

export function query(params = {}) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

let adminToken = '';
const requests = new Map();
export function setAdminToken(token) { adminToken = token || ''; }
export function cancelRequests() { for (const request of requests.values()) request.controller.abort('navigation'); requests.clear(); }
export async function getJson(path, params) {
  const url = `${path}${query(params)}`;
  if (requests.has(url)) return requests.get(url).promise;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort('timeout'), 12000);
  const promise = fetch(url, { cache: 'no-store', signal: controller.signal }).then(read).catch((error) => {
    if (controller.signal.aborted) {
      const canceled = new Error(controller.signal.reason === 'timeout' ? 'PCからの応答がありません' : '画面切替');
      canceled.name = controller.signal.reason === 'timeout' ? 'TimeoutError' : 'AbortError'; throw canceled;
    }
    throw error;
  }).finally(() => {
    clearTimeout(timer);
    if (requests.get(url)?.promise === promise) requests.delete(url);
  });
  requests.set(url, { controller, promise });
  return promise;
}

export async function postJson(path, body) {
  const response = await fetch(path, {
    method: 'POST',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'X-PC-Admin-Token': adminToken },
    body: JSON.stringify(body ?? {}),
  });
  return read(response);
}

async function read(response) {
  let payload = null;
  try {
    payload = await response.json();
  } catch (_) {
    payload = null;
  }
  if (!response.ok) {
    const error = new Error(payload?.error || `通信に失敗しました（HTTP ${response.status}）`);
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload;
}

export async function download(path, params) {
  if (path === '/api/backup/db' || path === '/api/backup/telemetry') {
    const response = await fetch(path, { headers: { 'X-PC-Admin-Token': adminToken }, cache: 'no-store' });
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'DBバックアップを取得できませんでした。');
    const url = URL.createObjectURL(await response.blob());
    const prefix = path === '/api/backup/telemetry' ? 'telemetry' : 'pc-power';
    const link = document.createElement('a'); link.href = url; link.download = `${prefix}-backup-${Date.now()}.db`; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000); return;
  }
  const link = document.createElement('a');
  link.href = `${path}${query(params)}`;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

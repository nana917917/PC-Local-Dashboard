import { getJson, postJson, query } from '../api.js';
import { bindInteractive, drawLineChart } from '../chart.js';
import { dateTime, escapeHtml } from '../format.js';

const byId = (id) => document.getElementById(id);
const charts = [
  { title: '推定電力', unit: ' W', series: [{ key: 'watts', label: '平均', color: '#4aa8ff' }, { key: 'peakWatts', label: '最大', color: '#ffb65b' }] },
  { title: '使用率', unit: '%', minimumMax: 100, series: [{ key: 'cpu', label: 'CPU', color: '#4aa8ff' }, { key: 'gpu', label: 'GPU', color: '#56e0a0' }, { key: 'ram', label: 'RAM', color: '#ffb65b' }] },
  { title: '部品電力（内部センサー）', unit: ' W', series: [{ key: 'cpuWatts', label: 'CPU電力', color: '#4aa8ff' }, { key: 'gpuWatts', label: 'GPU電力', color: '#56e0a0' }] },
  { title: '通信速度', unit: ' MB/s', series: [{ key: 'receive', label: '受信', color: '#4aa8ff' }, { key: 'send', label: '送信', color: '#56e0a0' }] },
  { title: 'ディスク転送速度', unit: ' MB/s', series: [{ key: 'read', label: '読込', color: '#4aa8ff' }, { key: 'write', label: '書込', color: '#ffb65b' }] },
  { title: '温度', unit: ' ℃', local: true, series: [{ key: 'cpuTemp', label: 'CPU温度', color: '#4aa8ff' }, { key: 'gpuTemp', label: 'GPU温度', color: '#ffb65b' }] },
  { title: 'クロック', unit: ' MHz', local: true, series: [{ key: 'cpuClock', label: 'CPU概算', color: '#4aa8ff' }, { key: 'gpuClock', label: 'GPU', color: '#56e0a0' }] },
  { title: 'Ping P95', unit: ' ms', local: true, series: [{ key: 'routerP95', label: 'ゲートウェイ', color: '#4aa8ff' }, { key: 'externalP95', label: '外部', color: '#ffb65b' }] },
  { title: 'Wi-Fi信号', unit: '%', minimumMax: 100, local: true, series: [{ key: 'signal', label: '信号強度', color: '#56e0a0' }] },
];
const metricGroups = {
  sensors: ['cpuTemp', 'gpuTemp', 'cpuClock', 'gpuClock', 'cpuFan', 'gpuFanPercent', 'gpuWatts'],
  wifi: ['signalPercent', 'bandGHz', 'receiveMbps', 'sendMbps'],
};
const activityLabels = { active: '操作あり', away: '無操作', locked: 'ロック' };

function addRecordings(series, recordings) {
  if (!recordings) return series;
  const first = Math.floor(series.start / series.stepMs) * series.stepMs;
  const points = new Map(series.points.map((point) => [point.timestamp, point]));
  for (let stamp = first; stamp < series.end; stamp += series.stepMs) {
    if (!points.has(stamp)) points.set(stamp, { timestamp: stamp });
  }
  const project = (rows, assign) => {
    for (const row of rows) {
      const stamp = Math.floor(row.stamp / series.stepMs) * series.stepMs;
      const target = points.get(stamp);
      if (target) assign(target, row);
    }
  };
  project(recordings.sensors, (point, row) => {
    for (const key of metricGroups.sensors) point[key] = row[key];
  });
  project(recordings.wifi, (point, row) => {
    for (const key of metricGroups.wifi) point[key] = row[key] ?? null;
    point.signal = row.signalPercent;
    point.wifiConnected = row.connected;
  });
  project(recordings.latency, (point, row) => {
    point.routerP95 = row.router.p95Ms;
    point.externalP95 = row.external.p95Ms;
    point.ping = row;
  });
  return { ...series, ...recordings, points: [...points.values()].sort((a, b) => a.timestamp - b.timestamp) };
}

function dateInput(timestamp) {
  const date = new Date(timestamp);
  return new Date(timestamp - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export function createAnalysisView(state) {
  const form = byId('analysisForm');
  const cursor = byId('analysisCursor');
  const result = byId('analysisResult');
  const status = byId('analysisStatus');
  const eventButton = byId('analysisLoadEvents');
  const eventList = byId('analysisEvents');
  const chartList = byId('analysisCharts');
  let data = null;
  let request = 0;
  let focusStamp = null;
  let selectedSpan = null;
  const context = byId('analysisActivity');
  const observeEvents = byId('observationEvents');
  const background = byId('analysisBackground');
  const inspectBackground = byId('inspectBackground');
  const strip = byId('analysisStateStrip');
  const views = charts.map((chart) => {
    const section = document.createElement('section');
    section.innerHTML = `<h3>${chart.title}</h3><div class="chart-wrap"><canvas height="155" role="img" aria-label="${chart.title}の推移"></canvas><div class="chart-crosshair hidden"></div><p class="analysis-empty" hidden>この時間帯の記録なし</p></div>`;
    chartList.append(section);
    const view = { chart, section, canvas: section.querySelector('canvas'), line: section.querySelector('.chart-crosshair'), empty: section.querySelector('.analysis-empty'), model: null };
    bindInteractive(view.canvas, { getModel: () => view.model, onInspect: (point) => selectStamp(point.timestamp) });
    return view;
  });

  function selectStamp(timestamp) {
    const first = data?.points[0];
    if (!first) return;
    const index = Math.max(0, Math.min(data.points.length - 1, Math.floor((timestamp - first.timestamp) / data.stepMs)));
    selectPoint(index);
  }

  function selectPoint(index) {
    const point = data?.points[index];
    if (!point) return;
    cursor.value = index;
    const time = dateTime(Math.max(data.start, point.timestamp));
    cursor.setAttribute('aria-valuetext', time);
    byId('analysisValues').innerHTML = `<div><dt>時刻</dt><dd>${dateTime(Math.max(data.start, point.timestamp), { short: true })}</dd></div>`
      + views.filter((view) => !view.section.hidden).flatMap(({ chart }) => chart.series.map(({ key, label }) => {
        const value = Number.isFinite(point[key]) ? `${point[key].toFixed(1)}${chart.unit}` : '—';
        return `<div><dt>${key === 'watts' || key === 'peakWatts' ? '電力 ' : ''}${label}</dt><dd>${value}</dd></div>`;
      })).join('');
    context.hidden = !data.spans?.length && !point.ping && point.wifiConnected == null && point.cpuFan == null && point.gpuFanPercent == null;
    const span = data.spans?.find((span) => span.start <= point.timestamp && point.timestamp < span.end) || null;
    if (selectedSpan !== span) background.textContent = '';
    selectedSpan = span;
    inspectBackground.hidden = !span || span.state === 'active';
    const text = [span ? `${activityLabels[span.state]}${span.app ? ` · ${span.app}` : ''}` : data.spans?.length ? '操作状態の記録なし' : null];
    if (point.ping) {
      const pingText = (target) => `中央値 ${target.medianMs ?? '—'} ms / P95 ${target.p95Ms ?? '—'} ms / 損失 ${target.lossPercent ?? '—'}% / ジッター ${target.jitterMs?.toFixed(1) ?? '—'} ms`;
      text.push(`ゲートウェイ ${pingText(point.ping.router)}`, `外部 ${pingText(point.ping.external)}`);
    }
    if (point.wifiConnected != null) text.push(point.wifiConnected
      ? `Wi-Fi ${point.bandGHz ?? '—'} GHz · リンク 受信 ${point.receiveMbps ?? '—'} / 送信 ${point.sendMbps ?? '—'} Mbps` : 'Wi-Fi 切断');
    if (point.cpuFan != null || point.gpuFanPercent != null) text.push(`ファン CPU ${point.cpuFan ?? '—'} rpm · GPU指令値 ${point.gpuFanPercent ?? '—'}%`);
    context.textContent = text.filter(Boolean).join(' ｜ ');
    for (const view of views) {
      if (!view.model) continue;
      view.line.style.left = `${view.model.xPositions[index]}px`;
      view.line.style.top = `${view.model.area.top}px`;
      view.line.style.height = `${view.model.area.plotHeight}px`;
      view.line.classList.remove('hidden');
    }
  }

  function draw() {
    if (!data || result.hidden || state.view !== 'analysis') return;
    for (const view of views) {
      const { chart } = view;
      view.section.hidden = Boolean(chart.local && (!state.access?.canWrite
        || !data.points.some((point) => chart.series.some(({ key }) => Number.isFinite(point[key])))));
      if (view.section.hidden) { view.model = null; continue; }
      view.canvas.hidden = false;
      view.model = drawLineChart(view.canvas, {
        points: data.points, series: chart.series, height: 155, xMode: 'time',
        minimumMax: chart.minimumMax || .1,
        xLabel: (point) => dateTime(point.timestamp, { short: true }),
        formatValue: (value) => `${Number(value.toPrecision(3))}${chart.unit}`,
      });
      view.canvas.hidden = !view.model;
      view.empty.hidden = Boolean(view.model);
      view.line.classList.add('hidden');
    }
    selectPoint(Number(cursor.value));
  }

  function preset(minutes) {
    const end = Date.now();
    byId('analysisStart').value = dateInput(end - minutes * 60000);
    byId('analysisEnd').value = dateInput(end);
    for (const button of form.querySelectorAll('[data-analysis-minutes]')) {
      button.classList.toggle('active', Number(button.dataset.analysisMinutes) === minutes);
    }
    form.requestSubmit();
  }
  for (const button of form.querySelectorAll('[data-analysis-minutes]')) {
    button.addEventListener('click', () => preset(Number(button.dataset.analysisMinutes)));
  }
  for (const id of ['analysisStart', 'analysisEnd']) {
    byId(id).addEventListener('change', () => form.querySelector('[data-analysis-minutes].active')?.classList.remove('active'));
  }

  function open() {
    if (!byId('analysisEnd').value) preset(180);
    else if (data) draw();
    else form.requestSubmit();
  }

  function inspect(start, end) {
    focusStamp = start;
    data = null;
    byId('analysisStart').value = dateInput(start - 5 * 60000);
    byId('analysisEnd').value = dateInput(Math.min(Date.now(), end + 5 * 60000));
    form.querySelector('[data-analysis-minutes].active')?.classList.remove('active');
  }
  cursor.addEventListener('input', () => selectPoint(Number(cursor.value)));

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const params = { start: new Date(byId('analysisStart').value).getTime(), end: new Date(byId('analysisEnd').value).getTime() };
    const current = ++request;
    result.hidden = true;
    eventButton.hidden = true;
    eventList.textContent = '';
    status.textContent = '集計しています…';
    try {
      const [next, recordings] = await Promise.all([
        getJson('/api/analysis', params),
        state.access?.canWrite ? getJson('/api/observations', params).catch(() => null) : null,
      ]);
      if (current !== request) return;
      data = addRecordings(next, recordings);
      selectedSpan = null;
      background.textContent = '';
      const latest = data.points.findLastIndex((point) => Object.entries(point).some(([key, value]) => key !== 'timestamp' && Number.isFinite(value)));
      const hasActivity = Boolean(data.spans?.length);
      status.textContent = latest >= 0
        ? `${data.stepMs < 60000 ? `${data.stepMs / 1000}秒` : `${data.stepMs / 60000}分`}ごとの集計。グラフかスライダーで同じ時刻を確認できます。`
        : hasActivity ? '操作状態のタイムラインを表示しています。' : 'この時間帯にグラフ用の記録がありません。';
      cursor.max = Math.max(0, data.points.length - 1);
      cursor.value = latest >= 0 ? latest : Math.max(0, data.points.length - 1);
      result.hidden = latest < 0 && !state.access?.canWrite;
      chartList.hidden = latest < 0;
      cursor.parentElement.hidden = latest < 0 && !hasActivity;
      byId('analysisValues').hidden = latest < 0 && !hasActivity;
      eventButton.hidden = !state.access?.canWrite;
      strip.hidden = !hasActivity;
      byId('analysisStateLegend').hidden = !hasActivity;
      const total = data.end - data.start;
      strip.innerHTML = (data.spans || []).slice(-280).map((span) => {
        const left = 100 * (span.start - data.start) / total;
        const width = 100 * (span.end - span.start) / total;
        const label = `${activityLabels[span.state]} ${dateTime(span.start, { short: true })}`;
        return `<button type="button" class="${span.state}" data-span="${span.start}" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}" style="left:${left}%;width:${width}%"></button>`;
      }).join('');
      const events = recordings?.events || [];
      const inventory = recordings?.inventory || [];
      const disks = recordings?.diskHealth?.at(-1)?.disks || [];
      const ping = Object.entries(recordings?.latencyTotals || {}).filter(([, row]) => row.sent).map(([target, row]) =>
        `<li>${target === 'router' ? 'ゲートウェイ' : '外部'} · 応答 ${row.received}/${row.sent} · 損失 ${row.lossPercent.toFixed(1)}% · 中央値 ${row.medianMs ?? '—'} ms · P95 ${row.p95Ms ?? '—'} ms</li>`);
      observeEvents.innerHTML = (ping.length ? `<details class="saved-comparison"><summary>期間内の定期Ping</summary><ul>${ping.join('')}</ul><p>個別の測定結果が残っている記録を集計しています。</p></details>` : '')
        + (events.length ? `<h3>観測された変化</h3>${events.map((entry) =>
        `<button type="button" class="event-row" data-stamp="${entry.stamp}"><time>${dateTime(entry.stamp, { short: true })}</time> ${escapeHtml(entry.label)}</button>`).join('')}` : '')
        + (inventory.length ? `<details class="saved-comparison"><summary>PC構成の記録</summary><ul>${inventory.map((row) => `<li>
          ${dateTime(row.stamp)} · ${escapeHtml(row.cpu.join(' / '))} · メモリ ${(row.memory / 1024 ** 3).toFixed(1)} GiB · 電源プラン ${escapeHtml(row.powerPlan)}
          <br>${row.gpu.map((gpu) => escapeHtml(`${gpu.Name} · ${gpu.DriverVersion} · ${gpu.CurrentHorizontalResolution ?? '—'}×${gpu.CurrentVerticalResolution ?? '—'} @ ${gpu.CurrentRefreshRate ?? '—'} Hz`)).join('<br>')}</li>`).join('')}</ul></details>` : '')
        + (disks.length ? `<details class="saved-comparison"><summary>期間内の最新ディスク状態</summary><ul>${disks.map((disk) =>
          `<li>${escapeHtml(disk.model || '物理ディスク')} · ${escapeHtml(disk.health || '不明')} · 温度 ${disk.temperature ?? '—'} ℃ · 消耗度 ${disk.wear ?? '—'}%</li>`).join('')}</ul></details>` : '');
      draw();
      if (focusStamp != null) {
        selectStamp(focusStamp);
        focusStamp = null;
      }
    } catch (error) {
      if (current !== request) return;
      status.textContent = error.name === 'AbortError' ? '表示を押すと集計を再開できます。' : error.message;
    }
  });
  strip.addEventListener('click', (event) => {
    const button = event.target.closest('[data-span]');
    if (button) {
      const stamp = Number(button.dataset.span);
      const span = data.spans.find((row) => row.start === stamp);
      if (span) {
        selectStamp(stamp);
        selectedSpan = span;
        context.hidden = false;
        context.textContent = `${activityLabels[span.state]}${span.app ? ` · ${span.app}` : ''}`;
        inspectBackground.hidden = span.state === 'active';
      }
    }
  });

  eventButton.addEventListener('click', async () => {
    if (!data) return;
    const current = request;
    eventButton.disabled = true;
    eventList.textContent = 'Windowsイベントを取得しています…';
    try {
      const { events, available, truncated } = await postJson(`/api/windows-events${query({ start: data.start, end: data.end })}`, {});
      if (current !== request) return;
      eventList.innerHTML = '<h3>Windowsイベント</h3>' + (available
        ? events.map(({ timestamp, label }) => `<button type="button" class="event-row" data-stamp="${timestamp}"><time>${dateTime(timestamp)}</time> ${escapeHtml(label)}</button>`).join('') || '<p>この時間帯の対象イベントはありません。</p>'
        : '<p>Windowsイベントを取得できませんでした。</p>');
      if (truncated) eventList.insertAdjacentHTML('beforeend', '<p>最新の100件を表示しています。</p>');
    } catch (error) {
      if (current === request) eventList.textContent = error.message;
    } finally {
      eventButton.disabled = false;
    }
  });
  eventList.addEventListener('click', (event) => {
    const button = event.target.closest('[data-stamp]');
    if (button) selectStamp(Number(button.dataset.stamp));
  });
  observeEvents.addEventListener('click', (event) => {
    const button = event.target.closest('[data-stamp]');
    if (button) selectStamp(Number(button.dataset.stamp));
  });
  inspectBackground.addEventListener('click', async () => {
    const span = selectedSpan;
    if (!span || span.state === 'active') return;
    background.textContent = 'WattSealのアプリ記録を集計中…';
    const end = Math.min(span.end, span.start + 86400000);
    try {
      const { apps, limited } = await getJson('/api/background-apps', { start: span.start, end });
      if (selectedSpan !== span) return;
      background.textContent = apps.length
        ? `この区間に記録された処理（電力推定順）　${apps.map((app) => app.name).join('、')}${limited || end < span.end ? '（一部）' : ''}`
        : 'この区間にアプリの記録がありません。';
    } catch (error) {
      if (selectedSpan === span && error.name !== 'AbortError') background.textContent = error.message;
    }
  });
  return { draw, open, inspect };
}

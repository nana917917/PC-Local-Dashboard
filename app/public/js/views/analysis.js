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
];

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
  const views = charts.map((chart) => {
    const section = document.createElement('section');
    section.innerHTML = `<h3>${chart.title}</h3><div class="chart-wrap"><canvas height="155" role="img" aria-label="${chart.title}の推移"></canvas><div class="chart-crosshair hidden"></div><p class="analysis-empty" hidden>この時間帯の記録なし</p></div>`;
    chartList.append(section);
    const view = { chart, canvas: section.querySelector('canvas'), line: section.querySelector('.chart-crosshair'), empty: section.querySelector('.analysis-empty'), model: null };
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
      + charts.flatMap((chart) => chart.series.map(({ key, label }) => {
        const value = Number.isFinite(point[key]) ? `${point[key].toFixed(1)}${chart.unit}` : '—';
        return `<div><dt>${key === 'watts' || key === 'peakWatts' ? '電力 ' : ''}${label}</dt><dd>${value}</dd></div>`;
      })).join('');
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
      const next = await getJson('/api/analysis', params);
      if (current !== request) return;
      data = next;
      const latest = data.points.findLastIndex((point) => Object.entries(point).some(([key, value]) => key !== 'timestamp' && Number.isFinite(value)));
      status.textContent = latest >= 0
        ? `${data.stepMs < 60000 ? `${data.stepMs / 1000}秒` : `${data.stepMs / 60000}分`}ごとの集計。グラフかスライダーで同じ時刻を確認できます。`
        : 'この時間帯には分析に使える1秒記録がありません。';
      cursor.max = Math.max(0, data.points.length - 1);
      cursor.value = Math.max(0, latest);
      result.hidden = latest < 0 && !state.access?.canWrite;
      chartList.hidden = latest < 0;
      cursor.parentElement.hidden = latest < 0;
      byId('analysisValues').hidden = latest < 0;
      eventButton.hidden = !state.access?.canWrite;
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
  return { draw, open, inspect };
}

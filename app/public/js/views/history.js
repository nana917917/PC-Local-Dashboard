// 履歴・料金画面: 期間に連動したグラフ・比較・数値表・気づきをまとめる。

import { bindInteractive, drawBarChart, drawHeatmap, drawLineChart, drawProfileChart } from '../chart.js';
import { getJson, postJson } from '../api.js';
import {
  bucketLabel, dateTime, duration, energy, escapeHtml, granularityLabel, integer, money, percent, qualityClass, qualityLabel, signed, watts, yen,
} from '../format.js';

const byId = (id) => document.getElementById(id);
const TABLE_LIMIT = 200;

function comparisonMarkup(data) {
  const period = ({ activeSeconds, averageWatts, kwh, cost, coveragePercent, resolution }) => `<td>${activeSeconds ? duration(activeSeconds) : '—'}</td>
    <td>${percent(coveragePercent)}${resolution !== 'second' ? '（時間平均を含む）' : ''}</td>
    <td>${activeSeconds ? `${watts(averageWatts)} W` : '—'}</td><td>${activeSeconds ? energy(kwh) : '—'}</td><td>${activeSeconds ? `約${money(cost)}円` : '—'}</td>`;
  const difference = data.comparable && data.sameLength
    ? `B − A　平均電力 ${signed(data.after.averageWatts - data.before.averageWatts, 1, ' W')}、料金 ${signed(data.after.cost - data.before.cost, 1, '円')}`
    : [data.reason, data.sameLength ? null : '期間の長さが異なります。'].filter(Boolean).join(' ');
  return `<div class="table-wrap"><table><thead><tr><th>期間</th><th>記録時間</th><th>記録率</th><th>平均電力</th><th>電力量</th><th>推定料金</th></tr></thead>
    <tbody><tr><th scope="row">A</th>${period(data.before)}</tr><tr><th scope="row">B</th>${period(data.after)}</tr></tbody></table></div><p>${escapeHtml(difference)}</p>`;
}

export function createHistoryView(state, inspectPowerEvent) {
  byId('eventList').addEventListener('click', (event) => {
    const button = event.target.closest('[data-inspect-start]');
    if (button) inspectPowerEvent(Number(button.dataset.inspectStart), Number(button.dataset.inspectEnd));
  });
  const stats = byId('sampleStatsButton');
  const sampleResult = byId('sampleStatsResult');
  stats.addEventListener('click', async () => {
    const history = state.history;
    if (!history) return;
    const params = { range: state.range, from: state.customFrom, to: state.customTo };
    stats.disabled = true;
    sampleResult.textContent = '集計中…';
    try {
      const data = await getJson('/api/power-statistics', params);
      if (state.history !== history) return;
      sampleResult.textContent = data.samples
        ? `1秒値 ${integer(data.samples)}件 · 中央値 ${watts(data.medianWatts)} W · P95 ${watts(data.p95Watts)} W`
        : '対象期間に1秒記録がありません。';
    } catch (error) {
      if (state.history === history) sampleResult.textContent = error.name === 'AbortError' ? '' : error.message;
    } finally {
      stats.disabled = false;
    }
  });
  byId('historyCopy').addEventListener('click', async () => {
    const note = byId('historySelection');
    if (!state.historyModel) { note.textContent = 'コピーできるグラフがありません。'; return; }
    if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
      note.textContent = 'この接続では画像のクリップボード操作が使えません。';
      return;
    }
    const png = new Promise((resolve, reject) => byId('historyChart').toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('PNGの生成に失敗しました。'));
    }));
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
      note.textContent = 'グラフをコピーしました。';
    } catch {
      note.textContent = 'クリップボードにコピーできませんでした。';
    }
  });
  const savings = byId('savingsForm');
  savings.addEventListener('submit', (event) => {
    event.preventDefault();
    const input = new FormData(savings);
    const monthlyKwh = Number(input.get('watts')) * Number(input.get('hours')) * Number(input.get('days')) / 1000;
    const rate = state.history?.config?.electricityRate ?? state.config?.electricityRate;
    byId('savingsResult').textContent = rate == null ? '電力単価を取得できませんでした。'
      : `月あたり ${energy(monthlyKwh)}・約${money(monthlyKwh * rate)}円。12か月続けた場合は約${money(monthlyKwh * rate * 12)}円。`;
  });
  const experiment = byId('experimentForm');
  let comparisonRequest = 0;
  experiment.addEventListener('submit', async (event) => {
    event.preventDefault();
    const current = ++comparisonRequest;
    const host = byId('experimentResult');
    host.textContent = '集計しています…';
    try {
      const data = await getJson('/api/energy-comparison', Object.fromEntries(new FormData(experiment)));
      if (current !== comparisonRequest) return;
      host.innerHTML = comparisonMarkup(data);
    } catch (error) {
      if (current === comparisonRequest) host.textContent = error.name === 'AbortError' ? '比較ボタンで再開できます。' : error.message;
    }
  });
  const saved = byId('savedExperiments');
  const savedRows = byId('savedExperimentRows');
  async function loadSaved() {
    try {
      const { experiments } = await getJson('/api/experiments');
      savedRows.innerHTML = experiments.map(({ id, stamp, note, periods, result, profiles }) => `<details class="saved-comparison">
        <summary>${escapeHtml(note)} · ${dateTime(stamp, { short: true })}</summary>
        <p>A ${escapeHtml(periods.beforeFrom)} 〜 ${escapeHtml(periods.beforeTo)}<br>B ${escapeHtml(periods.afterFrom)} 〜 ${escapeHtml(periods.afterTo)}</p>
        ${comparisonMarkup(result)}
        <ul>${profiles.map((p) => `<li>${p.effectiveAt ? dateTime(p.effectiveAt) : '初期条件'} · ${money(p.electricityRate)}円/kWh · センサー倍率 ${p.sensorFactor} · 校正 ${p.wallCalibration} · 固定 ${p.baseWatts + p.monitorWatts} W
          ${p.offPeakRate != null ? ` · ${p.offPeakFrom}時〜${p.offPeakTo}時 ${money(p.offPeakRate)}円/kWh` : ''}</li>`).join('')}</ul>
        <button type="button" data-remove-experiment="${id}">このメモを削除</button></details>`).join('') || '<p>保存した比較はありません。</p>';
    } catch (error) {
      if (error.name !== 'AbortError') savedRows.textContent = error.message;
    }
  }
  saved.addEventListener('toggle', () => { if (saved.open) loadSaved(); });
  savedRows.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-remove-experiment]');
    if (!button || !confirm('この比較メモを削除しますか？')) return;
    try {
      await postJson('/api/experiments/remove', { id: Number(button.dataset.removeExperiment) });
      await loadSaved();
    } catch (error) { byId('experimentSaveStatus').textContent = error.message; }
  });
  const save = byId('experimentSave');
  save.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!experiment.reportValidity()) return;
    const status = byId('experimentSaveStatus');
    const button = save.querySelector('button');
    button.disabled = true;
    try {
      const savedItem = await postJson('/api/experiments', { periods: Object.fromEntries(new FormData(experiment)), note: new FormData(save).get('note') });
      byId('experimentResult').innerHTML = comparisonMarkup(savedItem.result);
      status.textContent = '比較とメモを保存しました。';
      save.reset();
      if (saved.open) await loadSaved();
      else saved.open = true;
    } catch (error) { status.textContent = error.message; }
    finally { button.disabled = false; }
  });
  for (const [id, factor] of [['historyZoomIn', .5], ['historyZoomOut', 2], ['historyZoomReset', 0]]) {
    byId(id).addEventListener('click', () => {
      if (!state.history) return;
      state.historyWindow = factor ? Math.max(4, Math.round((state.historyWindow || state.history.buckets.length) * factor)) : 0;
      renderChart(state.history); renderTable(state.history);
    });
  }
  bindInteractive(byId('historyChart'), {
    crosshair: byId('historyCrosshair'),
    tooltip: byId('historyTooltip'),
    getModel: () => state.historyModel,
    onInspect: (bucket) => {
      for (const row of byId('historyRows').rows) row.classList.toggle('selected', row.dataset.stamp === String(bucket.timestamp));
      byId('historySelection').textContent = `${bucketLabel(bucket.timestamp, state.history?.granularity)} · ${bucket.missing ? '記録なし' : `平均 ${watts(bucket.averageWatts)} W · 約${money(bucket.cost)}円`}`;
    },
    format: (bucket) => {
      if (!bucket) return '';
      const lines = [`<strong>${bucketLabel(bucket.timestamp, bucket.granularity)}</strong>`];
      if (bucket.missing) {
        lines.push('<small>この区間は記録がありません（0Wではありません）</small>');
        return lines.join('');
      }
      lines.push(`<small>平均 ${watts(bucket.averageWatts)} W・最大 ${watts(bucket.maxWatts)} W・最小 ${watts(bucket.minWatts)} W</small>`);
      lines.push(`<small>${energy(bucket.kwh)}・約${yen(bucket.cost)}・使用 ${duration(bucket.activeSeconds)}</small>`);
      if (bucket.previousCost != null) {
        lines.push(`<small>直前の同期間: 約${yen(bucket.previousCost)}（${signed(bucket.cost - bucket.previousCost, 1, '円')}）</small>`);
      }
      lines.push(`<small>品質: ${qualityLabel(bucket)}</small>`);
      return lines.join('');
    },
  });

  async function load() {
    const token = state.loadToken;
    sampleResult.textContent = '';
    byId('granularityNote').textContent = '集計中…';
    if (!state.history) {
      byId('historyRows').innerHTML = '<tr><td colspan="8" class="muted">読み込み中…</td></tr>';
      byId('comparisonBody').innerHTML = '<p class="muted">読み込み中…</p>';
      byId('historyChartEmpty').classList.remove('hidden');
      byId('historyChartEmpty').textContent = '読み込み中…';
    }
    const params = { range: state.range, granularity: state.granularityOverride || 'auto' };
    if (state.range === 'custom') {
      params.from = state.customFrom;
      params.to = state.customTo;
    }
    const [history, breakdown] = await Promise.all([
      getJson('/api/history', params),
      getJson('/api/breakdown', params).catch(() => null),
    ]);
    if (token !== state.loadToken) return;
    state.historyWindow = 0;
    state.history = history;
    render(state.history);
    if (breakdown) renderBreakdown(breakdown);
  }

  function showError(error) {
    if (error.name === 'AbortError') return;
    byId('granularityNote').textContent = '期間の読み込みに失敗しました。';
    if (state.history) return;
    byId('historyRows').innerHTML = '<tr><td colspan="8">電力履歴を取得できませんでした。</td></tr>';
    byId('historyChartEmpty').textContent = '電力履歴を取得できませんでした。';
    byId('comparisonBody').textContent = '比較に必要な記録を取得できませんでした。';
  }

  function renderBreakdown(data) {
    const components = data.components || [];
    byId('componentList').innerHTML = components.length ? components.map((item) => `
      <div class="bar-item">
        <span class="bar-label">${escapeHtml(item.label)}</span>
        <span class="bar-value">${percent(item.percent)}・約${yen(item.cost)}</span>
        <div class="bar-track"><div class="bar-fill" style="width:${Math.max(1, Math.min(100, item.percent))}%"></div></div>
      </div>`).join('') : '<p class="muted">この期間の部品データがありません。</p>';
    byId('componentNote').textContent = data.componentNote || '';

    const categories = data.categories || [];
    byId('categoryList').innerHTML = categories.length ? categories.map((item) => `
      <div class="bar-item">
        <span class="bar-label">${escapeHtml(item.label || item.key)}</span>
        <span class="bar-value">${percent(item.share)}・約${yen(item.cost)}（${integer(item.apps)}アプリ）</span>
        <div class="bar-track"><div class="bar-fill" style="width:${Math.max(1, Math.min(100, item.share))}%"></div></div>
      </div>`).join('') : '<p class="muted">分類できるアプリ記録がありません。</p>';

    const apps = (data.applications || []).slice(0, 40);
    const categoryLabels = new Map((data.categoryDefinitions || []).map((item) => [item.key, item.label]));
    byId('applicationRows').innerHTML = apps.length ? apps.map((app) => `
      <tr>
        <td class="app-name" title="${escapeHtml(app.name)}">${escapeHtml(app.name)}</td>
        <td>${percent(app.share)}</td>
        <td>${Number(app.kwh || 0).toFixed(4)}</td>
        <td>${yen(app.cost)}</td>
        <td>${escapeHtml(categoryLabels.get(app.category) || app.category)}</td>
      </tr>`).join('') : '<tr><td colspan="5" class="muted">アプリ記録がありません。</td></tr>';

    const coverage = data.applicationCoverage;
    const windowNote = data.applicationWindow?.rows
      ? `アプリ別記録: ${coverage?.first ? dateTime(coverage.first, { short: true }) : '--'}〜${coverage?.last ? dateTime(coverage.last, { short: true }) : '--'}の${integer(coverage?.rows)}件${coverage?.step > 1 ? `（${coverage.step}件に1件を使用）` : ''}`
      : 'アプリ別の記録がありません';
    byId('applicationNote').textContent = `${data.applicationNote || ''} ${windowNote}`;
    byId('breakdownSummary').textContent = apps.length ? `部品 ${components.length}件・アプリ ${integer(data.applications.length)}件` : 'データ不足';
  }

  function render(data) {
    state.history = data;
    const totals = data.totals || {};
    const quality = data.quality || {};
    const unit = data.config?.displayUnit || 'kwh';

    byId('granularityNote').textContent = `${data.label}・${granularityLabel(data.granularity)}${data.truncated ? '（区間が多いため一部のみ表示）' : ''}`;
    byId('historyChartNote').textContent = data.estimatedNotice || '';
    byId('kpiCost').textContent = `約${money(totals.cost)}円`;
    byId('kpiKwh').textContent = energy(totals.kwh, unit);
    byId('kpiWatts').textContent = totals.activeSeconds ? `${watts(totals.averageWatts)} W` : '—';
    byId('kpiWattsDetail').textContent = totals.maxWattsPartial
      ? `最大 ${watts(totals.maxWatts)} W・最小 ${watts(totals.minWatts)} W（1秒記録のある区間のみ。1時間平均しかない区間は最大・最小を出しません）`
      : `最大 ${watts(totals.maxWatts)} W・最小 ${watts(totals.minWatts)} W`;
    if (data.powerPercentiles?.p95Watts != null) {
      byId('kpiWattsDetail').textContent += `。区間平均の中央値 ${watts(data.powerPercentiles.medianWatts)} W・P95 ${watts(data.powerPercentiles.p95Watts)} W`;
    }
    byId('kpiActive').textContent = duration(totals.activeSeconds);
    byId('kpiActiveDetail').textContent = totals.activeSecondsEstimated ? '1時間平均を含む概算' : '記録があった時間の合計';
    byId('kpiSamples').textContent = integer(quality.samples);
    byId('kpiSamplesDetail').textContent = `区間 ${integer(totals.bucketCount)}・記録のある区間 ${integer(totals.bucketCount - totals.missingBuckets)}`;
    byId('kpiMissing').textContent = duration(quality.missingSeconds);
    byId('kpiMissingDetail').textContent = `予定 ${duration(quality.expectedSeconds)} のうち`;
    byId('kpiQuality').textContent = percent(quality.coveragePercent);
    byId('kpiQualityDetail').textContent = quality.rollupBuckets > 0
      ? `1時間平均の区間 ${integer(quality.rollupBuckets)}件を含む`
      : `欠損区間 ${integer(quality.missingBuckets)}件`;
    byId('historyBrief').textContent = `平均 ${watts(totals.averageWatts)} W · 最大 ${watts(totals.maxWatts)} W · 使用 ${duration(totals.activeSeconds)}${data.comparison?.comparable ? ` · 前期間より料金 ${signed(data.comparison.diffCost, 1, '円')}` : ' · 比較できる記録が不足しています'}`;

    renderComparison(data);
    renderChart(data);
    renderTable(data);
    renderInsights(data);
  }

  function renderChart(data) {
    const metric = state.metric;
    const allBuckets = data.buckets || [];
    const buckets = state.historyWindow ? allBuckets.slice(-state.historyWindow) : allBuckets;
    const compare = state.compare;
    const points = metric === 'cumulative' ? toCumulative(buckets, compare) : buckets;
    const overlayKey = compare === 'yearAgo' ? 'yearAgoAverageWatts' : 'previousAverageWatts';
    const overlayCostKey = compare === 'yearAgo' ? 'yearAgoCost' : 'previousCost';
    const overlayKwhKey = compare === 'yearAgo' ? 'yearAgoKwh' : 'previousKwh';
    const overlayLabel = compare === 'yearAgo' ? (data.yearAgo?.label || '前年同期間') : (data.previous?.label || '直前の同期間');
    const canCompare = Boolean(compare) && (compare === 'yearAgo' ? data.yearAgoComparison?.comparable : data.comparison?.comparable);
    let model = null;

    const title = metric === 'watts' ? `${data.label}の平均電力`
      : metric === 'kwh' ? `${data.label}の電力量`
        : metric === 'cost' ? `${data.label}の推定料金`
          : `${data.label}の累積推定料金`;
    byId('historyChartTitle').textContent = title;
    byId('comparePrevious').disabled = !data.comparison?.comparable;
    byId('compareYearAgo').disabled = !data.yearAgoComparison?.comparable;

    if (metric === 'watts') {
      const series = [{ key: 'averageWatts', label: '平均W（推定）', color: '#4aa8ff' }, { key: 'maxWatts', label: '最大W', color: '#ffb65b', dashed: true }];
      if (compare && canCompare) series.push({ key: overlayKey, label: overlayLabel, color: '#8f7dff', dashed: true });
      model = drawLineChart(byId('historyChart'), {
        points,
        series,
        height: 320,
        minimumMax: 50,
        fill: 'rgba(74,168,255,.18)',
        gapMs: bucketGapMs(data),
        formatValue: (value) => `${Math.round(value)}W`,
        xLabel: (bucket) => axisLabel(bucket, data.granularity),
      });
    } else if (metric === 'kwh') {
      model = drawBarChart(byId('historyChart'), {
        points,
        height: 320,
        valueOf: (bucket) => bucket.kwh,
        formatValue: (value) => `${value < 1 ? value.toFixed(2) : Math.round(value)}`,
        xLabel: (bucket) => axisLabel(bucket, data.granularity),
      });
    } else if (metric === 'cost') {
      model = drawBarChart(byId('historyChart'), {
        points,
        height: 320,
        valueOf: (bucket) => bucket.cost,
        formatValue: (value) => `${Math.round(value)}円`,
        xLabel: (bucket) => axisLabel(bucket, data.granularity),
      });
    } else {
      const series = [{ key: 'cumulativeCost', label: '累積（推定）', color: '#56e0a0' }];
      if (compare && canCompare) series.push({ key: 'cumulativePreviousCost', label: overlayLabel, color: '#8f7dff', dashed: true });
      model = drawLineChart(byId('historyChart'), {
        points,
        series,
        height: 320,
        minimumMax: 1,
        step: true,
        fill: 'rgba(86,224,160,.18)',
        gapMs: bucketGapMs(data),
        formatValue: (value) => `${Math.round(value)}円`,
        xLabel: (bucket) => axisLabel(bucket, data.granularity),
      });
    }

    state.historyModel = model;
    byId('historyChartEmpty').classList.toggle('hidden', Boolean(model));
    if (!model) byId('historyChartEmpty').textContent = 'この期間の記録はありません。';
    const clippedNote = model?.clipped ? ` 突出した最大値（${watts(model.highest)} W）はグラフの上限を超えるため切り取って表示しています。値は表とツールチップで確認できます。` : '';
    byId('historyChartNote').textContent = (metric === 'cumulative'
      ? '選択期間の先頭を0円として積み上げています。記録がない時間は横ばいになります。'
      : `${data.estimatedNotice || ''}${canCompare ? ` ${overlayLabel}を破線で重ねています。` : ''}`) + clippedNote;
    // 使わないキーへの参照を避けるため、比較用の値を保持しておく
    state.historyExtra = { overlayCostKey, overlayKwhKey };
  }

  function bucketGapMs(data) {
    const base = { minute: 60000, hour: 3600000, day: 86400000, month: 32 * 86400000 }[data.granularity] || 3600000;
    return base * 2.5;
  }

  function axisLabel(bucket, granularity) {
    const date = new Date(Number(bucket.timestamp));
    if (granularity === 'month') return `${date.getFullYear()}/${date.getMonth() + 1}`;
    if (granularity === 'day') return `${date.getMonth() + 1}/${date.getDate()}`;
    if (granularity === 'minute') return date.toTimeString().slice(0, 5);
    return `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, '0')}時`;
  }

  function toCumulative(buckets, compare) {
    let cost = 0;
    let previous = 0;
    const previousKey = compare === 'yearAgo' ? 'yearAgoCost' : 'previousCost';
    return buckets.map((bucket) => {
      if (!bucket.missing) cost += Number(bucket.cost || 0);
      if (bucket[previousKey] != null) previous += Number(bucket[previousKey]);
      return { ...bucket, cumulativeCost: cost, cumulativePreviousCost: compare ? previous : null };
    });
  }

  function renderComparison(data) {
    const body = byId('comparisonBody');
    const status = byId('comparisonStatus');
    const comparison = data.comparison || {};
    const yearAgo = data.yearAgoComparison || {};
    const rows = [];
    for (const [item, label] of [[comparison, '直前の同期間'], [yearAgo, '前年同期間']]) {
      if (!item || item.status === 'no-previous-period') continue;
      if (!item.comparable) {
        rows.push(`<div class="compare-reason"><strong>${escapeHtml(item.label || label)}</strong>: ${escapeHtml(item.reason || '比較できません')}</div>`);
        continue;
      }
      const cls = item.percentCost > 0 ? 'trend-up' : item.percentCost < 0 ? 'trend-down' : '';
      rows.push(`<div class="compare-row"><span>${escapeHtml(item.label || label)}との比較${item.simple ? '（単純比較）' : ''}</span><strong class="${cls}">${signed(item.percentCost, 1, '%')}</strong></div>`)
      rows.push(`<div class="compare-row"><span>${money(item.previousCost)}円 → ${money(item.currentCost)}円</span><span>${signed(item.diffCost, 1, '円')}・${signed(item.percentKwh, 1, '%')}（電力量）</span></div>`);
      rows.push(`<div class="compare-row"><span>記録された使用時間</span><strong>${duration(item.previousActiveSeconds)} → ${duration(item.currentActiveSeconds)}（${signed(item.percentActiveSeconds, 1, '%')}）</strong></div>`);
      rows.push(`<div class="compare-row"><span>平均PC電力</span><strong>${watts(item.previous?.averageWatts)} → ${watts(data.totals?.averageWatts)} W</strong></div>`);
    }
    body.innerHTML = rows.length ? rows.join('') : '<p class="muted">比較できる期間がありません。</p>';
    status.textContent = comparison.comparable || yearAgo.comparable ? '比較できます'
      : comparison.status === 'no-previous-data' ? '比較データなし'
        : comparison.status === 'insufficient-data' ? '記録不足' : '比較なし';
    status.className = `chip ${(comparison.comparable || yearAgo.comparable) ? '' : 'muted'}`;
  }

  function renderTable(data) {
    const buckets = state.historyWindow ? (data.buckets || []).slice(-state.historyWindow) : data.buckets || [];
    const visible = [...buckets].reverse().slice(0, TABLE_LIMIT);
    byId('historyTableSummary').textContent = `${granularityLabel(data.granularity)}・${integer(buckets.length)}区間`;
    byId('historyRows').innerHTML = visible.length ? visible.map((bucket) => {
      const diff = data.comparison?.comparable && bucket.previousCost != null && !bucket.missing ? Number(bucket.cost) - Number(bucket.previousCost) : null;
      return `<tr data-stamp="${bucket.timestamp}">`
        + `<td>${bucketLabel(bucket.timestamp, data.granularity)}</td>`
        + `<td>${bucket.missing ? '--' : watts(bucket.averageWatts)}</td>`
        + `<td>${bucket.missing ? '--' : watts(bucket.maxWatts, 0)}</td>`
        + `<td>${bucket.missing ? '--' : Number(bucket.kwh).toFixed(4)}</td>`
        + `<td>${bucket.missing ? '--' : yen(bucket.cost)}</td>`
        + `<td>${bucket.missing ? '--' : duration(bucket.activeSeconds)}</td>`
        + `<td class="${qualityClass(bucket)}">${qualityLabel(bucket)}</td>`
        + `<td>${diff == null ? '--' : signed(diff, 1, '円')}</td>`
        + '</tr>';
    }).join('') : `<tr><td colspan="8" class="muted">この期間の記録はありません。</td></tr>`;
    byId('historyTableNote').textContent = buckets.length > visible.length
      ? `新しい${integer(visible.length)}区間を表示しています（全${integer(buckets.length)}区間）。CSV出力で全件保存できます。`
      : '「記録なし」は0Wではなく、PC停止・スリープ・計測停止です。CSV出力で全件保存できます。';
  }

  function renderInsights(data) {
    const events = data.events || [];
    byId('eventList').innerHTML = events.length ? events.map((event) => {
      const time = data.granularity === 'day' || data.granularity === 'month'
        ? bucketLabel(event.timestamp, data.granularity)
        : dateTime(event.timestamp, { short: true });
      const canOpen = event.end > event.timestamp && event.end - event.timestamp <= 86400000;
      return `<div class="list-item"><strong>${time}</strong><span>最大 ${watts(event.maxWatts)} W・平均 ${watts(event.averageWatts)} W</span>
        ${canOpen ? `<button type="button" data-inspect-start="${event.timestamp}" data-inspect-end="${event.end}">分析で開く</button>` : ''}</div>`;
    }).join('') : '<p class="muted">この期間に目立った急上昇はありません。</p>';

    const idle = data.idle || [];
    byId('idleList').innerHTML = idle.length ? idle.map((run) => `<div class="list-item"><strong>${dateTime(run.start, { short: true })}〜${dateTime(run.end, { timeOnly: true })}</strong><span>${duration(run.seconds)}・平均 ${watts(run.averageWatts)}W</span></div>`).join('')
      : '<p class="muted">2時間以上続いた低負荷はありません。</p>';

    const gaps = data.gaps || [];
    byId('gapList').innerHTML = gaps.length ? gaps.map((gap) => `<div class="list-item"><strong>${dateTime(gap.start, { short: true })}〜${dateTime(gap.end, { short: true })}</strong><span>${duration(gap.seconds)}の記録なし</span></div>`).join('')
      : '<p class="muted">5分以上の記録の空白はありません。</p>';

    byId('insightSummary').textContent = `急上昇 ${events.length}件・長時間アイドル ${idle.length}件・記録なし ${gaps.length}件`;

    const profile = data.hourlyProfile || [];
    drawProfileChart(byId('profileChart'), {
      values: profile.map((item) => (item.missing ? null : item.watts)),
      formatValue: (value) => `${Math.round(value)}W`,
      height: 180,
    });
    const ranked = profile.filter((item) => !item.missing).sort((a, b) => b.watts - a.watts).slice(0, 4);
    byId('profileList').innerHTML = ranked.length
      ? ranked.map((item) => `<div class="list-item"><strong>${item.hour}時台</strong><span>平均 ${watts(item.watts)}W</span></div>`).join('')
      : '<p class="muted">記録がありません。</p>';

    const heatmap = data.heatmap || { cells: [], maxWatts: 0 };
    drawHeatmap(byId('heatmapChart'), { cells: heatmap.cells, maxWatts: heatmap.maxWatts, height: 260 });
    byId('heatmapSummary').textContent = heatmap.cells?.length ? `記録のある組み合わせ ${integer(heatmap.cells.length)}件` : 'データ不足';
  }

  return { load, render, showError };
}

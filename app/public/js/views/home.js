// 概要画面: 初めて見る人が「いまどうなっているか」を最短で分かるようにする。

import { drawLineChart, bindInteractive } from '../chart.js';
import {
  bucketLabel, duration, energy, escapeHtml, integer, money, percent, signed, watts, dateTime, deltaClass, yen,
} from '../format.js';

const byId = (id) => document.getElementById(id);

export function createHomeView(state, helpers) {
  const liveChart = byId('liveChart');
  bindInteractive(liveChart, {
    crosshair: byId('liveCrosshair'),
    tooltip: byId('liveTooltip'),
    getModel: () => state.liveModel,
    format: (point) => `<strong>${dateTime(point.timestamp)}　${watts(point.watts)} W</strong>`
      + `<small>最大 ${watts(point.maxWatts)} W・${integer(point.samples)}点</small>`,
  });

  function renderSummary(data) {
    const current = data.current || {};
    const totals = data.totals || {};
    const quality = data.quality || {};
    const config = data.config || {};
    const unit = config.displayUnit || 'kwh';


    const isFresh = current.watts != null && current.reason === 'fresh';
    byId('homeHeading').textContent = '概要';
    // 古い記録や時間平均は「現在値」ではないため、大きな現在値欄には出さない。
    byId('currentWatts').innerHTML = !isFresh ? '--<small>W</small>' : `${watts(current.watts)}<small>W</small>`;
    if (current.watts == null) {
      byId('currentDetail').textContent = '現在値は取得できていません';
    } else if (isFresh) {
      byId('currentDetail').textContent = '';
    } else if (current.reason === 'hourly-rollup') {
      byId('currentDetail').textContent = `最新は1時間平均（${dateTime(current.timestamp)}）`;
    } else {
      byId('currentDetail').textContent = `最終記録 ${dateTime(current.timestamp, { short: true })}`;
    }
    byId('currentHourlyCost').textContent = !isFresh
      ? '1時間続けた場合: --'
      : `同じ電力・単価で1時間 約${yen(current.watts / 1000 * (current.electricityRate ?? config.electricityRate ?? 0))}`;

    byId('periodCostLabel').textContent = `${data.label}の推定料金`;
    byId('periodCost').innerHTML = `${money(totals.cost)}<small>円</small>`;
    byId('periodCostDetail').textContent = totals.readableSamples ? energy(totals.kwh, unit) : '記録なし';
    byId('activeTime').textContent = duration(totals.activeSeconds);
    byId('activeTimeDetail').textContent = totals.activeSecondsEstimated
      ? '1時間平均の記録を含むため概算です'
      : '記録のない時間は含みません';
    byId('coverageDetail').textContent = `記録率 ${percent(quality.coveragePercent)}・データ ${integer(quality.samples)}点`;

    const comparison = data.comparison || {};
    const comparisonHost = byId('comparisonValue');
    comparisonHost.classList.remove('trend-up', 'trend-down');
    if (comparison.comparable) {
      comparisonHost.textContent = signed(comparison.percentCost, 1, '%');
      comparisonHost.classList.add(deltaClass(comparison.percentCost));
      byId('comparisonDetail').textContent = `${money(comparison.previousCost)}円 → ${money(comparison.currentCost)}円（${signed(comparison.diffCost, 1, '円')}）`;
      byId('comparisonInline').textContent = `${comparison.label}: ${signed(comparison.percentCost, 1, '%')}${comparison.simple ? '（単純比較）' : ''}`;
    } else {
      comparisonHost.textContent = '比較なし';
      byId('comparisonDetail').textContent = comparison.reason || '比較データがありません';
      byId('comparisonInline').textContent = '比較: データ不足';
    }

    const state_ = data.state || {};
    byId('stateLabel').textContent = state_.label || '--';
    byId('stateDetail').textContent = state_.thresholds
      ? `この期間の目安: ${watts(state_.thresholds.low, 0)}W以下=アイドル / ${watts(state_.thresholds.high, 0)}W以上=高負荷`
      : 'データが増えると判定できます';

    if (data.quickStats) renderMonth(data.quickStats);

    const peak = data.peak?.cost;
    byId('peakBucket').textContent = peak ? `約${yen(peak.cost)}` : '--';
    byId('peakBucketDetail').textContent = peak
      ? `${bucketLabel(peak.timestamp, peak.granularity || data.granularity)}・平均${watts(peak.averageWatts)}W・${energy(peak.kwh)}`
      : 'この期間の記録がありません';

    const peakWatts = data.peak?.watts;
    byId('livePeak').textContent = peakWatts ? `${watts(peakWatts.maxWatts)} W` : '-- W';
    byId('livePeakDetail').textContent = peakWatts
      ? `${bucketLabel(peakWatts.timestamp, data.granularity)}の瞬間最大`
      : '記録待ち';

    helpers.renderWarnings(data.warnings || []);
    helpers.setStateChips(data);
  }

  function renderMonth(stats) {
    const config = state.config || {};
    const unit = config.displayUnit || 'kwh';
    const projection = stats?.monthProjection;
    byId('periodEnergy').innerHTML = `${stats ? money(stats.monthToDate?.cost ?? 0) : '--'}<small>円</small>`;
    byId('periodEnergyDetail').textContent = stats ? `${energy(stats.monthToDate?.kwh || 0, unit)}・今月の記録` : '今月の記録を取得できませんでした';
    byId('periodPeak').textContent = projection ? `月末の目安 約${money(projection.cost, 0)}円` : stats ? '月末予測は記録不足' : '';
    if (projection) {
      byId('monthProjection').textContent = `約${money(projection.cost, 0)}円`;
      if (config.monthlyBudget > 0) {
        const remaining = config.monthlyBudget - projection.cost;
        byId('monthProjectionDetail').textContent = remaining >= 0
          ? `目安まで残り ${money(remaining, 0)}円（${energy(projection.kwh, unit)} 見込み）`
          : `目安を ${money(-remaining, 0)}円 超過見込み`;
      } else {
        byId('monthProjectionDetail').textContent = `${energy(projection.kwh, unit)} の見込み（目安未設定）`;
      }
    } else {
      byId('monthProjection').textContent = stats ? '記録不足' : '--';
      byId('monthProjectionDetail').textContent = stats ? '2日以上・3時間以上の記録から予測します' : '';
    }

  }

  function renderCategory(category, failed = false) {
    byId('topCategory').textContent = category?.label || '--';
    byId('topCategoryDetail').textContent = category
      ? `${percent(category.share)}・約${money(category.cost)}円（推定）`
      : failed ? '取得できませんでした' : 'アプリの記録がありません';
  }

  // 初回読み込み中であることを画面上で伝える（空のデータと区別する）
  function renderLoading() {
    byId('liveChartEmpty').classList.remove('hidden');
    byId('liveChartEmpty').textContent = '記録を読み込んでいます…';
    byId('currentDetail').textContent = '読み込み中…';
    byId('stateDetail').textContent = '読み込み中…';
    byId('comparisonDetail').textContent = '読み込み中…';
    byId('peakBucketDetail').textContent = '読み込み中…';
    byId('liveComponentDetail').textContent = '読み込み中…';
    byId('liveApplicationDetail').textContent = '読み込み中…';
    byId('livePeakDetail').textContent = '読み込み中…';
    helpers.setStatus('ローカルデータを読み込んでいます…');
  }

  function renderCurrent(current) {
    if (current) {
      const fresh = current.reason === 'fresh' && current.watts != null;
      byId('currentWatts').innerHTML = fresh ? `${watts(current.watts)}<small>W</small>` : '--<small>W</small>';
      byId('currentDetail').textContent = fresh ? '' : current.timestamp ? `最終記録 ${dateTime(current.timestamp, { short: true })}` : '電力の記録待ち';
      byId('homeHeading').textContent = fresh ? 'PC稼働中' : 'PC稼働中・電力の記録待ち';
    }
  }

  function renderRealtime(data) {
    renderCurrent(data.current);
    const point = data.leaders?.application;
    const component = data.leaders?.component;
    byId('liveApplication').textContent = point?.name || '--';
    byId('liveApplicationDetail').textContent = point ? `約${watts(point.watts)} W（推定配分）` : 'アプリの記録がありません';
    byId('liveComponent').textContent = component?.name || '--';
    byId('liveComponentDetail').textContent = component ? `約${watts(component.watts)} W（推定）` : '部品の記録がありません';
    if (data.peak) {
      byId('livePeak').textContent = `${watts(data.peak.watts)} W`;
      byId('livePeakDetail').textContent = `${dateTime(data.peak.timestamp, { timeOnly: true })}・直近${data.minutes}分`;
    }
    state.liveModel = drawLineChart(byId('liveChart'), {
      points: data.points || [],
      series: [{ key: 'watts', label: 'PC全体（推定）', color: '#56e0a0' }],
      unit: 'W',
      height: 240,
      minimumMax: 50,
      fill: 'rgba(86,224,160,.22)',
      xMode: 'time',
      gapMs: state.liveMinutes <= 5 ? 8000 : state.liveMinutes <= 15 ? 20000 : 60000,
      formatValue: (value) => `${Math.round(value)}W`,
      xLabel: (item) => dateTime(item.timestamp, { timeOnly: true }),
    });
    byId('liveChartEmpty').classList.toggle('hidden', Boolean(state.liveModel));
    byId('liveStatistics').textContent = `平均 ${watts(data.averageWatts)} W · 最大 ${watts(data.maxWatts)} W · 最小 ${watts(data.minWatts)} W`;
    byId('liveChartNote').textContent = (data.points || []).length
      ? `直近${data.minutes}分の記録です。線が途切れている時間は、PC停止・スリープ・計測停止の可能性があります。`
      : '直近の記録がありません。WattSealが動作しているか「PC状態」タブで確認できます。';
  }

  function renderSystem(data) {
    const cpu = data?.cpu?.usagePercent;
    const gpu = data?.gpu?.usagePercent;
    const ram = data?.ram;
    byId('homeCpu').textContent = Number.isFinite(cpu) ? `${Math.round(cpu)}%` : '計測中…';
    byId('homeGpu').textContent = Number.isFinite(gpu) ? `${Math.round(gpu)}%` : data?.gpu?.status === 'pending' ? '取得中…' : '未取得';
    byId('homeMemory').textContent = ram?.totalBytes
      ? `${(ram.usedBytes / 1024 ** 3).toFixed(1)} / ${(ram.totalBytes / 1024 ** 3).toFixed(1)} GB`
      : '未取得';
  }

  function renderActivity(data) {
    byId('homeIdle').textContent = data.today?.seconds ? duration(data.today.idleSeconds) : '記録なし';
    byId('homeIdleCost').textContent = data.today?.seconds
      ? `${watts(data.idleThresholdWatts)} W以下 · 約${money(data.today.idleCost)}円` : '1秒記録が集計対象です';
  }

  return {
    renderMonth,
    renderCategory,
    renderCurrent,
    renderSummary,
    renderRealtime,
    renderSystem,
    renderActivity,
    renderLoading,
    hideLiveTooltip: () => byId('liveTooltip').classList.add('hidden'),
  };
}

'use strict';

// 閲覧用JSONは許可した項目だけを返す。設定・ハードウェア原文を丸ごと公開しない。
const pick = (value, keys) => Object.fromEntries(keys.filter((key) => value?.[key] !== undefined).map((key) => [key, value[key]]));
const CONFIG_KEYS = ['electricityRate', 'sensorFactor', 'wallCalibration', 'baseWatts', 'monitorWatts', 'monthlyBudget', 'displayUnit', 'updateIntervalSeconds', 'thresholdWatts', 'mobileShowApps'];
const ROOT_KEYS = {
  '/api/summary': ['generatedAt', 'version', 'range', 'label', 'bounds', 'granularity', 'bucketSeconds', 'current', 'totals', 'quality', 'warnings', 'comparison', 'yearAgoComparison', 'history', 'buckets', 'gaps', 'insights', 'quickStats', 'state', 'peak', 'estimatedNotice'],
  '/api/history': ['generatedAt', 'version', 'range', 'label', 'bounds', 'granularity', 'bucketSeconds', 'truncated', 'totals', 'powerPercentiles', 'quality', 'warnings', 'comparison', 'yearAgoComparison', 'previous', 'yearAgo', 'buckets', 'gaps', 'events', 'idle', 'hourlyProfile', 'heatmap', 'estimatedNotice'],
  '/api/realtime': ['generatedAt', 'minutes', 'points', 'peak', 'averageWatts', 'maxWatts', 'minWatts', 'current', 'estimatedNotice'],
  '/api/sessions': ['generatedAt', 'days', 'sessions', 'note', 'resolutionNote', 'categoryDefinitions', 'estimatedNotice'],
  '/api/activity': ['generatedAt', 'days', 'idleThresholdWatts', 'summary', 'today', 'month', 'idleRuns', 'timeline', 'applications', 'games', 'note', 'truncated', 'privacyHidden'],
  '/api/energy-comparison': ['before', 'after', 'comparable', 'reason', 'sameLength'],
  '/api/power-statistics': ['samples', 'medianWatts', 'p95Watts', 'p10Watts'],
  '/api/idle-reference': ['start', 'end', 'samples', 'referenceWatts', 'suggestedWatts'],
  '/api/breakdown': ['generatedAt', 'range', 'label', 'bounds', 'components', 'componentNote', 'categories', 'categoryDefinitions', 'applications', 'applicationNote', 'estimatedNotice'],
  '/api/storage-status': ['running', 'lastScanAt', 'lastScanBytes', 'scanState', 'scanning', 'scannedFiles', 'scannedFolders', 'scannedBytes', 'elapsedSeconds', 'skipped', 'deltaBytes', 'categories', 'drives', 'currentDriveStatus'],
  '/api/data-status': ['version', 'databaseBytes', 'startedAt', 'latestAt', 'samples', 'recordedDays', 'storageCacheBytes', 'storageCacheUpdatedAt'],
};

function clean(value, showApps) {
  if (Array.isArray(value)) return value.map((item) => clean(item, showApps));
  if (value && typeof value === 'object') {
    const result = {};
    for (const [key, item] of Object.entries(value)) {
      if (/path|hostname|serial|directory|hardware|physical|exe|username|network|error|stack/i.test(key)) continue;
      if (!showApps && ['topApps', 'topApp', 'topCategory', 'app', 'appName', 'applications', 'games'].includes(key)) continue;
      result[key] = clean(item, showApps);
    }
    return result;
  }
  if (typeof value === 'string' && /(?:[a-z]:[\\/]|\\\\|\/Users\/|\/home\/)/i.test(value)) return '非表示';
  return value;
}

function publicData(route, payload, config = {}) {
  if (route === '/api/settings') return pick(config, CONFIG_KEYS);
  if (route === '/api/access-info' || route === '/api/ping') return payload;
  let safe;
  if (route === '/api/system') {
    safe = {
      generatedAt: payload.generatedAt,
      cpu: pick(payload.cpu, ['usagePercent', 'clockMhz', 'cores']),
      gpu: pick(payload.gpu, ['available', 'status', 'usagePercent', 'temperatureC', 'memoryUsedMb', 'memoryTotalMb', 'powerWatts', 'clockMhz']),
      ram: pick(payload.ram, ['totalBytes', 'usedBytes', 'usagePercent']),
      uptimeSeconds: payload.uptimeSeconds,
      wattseal: pick(payload.wattseal, ['running', 'latestSample', 'ageSeconds', 'status']),
      items: (payload.items || []).map((item) => pick(item, ['key', 'label', 'group', 'value', 'unit', 'status', 'updatedAt', 'historyKey'])),
      drives: (payload.drives || []).map((drive) => pick(drive, ['total', 'free', 'kind', 'health'])),
      driveStatus: pick(payload.driveStatus, ['status', 'health']),
      usageHistory: payload.usageHistory,
      usageAvailability: payload.usageAvailability,
    };
  } else if (route === '/api/analysis') {
    safe = {
      ...pick(payload, ['start', 'end', 'stepMs']),
      points: (payload.points || []).map((point) => pick(point, ['timestamp', 'watts', 'peakWatts', 'cpu', 'gpu', 'ram', 'cpuWatts', 'gpuWatts', 'receive', 'send', 'read', 'write'])),
    };
  } else {
    safe = pick(payload, ROOT_KEYS[route] || []);
    if (route === '/api/storage-status') {
      safe.currentDrives = (payload.currentDrives || []).map((drive) => pick(drive, ['total', 'free', 'kind']));
    }
    if (payload.config) safe.config = pick(payload.config, CONFIG_KEYS);
  }
  safe = clean(safe, Boolean(config.mobileShowApps));
  if (!config.mobileShowApps) {
    if (route === '/api/activity') { safe.applications = []; safe.games = []; safe.privacyHidden = true; }
    if (route === '/api/breakdown') safe.applications = [];
  }
  return { ...safe, redactedForLan: true };
}

module.exports = { publicData };

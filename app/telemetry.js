'use strict';

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { createConfigStore } = require('./lib/config');
const { formatDateInput } = require('./lib/time');
const { createDatabase } = require('./lib/db');
const { archivePreviousDay, nextUsageArchive } = require('./lib/telemetry-analysis');
const { FLAGS, telemetryPath, recorderPipe, openTelemetry, observation, latest, createActivityWriter } = require('./lib/telemetry-store');
const probes = require('./lib/telemetry-probes');

function startTasks({ db, store, services = probes, now = Date.now, onDisabled = () => {}, archiveUsage }) {
  const input = services.createInputProbe();
  const recent = createActivityWriter(db);
  const tasks = [
    { flag: 'activityTracking', ms: 5000, run: input.sample, store: (stamp, value) => recent.observe(stamp, value) },
    { flag: 'networkTracking', kind: 'latency', ms: 60000, interval: 'pingIntervalSeconds', run: async () => {
      const value = await (services.runLatencyMonitor || services.runLatencyCheck)();
      return value.available ? { router: value.router, external: value.external, samples: value.samples } : null;
    } },
    { flag: 'wifiTracking', kind: 'wifi', ms: 120000, interval: 'wifiIntervalSeconds', run: services.wifiSnapshot },
    { flag: 'sensorTracking', kind: 'sensors', ms: 60000, interval: 'sensorIntervalSeconds', run: services.sensorSnapshot },
    { flag: 'driveTracking', kind: 'drives', ms: 3600000, daily: true, run: services.driveSnapshot },
    { flag: 'diskHealthTracking', kind: 'diskHealth', ms: 21600000, run: async () => {
      const rows = await services.readDriveReliability();
      return rows.length ? { disks: rows } : null;
    } },
    { flag: 'inventoryTracking', kind: 'inventory', ms: 21600000, changesOnly: true, run: services.inventorySnapshot },
  ];
  if (archiveUsage) tasks.push({ flag: 'activityTracking', kind: 'usageDaily', ms: 3600000,
    run: () => { recent.flush(); archiveUsage(); } });
  const due = new Map();
  const busy = new Set();
  let slowBusy = false;
  const last = new Map(tasks.filter((entry) => entry.kind).map(({ kind }) => [kind, latest(db, kind)]));
  let disabledTicks = 0;
  let stopped = false;
  let lastTick = null;
  const intervals = new Map();

  function tick() {
    if (stopped) return [];
    const config = store.load();
    const stamp = now();
    if (lastTick != null && stamp < lastTick) due.clear();
    lastTick = stamp;
    if (!config.activityTracking) {
      input.close();
      recent.observe(stamp, null);
    }
    if (!FLAGS.some((flag) => config[flag])) {
      if (++disabledTicks >= 2) onDisabled();
      return [];
    }
    disabledTicks = 0;
    const day = formatDateInput(stamp);
    const jobs = [];
    for (const task of tasks) {
      const key = task.kind || task.flag;
      const interval = task.interval && Number.isFinite(config[task.interval]) ? config[task.interval] * 1000 : task.ms;
      if (intervals.get(key) !== interval || !config[task.flag]) due.delete(key);
      intervals.set(key, interval);
      if (!config[task.flag] || busy.has(key) || (task.kind && slowBusy) || stamp < (due.get(key) || 0)) continue;
      const prior = last.get(task.kind);
      due.set(key, stamp + interval);
      if (task.daily && prior && formatDateInput(prior.stamp) === day) continue;
      if (task.kind && prior && stamp > prior.stamp && stamp - prior.stamp < interval) {
        due.set(key, prior.stamp + interval);
        continue;
      }
      busy.add(key);
      if (task.kind) slowBusy = true;
      const job = Promise.resolve().then(task.run).then((payload) => {
        if (stopped || !store.load()[task.flag]) return;
        if (task.kind && task.kind !== 'usageDaily') observation(db, `status:${key}`, now(), { ok: payload != null });
        if (task.store) { task.store(now(), payload); return; }
        if (payload == null) return;
        if (task.changesOnly && JSON.stringify(payload) === JSON.stringify(prior?.payload)) return;
        const recordedAt = now();
        observation(db, task.kind, recordedAt, payload);
        last.set(task.kind, { stamp: recordedAt, payload });
      }).catch(() => {
        if (task.kind && task.kind !== 'usageDaily' && !stopped) observation(db, `status:${key}`, now(), { ok: false });
        if (task.store && !stopped) task.store(now(), null);
      }).finally(() => {
        busy.delete(key);
        if (task.kind) slowBusy = false;
      });
      jobs.push(job);
    }
    return jobs;
  }

  function stop() {
    stopped = true;
    input.close();
    recent.flush();
  }

  return { tick, stop };
}

async function main() {
  if (process.platform !== 'win32') return;
  const configPath = path.resolve(process.env.PC_POWER_CONFIG || path.join(__dirname, 'config.json'));
  const store = createConfigStore(configPath);
  if (!FLAGS.some((flag) => store.load()[flag])) return;
  const singleton = net.createServer((socket) => socket.destroy());
  const owned = await new Promise((resolve, reject) => {
    singleton.once('error', (error) => error.code === 'EADDRINUSE' ? resolve(false) : reject(error));
    singleton.listen(recorderPipe(configPath), () => resolve(true));
  });
  if (!owned) return;
  const pidPath = path.join(path.dirname(configPath), 'telemetry.pid');
  const db = openTelemetry(telemetryPath(configPath), true);
  const power = createDatabase({ path: process.env.PC_POWER_DB || path.join(__dirname, 'power_monitoring.db') });
  fs.writeFileSync(pidPath, String(process.pid));
  const app = startTasks({ db, store, onDisabled: stop, archiveUsage });
  const timer = setInterval(() => {
    try { app.tick(); } catch { /* try again at the normal polling interval */ }
  }, 5000);

  function stop() {
    clearInterval(timer);
    try { app.stop(); } finally {
      db.close();
      power.invalidate();
      singleton.close();
      try {
        if (fs.readFileSync(pidPath, 'utf8') === String(process.pid)) fs.unlinkSync(pidPath);
      } catch {}
      process.exit(0);
    }
  }
  function archiveUsage() {
    const archiveAt = nextUsageArchive(db, Date.now());
    if (archiveAt == null) return;
    const merge = (powerDb) => archivePreviousDay(powerDb, db, archiveAt, store.load());
    const report = power.exists() ? power.withDatabase(merge) : merge(null);
    if (report) observation(db, 'usageDaily', archiveAt, report);
  }
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  app.tick();
}

if (require.main === module) main().catch(() => process.exit(1));
module.exports = { startTasks };

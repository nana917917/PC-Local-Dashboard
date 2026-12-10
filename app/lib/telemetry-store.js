'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const DAY = 86400000;
const FLAGS = ['activityTracking', 'networkTracking', 'wifiTracking', 'sensorTracking', 'driveTracking', 'diskHealthTracking', 'inventoryTracking'];
const RETENTION = Object.freeze({ latency: 90, wifi: 90, sensors: 90, drives: 730, diskHealth: 180, inventory: 730, usageDaily: 730 });
const ACTIVITY_LIMIT = 35000;

function telemetryPath(configPath) {
  return path.join(path.dirname(configPath), 'telemetry.db');
}

function recorderPipe(configPath) {
  const lease = createHash('sha256').update(path.resolve(configPath).toLowerCase()).digest('hex').slice(0, 24);
  return `\\\\.\\pipe\\pc-local-dashboard-${lease}`;
}

function openTelemetry(file, write = false) {
  if (!write && !fs.existsSync(file)) return null;
  const db = new DatabaseSync(file, { readOnly: !write });
  try {
    db.exec('PRAGMA busy_timeout=1500');
    if (write) db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=NORMAL;
      CREATE TABLE IF NOT EXISTS readings (
        kind TEXT NOT NULL, stamp INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(kind, stamp)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS activity (
        start INTEGER PRIMARY KEY, end INTEGER NOT NULL, state TEXT NOT NULL, app TEXT
      );
      CREATE INDEX IF NOT EXISTS activity_end ON activity(end);
    `);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function observation(db, kind, stamp, payload) {
  db.prepare('INSERT OR REPLACE INTO readings VALUES (?, ?, ?)').run(kind, stamp, JSON.stringify(payload));
  if (kind.startsWith('status:')) db.prepare('DELETE FROM readings WHERE kind=? AND stamp<>?').run(kind, stamp);
}

function latest(db, kind) {
  const row = db?.prepare('SELECT stamp,payload FROM readings WHERE kind=? ORDER BY stamp DESC LIMIT 1').get(kind);
  return row ? { stamp: row.stamp, payload: JSON.parse(row.payload) } : null;
}

function readObservations(db, kind, start, end) {
  if (!db) return [];
  return db.prepare('SELECT stamp,payload FROM readings WHERE kind=? AND stamp>=? AND stamp<? ORDER BY stamp')
    .all(kind, start, end).map(({ stamp, payload }) => ({ stamp, ...JSON.parse(payload) }));
}

function readActivity(db, start, end) {
  if (!db) return { spans: [], truncated: false };
  const rows = db.prepare(`SELECT MAX(start, ?) AS start, MIN(end, ?) AS end, state, app FROM activity
    WHERE end>? AND start<? ORDER BY activity.start DESC LIMIT ${ACTIVITY_LIMIT + 1}`).all(start, end, start, end);
  return { spans: rows.slice(0, ACTIVITY_LIMIT).reverse(), truncated: rows.length > ACTIVITY_LIMIT };
}

function recordingInventory(db, cutoff) {
  if (!db) return [];
  const readings = db.prepare(`SELECT kind, COUNT(*) AS count, MIN(stamp) AS first, MAX(stamp) AS last,
    SUM(length(CAST(payload AS BLOB))) AS bytes, SUM(stamp<?) AS older,
    SUM(CASE WHEN stamp<? THEN length(CAST(payload AS BLOB)) ELSE 0 END) AS olderBytes
    FROM readings WHERE kind NOT GLOB 'status:*' GROUP BY kind`).all(cutoff, cutoff);
  const activity = db.prepare(`SELECT 'activity' AS kind, COUNT(*) AS count, MIN(start) AS first, MAX(end) AS last,
    SUM(16+length(state)+COALESCE(length(CAST(app AS BLOB)),0)) AS bytes, SUM(end<?) AS older,
    SUM(CASE WHEN end<? THEN 16+length(state)+COALESCE(length(CAST(app AS BLOB)),0) ELSE 0 END) AS olderBytes
    FROM activity`).get(cutoff, cutoff);
  if (activity.count) readings.push(activity);
  return readings;
}

function createActivityWriter(db, intervalMs = 5000) {
  const insert = db.prepare(`INSERT INTO activity VALUES (?, ?, ?, ?) ON CONFLICT(start) DO UPDATE SET end=excluded.end
    WHERE activity.state=excluded.state AND activity.app IS excluded.app`);
  let previous = null;
  let pending = null;
  let lastSaved = 0;
  let highWater = db.prepare('SELECT MAX(end) AS end FROM activity').get().end ?? 0;

  function flush() {
    if (!pending) return;
    insert.run(pending.start, pending.end, pending.state, pending.app);
    lastSaved = pending.end;
  }

  function observe(stamp, sample) {
    if (stamp < highWater) sample = null;
    // A sample supports at most the next poll interval. Sleep, lock-query failure,
    // collector restarts, and large clock jumps produce a gap.
    const validSpan = previous && sample && stamp > previous.stamp && stamp - previous.stamp <= intervalMs * 2.5;
    if (!validSpan) {
      flush();
      pending = null;
      previous = sample ? { ...sample, stamp } : null;
      return;
    }
    if (!pending) pending = { start: previous.stamp, end: stamp, state: previous.state, app: previous.app };
    pending.end = stamp;
    highWater = stamp;
    const changed = sample.state !== previous.state || sample.app !== previous.app;
    if (changed || stamp - lastSaved >= 30000) flush();
    if (changed) pending = null;
    previous = { ...sample, stamp };
  }

  return { observe, flush };
}

function prune(db, now) {
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM activity WHERE end < ?').run(now - 30 * DAY);
    for (const [kind, days] of Object.entries(RETENTION)) {
      db.prepare('DELETE FROM readings WHERE kind=? AND stamp < ? AND stamp < (SELECT MAX(stamp) FROM readings WHERE kind=?)')
        .run(kind, now - days * DAY, kind);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

module.exports = { DAY, FLAGS, telemetryPath, recorderPipe, openTelemetry, observation, latest, readObservations, readActivity, recordingInventory, createActivityWriter, prune };

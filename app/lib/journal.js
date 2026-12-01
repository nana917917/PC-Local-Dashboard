'use strict';

const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const { formatDateInput } = require('./time');

function createJournal(filePath) {
  function use(write, callback, empty) {
    if (!write && !fs.existsSync(filePath)) return empty;
    const db = new DatabaseSync(filePath, { readOnly: !write, timeout: 1500 });
    try {
      if (write) db.exec(`
        CREATE TABLE IF NOT EXISTS experiments (id INTEGER PRIMARY KEY, stamp INTEGER NOT NULL, content TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS drive_usage (
          day TEXT NOT NULL, drive TEXT NOT NULL, stamp INTEGER NOT NULL, total REAL NOT NULL, free REAL NOT NULL,
          PRIMARY KEY (day, drive)
        );
        CREATE TABLE IF NOT EXISTS latency_checks (id INTEGER PRIMARY KEY, stamp INTEGER NOT NULL, stats TEXT NOT NULL);
      `);
      return callback(db);
    } finally {
      db.close();
    }
  }

  function experiments() {
    return use(false, (db) => db.prepare('SELECT id, stamp, content FROM experiments ORDER BY id DESC LIMIT 100').all()
      .map(({ id, stamp, content }) => ({ id, stamp, ...JSON.parse(content) })), []);
  }

  function saveExperiment(content) {
    return use(true, (db) => {
      const stamp = Date.now();
      const id = Number(db.prepare('INSERT INTO experiments (stamp, content) VALUES (?, ?)').run(stamp, JSON.stringify(content)).lastInsertRowid);
      return { id, stamp, ...content };
    });
  }

  function removeExperiment(id) {
    return use(true, (db) => db.prepare('DELETE FROM experiments WHERE id = ?').run(id).changes === 1);
  }

  function driveHistory() {
    const since = new Date();
    since.setDate(since.getDate() - 729);
    return use(false, (db) => db.prepare('SELECT stamp, day, drive, total, free FROM drive_usage WHERE day >= ? ORDER BY day, drive')
      .all(formatDateInput(since.getTime())), []);
  }

  function recordDriveUsage(drives, stamp = Date.now()) {
    const eligible = drives.filter(({ path, kind, total, free }) => /^[A-Z]:\\$/i.test(path)
      && kind === 'partition' && Number.isFinite(total) && Number.isFinite(free) && total > 0 && free >= 0 && free <= total);
    if (!eligible.length) return 0;
    return use(true, (db) => {
      const day = formatDateInput(stamp);
      const upsert = db.prepare(`INSERT INTO drive_usage (day, drive, stamp, total, free) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(day, drive) DO UPDATE SET stamp=excluded.stamp,total=excluded.total,free=excluded.free`);
      db.exec('BEGIN');
      try {
        for (const drive of eligible) upsert.run(day, drive.path.slice(0, 2).toUpperCase(), stamp, drive.total, drive.free);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return eligible.length;
    });
  }

  function latencyHistory() {
    return use(false, (db) => db.prepare('SELECT stamp, stats FROM latency_checks ORDER BY id DESC LIMIT 30').all()
      .map(({ stamp, stats }) => ({ stamp, ...JSON.parse(stats) })), []);
  }

  function recordLatency(result) {
    if (!result.available) return;
    use(true, (db) => db.prepare('INSERT INTO latency_checks (stamp, stats) VALUES (?, ?)').run(Date.now(), JSON.stringify(result)));
  }

  return { experiments, saveExperiment, removeExperiment, driveHistory, recordDriveUsage, latencyHistory, recordLatency };
}

module.exports = { createJournal };

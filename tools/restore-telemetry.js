'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync, backup } = require('node:sqlite');

async function restoreCopy(source, directory) {
  if (fs.readdirSync(directory).length) throw new Error('復元先には空のフォルダーを指定してください。');
  const destination = path.join(directory, 'telemetry.db');
  const working = fs.mkdtempSync(path.join(directory, '.telemetry-restore-'));
  const staged = path.join(working, 'telemetry.db');
  try {
    const db = new DatabaseSync(source, { readOnly: true });
    try { await backup(db, staged); } finally { db.close(); }
    const copy = new DatabaseSync(staged, { readOnly: true });
    try {
      copy.prepare('SELECT kind, stamp, payload FROM readings LIMIT 0');
      copy.prepare('SELECT start, end, state, app FROM activity LIMIT 0');
      const result = copy.prepare('PRAGMA integrity_check').all();
      if (result.length !== 1 || result[0].integrity_check !== 'ok') throw new Error('追加記録DBの整合性を確認できません。');
    } finally { copy.close(); }
    // A hard link publishes the checked file without replacing an existing DB.
    fs.linkSync(staged, destination);
    return destination;
  } finally {
    for (const file of fs.readdirSync(working)) fs.unlinkSync(path.join(working, file));
    fs.rmdirSync(working);
  }
}

if (require.main === module) {
  const [source, directory] = process.argv.slice(2);
  if (!source || !directory) {
    console.error('使い方: node tools/restore-telemetry.js <バックアップDB> <既存の空フォルダー>');
    process.exitCode = 2;
  } else {
    restoreCopy(path.resolve(source), path.resolve(directory))
      .then((file) => console.log(`整合性を確認した復元用DB: ${file}`))
      .catch((error) => { console.error(error.message); process.exitCode = 1; });
  }
}

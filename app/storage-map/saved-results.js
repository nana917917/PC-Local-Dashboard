'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

function createResultStore(directory) {
  const lastPath = path.join(directory, 'last-scan.json');
  const scans = path.join(directory, 'scans');
  const key = (root) => createHash('sha256').update(process.platform === 'win32' ? path.resolve(root).toLowerCase() : path.resolve(root)).digest('hex');
  function read(file) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (_) { return null; }
  }
  function write(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(value), 'utf8');
    fs.renameSync(`${file}.tmp`, file);
  }
  function archive(result) {
    if (!result?.rootPath || !result.tree || !result.summary) return;
    const id = key(result.rootPath);
    write(path.join(scans, `${id}.json`), result);
    write(path.join(scans, `${id}.meta.json`), { rootPath: result.rootPath, finishedAt: result.finishedAt, scannedBytes: result.summary.scannedBytes });
  }
  function load(root) {
    const last = read(lastPath);
    if (!root) return last;
    return read(path.join(scans, `${key(root)}.json`)) || (last?.rootPath && key(last.rootPath) === key(root) ? last : null);
  }
  function list() {
    const entries = new Map();
    for (const name of fs.existsSync(scans) ? fs.readdirSync(scans) : []) {
      if (!/^[a-f0-9]{64}\.meta\.json$/.test(name)) continue;
      const item = read(path.join(scans, name));
      if (item?.rootPath) entries.set(key(item.rootPath), item);
    }
    const last = read(lastPath);
    if (last?.rootPath) entries.set(key(last.rootPath), { rootPath: last.rootPath, finishedAt: last.finishedAt, scannedBytes: last.summary?.scannedBytes || 0 });
    return [...entries.values()].sort((a, b) => b.finishedAt - a.finishedAt);
  }
  return {
    load, list,
    save(result) { archive(read(lastPath)); archive(result); write(lastPath, result); },
    clear() {
      for (const name of fs.existsSync(scans) ? fs.readdirSync(scans) : []) {
        if (/^[a-f0-9]{64}(\.meta)?\.json(\.tmp)?$/.test(name)) fs.unlinkSync(path.join(scans, name));
      }
      if (fs.existsSync(lastPath)) fs.unlinkSync(lastPath);
    },
  };
}

module.exports = { createResultStore };

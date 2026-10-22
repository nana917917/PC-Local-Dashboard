'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

function resultMetadata(result) {
  return result ? { rootPath: result.rootPath, finishedAt: result.finishedAt, startedAt: result.startedAt, summary: result.summary, categories: result.categories || [], deltaBytes: result.comparison?.totalDelta ?? null } : null;
}

function readResultMetadata(directory) {
  const lastPath = path.join(directory, 'last-scan.json');
  const metaPath = path.join(directory, 'last-scan.meta.json');
  try {
    const source = fs.statSync(lastPath);
    if (fs.existsSync(metaPath) && fs.statSync(metaPath).mtimeMs >= source.mtimeMs) return JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    // 旧データはtreeより前の小さなヘッダーだけを読む。巨大な容量マップ全体を概要表示のために展開しない。
    const buffer = Buffer.alloc(Math.min(source.size, 65536));
    const fd = fs.openSync(lastPath, 'r');
    try { fs.readSync(fd, buffer, 0, buffer.length, 0); } finally { fs.closeSync(fd); }
    const text = buffer.toString('utf8').replace(/^\uFEFF/, '');
    const treeAt = text.search(/,\s*"tree"\s*:/);
    return resultMetadata(JSON.parse(treeAt >= 0 ? `${text.slice(0, treeAt)}}` : text));
  } catch (_) { return null; }
}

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
    if (!root) return read(lastPath);
    const saved = read(path.join(scans, `${key(root)}.json`));
    if (saved) return saved;
    const meta = readResultMetadata(directory);
    return meta?.rootPath && key(meta.rootPath) === key(root) ? read(lastPath) : null;
  }
  function list() {
    const entries = new Map();
    for (const name of fs.existsSync(scans) ? fs.readdirSync(scans) : []) {
      if (!/^[a-f0-9]{64}\.meta\.json$/.test(name)) continue;
      const item = read(path.join(scans, name));
      if (item?.rootPath) entries.set(key(item.rootPath), item);
    }
    const last = readResultMetadata(directory);
    if (last?.rootPath) entries.set(key(last.rootPath), { rootPath: last.rootPath, finishedAt: last.finishedAt, scannedBytes: last.summary?.scannedBytes || 0 });
    return [...entries.values()].sort((a, b) => b.finishedAt - a.finishedAt);
  }
  return {
    load, list,
    save(result) {
      const previous = readResultMetadata(directory);
      if (previous?.rootPath && !fs.existsSync(path.join(scans, `${key(previous.rootPath)}.json`))) archive(read(lastPath));
      archive(result);
      // 最新結果は同一ボリューム上のハードリンクで互換のlast-scan.jsonを保つ。
      // 非対応環境は従来のコピーに戻す。結果本体の二重保存を通常は避けられる。
      const temporary = `${lastPath}.linktmp`;
      try {
        if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
        fs.linkSync(path.join(scans, `${key(result.rootPath)}.json`), temporary);
        fs.renameSync(temporary, lastPath);
      } catch (_) {
        if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
        write(lastPath, result);
      }
      write(path.join(directory, 'last-scan.meta.json'), resultMetadata(result));
    },
    clear() {
      for (const name of fs.existsSync(scans) ? fs.readdirSync(scans) : []) {
        if (/^[a-f0-9]{64}(\.meta)?\.json(\.tmp)?$/.test(name)) fs.unlinkSync(path.join(scans, name));
      }
      if (fs.existsSync(lastPath)) fs.unlinkSync(lastPath);
      const meta = path.join(directory, 'last-scan.meta.json');
      if (fs.existsSync(meta)) fs.unlinkSync(meta);
    },
  };
}

module.exports = { createResultStore, readResultMetadata };

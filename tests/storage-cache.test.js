'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createResultStore, readResultMetadata } = require('../app/storage-map/saved-results');

test('場所ごとの結果は切り替え・再起動後も残り、旧形式も引き継ぐ', () => {
  fs.mkdirSync(path.join(__dirname, '../_scratch'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(__dirname, '../_scratch/storage-cache-'));
  const rootA = path.resolve(dir, 'A');
  const rootB = path.resolve(dir, 'B');
  const result = (rootPath, finishedAt, size) => ({ rootPath, finishedAt, tree: { path: rootPath, children: [] }, summary: { scannedBytes: size } });
  fs.writeFileSync(path.join(dir, 'last-scan.json'), JSON.stringify(result(rootA, 1, 100)));
  const store = createResultStore(dir);
  assert.equal(store.load(rootA).summary.scannedBytes, 100);
  store.save(result(rootB, 2, 200));
  assert.equal(store.load(rootA).summary.scannedBytes, 100);
  assert.equal(store.load(rootB).summary.scannedBytes, 200);
  const restarted = createResultStore(dir);
  assert.equal(restarted.list().length, 2);
  assert.equal(restarted.load().rootPath, rootB);
  restarted.save(result(rootA, 3, 150));
  assert.equal(restarted.list().length, 2);
  assert.equal(restarted.load(rootA).summary.scannedBytes, 150);
  assert.equal(readResultMetadata(dir).summary.scannedBytes, 150);
  assert.equal(restarted.load(rootB).summary.scannedBytes, 200);
  assert.equal(restarted.load(path.join(dir, 'not-scanned')), null);
  restarted.clear();
  assert.deepEqual(restarted.list(), []);
  assert.equal(createResultStore(dir).load(rootB), null);
});

test('大きな旧結果でもtreeを展開せず先頭の概要を取得できる', () => {
  const dir = fs.mkdtempSync(path.join(__dirname, '../_scratch/storage-header-'));
  const rootPath = path.join(dir, 'target');
  fs.writeFileSync(path.join(dir, 'last-scan.json'), JSON.stringify({ rootPath, finishedAt: 123, summary: { scannedBytes: 987 }, categories: [{ name: '動画', size: 500 }], tree: { padding: 'x'.repeat(200000) } }));
  const meta = readResultMetadata(dir);
  assert.equal(meta.summary.scannedBytes, 987);
  assert.equal(meta.tree, undefined);
  assert.equal(meta.categories[0].name, '動画');
});

// node --expose-gc scripts/bench-reliability.mjs <trusted 0.3.0 checkout>
import { createRequire } from 'node:module';
import path from 'node:path';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

const require = createRequire(import.meta.url);
const old = require(path.resolve(process.argv[2], 'core/merge.cjs'));
const current = require('../core/merge.cjs');
const { normalizeEntry } = require('../core/entries.cjs');
const now = () => new Date('2026-01-01T00:00:00Z');
const options = { now, source: 'fixture' };
const rows = (count, mod = count) => Array.from({ length: count }, (_, i) => ({
  url: 's' + (i % mod) + '.example', username: 'demo', password: 'fixture-' + i,
  tags: ['group-' + (i % 22)], notes: 'note ' + i, line: i + 2,
  passwordChangedAt: i % 3 ? null : '2024-01-01T00:00:00Z',
}));
const normalize = items => items.map(item => normalizeEntry(item, options));
function canonical({ entries, summary, joined }) {
  const ids = new Map(entries.map((entry, index) => [entry.id, index]));
  return {
    entries: entries.map(({ id, ...item }) => item), joined,
    summary: summary && { ...summary, changes: summary.changes.map(c => ({ ...c, id: ids.get(c.id) })) },
  };
}
for (const sample of [
  rows(250), rows(250, 1), rows(500, 95),
  rows(120, 1).map((item, i) => ({ ...item, username: i % 2 ? '' : 'user' + i })),
  rows(100).map((item, i) => ({ ...item, title: 'key', kind: 'apikey', provider: i % 2 ? 'openai' : 'other' })),
  [{}, { title: 'site', password: 'sample' }, { password: 'fixture' }, { url: 'site.example' }],
]) {
  const existing = normalize(rows(25));
  const input = normalize(sample);
  assert.deepEqual(canonical(current.planImport(existing, sample, options)), canonical(old.planImport(existing, sample, options)));
  const a = current.dedupe(input, options);
  const b = old.dedupe(input, options);
  assert.deepEqual(a.entries, b.entries);
  assert.equal(a.joined, b.joined);
}
console.log('All equivalence checks passed.');
function measure(fn) {
  global.gc?.();
  const start = process.memoryUsage().heapUsed;
  const t = performance.now();
  const result = fn();
  const elapsed = performance.now() - t;
  const heap = (process.memoryUsage().heapUsed - start) / 1048576;
  global.gc?.();
  const retained = (process.memoryUsage().heapUsed - start) / 1048576;
  assert.ok(result.entries.length);
  return [elapsed.toFixed(1) + ' ms', heap.toFixed(2) + ' MiB heap delta', retained.toFixed(2) + ' MiB retained'];
}
for (const n of [250, 500, 1000, 5000]) {
  const sample = rows(n);
  const existing = normalize(sample);
  for (const [name, algorithm] of [['baseline', old], ['indexed', current]]) {
    console.log(n, name, 'new', ...measure(() => algorithm.planImport([], sample, options)));
    console.log(n, name, 'duplicates', ...measure(() => algorithm.planImport(existing, sample, options)));
    console.log(n, name, 'dedupe', ...measure(() => algorithm.dedupe(existing, options)));
  }
}

const anonymous = rows(1000, 1).map(item => ({ ...item, username: '' }));
assert.deepEqual(canonical(current.planImport([], anonymous, options)), canonical(old.planImport([], anonymous, options)));
for (const [name, algorithm] of [['baseline', old], ['indexed', current]]) {
  console.log(1000, name, 'anonymous', ...measure(() => algorithm.planImport([], anonymous, options)));
}

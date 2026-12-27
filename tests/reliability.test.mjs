import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { require, tempDir, FAST_KDF, fakeOuter } from './helpers.mjs';

const { readChecked, stableRead, watchDownloads } = require('../desktop/import-source.cjs');
const { previewImport } = require('../desktop/import-preview.cjs');
const { readFile, readCsv, MAX_BYTES } = require('../core/importers.cjs');
const { createVault, readBackup } = require('../core/vault.cjs');
const { createSettings } = require('../desktop/settings.cjs');
const { createService } = require('../core/service.cjs');
const { createSession } = require('../core/session.cjs');

const master = 'synthetic only';
const row = name => ({ title: 'demo', username: name, url: 'demo.example', password: 'fixture-' + name });
const csv = 'name,url,username,password\nDemo,demo.example,one,sample\n';

test('discovery is read-only, handles simultaneous files, slow writes, replacements and cancellation', async t => {
  const dir = tempDir(t);
  const file = name => path.join(dir, name + '.csv');
  const found = new Map();
  const watcher = watchDownloads({ dir, since: Date.now() - 5000, onFile: (file, id) => found.set(file, id) });
  t.after(watcher.stop);
  const unlink = t.mock.method(fs, 'unlinkSync', () => assert.fail('must never delete a source'));
  for (const name of ['a', 'b', 'old']) fs.writeFileSync(file(name), csv);
  fs.utimesSync(file('old'), new Date(0), new Date(0));
  watcher.scan();
  fs.appendFileSync(file('b'), 'partial');
  watcher.scan();
  assert.equal(found.size, 1);
  watcher.scan();
  assert.equal(found.size, 2);
  const pending = stableRead(file('a'), found.get(file('a')));
  fs.renameSync(file('a'), file('previous'));
  fs.writeFileSync(file('a'), csv);
  await assert.rejects(pending, /changed/);
  const close = t.mock.fn(fs.closeSync);
  assert.throws(() => readChecked(file('b'), null, true, { ...fs, closeSync: close, readSync() { throw Error(); } }));
  assert.equal(close.mock.callCount(), 1);
  watcher.stop();
  watcher.scan();
  assert.equal(unlink.mock.callCount(), 0);
  unlink.mock.restore();
});

test('previews count rejected rows, do not reveal contents, and enforce byte limits', () => {
  const preview = (name, text) => previewImport([], readFile(name, text)).summary;
  const mixed = preview('a.csv', csv + 'x,test.example,me,\n' + 'x,y,z,' + 'z'.repeat(10001));
  assert.deepEqual([mixed.total, mixed.added, mixed.skipped], [3, 1, 2]);
  assert.ok(!JSON.stringify(mixed).includes('sample'));
  assert.equal(preview('a.csv', 'name,url,username,password\nx,,u,').skipped, 1);
  assert.equal(preview('a.csv', 'type,login_uri,login_username,login_password\ncard,,,').skipped, 1);
  assert.equal(preview('a.json', '{"items":[{"type":2}]}').skipped, 1);
  assert.equal(preview('.env', 'KEY=sample\nOTHER=\nbad').skipped, 2);
  for (const text of [' ', 'name,url,username,password', csv + '"unfinished']) assert.throws(() => readCsv(text));
  const huge = '测'.repeat(Math.ceil(MAX_BYTES / 3));
  assert.throws(() => readFile('.env', huge), /20 MB/);
  assert.throws(() => readCsv(huge, { mapping: { password: 0 } }), /20 MB/);
  assert.equal(readCsv('x,y\n1,2').needsMapping, true);
});

test('legacy cleanup settings are ignored and a failed settings replacement is not published', t => {
  const file = path.join(tempDir(t), 'settings.json');
  fs.writeFileSync(file, '{"deleteGuidedExport":true}');
  const settings = createSettings(file);
  assert.equal(settings.get().deleteGuidedExport, undefined);
  const fail = t.mock.method(fs, 'renameSync', () => { throw Error(); });
  assert.throws(() => settings.update({ agentsPaused: true }));
  fail.mock.restore();
  assert.equal(settings.get().agentsPaused, false);
  assert.equal(createSettings(file).get().agentsPaused, false);
});

function fixture(t) {
  const file = path.join(tempDir(t), 'fixture.dkv');
  const control = { fail: '', writes: 0 };
  const fsImpl = new Proxy(fs, { get(target, method) {
    if (method === 'writeSync') return (fd, buf, pos, n) => {
      if (control.fail === 'full') return 0;
      return fs.writeSync(fd, buf, pos, Math.min(n, 4096), pos);
    };
    if (method === 'renameSync') return (from, to) => {
      if (to === file && control.fail === 'replace') throw Error('synthetic failure');
      if (to === file) control.writes++;
      return fs.renameSync(from, to);
    };
    if (control.fail === method) return () => { throw Error('synthetic failure'); };
    return target[method];
  } });
  return { file, control, v: createVault({ file, outer: fakeOuter, kdf: FAST_KDF, fsImpl }) };
}

test('failed creation, master change, pending audit and raced lock leave no dirty state', async t => {
  const { v, file, control } = fixture(t);
  control.fail = 'replace';
  await assert.rejects(v.create(master));
  assert.equal(v.unlocked(), false);
  assert.equal(fs.existsSync(file), false);
  control.fail = '';
  const creating = v.create(master);
  v.lock();
  await assert.rejects(creating);
  await v.create(master);
  const changing = v.changeMaster(master, 'other master');
  v.lock();
  await assert.rejects(changing);
  const opening = v.unlock(master);
  v.lock();
  await assert.rejects(opening);
  await assert.rejects(v.unlock(master, () => false));
  v.log({ action: 'pending' });
  control.fail = 'replace';
  await assert.rejects(v.unlock(master));
  assert.equal(v.unlocked(), false);
  control.fail = '';
  await v.unlock(master);
  control.fail = 'replace';
  await assert.rejects(v.changeMaster(master, 'different master'));
  control.fail = '';
  v.save();
  v.lock();
  await v.unlock(master);
  assert.equal(v.logs().length, 1);
});

test('every failed mutation remains absent through subsequent audit, backup and reopen', async t => {
  const { v, file, control } = fixture(t);
  await v.create(master);
  const a = v.add(row('A'));
  v.add(row('A'));
  const { batchId } = v.importRows([row('B')]);
  const before = v.entries();
  const disk = fs.readFileSync(file);
  const rev = v.entryRevision();
  a.agents.codex = false;
  v.find(a.id).tags.push('bad');
  v.entries()[0].history.push({});
  for (const fail of ['openSync', 'full', 'fsyncSync', 'copyFileSync', 'replace']) {
    control.fail = fail;
    for (const op of [
      () => v.add(row('D')), () => v.remove(a.id), () => v.update(a.id, { password: 'changed' }),
      () => v.importRows([row('E')]), () => v.markExposed(a.id), () => v.undoImport(batchId),
      () => v.removeDuplicates(), () => v.log({ action: 'list' }),
    ]) {
      assert.throws(op, { code: 'save-failed' });
      assert.deepEqual(v.entries(), before);
      assert.equal(v.entryRevision(), rev);
      assert.equal(v.undoId(), batchId);
      assert.deepEqual(fs.readFileSync(file), disk);
    }
  }
  control.fail = '';
  v.log({ action: 'ok' });
  assert.deepEqual(await readBackup(fs.readFileSync(file + '.prev'), master, { outer: fakeOuter }), before);
  v.undoImport(batchId);
  v.lock();
  await v.unlock(master);
  assert.deepEqual(v.entries(), before.slice(0, 2));
  assert.equal(v.logs().length, 1);
  assert.equal(fs.readdirSync(path.dirname(file)).length, 2);
});

test('undo uses exact batch and version, preserves C, later changes and deleted entries', async t => {
  const { v } = fixture(t);
  await v.create(master);
  v.add(row('A'));
  const first = v.importRows([row('B')]).batchId;
  v.add(row('C'));
  v.undoImport(first);
  const names = () => v.entries().map(e => e.username);
  assert.deepEqual(names(), ['C', 'A']);
  assert.throws(() => v.undoImport(first));
  const previous = v.importRows([row('D')]).batchId;
  const next = v.importRows([row('B'), row('E'), row('F'), { ...row('A'), password: 'new' }]).batchId;
  assert.throws(() => v.undoImport(previous));
  const id = name => v.entries().find(e => e.username === name).id;
  v.update(id('B'), { agents: { codex: false } });
  v.remove(id('A'));
  v.update(id('E'), { notes: 'edit' });
  v.update(id('E'), { notes: '' });
  assert.equal(v.undoImport(next).conflicts, 3);
  assert.deepEqual(names(), ['C', 'D', 'B', 'E']);
  assert.equal(v.find(id('B')).agents.codex, false);
  v.add(row('D'));
  v.add(row('C'));
  const original = v.entries();
  v.removeDuplicates();
  v.undoImport(v.undoId());
  assert.deepEqual(v.entries(), original);
  v.removeDuplicates();
  v.markExposed(id('C'));
  assert.equal(v.undoImport(v.undoId()).conflicts, 1);
  assert.equal(names().filter(x => x === 'C').length, 1);
  assert.equal(names().filter(x => x === 'D').length, 2);
  v.removeDuplicates();
  v.lock();
  await v.unlock(master);
  assert.equal(v.canUndo(), false);
});

test('1/5/10 approvals and denials commit once, fail closed, and retain audit order on reopen', async t => {
  const { v, control, file } = fixture(t);
  await v.create(master);
  v.importRows(Array.from({ length: 1000 }, (_, i) => row('u' + i)));
  const entries = v.entries();
  let answer;
  const service = createService({ vault: v, session: createSession(), ask: { confirm: () => answer },
    onAuditFailure: () => { throw Error('renderer closed'); } });
  for (const n of [1, 5, 10]) {
    const env = Object.fromEntries(entries.slice(0, n).map((e, i) => ['TEST_' + i, e.id]));
    const request = () => service.handle({ op: 'secrets', agent: 'codex', args: { env, command: 'sensitive argument' } });
    for (answer of ['once', 'deny']) {
      const start = control.writes;
      const before = v.logs();
      control.fail = 'replace';
      await assert.rejects(request(), { code: 'audit-failed' });
      assert.deepEqual(v.logs(), before);
      control.fail = '';
      if (answer === 'once') await request();
      else await assert.rejects(request(), { code: 'denied' });
      assert.equal(control.writes, start + 1);
      assert.deepEqual(v.logs().slice(0, n).map(r => r.ref), Object.values(env).reverse());
      assert.equal(v.logs().length, before.length + n);
      assert.deepEqual(await readBackup(fs.readFileSync(file + '.prev'), master, { outer: fakeOuter }), entries);
    }
  }
  assert.equal(service.auditFailures(), 6);
  const logs = v.logs();
  assert.ok(!JSON.stringify(logs).includes('sensitive argument'));
  v.lock();
  await v.unlock(master);
  assert.deepEqual(v.logs(), logs);
});

test('reading commits exposure with the audit, copy never repeats on audit failure', async t => {
  const { v, control } = fixture(t);
  await v.create(master);
  const entry = v.add({ ...row('A'), allowPlaintext: true });
  let copies = 0;
  const service = createService({ vault: v, session: createSession(), ask: { confirm: () => 'once' },
    clipboard: { copy: () => ++copies } });
  const request = op => service.handle({ op, agent: 'codex', args: { ref: entry.id } });
  control.fail = 'replace';
  await assert.rejects(request('read'), { code: 'audit-failed' });
  assert.equal(v.find(entry.id).exposedAt, null);
  await assert.rejects(request('copy'), /Do not repeat/);
  assert.equal(copies, 1);
  control.fail = '';
  const start = control.writes;
  await request('read');
  assert.equal(control.writes, start + 1);
  assert.ok(v.find(entry.id).exposedAt);
  v.logBatch(Array.from({ length: 1001 }, () => ({ action: 'list' })));
  assert.equal(v.logs().length, 1000);
  v.lock();
  v.logBatch(Array.from({ length: 250 }, () => ({ action: 'locked' })));
  await v.unlock(master);
  assert.equal(v.logs().filter(r => r.action === 'locked').length, 200);
});

test('vault accepts 20,000 distinct entries and rejects overflow without changes', async t => {
  const { v } = fixture(t);
  await v.create(master);
  v.importRows(Array.from({ length: 20000 }, (_, i) => row('user' + i)));
  assert.throws(() => v.importRows([row('extra')]), { code: 'full' });
  assert.equal(v.info().count, 20000);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { require, tempDir } from './helpers.mjs';

const { createAskQueue } = require('../desktop/ask-queue.cjs');
const { installBridge, watchDownloads } = require('../desktop/helpers.cjs');
const { createSettings } = require('../desktop/settings.cjs');

test('ask queue: unlocks first, one at a time, timeouts say no, lock refuses waiting requests', async t => {
  // The queue's own timers do not keep the process alive; this one does, for the test.
  const keepAlive = setInterval(() => {}, 1000);
  t.after(() => clearInterval(keepAlive));
  let open = false;
  const shown = [];
  let hidden = 0;
  const ask = createAskQueue({ isUnlocked: () => open, onShow: head => shown.push(head), onHide: () => hidden++,
    timeouts: { unlock: 1000, confirm: 30, propose: 1000 } });
  const confirm = ask.confirm({ agentName: 'Claude', op: 'fill' });
  const unlockA = ask.unlock({ agentName: 'Claude' });
  const unlockB = ask.unlock({ agentName: 'Codex' });
  assert.equal(ask.current().type, 'unlock');
  assert.equal(ask.current().waiting, 2);
  open = true;
  ask.unlocked();
  assert.deepEqual(await Promise.all([unlockA, unlockB]), [true, true]);
  assert.equal(ask.current().type, 'confirm');
  assert.equal(await confirm, 'deny', 'times out as deny');
  assert.ok(hidden >= 1);
  assert.equal(await ask.unlock({}), true, 'already open');
  const second = ask.confirm({ op: 'copy' });
  assert.equal(ask.answer(ask.current().id, 'grant'), true);
  assert.equal(await second, 'grant');
  assert.equal(ask.answer(999, 'once'), false);
  const propose = ask.propose({ title: 'x' });
  ask.locked();
  assert.equal(await propose, null);
  assert.ok(shown.length >= 3);
});

test('installBridge copies once, replaces a changed copy, and leaves the same one alone', t => {
  const dir = tempDir(t);
  const source = path.join(dir, 'src', 'bridge.exe');
  const target = path.join(dir, 'bin', 'bridge.exe');
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, 'v1');
  assert.deepEqual(installBridge({ source, target }), { path: target, updated: true });
  assert.deepEqual(installBridge({ source, target }), { path: target });
  fs.writeFileSync(source, 'v2');
  assert.equal(installBridge({ source, target }).updated, true);
  assert.equal(fs.readFileSync(target, 'utf8'), 'v2');
  assert.equal(installBridge({ source: path.join(dir, 'missing'), target }).path, null);
});

test('watchDownloads picks up a finished password CSV and ignores other files', async t => {
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, 'old.csv'), 'name,url,username,password\n');
  const found = new Promise(resolve => {
    const watcher = watchDownloads({ dir, since: Date.now() - 1000, timeoutMs: 8000, onFile: resolve, onTimeout: () => resolve(null) });
    t.after(() => watcher.stop());
  });
  const old = path.join(dir, 'old.csv');
  fs.utimesSync(old, new Date(Date.now() - 60000), new Date(Date.now() - 60000)); // from before the export started
  fs.writeFileSync(path.join(dir, 'report.csv'), 'a,b,c\n1,2,3\n');
  fs.writeFileSync(path.join(dir, 'Chrome Passwords.csv'), 'name,url,username,password,note\nA,https://a.com,u,p,\n');
  assert.equal(path.basename(await found), 'Chrome Passwords.csv');
});

test('settings keep only known values', t => {
  const file = path.join(tempDir(t), 'settings.json');
  const settings = createSettings(file);
  assert.equal(settings.get().theme, 'dungeon');
  settings.update({ theme: 'minimal', lockHours: 7, language: 'en', extra: 'x' });
  const reread = createSettings(file).get();
  assert.equal(reread.theme, 'minimal');
  assert.equal(reread.lockHours, 12);
  assert.equal(reread.language, 'en');
  assert.equal(reread.extra, undefined);
});

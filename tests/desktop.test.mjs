import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { require, tempDir } from './helpers.mjs';

const { createAskQueue } = require('../desktop/ask-queue.cjs');
const { installBridge, watchDownloads, openBrowserPage, createTyper, BROWSERS } = require('../desktop/helpers.cjs');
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

test('openBrowserPage: a local page with a one-time marker, then the helper types the browser\'s own address', async t => {
  const dir = tempDir(t);
  const spawned = [];
  const spawnImpl = (file, args) => { spawned.push([file, ...args]); return { unref() {}, on() {} }; };
  const browser = { ...BROWSERS.chrome, file: 'C:\\Chrome\\chrome.exe' };

  // Without the helper (not Windows): the page itself tells the user what to do.
  const manual = await openBrowserPage({ browser, binary: null, dir, zh: true, platform: 'linux', spawnImpl });
  assert.equal(manual.status, 'manual');
  assert.equal(manual.url, 'chrome://password-manager/settings');
  assert.match(manual.marker, /^Daykey-[0-9a-f]{6}$/);
  // The browser gets a file address it accepts, never the chrome:// one it would drop.
  assert.equal(spawned[0][0], 'C:\\Chrome\\chrome.exe');
  assert.match(spawned[0][1], /^file:\/\/.*open-passwords\.html$/);
  const html = fs.readFileSync(manual.file, 'utf8');
  assert.ok(html.includes(`<title>${manual.marker} · `));
  assert.ok(html.includes('chrome://password-manager/settings'));
  assert.ok(html.includes('导出密码'));

  if (process.platform === 'win32') return; // the stand-in helper below is a shell script
  const helper = path.join(dir, 'helper.sh');
  const jobFile = path.join(dir, 'job.json');
  fs.writeFileSync(helper, `#!/bin/sh\ncat > "${jobFile}"\necho '{"status":"opened","title":"Password Manager"}'\n`, { mode: 0o755 });
  const opened = await openBrowserPage({ browser: { ...BROWSERS.edge, file: 'msedge' }, binary: helper, dir, zh: false, platform: 'win32', spawnImpl });
  assert.equal(opened.status, 'opened');
  const job = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
  assert.deepEqual([job.url, job.exe, job.marker], ['edge://settings/autofill/passwords', 'msedge.exe', opened.marker]);
  assert.ok(fs.readFileSync(opened.file, 'utf8').includes('Export passwords'));

  // The browser never came to the front: the caller falls back to the manual steps.
  fs.writeFileSync(helper, `#!/bin/sh\ncat > /dev/null\necho '{"status":"not-in-front","title":"Inbox"}'\nexit 3\n`, { mode: 0o755 });
  const missed = await openBrowserPage({ browser, binary: helper, dir, platform: 'win32', spawnImpl });
  assert.deepEqual([missed.status, missed.reason], ['manual', 'not-in-front']);
});

test('settings keep only known values', t => {
  const file = path.join(tempDir(t), 'settings.json');
  const settings = createSettings(file);
  assert.equal(settings.get().appearance, 'system');
  settings.update({ appearance: 'dark', theme: 'dungeon', lockHours: 7, language: 'en', extra: 'x' });
  const reread = createSettings(file).get();
  assert.equal(reread.appearance, 'dark');
  assert.equal(reread.theme, undefined);
  assert.equal(reread.lockHours, 12);
  assert.equal(reread.language, 'en');
  assert.equal(reread.extra, undefined);
});

test('typer: sends the site with the job and explains a refused target without typing', async () => {
  const jobs = [];
  const answers = [
    null,
    Object.assign(new Error('wrong-site host=claude.ai'), { code: 'wrong-site' }),
    Object.assign(new Error('not-password after-username'), { code: 'not-password' }),
    Object.assign(new Error('no-page scheme=file'), { code: 'no-page' }),
    Object.assign(new Error('focus-daykey'), { code: 'focus-daykey' }),
  ];
  const typer = createTyper({
    binary: () => 'bridge.exe', excludePids: () => [11], delayMs: 0, platform: 'win32',
    run: async (binary, command, job) => { jobs.push({ binary, command, job }); const answer = answers.shift(); if (answer) throw answer; },
  });
  const parts = [{ text: 'me', password: false }, { text: 'pw', password: true }];
  await typer.type({ parts, submit: true, site: 'example.com', secure: true });
  assert.deepEqual(jobs[0], { binary: 'bridge.exe', command: 'type', job: { parts, submit: true, exclude: [11], site: 'example.com', secure: true } });

  await assert.rejects(typer.type({ parts, submit: true, site: 'example.com' }), error => {
    assert.equal(error.code, 'wrong-target');
    assert.equal(error.detail, 'wrong-site host=claude.ai');
    assert.match(error.message, /on claude\.ai, not on example\.com, so nothing was typed/);
    return true;
  });
  await assert.rejects(typer.type({ parts, submit: true, site: 'example.com' }), error => {
    assert.match(error.message, /user name was typed.*password was not typed and nothing was sent/);
    return true;
  });
  await assert.rejects(typer.type({ parts, submit: true, site: 'example.com' }), error => /not inside a web page/.test(error.message));
  await assert.rejects(typer.type({ parts, submit: true, site: 'example.com' }), error => error.code === 'no-target');
  for (const { job } of jobs) assert.ok(!JSON.stringify(job.exclude).includes('pw'));
});

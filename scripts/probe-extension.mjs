// Windows opt-in integration test. Dedicated temporary browser profile, test-only
// native host name, synthetic vault and intercepted HTTPS requests only.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { promisify } from 'node:util';
import { execFile, execFileSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { pipeAddress, createPipeServer, writeBridgeConfig } = require('../core/pipe-server.cjs');
const { createBrowser } = require('../core/browser.cjs');
const { createVault } = require('../core/vault.cjs');
const { createSession } = require('../core/session.cjs');
const { createService } = require('../core/service.cjs');
const { createAskQueue } = require('../desktop/ask-queue.cjs');
const { registerHost, HOST, ORIGIN } = require('../desktop/native.cjs');

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'daykey-web-test-'));
const host = 'com.daykey.test_' + crypto.randomBytes(12).toString('hex');
const exe = path.join(work, 'bridge.exe');
const ext = path.join(work, 'extension');
const origin = 'https://login.daykey.test';
const username = 'fixture@example.test';
const password = 'demo-密碼-"&-only!';
const vault = createVault({ file: path.join(work, 'fixture.dkv') });
const session = createSession();
const ask = createAskQueue({ isUnlocked: vault.unlocked });
const browser = createBrowser({ vault, session, ask, settings: () => ({}), keysFile: path.join(work, 'keys.json') });
const service = createService({ vault, session, ask, browser });
const address = pipeAddress({ dir: work });
const token = crypto.randomUUID();
const agentServer = createPipeServer({ address, token, handle: service.handle });
const config = path.join(work, 'bridge.json');
const keys = [];
const html = '<meta charset="utf-8"><form method="post"><h1>Sign in</h1><input name="email" autocomplete="username" type="email"><input type="password" name="secret" autocomplete="current-password"><button>Sign in</button></form>';
const scripts = '<script>const form=document.querySelector("form");window.received={};form.addEventListener("input", e=>window.received[e.target.name]=e.target.value);form.onsubmit=e=>{e.preventDefault();window.sent=true}</script>';
async function until(condition, label) {
  for (let i = 0; i < 160; i++) {
    if (await condition()) return;
    await wait(50);
  }
  throw Error('Timed out: ' + label);
}
let context;
try {
  fs.copyFileSync('build/bin/daykey-bridge.exe', exe);
  fs.cpSync('extension', ext, { recursive: true });
  // Grant only the synthetic test origin for this noninteractive profile.
  const manifest = require(path.join(ext, 'manifest.json'));
  manifest.host_permissions = [origin + '/*'];
  fs.writeFileSync(path.join(ext, 'manifest.json'), JSON.stringify(manifest));
  const worker = path.join(ext, 'worker.js');
  fs.writeFileSync(worker, fs.readFileSync(worker, 'utf8').replace(HOST, host));
  await vault.create('synthetic vault only');
  session.start();
  const { id: ref } = vault.add({ title: 'Fixture', username, password, url: origin + '/login' });
  const other = vault.add({ title: 'Wrong site', username, password, url: 'https://other.daykey.test' });
  await agentServer.listen();
  writeBridgeConfig(config, { pipe: address, token, appPath: '', version: '0.4.0' });
  const pipe = await browser.listen();
  fs.writeFileSync(path.join(work, 'browser.json'), JSON.stringify({ pipe }));
  registerHost(exe, host, (reg, args, options) => {
    execFileSync(reg, args, options);
    keys.push([reg, args[1]]);
  });
  const channel = process.argv[2] || 'chromium';
  context = await chromium.launchPersistentContext(path.join(work, 'profile'), {
    channel, headless: true, args: ['--disable-extensions-except=' + ext, '--load-extension=' + ext, '--disable-background-networking'],
  });
  let pageBody = html + scripts;
  await context.route(/^https?:/, route => route.request().url().startsWith(origin + '/') ?
    route.fulfill({ contentType: 'text/html', body: pageBody }) : route.abort());
  const page = context.pages()[0];
  await page.goto(origin + '/login');
  const popup = await context.newPage();
  const errors = [];
  popup.on('pageerror', error => errors.push(error.name));
  await popup.goto(ORIGIN + 'popup.html');
  await popup.locator('input[type=text]').fill(browser.pair().code, { timeout: 4000 });
  await popup.locator('#pair').click();
  await until(() => browser.state().connected === 1, 'native pairing');
  console.log('PASS', channel, 'real native host and extension pairing');
  await page.bringToFront();
  const request = (id = ref, submit = false) => service.handle({ agent: 'codex', op: 'fill', args: { ref: id, field: 'browser', submit } });
  await assert.rejects(request(), { code: 'no-form' });
  await popup.evaluate(origin => chrome.runtime.sendMessage({ type: 'allow', origin, allow: true }), origin);
  await assert.rejects(request(other.id), { code: 'no-form' });
  console.log('PASS site opt-in and exact origin');
  const approve = async (submit = false, count = 1) => {
    await until(() => ask.current()?.op === 'browser', 'approval');
    const prompt = ask.current();
    assert.equal(prompt.entries.length, count);
    assert.equal(prompt.origin, origin);
    assert.ok(!JSON.stringify(prompt).includes(password));
    assert.ok(ask.answer(prompt.id, { ref, submit }));
  };
  const actual = async () => page.evaluate(({ username, password }) => {
    const form = document.querySelector('form');
    const data = new FormData(form);
    return data.get('email') === username && data.get('secret') === password &&
      window.received.email === username && window.received.secret === password;
  }, { username, password });
  const second = vault.add({ title: 'Alternate account', url: origin, username: 'second@example.test', password: 'fixture-alt' });
  await until(() => popup.locator('#fill').isVisible(), 'extension UI');
  await popup.locator('#fill').evaluate(button => button.click());
  await approve(false, 2);
  await until(() => vault.logs()[0]?.result === 'ok', 'verified manual fill');
  assert.ok(await actual());
  assert.ok(!await page.evaluate(() => window.sent));
  vault.remove(second.id);
  console.log('PASS account selection, manual form values, page input events and no auto-submit');
  await page.goto(origin + '/login');
  const agent = promisify(execFile)(exe, ['do', 'codex', 'fill', 'ref=' + ref, 'field=browser', 'submit=true'], {
    env: { ...process.env, DAYKEY_BRIDGE_CONFIG: config }, windowsHide: true, timeout: 20000,
  });
  await approve(true);
  const output = await agent;
  assert.equal(output.stderr, '');
  assert.deepEqual(JSON.parse(output.stdout), { verified: true, submitted: true });
  assert.ok(await actual());
  assert.ok(await page.evaluate(() => window.sent));
  console.log('PASS Go CLI through agent pipe and paired browser, verified receipt and authorized submit event');
  // A controlled field may replace the submitted value in its input handler.
  // Confirm a real React change handler received both values and retained them.
  const controlled = await require('esbuild').build({
    stdin: { resolveDir: process.cwd(), contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      function Login() {
        const [state, set] = React.useState({ email: '', secret: '' });
        window.received = state;
        return React.createElement('form', { method: 'post' },
          ...['email', 'secret'].map(name => React.createElement('input', {
            key: name, name, type: name === 'email' ? 'email' : 'password',
            value: state[name], onChange: e => set({ ...state, [name]: e.target.value }),
          })), React.createElement('button', null, 'Sign in'));
      }
      createRoot(document.getElementById('app')).render(React.createElement(Login));` },
    bundle: true, write: false, define: { 'process.env.NODE_ENV': '"production"' },
  });
  pageBody = '<meta charset="utf-8"><div id="app"></div>';
  await page.goto(origin + '/login');
  await page.addScriptTag({ content: controlled.outputFiles[0].text });
  await page.locator('[name=secret]').waitFor();
  const react = request();
  await approve();
  assert.deepEqual(await react, { verified: true, submitted: false });
  assert.ok(await actual());
  console.log('PASS React controlled inputs retained both values');
  // Verify the bytes the browser would actually POST without contacting a server.
  pageBody = html;
  await page.goto(origin + '/login');
  const navigated = page.waitForEvent('framenavigated', { predicate: frame => frame === page.mainFrame(), timeout: 6000 });
  const posted = page.waitForRequest(req => req.method() === 'POST' && req.url() === origin + '/login', { timeout: 6000 });
  const submit = request(ref, true);
  await approve(true);
  const [outcome, outgoing] = await Promise.all([submit, posted, navigated]);
  const data = new URLSearchParams(outgoing.postData());
  assert.ok(data.get('email') === username && data.get('secret') === password);
  assert.deepEqual(outcome, { verified: true, submitted: true });
  await page.waitForLoadState('load');
  console.log('PASS actual browser POST body captured locally');
  for (const [name, body] of [
    ['hidden parent', '<div style="opacity:0">' + html + '</div>'],
    ['sign-up', html.replace('current-password', 'new-password')],
    ['registration', html.replaceAll('Sign in', 'Create account')],
    ['reset', html.replaceAll('Sign in', 'Reset password')],
    ['two forms', html + html],
    ['chat', '<textarea></textarea>'],
    ['hidden', html.replace('type="password"', 'type="password" hidden')],
    ['foreign action', html.replace('<form', '<form action="https://other.daykey.test/"')],
    ['iframe', '<iframe srcdoc="' + html.replaceAll('"', '&quot;') + '"></iframe>'],
  ]) {
    pageBody = body;
    await page.goto(origin + '/login');
    await assert.rejects(request(), { code: 'no-form' });
    assert.equal(ask.size(), 0);
    console.log('PASS refused', name);
  }
  pageBody = html.replace('utf-8', 'windows-1252') + scripts;
  await page.goto(origin + '/login');
  const incompatible = assert.rejects(request(ref, true), { code: 'unverified' });
  await approve(true);
  await incompatible;
  assert.equal(await page.locator('[name=secret]').inputValue(), '');
  assert.ok(!await page.evaluate(() => window.sent));
  console.log('PASS rejected unsafe legacy character encoding');
  pageBody = html + scripts;
  for (const mode of ['clear', 'replace', 'different user', 'deny', 'edit', 'switch', 'lock']) {
    await page.goto(origin + '/login');
    if (mode === 'clear') await page.evaluate(() => document.querySelector('[name=secret]').oninput = function () { setTimeout(() => this.value = '', 90); });
    if (mode === 'different user') await page.locator('[name=email]').fill('other@example.test');
    const pending = assert.rejects(request(ref, true), { code: /unverified|denied|changed|cancelled/ });
    await until(() => ask.current(), 'approval ' + mode);
    const old = ask.current().id;
    if (mode === 'replace') await page.evaluate(() => { const el = document.querySelector('[name=secret]'); el.replaceWith(el.cloneNode()); });
    if (mode === 'edit') vault.update(ref, { notes: 'changed' });
    if (mode === 'switch') await popup.bringToFront();
    else if (mode === 'lock') { browser.cancel(); vault.lock(); ask.locked(); }
    else if (mode === 'deny') ask.answer(old, 'deny');
    else await approve(true);
    await pending;
    assert.equal(ask.answer(old, { ref, submit: true }), false);
    await page.bringToFront();
    assert.equal(await page.locator('[name=secret]').inputValue(), '');
    assert.ok(!await page.evaluate(() => window.sent));
    console.log('PASS prevented false success:', mode);
  }
  await vault.unlock('synthetic vault only');
  assert.ok(!JSON.stringify(vault.logs()).includes(password));
  assert.deepEqual(errors, []);
  browser.forget();
  await until(() => !browser.state().connected, 'revocation');
  console.log('PASS audit redaction and revocation');
} finally {
  try { await context?.close(); }
  finally {
    await agentServer.close();
    await browser.close();
    vault.lock();
    for (const [reg, key] of keys) {
      if (key.endsWith('\\' + host)) execFileSync(reg, ['delete', key, '/f'], { windowsHide: true, stdio: 'ignore' });
    }
    assert.equal(path.dirname(work), path.resolve(os.tmpdir()));
    assert.ok(path.basename(work).startsWith('daykey-web-test-'));
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  }
}

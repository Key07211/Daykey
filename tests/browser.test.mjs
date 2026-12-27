import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import net from 'node:net';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { require, tempDir, FAST_KDF } from './helpers.mjs';

const { createBrowser, originOf } = require('../core/browser.cjs');
const { createVault } = require('../core/vault.cjs');
const { createSession } = require('../core/session.cjs');
const { pipeAddress } = require('../core/pipe-server.cjs');
const { createService } = require('../core/service.cjs');
const { ORIGIN } = require('../desktop/native.cjs');
const manifest = require('../extension/manifest.json');

test('fixed extension ID and opt-in host access, no blanket content scripts', () => {
  const id = crypto.createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex')
    .slice(0, 32).replace(/./g, x => String.fromCharCode(97 + parseInt(x, 16)));
  assert.equal(ORIGIN, 'chrome-extension://' + id + '/');
  assert.equal(manifest.version, require('../package.json').version);
  assert.equal(manifest.host_permissions, undefined);
  assert.equal(manifest.content_scripts, undefined);
  assert.ok(manifest.permissions.includes('activeTab'));
});

test('only exact HTTPS origins match, including nonstandard ports', () => {
  assert.equal(originOf('EXAMPLE.test/account'), 'https://example.test');
  assert.equal(originOf('https://login.example.test:443/signin'), 'https://login.example.test');
  assert.equal(originOf('https://login.example.test:9443'), 'https://login.example.test:9443');
  for (const site of ['', 'file:///secret', 'http://login.example.test', 'https://example.test@other.test']) assert.equal(originOf(site), null);
});

test('a new browser requires an unlocked vault, pairing proof and a fresh session', { timeout: 12000 }, async t => {
  const dir = tempDir(t);
  const keysFile = path.join(dir, 'browser-keys.json');
  const vault = createVault({ file: path.join(dir, 'test.dkv'), kdf: FAST_KDF });
  const session = createSession();
  const browser = createBrowser({ vault, session, settings: () => ({}), keysFile });
  const address = await browser.listen(pipeAddress({ dir }));
  t.after(() => browser.close());
  const identity = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const key = identity.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  async function connect(code, valid = true) {
    const socket = net.connect(address);
    const lines = createInterface({ input: socket });
    const challenge = JSON.parse((await once(lines, 'line'))[0]);
    const signature = crypto.sign('sha256', Buffer.from(valid ? challenge.nonce : 'invalid'), {
      key: identity.privateKey, dsaEncoding: 'ieee-p1363',
    }).toString('base64');
    socket.write(JSON.stringify({ type: 'auth', code, signature, key }) + '\n');
    const answer = JSON.parse((await once(lines, 'line'))[0]);
    lines.close();
    socket.destroy();
    return answer.type;
  }
  assert.throws(() => browser.pair(), { code: 'locked' });
  await vault.create('demo vault fixture');
  session.start();
  assert.equal(await connect(), 'unpaired');
  const { code } = browser.pair();
  assert.equal(await connect(code, false), 'unpaired');
  assert.equal(await connect('00000000'), 'unpaired');
  assert.equal(await connect(code), 'connected');
  assert.equal(await connect(), 'connected');
  browser.forget();
  assert.equal(await connect(code), 'unpaired');
  const next = browser.pair();
  browser.cancel();
  assert.equal(await connect(next.code), 'unpaired');
});

test('browser failure, disabled agent and missing extension never fall back to keyboard', async t => {
  const vault = createVault({ file: path.join(tempDir(t), 'demo.dkv'), kdf: FAST_KDF });
  await vault.create('synthetic master');
  const { id: ref } = vault.add({ kind: 'login', url: 'https://example.test', username: 'fixture',
    password: 'sample', agents: { claude: false } });
  const session = createSession();
  const browser = createBrowser({ vault, session, settings: () => ({}) });
  let typed = 0;
  for (const installed of [null, browser]) {
    const service = createService({ vault, session, browser: installed, typer: { type() { typed++; } } });
    const request = agent => service.handle({ agent, op: 'fill', args: { ref, field: 'browser' } });
    await assert.rejects(request('claude'), { code: 'not-allowed' });
    await assert.rejects(request('codex'), { code: 'no-browser' });
  }
  assert.equal(typed, 0);
});

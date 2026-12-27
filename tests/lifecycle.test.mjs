import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { require, tempDir, FAST_KDF } from './helpers.mjs';

const { createAskQueue } = require('../desktop/ask-queue.cjs');
const { createService } = require('../core/service.cjs');
const { createSession } = require('../core/session.cjs');
const { createVault } = require('../core/vault.cjs');
const { createPipeServer, pipeAddress, writeBridgeConfig } = require('../core/pipe-server.cjs');
const { checkRequest } = require('../core/request.cjs');

async function until(condition) {
  for (let i = 0; i < 250; i++) {
    if (condition()) return;
    await wait(10);
  }
  assert.fail('timed out waiting for lifecycle transition');
}

async function setup(t) {
  const dir = tempDir(t);
  const vault = createVault({ file: path.join(dir, 'demo.dkv'), kdf: FAST_KDF });
  await vault.create('example master');
  const ref = vault.add({ title: 'Demo', password: 'fixture' }).id;
  const ask = createAskQueue({ isUnlocked: vault.unlocked });
  const calls = [];
  const settings = {};
  const service = createService({
    vault, ask, session: createSession(), settings: () => settings,
    typer: { async type() { await wait(60); checkRequest(); calls.push('type'); } },
    clipboard: { copy() { calls.push('copy'); return 30; } },
  });
  const address = pipeAddress({ dir });
  const server = createPipeServer({ address, token: 'fixture', handle: service.handle, readMs: 200 });
  await server.listen();
  t.after(() => server.close());
  function send(op, extra = {}) {
    const client = net.connect(address);
    client.on('error', () => {});
    if (op) client.write(JSON.stringify({ token: 'fixture', agent: 'codex', args: { ref }, op, ...extra }) + '\n');
    else client.write('{');
    return client;
  }
  return { dir, vault, ask, ref, calls, settings, address, server, send };
}

test('A disconnects, its stale approval cannot approve B, lock cancels old requests', async t => {
  const { send, ask, server, calls, vault } = await setup(t);
  const a = send('copy');
  await until(() => ask.size() === 1);
  const old = ask.current().id;
  const b = send('copy');
  await until(() => ask.size() === 2);
  assert.equal(ask.answer(old + 1, 'once'), false);
  a.destroy();
  await until(() => ask.size() === 1);
  assert.equal(ask.answer(old, 'once'), false);
  const reply = once(b, 'data');
  assert.equal(ask.answer(ask.current().id, 'once'), true);
  assert.equal(JSON.parse((await reply)[0]).ok, true);
  assert.deepEqual(calls, ['copy']);
  const c = send('propose');
  await until(() => ask.size() === 1);
  const stale = ask.current().id;
  server.cancelAll();
  vault.lock();
  assert.equal(ask.answer(stale, {}), false);
  c.destroy();
  await until(() => !server.counts().tasks && !server.counts().sockets);
});

test('approval is bound to entry version, pause and cancellation through the typing delay', async t => {
  const { send, ask, vault, ref, calls, settings, server } = await setup(t);
  for (const mode of ['edit', 'pause', 'abort']) {
    const c = send(mode === 'abort' ? 'fill' : 'copy');
    await until(() => ask.size() === 1);
    if (mode === 'edit') vault.update(ref, { notes: 'edited' });
    if (mode === 'pause') settings.agentsPaused = true;
    const reply = mode === 'abort' ? null : once(c, 'data');
    ask.answer(ask.current().id, 'once');
    if (reply) assert.equal(JSON.parse((await reply)[0]).ok, false);
    else { await wait(5); c.destroy(); }
    await until(() => server.counts().tasks === 0);
    settings.agentsPaused = false;
  }
  assert.deepEqual(calls, []);
});

test('incomplete lines and expired budgets time out; close drains pending sockets', async t => {
  const { send, server, ask } = await setup(t);
  for (const client of [send(), send('copy', { deadlineMs: Date.now() + 500 })]) {
    const [bytes] = await once(client, 'data');
    assert.equal(JSON.parse(bytes).error.code, 'timeout');
  }
  const pending = send('copy');
  await until(() => ask.size() === 1);
  await server.close();
  pending.destroy();
  await until(() => ask.size() === 0 && server.counts().sockets === 0);
  assert.equal(server.counts().tasks, 0);
});

test('queue enforces capacity, shared unlock, per-request cancellation and absolute expiry', async () => {
  let now = 0;
  const q = createAskQueue({ isUnlocked: () => false, limit: 2, now: () => now });
  const a = q.unlock({}, { requestId: 'a' });
  const b = q.unlock({}, { requestId: 'b' });
  await assert.rejects(q.confirm({}), { code: 'busy' });
  q.cancel('a');
  assert.equal(await a, false);
  q.unlocked();
  assert.equal(await b, true);
  const p = q.propose({}, { deadline: 10 });
  const id = q.current().id;
  now = 11;
  assert.equal(q.current(), null);
  assert.equal(q.answer(id, {}), false);
  q.cancelAll();
  assert.equal(await p, null);
});

const binary = path.resolve('build/bin', process.platform === 'win32' ? 'daykey-bridge.exe' : 'daykey-bridge');
test('Go MCP cancellation and EOF close their own Windows pipe requests', { skip: !fs.existsSync(binary) }, async t => {
  const { dir, address, ask, server } = await setup(t);
  const config = path.join(dir, 'bridge.json');
  writeBridgeConfig(config, { pipe: address, token: 'fixture', appPath: '', version: 'fixture' });
  const child = spawn(binary, ['mcp', 'codex'], { env: { ...process.env, DAYKEY_BRIDGE_CONFIG: config } });
  t.after(() => child.kill());
  const send = msg => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
  for (const id of [1, 2]) send({ id, method: 'tools/call', params: { name: 'daykey_propose', arguments: { title: 'fixture' + id } } });
  await until(() => ask.size() === 2);
  send({ method: 'notifications/cancelled', params: { requestId: 1 } });
  await until(() => ask.size() === 1);
  assert.equal(ask.current().title, 'fixture2');
  child.stdin.end();
  await until(() => ask.size() === 0 && server.counts().tasks === 0 && child.exitCode === 0);
});

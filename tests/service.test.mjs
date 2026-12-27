import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { require, FAST_KDF, tempDir, clock } from './helpers.mjs';

const { createVault } = require('../core/vault.cjs');
const { createService } = require('../core/service.cjs');
const { createSession } = require('../core/session.cjs');

const MASTER = 'correct horse battery';

async function setup(t, { answers = [], unlock = true, settings = {} } = {}) {
  const now = clock();
  const vault = createVault({ file: path.join(tempDir(t), 'v.dkv'), kdf: FAST_KDF, now });
  await vault.create(MASTER);
  const github = vault.add({ title: 'GitHub', url: 'https://github.com', username: 'me@example.com', password: 'gh-secret-123' });
  const openai = vault.add({ kind: 'apikey', title: 'OpenAI', envName: 'OPENAI_API_KEY', password: 'sk-proj-secret' });
  const readable = vault.add({ title: 'Wifi', url: 'router.local', username: 'admin', password: 'wifi-pass', allowPlaintext: true });
  const hidden = vault.add({ title: 'Bank', url: 'bank.example', username: 'me', password: 'bank-pass', agents: { claude: false } });
  const session = createSession({ now });
  session.start();
  const calls = { confirm: [], unlock: 0, typed: [], copied: [], propose: [] };
  const queue = [...answers];
  const ask = {
    async unlock() { calls.unlock++; if (unlock) await vault.unlock(MASTER); return unlock; },
    async confirm(request) { calls.confirm.push(request); return queue.shift() ?? 'deny'; },
    async propose(request) { calls.propose.push(request); return request.title === 'no' ? null : vault.add({ ...request, password: 'typed-by-user' }); },
  };
  const typer = { async type(job) { calls.typed.push(job); } };
  const clipboard = { copy(value) { calls.copied.push(value); return 30; } };
  const service = createService({ vault, session, ask, typer, clipboard, settings: () => settings, version: '0.1.0' });
  return { vault, service, calls, ids: { github: github.id, openai: openai.id, readable: readable.id, hidden: hidden.id } };
}

const call = (service, agent, op, args) => service.handle({ agent, op, args });

test('list never contains secrets and hides entries the agent may not use', async t => {
  const { service } = await setup(t);
  const { entries } = await call(service, 'claude', 'list', {});
  assert.equal(entries.length, 3);
  const text = JSON.stringify(entries);
  for (const secret of ['gh-secret-123', 'sk-proj-secret', 'wifi-pass', 'Bank']) assert.ok(!text.includes(secret), secret);
  assert.deepEqual(Object.keys(entries[0]).sort(), ['canRead', 'envName', 'kind', 'provider', 'ref', 'site', 'title', 'username'].sort());
  const codex = await call(service, 'codex', 'list', { query: 'bank' });
  assert.equal(codex.entries.length, 1);
  const keys = await call(service, 'gemini', 'list', { kind: 'apikey' });
  assert.deepEqual(keys.entries.map(entry => entry.envName), ['OPENAI_API_KEY']);
});

test('fill asks, types, logs, and the grant skips the next question until cleared', async t => {
  const { service, calls, vault, ids } = await setup(t, { answers: ['grant', 'deny'] });
  const result = await call(service, 'claude', 'fill', { ref: ids.github });
  assert.equal(JSON.stringify(result).includes('gh-secret'), false);
  assert.deepEqual(calls.typed[0], { parts: [{ text: 'gh-secret-123', password: true }], submit: true, site: 'github.com', secure: true }, 'submits by default, only on the entry\'s site');
  assert.equal(result.submitted, true);
  assert.match(result.note, /Do not read the field/);
  await call(service, 'claude', 'fill', { ref: ids.github, field: 'username_then_password', submit: true });
  assert.equal(calls.confirm.length, 1, 'the grant covers this agent, action and entry, whatever the field');
  assert.deepEqual(calls.typed[1].parts, [{ text: 'me@example.com', password: false }, { text: 'gh-secret-123', password: true }]);
  service.clearGrants();
  await assert.rejects(call(service, 'claude', 'fill', { ref: ids.github }), error => error.code === 'denied');
  const log = vault.logs();
  assert.ok(log.some(item => item.action === 'fill' && item.result === 'ok'));
  assert.ok(log.some(item => item.action === 'fill' && item.result === 'denied'));
  assert.ok(!JSON.stringify(log).includes('gh-secret-123'));
});

test('fill submits by default, except a user-name-only step or when told not to', async t => {
  const { service, calls, ids } = await setup(t, { answers: ['grant'] });
  await call(service, 'claude', 'fill', { ref: ids.github, field: 'username' });
  await call(service, 'claude', 'fill', { ref: ids.github, submit: false });
  await call(service, 'claude', 'fill', { ref: ids.github, field: 'username_then_password' });
  assert.deepEqual(calls.typed.map(job => job.submit), [false, false, true]);
});

test('grants are per agent, action and entry', async t => {
  const { service, calls, ids } = await setup(t, { answers: ['grant', 'once', 'once'] });
  await call(service, 'claude', 'fill', { ref: ids.github });
  await call(service, 'claude', 'fill', { ref: ids.github });
  assert.equal(calls.confirm.length, 1);
  await call(service, 'codex', 'fill', { ref: ids.github });
  await call(service, 'claude', 'copy', { ref: ids.github });
  assert.equal(calls.confirm.length, 3);
  assert.deepEqual(calls.copied, ['gh-secret-123']);
});

test('entries closed to an agent are refused; reading needs the per-entry switch and always asks', async t => {
  const { service, vault, ids } = await setup(t, { answers: ['grant', 'once'] });
  await assert.rejects(call(service, 'claude', 'fill', { ref: ids.hidden }), error => error.code === 'not-allowed');
  await assert.rejects(call(service, 'claude', 'read', { ref: ids.github }), error => error.code === 'no-plaintext');
  const first = await call(service, 'claude', 'read', { ref: ids.readable });
  assert.equal(first.password, 'wifi-pass');
  assert.ok(vault.find(ids.readable).exposedAt);
  await call(service, 'claude', 'read', { ref: ids.readable });
  await assert.rejects(call(service, 'claude', 'read', { ref: ids.readable }), error => error.code === 'denied');
  await assert.rejects(call(service, 'claude', 'fill', { ref: 'k_000000' }), error => error.code === 'not-found');
});

test('secrets for daykey run: by ref or by variable name, confirmed once with the command', async t => {
  const { service, calls, ids } = await setup(t, { answers: ['once', 'once'] });
  const byName = await call(service, 'codex', 'secrets', { env: { OPENAI_API_KEY: '' }, command: 'python app.py' });
  assert.deepEqual(byName.env, { OPENAI_API_KEY: 'sk-proj-secret' });
  assert.equal(calls.confirm[0].command, 'python app.py');
  assert.deepEqual(calls.confirm[0].envNames, ['OPENAI_API_KEY']);
  const byRef = await call(service, 'codex', 'secrets', { env: { GH_PASSWORD: ids.github } });
  assert.equal(byRef.env.GH_PASSWORD, 'gh-secret-123');
  await assert.rejects(call(service, 'codex', 'secrets', { env: { ANTHROPIC_API_KEY: '' } }), error => error.code === 'not-found');
  await assert.rejects(call(service, 'codex', 'secrets', { env: { 'BAD NAME': ids.github } }), error => error.code === 'bad-request');
  await assert.rejects(call(service, 'codex', 'secrets', {}), error => error.code === 'bad-request');
});

test('a locked vault asks to unlock first; a dismissed panel is an error', async t => {
  const { service, vault, calls } = await setup(t);
  vault.lock();
  const { entries } = await call(service, 'claude', 'list', {});
  assert.equal(calls.unlock, 1);
  assert.equal(entries.length, 3);
  const second = await setup(t, { unlock: false });
  second.vault.lock();
  await assert.rejects(call(second.service, 'claude', 'list', {}), error => error.code === 'locked');
  const status = await call(second.service, 'claude', 'status', {});
  assert.equal(status.unlocked, false);
  assert.equal(status.entries, null);
});

test('paused access, unknown agents and unknown actions', async t => {
  const { service } = await setup(t, { settings: { agentsPaused: true } });
  await assert.rejects(call(service, 'claude', 'list', {}), error => error.code === 'paused');
  assert.equal((await call(service, 'claude', 'status', {})).paused, true);
  await assert.rejects(call(service, 'chatgpt', 'list', {}), error => error.code === 'bad-request');
  await assert.rejects(call(service, 'claude', 'constructor', {}), error => error.code === 'bad-request');
});

test('propose saves what the user typed and returns only a ref', async t => {
  const { service, calls } = await setup(t);
  const result = await call(service, 'gemini', 'propose', { title: 'New site', url: 'new.example', username: 'me' });
  assert.match(result.ref, /^k_/);
  assert.ok(!JSON.stringify(result).includes('typed-by-user'));
  assert.equal(calls.propose[0].agentName, 'Gemini');
  await assert.rejects(call(service, 'gemini', 'propose', { title: 'no' }), error => error.code === 'denied');
});

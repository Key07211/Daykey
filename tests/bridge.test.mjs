import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile, execFileSync } from 'node:child_process';
import { require, FAST_KDF, tempDir } from './helpers.mjs';

const { createVault } = require('../core/vault.cjs');
const { createService } = require('../core/service.cjs');
const { createSession } = require('../core/session.cjs');
const { createPipeServer, pipeAddress, writeBridgeConfig } = require('../core/pipe-server.cjs');

const root = path.resolve(import.meta.dirname, '..');
const binary = path.join(root, 'build', 'bin', process.platform === 'win32' ? 'daykey-bridge.exe' : 'daykey-bridge');

function hasGo() {
  try { execFileSync('go', ['version'], { stdio: 'ignore' }); return true; } catch { return false; }
}

// The real Go bridge against the real app side: MCP in, pipe, service, vault.
test('bridge end to end: MCP list, fill, run with masking', { skip: !fs.existsSync(binary) && !hasGo(), timeout: 120000 }, async t => {
  if (hasGo()) execFileSync('node', [path.join(root, 'scripts', 'build-bridge.mjs')], { stdio: 'ignore' });
  const dir = tempDir(t);
  const vault = createVault({ file: path.join(dir, 'v.dkv'), kdf: FAST_KDF });
  await vault.create('correct horse battery');
  const key = vault.add({ kind: 'apikey', title: 'OpenAI', envName: 'OPENAI_API_KEY', password: 'sk-proj-REALSECRET123' });
  const typed = [];
  const service = createService({
    vault, session: createSession(), settings: () => ({}),
    ask: { unlock: async () => true, confirm: async () => 'once', propose: async () => null },
    typer: { type: async job => { typed.push(job); } },
    clipboard: { copy: () => 30 },
  });
  const address = pipeAddress({ dir });
  const server = createPipeServer({ address, token: 'test-token', handle: request => service.handle(request) });
  await server.listen();
  t.after(() => server.close());
  const config = path.join(dir, 'bridge.json');
  writeBridgeConfig(config, { pipe: address, token: 'test-token', appPath: '', version: '0.1.0' });

  // Not started inside the temp folder: on Windows a running process keeps its folder from being removed.
  const child = spawn(binary, ['mcp', 'codex'], { env: { ...process.env, DAYKEY_BRIDGE_CONFIG: config }, cwd: root });
  const exited = new Promise(resolve => child.once('exit', resolve));
  t.after(async () => { child.stdin.end(); child.kill(); await exited; });
  const replies = new Map();
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const message = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      replies.set(message.id, message);
    }
  });
  const send = message => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const wait = async id => {
    for (let i = 0; i < 800 && !replies.has(id); i++) await new Promise(resolve => setTimeout(resolve, 25));
    assert.ok(replies.has(id), `no reply for ${id}`);
    return replies.get(id);
  };
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
  const init = (await wait(1)).result;
  assert.equal(init.serverInfo.name, 'daykey');
  assert.match(init.instructions, /Never read a secret/);
  assert.match(init.instructions, /do not read what was typed/);
  send({ method: 'notifications/initialized' });
  send({ id: 2, method: 'tools/call', params: { name: 'daykey_list', arguments: {} } });
  const list = (await wait(2)).result;
  assert.equal(list.isError, false);
  assert.equal(list.structuredContent.entries[0].ref, key.id);
  assert.ok(!JSON.stringify(list).includes('REALSECRET'));
  // PowerShell on Windows, sh elsewhere: the bridge picks the shell agents write for.
  const command = process.platform === 'win32' ? 'Write-Output "key=$env:OPENAI_API_KEY"' : 'echo "key=$OPENAI_API_KEY"';
  send({ id: 3, method: 'tools/call', params: { name: 'daykey_run', arguments: { command, env: { OPENAI_API_KEY: '' } } } });
  const run = (await wait(3)).result;
  assert.equal(run.structuredContent.stdout.trim(), 'key=[daykey:OPENAI_API_KEY]');
  send({ id: 4, method: 'tools/call', params: { name: 'daykey_read', arguments: { ref: key.id } } });
  const read = (await wait(4)).result;
  assert.equal(read.isError, true);
  assert.match(read.content[0].text, /no-plaintext/);
  const log = vault.logs();
  assert.ok(log.some(item => item.agent === 'codex' && item.action === 'run' && item.result === 'ok'));

  // On demand: the same requests as one short process each, the way an agent with the Daykey skill makes them.
  const once = (...args) => new Promise(resolve => {
    execFile(binary, ['do', 'gemini', ...args], { env: { ...process.env, DAYKEY_BRIDGE_CONFIG: config }, cwd: root }, (error, stdout, stderr) => {
      resolve({ code: error ? error.code : 0, stdout, stderr });
    });
  });
  const listed = await once('list', 'query=openai');
  assert.equal(listed.code, 0, listed.stderr);
  assert.equal(JSON.parse(listed.stdout).entries[0].ref, key.id);
  assert.ok(!listed.stdout.includes('REALSECRET'));
  const login = vault.add({ kind: 'login', title: 'Forum', url: 'https://forum.example', username: 'me', password: 'forum-SECRET-9' });
  const filled = await once('fill', `ref=${login.id}`);
  assert.equal(filled.code, 0, filled.stderr);
  assert.deepEqual(typed.at(-1), { parts: [{ text: 'forum-SECRET-9', password: true }], submit: true, site: 'forum.example', secure: true });
  assert.match(JSON.parse(filled.stdout).note, /Do not read the field/);
  assert.ok(!filled.stdout.includes('SECRET'));
  const ran = await once('run', '-e', 'OPENAI_API_KEY', '--', process.execPath, '-e', 'console.log("key=" + process.env.OPENAI_API_KEY)');
  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(ran.stdout.trim(), 'key=[daykey:OPENAI_API_KEY]');
  const refused = await once('read', `ref=${key.id}`);
  assert.equal(refused.code, 1);
  assert.equal(JSON.parse(refused.stderr).error, 'no-plaintext');
  assert.equal((await once('steal')).code, 2);
  assert.ok(vault.logs().some(item => item.agent === 'gemini' && item.action === 'fill' && item.result === 'ok'));
});

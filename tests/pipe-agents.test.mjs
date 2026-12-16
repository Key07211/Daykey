import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { require, tempDir } from './helpers.mjs';

const { createPipeServer, pipeAddress, writeBridgeConfig } = require('../core/pipe-server.cjs');
const { createAgents, cmdQuote } = require('../core/agents.cjs');

function send(address, payload) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(address);
    let data = '';
    socket.setEncoding('utf8');
    socket.on('connect', () => socket.write(typeof payload === 'string' ? payload : `${JSON.stringify(payload)}\n`));
    socket.on('data', chunk => { data += chunk; });
    socket.on('end', () => resolve(JSON.parse(data)));
    socket.on('error', reject);
  });
}

test('pipe server: token, one JSON line, errors with codes', async t => {
  const dir = tempDir(t);
  const address = pipeAddress({ dir });
  const server = createPipeServer({ address, token: 'secret-token', handle: async request => {
    if (request.op === 'boom') { const error = new Error('nope'); error.code = 'denied'; throw error; }
    return { echo: request.args };
  } });
  await server.listen();
  t.after(() => server.close());
  assert.deepEqual(await send(address, { token: 'secret-token', op: 'x', args: { a: 1 } }), { ok: true, result: { echo: { a: 1 } } });
  assert.equal((await send(address, { token: 'wrong', op: 'x' })).error.code, 'unauthorized');
  assert.equal((await send(address, { op: 'x' })).error.code, 'unauthorized');
  assert.deepEqual(await send(address, { token: 'secret-token', op: 'boom' }), { ok: false, error: { code: 'denied', message: 'nope' } });
  assert.equal((await send(address, 'not json\n')).error.code, 'bad-request');
  assert.equal((await send(address, `${'x'.repeat(70 * 1024)}\n`)).error.code, 'too-large');
  if (process.platform !== 'win32') assert.equal((fs.statSync(address).mode & 0o777), 0o600);
  assert.match(pipeAddress({ platform: 'win32' }), /^\\\\\.\\pipe\\daykey-[0-9a-f]{16}$/);
  const file = path.join(dir, 'cfg', 'bridge.json');
  writeBridgeConfig(file, { pipe: address, token: 't', appPath: '/app', version: '0.1.0' });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { pipe: address, token: 't', appPath: '/app', version: '0.1.0' });
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

function agentsFor(t, { clis = {}, exec } = {}) {
  const home = tempDir(t);
  const appData = path.join(home, 'AppData', 'Roaming');
  const localAppData = path.join(home, 'AppData', 'Local');
  const calls = [];
  const agents = createAgents({
    home, appData, localAppData, env: {}, platform: 'win32', bridgePath: 'C:\\Users\\Me\\AppData\\Local\\Daykey\\bin\\daykey-bridge.exe',
    which: name => clis[name] || null,
    exec: exec || (async (file, args) => { calls.push([file, ...args]); return { code: 0, stdout: '', stderr: '' }; }),
  });
  return { agents, home, appData, localAppData, calls };
}

test('agents: missing until the app is found; Codex TOML keeps the rest of the file', async t => {
  const { agents, home } = agentsFor(t);
  assert.deepEqual(agents.status().map(item => item.state), ['missing', 'missing', 'missing', 'missing']);
  const codexFile = path.join(home, '.codex', 'config.toml');
  fs.mkdirSync(path.dirname(codexFile), { recursive: true });
  const original = 'model = "gpt-5"\n\n[mcp_servers.other]\ncommand = "x"\n\n[mcp_servers.daykey]\ncommand = "C:\\\\old\\\\bridge.exe"\nargs = ["mcp", "codex"]\n\n[mcp_servers.daykey.env]\nA = "1"\n\n[profiles.fast]\nmodel = "o4"\n';
  fs.writeFileSync(codexFile, original);
  assert.equal(agents.status().find(item => item.id === 'codex').state, 'changed');
  const connected = await agents.connect('codex', 'mcp');
  assert.equal(connected.state, 'on');
  const text = fs.readFileSync(codexFile, 'utf8');
  assert.ok(text.includes('[mcp_servers.other]\ncommand = "x"'));
  assert.ok(text.includes('[profiles.fast]\nmodel = "o4"'));
  assert.ok(!text.includes('old'));
  assert.ok(!text.includes('[mcp_servers.daykey.env]'));
  assert.ok(text.includes('command = "C:\\\\Users\\\\Me\\\\AppData\\\\Local\\\\Daykey\\\\bin\\\\daykey-bridge.exe"'));
  assert.ok(text.includes('tool_timeout_sec = 300'));
  assert.ok(fs.existsSync(`${codexFile}.daykey-backup`));
  const off = await agents.disconnect('codex');
  assert.equal(off.state, 'off');
  assert.ok(fs.readFileSync(codexFile, 'utf8').includes('[profiles.fast]'));
});

test('agents: Gemini settings with comments, Claude Desktop in both places, Claude Code by its CLI', async t => {
  const { agents, home, appData, localAppData, calls } = agentsFor(t, { clis: { claude: 'C:\\npm\\claude.cmd' } });
  const geminiFile = path.join(home, '.gemini', 'settings.json');
  fs.mkdirSync(path.dirname(geminiFile), { recursive: true });
  fs.writeFileSync(geminiFile, '{\n  // theme\n  "theme": "GitHub", "url": "http://x//y",\n  "mcpServers": { "other": { "command": "o" } },\n}\n');
  await agents.connect('gemini', 'mcp');
  const gemini = JSON.parse(fs.readFileSync(geminiFile, 'utf8'));
  assert.equal(gemini.theme, 'GitHub');
  assert.equal(gemini.url, 'http://x//y');
  assert.deepEqual(Object.keys(gemini.mcpServers), ['other', 'daykey']);
  assert.deepEqual(gemini.mcpServers.daykey.args, ['mcp', 'gemini']);
  assert.equal(gemini.mcpServers.daykey.trust, undefined);

  fs.mkdirSync(path.join(appData, 'Claude'), { recursive: true });
  const store = path.join(localAppData, 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Roaming', 'Claude');
  fs.mkdirSync(store, { recursive: true });
  assert.equal(agents.status().find(item => item.id === 'claude-desktop').state, 'off');
  await agents.connect('claude-desktop');
  for (const dir of [path.join(appData, 'Claude'), store]) {
    const data = JSON.parse(fs.readFileSync(path.join(dir, 'claude_desktop_config.json'), 'utf8'));
    assert.deepEqual(data.mcpServers.daykey.args, ['mcp', 'claude']);
  }
  assert.equal(agents.status().find(item => item.id === 'claude-desktop').state, 'on');

  await agents.connect('claude-code', 'mcp');
  assert.deepEqual(calls.at(-1), ['C:\\npm\\claude.cmd', 'mcp', 'add', '--scope', 'user', 'daykey', '--', 'C:\\Users\\Me\\AppData\\Local\\Daykey\\bin\\daykey-bridge.exe', 'mcp', 'claude']);
});

test('agents: on demand by default, a skill and no server entry; one way replaces the other', async t => {
  const { agents, home, appData, calls } = agentsFor(t, { clis: { claude: 'C:\\npm\\claude.cmd' } });
  const geminiFile = path.join(home, '.gemini', 'settings.json');
  fs.mkdirSync(path.dirname(geminiFile), { recursive: true });
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  fs.mkdirSync(path.join(appData, 'Claude'), { recursive: true });
  const find = id => agents.status().find(item => item.id === id);
  assert.deepEqual(find('codex').modes, ['skill', 'mcp']);
  assert.deepEqual(find('claude-desktop').modes, ['mcp']);

  // Gemini had the always-on server: connecting on demand writes the skill and takes the server entry out.
  await agents.connect('gemini', 'mcp');
  assert.equal(find('gemini').mode, 'mcp');
  const gemini = await agents.connect('gemini');
  assert.deepEqual([gemini.state, gemini.mode, gemini.alsoMcp], ['on', 'skill', false]);
  assert.equal(JSON.parse(fs.readFileSync(geminiFile, 'utf8')).mcpServers.daykey, undefined);
  const skillFile = path.join(home, '.gemini', 'skills', 'daykey', 'SKILL.md');
  const skill = fs.readFileSync(skillFile, 'utf8');
  assert.match(skill, /^---\nname: daykey\ndescription: .+\n---\n/);
  assert.ok(skill.includes('"C:/Users/Me/AppData/Local/Daykey/bin/daykey-bridge.exe" do gemini list query=github'));
  assert.match(skill, /Never read a secret/);
  assert.match(skill, /do not read what was typed/);

  // Codex: the skill goes in, config.toml is not created.
  const codex = await agents.connect('codex');
  assert.deepEqual([codex.state, codex.mode], ['on', 'skill']);
  assert.ok(fs.readFileSync(path.join(home, '.codex', 'skills', 'daykey', 'SKILL.md'), 'utf8').includes(' do codex '));
  assert.equal(fs.existsSync(path.join(home, '.codex', 'config.toml')), false);

  // Claude Code: its skills folder; the CLI is only called to take an existing server entry out.
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { daykey: { command: 'C:\\Users\\Me\\AppData\\Local\\Daykey\\bin\\daykey-bridge.exe', args: ['mcp', 'claude'] } } }));
  await agents.connect('claude-code');
  assert.deepEqual(calls.at(-1), ['C:\\npm\\claude.cmd', 'mcp', 'remove', '--scope', 'user', 'daykey']);
  assert.ok(fs.readFileSync(path.join(home, '.claude', 'skills', 'daykey', 'SKILL.md'), 'utf8').includes(' do claude '));

  // Claude Desktop reads no skills folder: the server entry is its only way.
  const desktop = await agents.connect('claude-desktop');
  assert.deepEqual([desktop.state, desktop.mode], ['on', 'mcp']);

  // Back to always-on: the skill and its folder go, the server entry comes back.
  const back = await agents.connect('gemini', 'mcp');
  assert.deepEqual([back.state, back.mode], ['on', 'mcp']);
  assert.equal(fs.existsSync(path.dirname(skillFile)), false);

  // Disconnect removes whichever way is there.
  assert.equal((await agents.disconnect('codex')).state, 'off');
  assert.equal(fs.existsSync(path.join(home, '.codex', 'skills', 'daykey')), false);
  assert.equal((await agents.disconnect('gemini')).state, 'off');
});

test('agents: a skill Daykey wrote follows the bridge; one it did not write is left alone', async t => {
  const first = agentsFor(t);
  fs.mkdirSync(path.join(first.home, '.codex'), { recursive: true });
  fs.mkdirSync(path.join(first.home, '.gemini'), { recursive: true });
  await first.agents.connect('codex');
  const moved = createAgents({ home: first.home, appData: first.appData, localAppData: first.localAppData, env: {}, platform: 'win32',
    bridgePath: 'D:\\Daykey\\daykey-bridge.exe', which: () => null, exec: async () => ({ code: 0, stdout: '', stderr: '' }) });
  assert.equal(moved.status().find(item => item.id === 'codex').state, 'changed');
  assert.deepEqual(moved.refreshSkills(), ['codex']);
  assert.equal(moved.status().find(item => item.id === 'codex').state, 'on');
  assert.ok(fs.readFileSync(moved.files.skills.codex, 'utf8').includes('"D:/Daykey/daykey-bridge.exe" do codex'));
  assert.deepEqual(moved.refreshSkills(), []);

  const foreign = moved.files.skills.gemini;
  fs.mkdirSync(path.dirname(foreign), { recursive: true });
  fs.writeFileSync(foreign, '---\nname: daykey\ndescription: mine\n---\nmy own notes\n');
  assert.deepEqual(moved.refreshSkills(), []);
  assert.equal(moved.status().find(item => item.id === 'gemini').state, 'changed');
  await assert.rejects(() => moved.disconnect('gemini'), /not written by Daykey/);
  assert.equal(fs.readFileSync(foreign, 'utf8').includes('my own notes'), true);
  // Pressing Connect replaces it and keeps the old text beside it.
  await moved.connect('gemini');
  assert.ok(fs.readFileSync(`${foreign}.daykey-backup`, 'utf8').includes('my own notes'));
  assert.equal(moved.status().find(item => item.id === 'gemini').state, 'on');
});

test('cmdQuote leaves plain words alone and escapes the rest', () => {
  assert.equal(cmdQuote('mcp'), 'mcp');
  assert.equal(cmdQuote('C:\\Program Files\\x.exe'), '"C:\\Program Files\\x.exe"');
  assert.equal(cmdQuote('a"b'), '"a\\"b"');
  assert.equal(cmdQuote('100%&'), '"100^%^&"');
});

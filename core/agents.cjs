'use strict';
const fs = require('node:fs');
const path = require('node:path');

const SERVER = 'daykey';

/**
 * 连接 agent: where each agent keeps its MCP servers, and how Daykey adds itself there.
 *   Claude Code     claude mcp add -s user (its own CLI; ~/.claude.json is rewritten by Claude Code all the time)
 *   Claude Desktop  claude_desktop_config.json, in %APPDATA%\Claude and, for the Store build, its package folder
 *   Codex           ~/.codex/config.toml [mcp_servers.daykey], shared by the CLI, the IDE extension and the app
 *   Gemini CLI      ~/.gemini/settings.json mcpServers (user scope; `trust` stays off so Gemini still asks)
 * Each one is { id, label, state: missing | off | on | changed, detail }.
 */
function createAgents({ home, appData, localAppData, env = process.env, platform = process.platform, bridgePath, exec, which, fsImpl = fs }) {
  const win = platform === 'win32';
  const samePath = (a, b) => (win ? String(a).toLowerCase() === String(b).toLowerCase() : a === b);
  const codexHome = env.CODEX_HOME || path.join(home, '.codex');

  function readText(file) {
    try { return fsImpl.readFileSync(file, 'utf8'); } catch { return null; }
  }

  function writeText(file, content) {
    fsImpl.mkdirSync(path.dirname(file), { recursive: true });
    const old = readText(file);
    if (old !== null && !fsImpl.existsSync(`${file}.daykey-backup`)) fsImpl.writeFileSync(`${file}.daykey-backup`, old);
    const temp = `${file}.daykey-tmp`;
    fsImpl.writeFileSync(temp, content);
    fsImpl.renameSync(temp, file);
  }

  // JSON with // and /* */ comments (Gemini allows them); strings are left alone.
  function parseLooseJson(raw) {
    try { return JSON.parse(raw); } catch { /* try without comments */ }
    let out = '';
    for (let i = 0, quoted = false; i < raw.length; i++) {
      const ch = raw[i];
      if (quoted) {
        out += ch;
        if (ch === '\\') { out += raw[++i] ?? ''; continue; }
        if (ch === '"') quoted = false;
        continue;
      }
      if (ch === '"') { quoted = true; out += ch; continue; }
      if (ch === '/' && raw[i + 1] === '/') { while (i < raw.length && raw[i] !== '\n') i++; out += '\n'; continue; }
      if (ch === '/' && raw[i + 1] === '*') { i = raw.indexOf('*/', i + 2); if (i < 0) break; i++; continue; }
      out += ch;
    }
    return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
  }

  function readJson(file) {
    const raw = readText(file);
    if (raw === null || !raw.trim()) return {};
    const data = parseLooseJson(raw);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(`${path.basename(file)} is not a JSON object.`);
    return data;
  }

  function jsonState(file, args) {
    let data;
    try { data = readJson(file); } catch (error) { return { state: 'error', detail: error.message }; }
    const server = data?.mcpServers?.[SERVER];
    if (!server) return { state: 'off' };
    const matches = samePath(server.command, bridgePath) && JSON.stringify(server.args || []) === JSON.stringify(args);
    return { state: matches ? 'on' : 'changed', detail: matches ? '' : String(server.command || '') };
  }

  function jsonSet(file, entry) {
    const data = readJson(file);
    data.mcpServers = data.mcpServers && typeof data.mcpServers === 'object' ? data.mcpServers : {};
    if (entry) data.mcpServers[SERVER] = entry;
    else delete data.mcpServers[SERVER];
    writeText(file, `${JSON.stringify(data, null, 2)}\n`);
  }

  // Codex: TOML. Only the [mcp_servers.daykey] table (and its sub-tables) is touched; everything else is kept
  // byte for byte.
  const CODEX_HEADER = /^\s*\[\s*mcp_servers\s*\.\s*("daykey"|daykey)\s*(\.[^\]]*)?\]\s*(#.*)?$/;
  function codexSplit(raw) {
    const lines = raw.split(/\r?\n/);
    const kept = [];
    const ours = [];
    let inside = false;
    for (const line of lines) {
      if (/^\s*\[/.test(line)) inside = CODEX_HEADER.test(line);
      (inside ? ours : kept).push(line);
    }
    return { kept, ours };
  }
  const tomlString = value => JSON.stringify(String(value));
  function codexBlock() {
    return [
      `[mcp_servers.${SERVER}]`,
      `command = ${tomlString(bridgePath)}`,
      'args = ["mcp", "codex"]',
      'startup_timeout_sec = 20',
      // The user may take a while to unlock or answer the panel.
      'tool_timeout_sec = 300',
    ];
  }

  const codexFile = path.join(codexHome, 'config.toml');
  const claudeCodeFile = path.join(home, '.claude.json');
  const geminiFile = path.join(env.GEMINI_CLI_HOME || home, '.gemini', 'settings.json');

  function claudeDesktopFiles() {
    const files = [];
    if (appData && fsImpl.existsSync(path.join(appData, 'Claude'))) files.push(path.join(appData, 'Claude', 'claude_desktop_config.json'));
    // The Microsoft Store build keeps its files in its own package folder.
    const packages = localAppData ? path.join(localAppData, 'Packages') : null;
    if (packages) {
      let names = [];
      try { names = fsImpl.readdirSync(packages).filter(name => /^Claude_/i.test(name)); } catch { /* none */ }
      for (const name of names) {
        const dir = path.join(packages, name, 'LocalCache', 'Roaming', 'Claude');
        if (fsImpl.existsSync(dir)) files.push(path.join(dir, 'claude_desktop_config.json'));
      }
    }
    return files;
  }

  function claudeCli() {
    return which('claude') || [path.join(home, '.local', 'bin', win ? 'claude.exe' : 'claude'), appData && path.join(appData, 'npm', 'claude.cmd')]
      .filter(Boolean).find(file => fsImpl.existsSync(file)) || null;
  }

  const targets = {
    'claude-code': {
      label: 'Claude Code',
      present: () => Boolean(claudeCli()) || fsImpl.existsSync(claudeCodeFile),
      state: () => jsonState(claudeCodeFile, ['mcp', 'claude']),
      async connect() {
        const cli = claudeCli();
        if (!cli) { jsonSet(claudeCodeFile, { type: 'stdio', command: bridgePath, args: ['mcp', 'claude'], env: {} }); return; }
        await exec(cli, ['mcp', 'remove', '--scope', 'user', SERVER]).catch(() => null);
        const result = await exec(cli, ['mcp', 'add', '--scope', 'user', SERVER, '--', bridgePath, 'mcp', 'claude']);
        if (result.code !== 0) throw new Error((result.stderr || result.stdout || 'claude mcp add failed').trim().slice(0, 300));
      },
      async disconnect() {
        const cli = claudeCli();
        if (!cli) { jsonSet(claudeCodeFile, null); return; }
        const result = await exec(cli, ['mcp', 'remove', '--scope', 'user', SERVER]);
        if (result.code !== 0 && jsonState(claudeCodeFile, ['mcp', 'claude']).state !== 'off') {
          throw new Error((result.stderr || result.stdout || 'claude mcp remove failed').trim().slice(0, 300));
        }
      },
    },
    'claude-desktop': {
      label: 'Claude Desktop',
      present: () => claudeDesktopFiles().length > 0,
      state() {
        const states = claudeDesktopFiles().map(file => jsonState(file, ['mcp', 'claude']));
        if (!states.length) return { state: 'off' };
        if (states.some(item => item.state === 'error')) return states.find(item => item.state === 'error');
        if (states.every(item => item.state === 'on')) return { state: 'on', detail: 'Restart Claude Desktop to load it.' };
        if (states.some(item => item.state === 'changed')) return states.find(item => item.state === 'changed');
        return { state: 'off' };
      },
      async connect() { for (const file of claudeDesktopFiles()) jsonSet(file, { command: bridgePath, args: ['mcp', 'claude'] }); },
      async disconnect() { for (const file of claudeDesktopFiles()) jsonSet(file, null); },
    },
    codex: {
      label: 'Codex',
      present: () => Boolean(which('codex')) || fsImpl.existsSync(codexHome),
      state() {
        const raw = readText(codexFile);
        if (!raw) return { state: 'off' };
        const { ours } = codexSplit(raw);
        if (!ours.length) return { state: 'off' };
        const line = ours.find(item => /^\s*command\s*=/.test(item));
        let command = '';
        try { command = JSON.parse(line.replace(/^\s*command\s*=\s*/, '').replace(/\s*#.*$/, '')); } catch {
          const literal = /=\s*'([^']*)'/.exec(line || '');
          command = literal ? literal[1] : '';
        }
        const args = ours.find(item => /^\s*args\s*=/.test(item)) || '';
        const matches = samePath(command, bridgePath) && /\[\s*"mcp"\s*,\s*"codex"\s*\]/.test(args);
        return { state: matches ? 'on' : 'changed', detail: matches ? '' : command };
      },
      async connect() {
        const raw = readText(codexFile) || '';
        const { kept } = codexSplit(raw);
        while (kept.length && !kept[kept.length - 1].trim()) kept.pop();
        writeText(codexFile, `${[...kept, ...(kept.length ? [''] : []), ...codexBlock()].join('\n')}\n`);
      },
      async disconnect() {
        const raw = readText(codexFile);
        if (!raw) return;
        const { kept } = codexSplit(raw);
        while (kept.length && !kept[kept.length - 1].trim()) kept.pop();
        writeText(codexFile, kept.length ? `${kept.join('\n')}\n` : '');
      },
    },
    gemini: {
      label: 'Gemini CLI',
      present: () => Boolean(which('gemini')) || fsImpl.existsSync(path.dirname(geminiFile)),
      state: () => jsonState(geminiFile, ['mcp', 'gemini']),
      // No `trust`: Gemini keeps asking before each tool call, on top of Daykey's own panel.
      async connect() { jsonSet(geminiFile, { command: bridgePath, args: ['mcp', 'gemini'], timeout: 300000 }); },
      async disconnect() { jsonSet(geminiFile, null); },
    },
  };

  function status() {
    return Object.entries(targets).map(([id, target]) => {
      if (!target.present()) return { id, label: target.label, state: 'missing' };
      let state;
      try { state = target.state(); } catch (error) { state = { state: 'error', detail: error.message }; }
      return { id, label: target.label, ...state };
    });
  }

  async function connect(id) {
    const target = targets[id];
    if (!target) throw new Error('Unknown agent.');
    await target.connect();
    return status().find(item => item.id === id);
  }

  async function disconnect(id) {
    const target = targets[id];
    if (!target) throw new Error('Unknown agent.');
    await target.disconnect();
    return status().find(item => item.id === id);
  }

  return { status, connect, disconnect, ids: Object.keys(targets), files: { codexFile, claudeCodeFile, geminiFile, claudeDesktopFiles } };
}

// Quotes one argument for cmd.exe, which runs .cmd and .bat shims (npm installs codex, gemini and claude so).
function cmdQuote(value) {
  const text = String(value);
  if (/^[\w\-.:\\/]+$/.test(text)) return text;
  return `"${text.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1').replace(/[%^&|<>()!]/g, '^$&')}"`;
}

module.exports = { createAgents, cmdQuote, SERVER };

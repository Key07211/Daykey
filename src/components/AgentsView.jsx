import { useEffect, useState } from 'react';
import { call } from '../api.js';
import { useT, errorText } from '../i18n.js';
import { useToast } from './shared.jsx';

const STATES = {
  missing: ['没装', 'Not installed'],
  off: ['未连接', 'Not connected'],
  on: ['已连接', 'Connected'],
  changed: ['指向别处', 'Points elsewhere'],
  error: ['读不了配置', 'Config unreadable'],
};

const MODES = {
  skill: ['按需', 'On demand'],
  mcp: ['常驻', 'Always on'],
};

// 按需: a skill file; nothing runs until the agent needs a secret. 常驻: an MCP server the agent keeps running.
const NOTES = {
  skill: {
    'claude-code': ['技能放在 ~/.claude/skills/daykey。Claude 平时只带一句说明，要用密码时才运行一次 daykey-bridge，问完就退出。新开的对话生效。', 'A skill in ~/.claude/skills/daykey. Claude carries one line about it and runs daykey-bridge once when it needs a secret. New conversations pick it up.'],
    codex: ['技能放在 ~/.codex/skills/daykey，命令行、IDE 插件和桌面版共用。要用密码时才运行一次 daykey-bridge。', 'A skill in ~/.codex/skills/daykey, shared by the CLI, IDE extension and desktop app. daykey-bridge runs once per request.'],
    gemini: ['技能放在 ~/.gemini/skills/daykey。Gemini 第一次用它时会先问你。要用密码时才运行一次 daykey-bridge。', 'A skill in ~/.gemini/skills/daykey. Gemini asks before it first uses it. daykey-bridge runs once per request.'],
  },
  mcp: {
    'claude-code': ['用 claude mcp add 加到用户范围：每开一个 Claude 窗口就启动一个桥进程并一直留着，工具说明进每段对话。', 'Added with claude mcp add at user scope: every Claude window starts a bridge process and keeps it, and the tool descriptions go into every conversation.'],
    'claude-desktop': ['写进 claude_desktop_config.json，重启 Claude Desktop 后生效。Claude Desktop 只支持这种方式：它开着时桥进程一直在，但只有调用时才去连 Daykey。', 'Written to claude_desktop_config.json; restart Claude Desktop. This is the only way Claude Desktop supports: the bridge process stays while it is open, but only talks to Daykey during a call.'],
    codex: ['写进 ~/.codex/config.toml：Codex 每次启动都会拉起桥进程并一直留着。', 'Written to ~/.codex/config.toml: Codex starts the bridge every time and keeps it.'],
    gemini: ['写进 ~/.gemini/settings.json，不设 trust：Gemini 每次启动都会拉起桥进程并一直留着。', 'Written to ~/.gemini/settings.json without trust: Gemini starts the bridge every time and keeps it.'],
  },
};

const LAUNCH = [
  ['Claude Code', 'ANTHROPIC_API_KEY', 'claude'],
  ['Codex', 'OPENAI_API_KEY', 'codex'],
  ['Gemini CLI', 'GEMINI_API_KEY', 'gemini'],
];

export function AgentsView({ state }) {
  const t = useT();
  const [agents, setAgents] = useState([]);
  const [info, setInfo] = useState(null);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState('');
  const [toast, toastView] = useToast();

  const refresh = () => call('agents:status').then(setAgents).catch(caught => setError(errorText(caught, t)));
  useEffect(() => { refresh(); call('bridge:info').then(setInfo); }, []);

  async function act(id, connect, mode) {
    setBusy(id);
    setError('');
    try { await call(connect ? 'agents:connect' : 'agents:disconnect', { id, mode }); await refresh(); }
    catch (caught) { setError(errorText(caught, t)); }
    setBusy(null);
  }

  async function copyText(text) {
    await navigator.clipboard.writeText(text);
    toast(t('命令已复制（里面没有密钥）', 'Command copied (it holds no key)'));
  }

  const paused = state.settings.agentsPaused;
  return (
    <div className="col" style={{ gap: 20 }}>
      <section className="card col">
        <div className="row-flex">
          <div className="head grow">{t('agent 怎么用密码', 'How agents use passwords')}</div>
          <label className="check">
            <input type="checkbox" checked={paused} onChange={event => call('settings:set', { patch: { agentsPaused: event.target.checked } })} />
            {t('暂停所有 agent 取用', 'Pause all agent access')}
          </label>
        </div>
        <div className="muted">
          {t('agent 只拿到条目的编号，拿不到密码本身：它可以请 Daykey 把密码打进当前输入框（fill）、放进它要运行的命令的环境变量（run，输出里的密钥会被遮住）、或者复制 30 秒（copy）。每次都在屏幕右边弹窗问你。只有你给某个条目打开「允许读明文」，它才能读到原文。',
            'Agents get entry refs, never the passwords: they can ask Daykey to type a password into the focused field (fill), put it in the environment of a command they run (run; keys in the output are masked), or copy it for 30 seconds (copy). You are asked each time in a panel at the right of the screen. Only entries you open for reading can be read as text.')}
        </div>
        <div className="muted">
          <b>{t('按需', 'On demand')}</b>{t('（默认）：agent 平时只记着一句说明，要用密码时才启动一个小程序去问 Daykey，问完就退出。平时没有进程，也没有连接。',
            ' (the default): the agent keeps one line about Daykey and starts a small program only when it needs a secret; it exits after the answer. No process and no connection in between.')}
          {' '}<b>{t('常驻', 'Always on')}</b>{t('（MCP）：agent 每开一个窗口就启动一个桥进程并一直留着，7 个工具的说明也会放进每段对话。',
            ' (MCP): the agent starts a bridge process with every window and keeps it, and the 7 tool descriptions go into every conversation.')}
        </div>
      </section>

      <section className="grid2" aria-label={t('agent 连接', 'Agent connections')}>
        {agents.map(agent => {
          const canSkill = agent.modes?.includes('skill');
          const mode = agent.mode || (canSkill ? 'skill' : 'mcp');
          const live = agent.state === 'on' || agent.state === 'changed';
          return (
            <div key={agent.id} className="card col">
              <div className="row-flex">
                <span className={`dot${agent.state === 'on' ? '' : ' off'}`} />
                <div className="head grow">{agent.label}</div>
                {live && <span className="flag">{t(...MODES[mode])}</span>}
                <span className={`flag${agent.state === 'changed' || agent.state === 'error' ? ' warn' : ''}`}>{t(...STATES[agent.state])}</span>
              </div>
              <div className="muted small">{agent.state === 'missing' ? t('这台电脑上没找到它。装好后回来点「刷新」。', 'Not found on this PC. Install it, then press Refresh.') : t(...NOTES[mode][agent.id])}</div>
              {agent.detail && <div className="small mono muted">{agent.detail}</div>}
              {agent.alsoMcp && <div className="notice warn small">{t('常驻的 MCP 条目也还在，点「只留按需」去掉它。', 'The always-on MCP entry is still there too. Press "Keep on demand only" to remove it.')}</div>}
              <div className="row-flex wrap">
                {agent.state !== 'missing' && agent.state !== 'on' && (
                  <button type="button" className="btn primary" disabled={busy === agent.id || !info?.path} onClick={() => act(agent.id, true, mode)}>
                    {agent.state === 'changed' ? t('改回 Daykey', 'Point to Daykey') : canSkill ? t('连接（按需）', 'Connect (on demand)') : t('连接', 'Connect')}
                  </button>
                )}
                {agent.state === 'off' && canSkill && (
                  <button type="button" className="btn" disabled={busy === agent.id || !info?.path} onClick={() => act(agent.id, true, 'mcp')}>{t('用常驻 MCP 连接', 'Connect always on (MCP)')}</button>
                )}
                {agent.state === 'on' && mode === 'mcp' && canSkill && (
                  <button type="button" className="btn primary" disabled={busy === agent.id} onClick={() => act(agent.id, true, 'skill')}>{t('改为按需', 'Switch to on demand')}</button>
                )}
                {agent.alsoMcp && (
                  <button type="button" className="btn primary" disabled={busy === agent.id} onClick={() => act(agent.id, true, 'skill')}>{t('只留按需', 'Keep on demand only')}</button>
                )}
                {live && <button type="button" className="btn" disabled={busy === agent.id} onClick={() => act(agent.id, false)}>{t('断开', 'Disconnect')}</button>}
                {agent.state === 'on' && mode === 'skill' && !agent.alsoMcp && (
                  <button type="button" className="btn" disabled={busy === agent.id} onClick={() => act(agent.id, true, 'mcp')}>{t('改为常驻 MCP', 'Switch to always on (MCP)')}</button>
                )}
                {agent.state === 'missing' && <button type="button" className="btn" onClick={refresh}>{t('刷新', 'Refresh')}</button>}
              </div>
            </div>
          );
        })}
      </section>
      {error && <div className="error" role="alert">{error}</div>}
      {info?.error && <div className="notice warn">{t('MCP 桥没装好：', 'The bridge is not installed: ')}{info.error}</div>}

      <section className="card col">
        <div className="head">{t('用存好的 API 密钥启动命令行', 'Start a CLI with a saved API key')}</div>
        <div className="muted">
          {t('先在「密码」里存一个 API 密钥（或者导入 .env），再用下面的命令启动。密钥只放进这个进程的环境变量，不会写进文件，也不会进对话。',
            'Save an API key under Passwords (or import a .env file), then start the CLI with the command below. The key only goes into that process’s environment: not into files, not into the conversation.')}
        </div>
        {info?.path && LAUNCH.map(([label, name, command]) => {
          const line = `${info.quoted} run -e ${name} -- ${command}`;
          return (
            <div key={name} className="row-flex">
              <span style={{ width: 120 }}>{label}</span>
              <div className="code grow small">{line}</div>
              <button type="button" className="btn small" onClick={() => copyText(line)}>{t('复制', 'Copy')}</button>
            </div>
          );
        })}
      </section>
      {toastView}
    </div>
  );
}

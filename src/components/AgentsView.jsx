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

const NOTES = {
  'claude-code': ['用 claude mcp add 加到用户范围，所有项目都能用。', 'Added with claude mcp add at user scope, so every project has it.'],
  'claude-desktop': ['写进 claude_desktop_config.json，重启 Claude Desktop 后生效。', 'Written to claude_desktop_config.json; restart Claude Desktop.'],
  codex: ['写进 ~/.codex/config.toml，命令行、IDE 插件和 ChatGPT 桌面版共用。', 'Written to ~/.codex/config.toml, shared by the CLI, IDE extension and desktop app.'],
  gemini: ['写进 ~/.gemini/settings.json，不设 trust，Gemini 自己也会先问你。', 'Written to ~/.gemini/settings.json without trust, so Gemini asks first too.'],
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

  async function act(id, connect) {
    setBusy(id);
    setError('');
    try { await call(connect ? 'agents:connect' : 'agents:disconnect', { id }); await refresh(); }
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
          {t('agent 只拿到条目的编号，拿不到密码本身：它可以请 Daykey 把密码打进当前输入框（daykey_fill）、放进它要运行的命令的环境变量（daykey_run，输出里的密钥会被遮住）、或者复制 30 秒（daykey_copy）。每次都在屏幕右边弹窗问你。只有你给某个条目打开「允许读明文」，它才能读到原文。',
            'Agents get entry refs, never the passwords: they can ask Daykey to type a password into the focused field (daykey_fill), put it in the environment of a command they run (daykey_run; keys in the output are masked), or copy it for 30 seconds (daykey_copy). You are asked each time in a panel at the right of the screen. Only entries you open for reading can be read as text.')}
        </div>
      </section>

      <section className="grid2" aria-label={t('agent 连接', 'Agent connections')}>
        {agents.map(agent => (
          <div key={agent.id} className="card col">
            <div className="row-flex">
              <span className={`dot${agent.state === 'on' ? '' : ' off'}`} />
              <div className="head grow">{agent.label}</div>
              <span className={`flag${agent.state === 'changed' || agent.state === 'error' ? ' warn' : ''}`}>{t(...STATES[agent.state])}</span>
            </div>
            <div className="muted small">{agent.state === 'missing' ? t('这台电脑上没找到它。装好后回来点「刷新」。', 'Not found on this PC. Install it, then press Refresh.') : t(...NOTES[agent.id])}</div>
            {agent.detail && <div className="small mono muted">{agent.detail}</div>}
            <div className="row-flex">
              {agent.state !== 'missing' && agent.state !== 'on' && (
                <button type="button" className="btn primary" disabled={busy === agent.id || !info?.path} onClick={() => act(agent.id, true)}>
                  {agent.state === 'changed' ? t('改回 Daykey', 'Point to Daykey') : t('连接', 'Connect')}
                </button>
              )}
              {(agent.state === 'on' || agent.state === 'changed') && (
                <button type="button" className="btn" disabled={busy === agent.id} onClick={() => act(agent.id, false)}>{t('断开', 'Disconnect')}</button>
              )}
              {agent.state === 'missing' && <button type="button" className="btn" onClick={refresh}>{t('刷新', 'Refresh')}</button>}
            </div>
          </div>
        ))}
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

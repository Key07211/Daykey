import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { call } from './api.js';
import { LangContext, useT, timeLeft } from './i18n.js';
import { word } from './words.js';
import { useAppState, useTick, TimerBar, LineIcon } from './components/shared.jsx';
import { LockScreen } from './components/LockScreen.jsx';
import { VaultView } from './components/VaultView.jsx';
import { ImportView } from './components/ImportView.jsx';
import { AgentsView } from './components/AgentsView.jsx';
import { LogView } from './components/LogView.jsx';
import { SettingsView } from './components/SettingsView.jsx';

function TitleBar({ settings }) {
  const t = useT();
  const setLang = language => call('settings:set', { patch: { language } });
  return (
    <div className="titlebar glass">
      <span className="mark"><LineIcon kind="key" size={20} /></span>
      <div className="title-name">Daykey</div>
      <div className="lang" role="group" aria-label={t('语言', 'Language')}>
        <button type="button" className={`btn${settings.language === 'zh' ? ' active' : ''}`} aria-pressed={settings.language === 'zh'} onClick={() => setLang('zh')}>中文</button>
        <button type="button" className={`btn${settings.language === 'en' ? ' active' : ''}`} aria-pressed={settings.language === 'en'} onClick={() => setLang('en')}>EN</button>
      </div>
      <button type="button" className="btn ghost icon" aria-label={t('最小化', 'Minimize')} onClick={() => call('window:minimize')}><LineIcon kind="minimize" /></button>
      <button type="button" className="btn ghost icon" aria-label={t('关闭窗口（Daykey 留在托盘）', 'Close window (Daykey stays in the tray)')} onClick={() => call('window:close')}><LineIcon kind="close" /></button>
    </div>
  );
}

const TABS = [
  ['vault', 'key', '密码', 'Passwords'],
  ['import', 'import', '导入导出', 'Import & export'],
  ['agents', 'agents', '连接 agent', 'Agents'],
  ['log', 'log', '取用记录', 'Access log'],
  ['settings', 'settings', '设置', 'Settings'],
];

// The glass side bar: where to go, how long the vault stays open, and whether agents may ask.
function Side({ lang, state, tab, setTab }) {
  const t = useT();
  useTick();
  const left = timeLeft(state.locksAt, t);
  const paused = state.settings.agentsPaused;
  return (
    <aside className="side glass">
      <nav className="tabs" aria-label="Daykey">
        {TABS.map(([id, icon, zh, en]) => (
          <button key={id} type="button" className={`nav${tab === id ? ' active' : ''}`} aria-current={tab === id ? 'page' : undefined} onClick={() => setTab(id)}>
            <LineIcon kind={icon} />
            <span>{lang === 'en' ? en : zh}</span>
            {id === 'vault' && <span className="count">{state.count ?? 0}</span>}
          </button>
        ))}
      </nav>
      <div className="side-status">
        <div className="state"><LineIcon kind="open" />{word('open', lang)}</div>
        <div className="muted small">{word('timer', lang, left.text)}</div>
        <TimerBar locksAt={state.locksAt} hours={state.settings.lockHours} />
        <button type="button" className="btn" onClick={() => call('vault:lock')}>{word('lock', lang)}</button>
      </div>
      <div className="side-foot">
        <div className="line">
          <span className={`dot${paused ? ' off' : ''}`} />
          <span>{paused ? t('agent 取用已暂停', 'Agent access is paused') : t('agent 可以取用，每次都会问你', 'Agents may ask; you confirm each time')}</span>
        </div>
        <div>{state.sealed ? t('已用 Windows 账户加封', 'Sealed to this Windows account') : t('未加 Windows 封印', 'No Windows seal')}</div>
        <div>v{state.version}</div>
      </div>
    </aside>
  );
}

function App() {
  const state = useAppState();
  const [tab, setTab] = useState('vault');
  const settings = state?.settings;
  const lang = settings?.language || 'zh';
  useEffect(() => { document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN'; }, [lang]);
  if (!state) return null;
  const current = TABS.find(([id]) => id === tab);
  return (
    <LangContext.Provider value={lang}>
      <div className="app">
        <TitleBar settings={settings} />
        {!state.unlocked ? (
          <LockScreen lang={lang} state={state} />
        ) : (
          <div className="body">
            <Side lang={lang} state={state} tab={tab} setTab={setTab} />
            <main className="main">
              <div className="content">
                {state.auditFailures > 0 && <div role="alert" className="notice warn">
                  {lang === 'en' ? 'Access records failed to save. Check storage before continuing.' : '取用记录保存失败，请先检查存储空间。'} × {state.auditFailures}
                </div>}
                <div className="page-head">
                  <h1>{lang === 'en' ? current[3] : current[2]}</h1>
                  {tab === 'vault' && <span className="muted">{word('count', lang, state.count ?? 0)}</span>}
                </div>
                {tab === 'vault' && <VaultView lang={lang} state={state} />}
                {tab === 'import' && <ImportView state={state} />}
                {tab === 'agents' && <AgentsView state={state} />}
                {tab === 'log' && <LogView state={state} />}
                {tab === 'settings' && <SettingsView state={state} />}
              </div>
            </main>
          </div>
        )}
      </div>
    </LangContext.Provider>
  );
}

createRoot(document.getElementById('root')).render(<StrictMode><App /></StrictMode>);

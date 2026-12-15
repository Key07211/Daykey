import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { loadFonts } from './fonts.js';
import { call } from './api.js';
import { LangContext, useT, timeLeft } from './i18n.js';
import { themeOf, word } from './themes.js';
import { useAppState, useTick, Sprite, TimerBar, LineIcon } from './components/shared.jsx';
import { LockScreen } from './components/LockScreen.jsx';
import { VaultView } from './components/VaultView.jsx';
import { ImportView } from './components/ImportView.jsx';
import { AgentsView } from './components/AgentsView.jsx';
import { LogView } from './components/LogView.jsx';
import { SettingsView } from './components/SettingsView.jsx';

loadFonts();

function TitleBar({ theme, lang, settings }) {
  const t = useT();
  const setLang = language => call('settings:set', { patch: { language } });
  return (
    <div className="titlebar">
      {theme.pixel ? <Sprite src={theme.sprites.login} /> : <LineIcon kind="key" />}
      <div className="title-name">{word(theme, 'name', lang)}</div>
      <div className="lang" role="group" aria-label={t('语言', 'Language')}>
        <button type="button" className={`btn small${settings.language === 'zh' ? ' active' : ''}`} onClick={() => setLang('zh')}>中文</button>
        <button type="button" className={`btn small${settings.language === 'en' ? ' active' : ''}`} onClick={() => setLang('en')}>EN</button>
      </div>
      <button type="button" className="btn small icon" aria-label={t('最小化', 'Minimize')} onClick={() => call('window:minimize')}>–</button>
      <button type="button" className="btn small icon" aria-label={t('关闭窗口（Daykey 留在托盘）', 'Close window (Daykey stays in the tray)')} onClick={() => call('window:close')}>×</button>
    </div>
  );
}

function Hero({ theme, lang, state }) {
  const t = useT();
  useTick();
  const left = timeLeft(state.locksAt, t);
  return (
    <>
      <div className="hero" style={theme.pixel ? { backgroundImage: `url(${theme.sprites.wall})` } : undefined}>
        {theme.pixel && <Sprite src={theme.sprites.light} className="light" />}
        {theme.pixel && <Sprite src={theme.sprites.open} className="chest" alt={word(theme, 'open', lang)} />}
        <div className="status grow px">
          <div className="row-flex">
            <div className={theme.pixel ? 'head' : 'big'} style={{ color: 'var(--heading)' }}>{word(theme, 'open', lang)}</div>
            <div className="muted">{word(theme, 'count', lang, state.count ?? 0)}</div>
          </div>
          <div className="muted">{word(theme, 'timer', lang, left.text)}</div>
          <TimerBar locksAt={state.locksAt} hours={state.settings.lockHours} />
        </div>
        <div className="hero-actions">
          <button type="button" className="btn big-btn" onClick={() => call('vault:lock')}>{word(theme, 'lock', lang)}</button>
        </div>
      </div>
      <div className="strip" />
    </>
  );
}

const TABS = [
  ['vault', '密码', 'Passwords'],
  ['import', '导入导出', 'Import & export'],
  ['agents', '连接 agent', 'Agents'],
  ['log', '取用记录', 'Access log'],
  ['settings', '设置', 'Settings'],
];

function StatusBar({ state }) {
  const t = useT();
  const paused = state.settings.agentsPaused;
  return (
    <div className="statusbar small">
      <span className={`dot${paused ? ' off' : ''}`} />
      <span className="grow">
        {paused ? t('agent 取用已暂停', 'Agent access is paused') : t('agent 可以通过 Daykey 取用密码（每次都会问你）', 'Agents can use passwords through Daykey (you are asked each time)')}
      </span>
      <span>{state.sealed ? t('已用 Windows 账户加封', 'Sealed to this Windows account') : t('未加 Windows 封印', 'No Windows seal')}</span>
      <span>v{state.version}</span>
    </div>
  );
}

function App() {
  const state = useAppState();
  const [tab, setTab] = useState('vault');
  const settings = state?.settings;
  const theme = themeOf(settings?.theme);
  const lang = settings?.language || 'zh';
  useEffect(() => {
    document.documentElement.dataset.theme = settings?.theme || 'dungeon';
    document.documentElement.dataset.pixel = String(theme.pixel);
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
  }, [settings?.theme, lang, theme.pixel]);
  if (!state) return null;
  return (
    <LangContext.Provider value={lang}>
      <div className="app">
        <div className="frame px">
          <TitleBar theme={theme} lang={lang} settings={settings} />
          {!state.unlocked ? (
            <LockScreen theme={theme} lang={lang} state={state} />
          ) : (
            <>
              <Hero theme={theme} lang={lang} state={state} />
              <nav className="tabs" aria-label="Daykey">
                {TABS.map(([id, zh, en]) => (
                  <button key={id} type="button" className={`btn${tab === id ? ' active' : ''}`} aria-current={tab === id ? 'page' : undefined} onClick={() => setTab(id)}>
                    {lang === 'en' ? en : zh}
                  </button>
                ))}
              </nav>
              <main className="content">
                {tab === 'vault' && <VaultView theme={theme} lang={lang} state={state} />}
                {tab === 'import' && <ImportView theme={theme} state={state} />}
                {tab === 'agents' && <AgentsView state={state} />}
                {tab === 'log' && <LogView state={state} />}
                {tab === 'settings' && <SettingsView state={state} />}
              </main>
              <StatusBar state={state} />
            </>
          )}
        </div>
      </div>
    </LangContext.Provider>
  );
}

createRoot(document.getElementById('root')).render(<StrictMode><App /></StrictMode>);

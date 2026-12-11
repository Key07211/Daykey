import { useState } from 'react';
import { call } from '../api.js';
import { useT, errorText } from '../i18n.js';
import { useToast } from './shared.jsx';

const THEMES = [
  ['dungeon', 'A 火把地牢', 'A Torch dungeon', ['#120d16', '#241c2c', '#f6c63c', '#f0762b']],
  ['bank', 'D 银行金库', 'D Bank vault', ['#143d30', '#1f6b4f', '#f6efdf', '#dba640']],
  ['minimal', 'E 简约', 'E Minimal', ['#ecebe7', '#fafaf8', '#d6d5cf', '#1c1c1a']],
];

function ChangeMaster({ toast }) {
  const t = useT();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  async function submit(event) {
    event.preventDefault();
    setError('');
    if (next !== again) { setError(t('两次输入的新主密码不一样。', 'The new passwords do not match.')); return; }
    try {
      await call('vault:change-master', { current, next });
      setCurrent(''); setNext(''); setAgain('');
      toast(t('主密码已更换。旧的备份仍然用旧主密码打开。', 'Master password changed. Older backups still open with the old one.'));
    } catch (caught) { setError(errorText(caught, t)); }
  }
  return (
    <form className="card col" onSubmit={submit}>
      <div className="head">{t('更换主密码', 'Change the master password')}</div>
      <div className="kv">
        <label className="label" htmlFor="cm-current">{t('现在的', 'Current')}</label>
        <input id="cm-current" className="field" type="password" value={current} onChange={event => setCurrent(event.target.value)} />
        <label className="label" htmlFor="cm-next">{t('新的', 'New')}</label>
        <input id="cm-next" className="field" type="password" value={next} onChange={event => setNext(event.target.value)} />
        <label className="label" htmlFor="cm-again">{t('再输一次', 'Again')}</label>
        <input id="cm-again" className="field" type="password" value={again} onChange={event => setAgain(event.target.value)} />
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      <div><button type="submit" className="btn primary" disabled={!current || !next}>{t('更换', 'Change')}</button></div>
    </form>
  );
}

export function SettingsView({ state }) {
  const t = useT();
  const settings = state.settings;
  const [toast, toastView] = useToast();
  const set = patch => call('settings:set', { patch });
  return (
    <div className="col" style={{ gap: 20 }}>
      <section className="card col" aria-labelledby="look">
        <div className="head" id="look">{t('外观', 'Look')}</div>
        <div className="row-flex wrap" role="radiogroup" aria-labelledby="look">
          {THEMES.map(([id, zh, en, colors]) => (
            <button key={id} type="button" role="radio" aria-checked={settings.theme === id} className={`theme-card card${settings.theme === id ? ' active' : ''}`} style={{ width: 200 }} onClick={() => set({ theme: id })}>
              <span className="swatches">{colors.map(color => <span key={color} style={{ background: color }} />)}</span>
              <span>{t(zh, en)}</span>
            </button>
          ))}
        </div>
      </section>
      <section className="card col" aria-labelledby="lock">
        <div className="head" id="lock">{t('上锁', 'Locking')}</div>
        <div className="row-flex wrap">
          <label className="label" htmlFor="hours">{t('解锁后保持', 'Stay open for')}</label>
          <select id="hours" className="field" value={settings.lockHours} onChange={event => set({ lockHours: Number(event.target.value) })}>
            {[1, 4, 8, 12, 24].map(hours => <option key={hours} value={hours}>{t(`${hours} 小时`, `${hours} hours`)}</option>)}
          </select>
          <span className="muted small">{t('新的时长从下次解锁开始算。', 'Applies from the next unlock.')}</span>
        </div>
        <label className="check">
          <input type="checkbox" checked={settings.autostart} onChange={event => set({ autostart: event.target.checked })} />
          {t('开机时启动 Daykey，并在屏幕右边弹出解锁面板', 'Start Daykey with Windows and slide in the unlock panel')}
        </label>
        <label className="check">
          <input type="checkbox" checked={settings.deleteGuidedExport} onChange={event => set({ deleteGuidedExport: event.target.checked })} />
          {t('一键导入后删掉浏览器导出的明文 CSV', 'Delete the browser’s plain-text CSV after a one-click import')}
        </label>
      </section>
      <ChangeMaster toast={toast} />
      <section className="card col">
        <div className="head">{t('关于', 'About')}</div>
        <div className="kv small">
          <span className="label">{t('版本', 'Version')}</span><span>{state.version}</span>
          <span className="label">{t('加密', 'Encryption')}</span>
          <span>{t('Argon2id（64 MB，3 轮）派生密钥，AES-256-GCM 加密整个密码箱', 'Argon2id (64 MB, 3 passes) derives the key; AES-256-GCM encrypts the whole vault')}{state.sealed ? t('，外面再用 Windows DPAPI 封一层', ', sealed again with Windows DPAPI') : ''}</span>
          <span className="label">{t('MCP 桥', 'Bridge')}</span><span className="mono">{state.bridge.path || state.bridge.error}</span>
        </div>
      </section>
      {toastView}
    </div>
  );
}

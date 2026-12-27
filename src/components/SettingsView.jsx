import { useEffect, useState } from 'react';
import { call } from '../api.js';
import { useT, errorText } from '../i18n.js';
import { useToast } from './shared.jsx';

const APPEARANCES = [
  ['system', '跟随系统', 'Follow Windows'],
  ['light', '浅色', 'Light'],
  ['dark', '深色', 'Dark'],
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
  const [pairing, setPairing] = useState(null);
  useEffect(() => {
    if (!pairing) return;
    const timer = setTimeout(() => setPairing(null), Math.max(0, pairing.expires - Date.now()));
    return () => clearTimeout(timer);
  }, [pairing]);
  useEffect(() => { if (!state.browser?.pairing) setPairing(null); }, [state.browser?.pairing, state.browser?.paired]);
  const [toast, toastView] = useToast();
  const set = patch => call('settings:set', { patch });
  return (
    <div className="col" style={{ gap: 20 }}>
      <section className="card col" aria-labelledby="look">
        <div className="head" id="look">{t('外观', 'Look')}</div>
        <div className="choice" role="radiogroup" aria-labelledby="look">
          {APPEARANCES.map(([id, zh, en]) => (
            <button key={id} type="button" role="radio" aria-checked={settings.appearance === id} className="btn" onClick={() => set({ appearance: id })}>{t(zh, en)}</button>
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
      </section>
      {state.browser && <section className="card col">
        <div className="head">{t('浏览器自动填充', 'Browser autofill')} · Chrome / Edge</div>
        <div className="muted small">{t('仅限 HTTPS 登录页。每次由你确认账号，默认只填写。', 'HTTPS sign-in pages only. Confirm the account each time. Fill only by default.')}</div>
        <div>{t('已配对', 'Paired')} {state.browser.paired} · {t('在线', 'Connected')} {state.browser.connected}</div>
        <div className="row-flex wrap">
          <button className="btn primary" onClick={async () => {
            try { setPairing(await call('browser:pair')); }
            catch (error) { toast(errorText(error, t)); }
          }}>{t('设置扩展并生成配对码', 'Set up extension and get code')}</button>
          {!!state.browser.paired && <button className="btn" onClick={async () => {
            if (window.confirm(t('断开所有已配对浏览器？', 'Forget all paired browsers?'))) {
              await call('browser:forget'); setPairing(null);
            }
          }}>{t('取消所有配对', 'Forget all')}</button>}
        </div>
        {pairing && <div className="card deep col">
          <div>{t('在 chrome://extensions 或 edge://extensions 打开开发者模式，选择「加载已解压的扩展程序」，加载以下文件夹。', 'Enable developer mode at chrome://extensions or edge://extensions. Choose Load unpacked and select this folder.')}</div>
          <div className="code small" style={{ userSelect: 'text' }}>{pairing.folder}</div>
          <button className="btn" onClick={() => navigator.clipboard.writeText(pairing.folder)}>{t('复制文件夹路径', 'Copy folder path')}</button>
          <div>{t('点击浏览器工具栏的 Daykey，输入下方一次性配对码。有效期 3 分钟，仅在扩展内输入。', 'Open Daykey in the browser toolbar. Enter this one-time code only in the extension within 3 minutes.')}</div>
          <b className="mono" style={{ fontSize: 24, letterSpacing: 4 }}>{pairing.code}</b>
        </div>}
      </section>}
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

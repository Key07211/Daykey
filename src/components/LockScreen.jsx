import { useState } from 'react';
import { call } from '../api.js';
import { useT, errorText } from '../i18n.js';
import { word } from '../themes.js';
import { Sprite, LineIcon } from './shared.jsx';

function strengthHint(master, t) {
  const length = [...master].length;
  if (!length) return '';
  if (length < 8) return t('至少 8 个字符。', 'At least 8 characters.');
  if (length < 12) return t('能用，但更长更好：试试四五个词连在一起。', 'Usable, but longer is better: try four or five words together.');
  return t('不错。', 'Good.');
}

// 首次设置主密码, or unlocking the box from the main window.
export function LockScreen({ theme, lang, state }) {
  const t = useT();
  const creating = !state.exists;
  const [master, setMaster] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setError('');
    if (creating && master !== again) {
      setError(t('两次输入的主密码不一样。', 'The two passwords do not match.'));
      return;
    }
    setBusy(true);
    try {
      await call(creating ? 'vault:create' : 'vault:unlock', { master });
    } catch (caught) {
      setError(errorText(caught, t));
      setBusy(false);
    }
  }

  return (
    <div className="lock-screen">
      <form className="lock-card" onSubmit={submit}>
        <div className="lock-art" style={theme.pixel ? { backgroundImage: `url(${theme.sprites.wall})` } : undefined}>
          {theme.pixel ? (
            <>
              <Sprite src={theme.sprites.light} className="light" />
              <Sprite src={theme.sprites.closed} className="chest" alt={word(theme, 'locked', lang)} />
              <Sprite src={theme.sprites.light} className="light" />
            </>
          ) : <LineIcon kind="lock" size={40} />}
        </div>
        <div className="big">{creating ? t('设一个主密码', 'Choose a master password') : word(theme, 'locked', lang)}</div>
        {creating && (
          <div className="notice">
            {t('主密码只存在你脑子里：Daykey 不会保存它，忘了就打不开密码箱，没人能帮你找回。',
              'Only you know the master password: Daykey does not store it, and if you forget it nobody can open the vault for you.')}
          </div>
        )}
        <label className="label" htmlFor="master">{t('主密码', 'Master password')}</label>
        <input id="master" className="field" type="password" autoFocus autoComplete="off" value={master} onChange={event => setMaster(event.target.value)} />
        {creating && (
          <>
            <div className="muted small">{strengthHint(master, t)}</div>
            <label className="label" htmlFor="again">{t('再输一次', 'Type it again')}</label>
            <input id="again" className="field" type="password" autoComplete="off" value={again} onChange={event => setAgain(event.target.value)} />
          </>
        )}
        {error && <div className="error" role="alert">{error}</div>}
        <button type="submit" className="btn primary big-btn" disabled={busy || !master}>
          {busy ? t('请稍候…', 'Please wait…') : creating ? t('创建密码箱', 'Create the vault') : word(theme, 'unlock', lang)}
        </button>
        <div className="muted small">
          {t(`解锁后保持 ${state.settings.lockHours} 小时。重启电脑后需要重新输入。`, `Stays open for ${state.settings.lockHours} hours. After a restart you type it again.`)}
        </div>
      </form>
    </div>
  );
}

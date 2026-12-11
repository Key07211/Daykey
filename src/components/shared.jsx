import { useEffect, useState, useCallback, useRef } from 'react';
import { call, on } from '../api.js';
import { useT, errorText, timeLeft } from '../i18n.js';

// The app's state, refreshed whenever the main process says something changed.
export function useAppState() {
  const [state, setState] = useState(null);
  useEffect(() => {
    let alive = true;
    call('app:state').then(value => alive && setState(value));
    const off = on('state:changed', value => setState(value));
    return () => { alive = false; off(); };
  }, []);
  return state;
}

// Re-renders every 30 seconds, for clocks.
export function useTick(ms = 30000) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick(value => value + 1), ms);
    return () => clearInterval(timer);
  }, [ms]);
}

export function useToast() {
  const [message, setMessage] = useState(null);
  const timer = useRef(null);
  const show = useCallback(text => {
    setMessage(text);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setMessage(null), 3200);
  }, []);
  const view = message ? <div className="toast px" role="status">{message}</div> : null;
  return [show, view];
}

export function Sprite({ src, className, alt = '' }) {
  if (!src) return null;
  return <img src={src} className={className} alt={alt} draggable="false" />;
}

// The minimal theme's line icons.
export function LineIcon({ kind = 'key', size = 18 }) {
  const paths = {
    key: <><circle cx="8" cy="12" r="4" /><path d="M12 12h9M18 12v3M21 12v2" /></>,
    lock: <><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>,
    open: <><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 7.5-2" /></>,
  };
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[kind]}
    </svg>
  );
}

export function TierBadge({ theme, lang, entry }) {
  const t = useT();
  const tierIndex = entry.tier ?? 0;
  const label = theme.words.tiers[tierIndex][lang === 'en' ? 1 : 0];
  if (entry.kind === 'apikey' && theme.pixel) return null;
  if (!theme.pixel) {
    if (entry.kind === 'apikey') return <span className="flag">{t('API 密钥', 'API key')}</span>;
    const score = entry.health?.score ?? 0;
    return (
      <span className={`bars4${score <= 1 ? ' weak' : ''}`} title={label} aria-label={label}>
        {[1, 2, 3, 4].map(level => <i key={level} className={Math.max(1, score) >= level ? 'on' : ''} />)}
      </span>
    );
  }
  return <span className={`badge tier-${tierIndex}`}>{label}</span>;
}

// 12 segments for the pixel themes (one per hour of a 12-hour session), a thin line for the minimal one.
export function TimerBar({ locksAt, hours = 12 }) {
  const left = timeLeft(locksAt, (a) => a);
  const total = hours * 3600e3;
  const fraction = Math.max(0, Math.min(1, (left.ms || 0) / total));
  const segments = 12;
  const lit = Math.ceil(fraction * segments);
  return (
    <div className="bar" aria-hidden="true">
      <div className="fill" style={{ width: `${fraction * 100}%` }} />
      {Array.from({ length: segments }, (_, index) => (
        <span key={index} className={index < lit ? (index === lit - 1 && fraction < 0.2 ? 'low' : 'on') : ''} />
      ))}
    </div>
  );
}

// Asks for the master password before something sensitive (export, opening an entry for reading).
export function MasterPrompt({ title, body, confirmLabel, onConfirm, onCancel }) {
  const t = useT();
  const [master, setMaster] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await onConfirm(master);
    } catch (caught) {
      setError(errorText(caught, t));
      setBusy(false);
    }
  }
  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label={title}>
      <form className="dialog px" onSubmit={submit}>
        <div className="head">{title}</div>
        {body && <div className="muted">{body}</div>}
        <label className="label" htmlFor="master-prompt">{t('主密码', 'Master password')}</label>
        <input id="master-prompt" className="field" type="password" autoFocus value={master} onChange={event => setMaster(event.target.value)} />
        {error && <div className="error" role="alert">{error}</div>}
        <div className="row-flex">
          <button type="submit" className="btn primary" disabled={!master || busy}>{confirmLabel}</button>
          <button type="button" className="btn" onClick={onCancel}>{t('取消', 'Cancel')}</button>
        </div>
      </form>
    </div>
  );
}

export function Confirm({ title, body, confirmLabel, danger, onConfirm, onCancel }) {
  const t = useT();
  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label={title}>
      <div className="dialog px">
        <div className="head">{title}</div>
        {body && <div className="muted">{body}</div>}
        <div className="row-flex">
          <button type="button" className={`btn ${danger ? 'danger' : 'primary'}`} autoFocus onClick={onConfirm}>{confirmLabel}</button>
          <button type="button" className="btn" onClick={onCancel}>{t('取消', 'Cancel')}</button>
        </div>
      </div>
    </div>
  );
}

export function EntryIcon({ theme, entry }) {
  if (!theme.pixel) return <span className="icon-box" aria-hidden="true">{(entry.title || '?').slice(0, 1).toUpperCase()}</span>;
  const src = entry.health?.reused || entry.health?.exposed ? theme.sprites.alert : theme.sprites[entry.kind] || theme.sprites.login;
  return <span className="icon-box"><Sprite src={src} /></span>;
}

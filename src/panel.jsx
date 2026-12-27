import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { call, on } from './api.js';
import { LangContext, useT, errorText } from './i18n.js';
import { word } from './words.js';
import { LineIcon } from './components/shared.jsx';

const FIELD_WORDS = {
  password: ['密码', 'password'],
  username: ['账号', 'user name'],
  username_then_password: ['账号和密码', 'user name and password'],
};

function entryName(entry) {
  return entry ? entry.site || entry.title : '';
}

function Describe({ request }) {
  const t = useT();
  const who = request.agentName || 'Agent';
  const first = request.entries?.[0];
  if (request.type === 'unlock') {
    if (!request.agentName) return <div>{t('开机解锁', 'Unlock after sign-in')}</div>;
    return (
      <div className="col" style={{ gap: 0 }}>
        <div className="muted">{t(`${who} 想取用密码`, `${who} wants a password`)}</div>
        <div>{t('先解锁才能继续', 'Unlock to continue')}</div>
      </div>
    );
  }
  if (request.type === 'propose') {
    return <div>{t(`${who} 请你存一个新的${request.kind === 'apikey' ? ' API 密钥' : '登录'}`, `${who} asks you to save a new ${request.kind === 'apikey' ? 'API key' : 'login'}`)}</div>;
  }
  if (request.op === 'browser') return <div className="col" style={{ overflowWrap: 'anywhere' }}>
    <b>{request.origin}</b><span>{who} · {t('已识别账号框和密码框', 'Username and password fields found')}</span>
  </div>;
  const field = t(...(FIELD_WORDS[request.field] || FIELD_WORDS.password));
  const lines = {
    fill: [t(`${who} 想代填`, `${who} wants to type`), t(`${entryName(first)} 的${field}${request.submit ? '，然后按回车' : ''}`, `the ${field} of ${entryName(first)}${request.submit ? ', then press Enter' : ''}`)],
    copy: [t(`${who} 想复制`, `${who} wants to copy`), t(`${entryName(first)} 的${field}（30 秒后清除）`, `the ${field} of ${entryName(first)} (cleared after 30 s)`)],
    run: [t(`${who} 想运行一条命令，用上`, `${who} wants to run a command with`), request.entries.map(entry => entry.envName && request.envNames?.length === 1 ? entry.title : entry.title).join('、')],
    read: [t(`${who} 想读取明文`, `${who} wants to read as text`), entryName(first)],
  };
  const [top, bottom] = lines[request.op] || ['', ''];
  return (
    <div className="col" style={{ gap: 0 }}>
      <div className="muted">{top}</div>
      <div>{bottom}</div>
    </div>
  );
}

function Unlock({ lang, request }) {
  const t = useT();
  const [master, setMaster] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try { await call('panel:unlock', { id: request.id, master }); setMaster(''); } catch (caught) { setError(errorText(caught, t)); }
    setBusy(false);
  }
  return (
    <form className="col" onSubmit={submit}>
      <label className="label" htmlFor="panel-master">{t('主密码', 'Master password')}</label>
      <input id="panel-master" className="field" type="password" autoFocus autoComplete="off" value={master} onChange={event => setMaster(event.target.value)} />
      {error && <div className="error" role="alert">{error}</div>}
      <div className="row-flex">
        <button type="submit" className="btn primary big-btn grow" disabled={!master || busy}>{word('unlock', lang)}</button>
        <button type="button" className="btn big-btn" onClick={() => call('panel:dismiss', { id: request.id })}>{t('拒绝', 'Decline')}</button>
      </div>
    </form>
  );
}

function BrowserApproval({ request }) {
  const t = useT();
  const [ref, setRef] = useState(request.entries.length === 1 ? request.entries[0].ref : '');
  const fill = submit => call('browser:answer', { id: request.id, ref, submit });
  return <div className="col">
    <label className="label" htmlFor="account">{t('登录账号', 'Account')}</label>
    <select className="field" id="account" value={ref} onChange={e => setRef(e.target.value)}>
      <option value="" disabled>{t('选择账号', 'Choose an account')}</option>
      {request.entries.map(item => <option key={item.ref} value={item.ref}>{item.username} · {item.title}</option>)}
    </select>
    <button className="btn primary big-btn" disabled={!ref} onClick={() => fill(false)}>{t('仅填写并核对', 'Fill and verify')}</button>
    {request.allowSubmit && <button className="btn" disabled={!ref} onClick={() => fill(true)}>{t('核对后尝试提交', 'Verify and try to submit')}</button>}
    <button className="btn" onClick={() => call('panel:dismiss', { id: request.id })}>{t('拒绝', 'Decline')}</button>
    <div className="muted small">{t('授权仅限本页本次操作。请先核对上方网址。', 'Check the address. This approval applies once to this page.')}</div>
  </div>;
}

function Approve({ request }) {
  const t = useT();
  const answer = value => call('panel:answer', { id: request.id, answer: value });
  return (
    <div className="col">
      {request.op === 'run' && (
        <>
          <div className="code small">{request.command}</div>
          <div className="muted small">
            {t('环境变量：', 'Variables: ')}{request.envNames?.join(', ')}{request.cwd ? t(`；目录：${request.cwd}`, `; folder: ${request.cwd}`) : ''}
          </div>
          <div className="muted small">{t('命令输出里的密钥会被遮住。只运行你看得懂的命令。', 'Keys in the output are masked. Only allow commands you understand.')}</div>
        </>
      )}
      {request.op === 'fill' && (
        <div className="muted small">{t('允许后约 1 秒开始输入，打进当前有光标的输入框。', 'Typing starts about a second after you allow it, into the field that has the cursor.')}</div>
      )}
      {request.op === 'read' && (
        <div className="notice warn small">{t('读到的原文会进入对话，可能留在服务商的服务器上。读过的条目会标为「已外露」。', 'The text enters the conversation and may stay on the provider’s servers. The entry will be marked as exposed.')}</div>
      )}
      <button type="button" className="btn primary big-btn" onClick={() => answer('once')}>{t('允许这一次', 'Allow once')}</button>
      {request.grantable && (
        <>
          <button type="button" className="btn" onClick={() => answer('grant')}>{t('上锁前不再问', 'Don’t ask again until it locks')}</button>
          <div className="muted small" style={{ marginTop: -6 }}>{t('只对这个 agent、这个条目、这个动作有效。', 'Only for this agent, entry and action.')}</div>
        </>
      )}
      <button type="button" className="btn" onClick={() => answer('deny')}>{t('拒绝', 'Decline')}</button>
      <div className="muted small">{t('3 分钟内不回答就算拒绝。', 'No answer in 3 minutes counts as no.')}</div>
    </div>
  );
}

function Propose({ request }) {
  const t = useT();
  const [entry, setEntry] = useState({ title: request.title, url: request.url, username: request.username, envName: request.envName, kind: request.kind, password: '' });
  const [show, setShow] = useState(false);
  const [error, setError] = useState('');
  const set = patch => setEntry(current => ({ ...current, ...patch }));
  async function save(event) {
    event.preventDefault();
    try { await call('panel:propose', { id: request.id, entry }); } catch (caught) { setError(errorText(caught, t)); }
  }
  return (
    <form className="col" onSubmit={save}>
      <label className="label" htmlFor="p-title">{t('名称', 'Name')}</label>
      <input id="p-title" className="field" value={entry.title} onChange={event => set({ title: event.target.value })} />
      {entry.kind === 'apikey' ? (
        <>
          <label className="label" htmlFor="p-env">{t('环境变量名', 'Variable name')}</label>
          <input id="p-env" className="field mono" value={entry.envName} onChange={event => set({ envName: event.target.value })} />
        </>
      ) : (
        <>
          <label className="label" htmlFor="p-url">{t('网址', 'Website')}</label>
          <input id="p-url" className="field" value={entry.url} onChange={event => set({ url: event.target.value })} />
          <label className="label" htmlFor="p-user">{t('账号', 'User name')}</label>
          <input id="p-user" className="field" value={entry.username} onChange={event => set({ username: event.target.value })} />
        </>
      )}
      <label className="label" htmlFor="p-pass">{entry.kind === 'apikey' ? t('密钥', 'Key') : t('密码', 'Password')}</label>
      <input id="p-pass" className="field mono" type={show ? 'text' : 'password'} autoFocus autoComplete="off" value={entry.password} onChange={event => set({ password: event.target.value })} />
      <div className="row-flex">
        <button type="button" className="btn small" onClick={async () => { set({ password: await call('panel:generate', { length: 20 }) }); setShow(true); }}>{t('生成', 'Generate')}</button>
        <button type="button" className="btn small" onClick={() => setShow(value => !value)}>{show ? t('隐藏', 'Hide') : t('显示', 'Show')}</button>
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      <div className="row-flex">
        <button type="submit" className="btn primary grow" disabled={!entry.password}>{t('保存', 'Save')}</button>
        <button type="button" className="btn" onClick={() => call('panel:dismiss', { id: request.id })}>{t('取消', 'Cancel')}</button>
      </div>
      <div className="muted small">{t('只有编号会交给 agent，密码不会。', 'Only the ref goes back to the agent, not the password.')}</div>
    </form>
  );
}

function Panel() {
  const [request, setRequest] = useState(null);
  const [state, setState] = useState(null);
  useEffect(() => {
    call('panel:state').then(value => { setRequest(value.request); setState(value.state); });
    const offRequest = on('panel:update', setRequest);
    const offState = on('state:changed', setState);
    return () => { offRequest(); offState(); };
  }, []);
  const settings = state?.settings;
  const lang = settings?.language || 'zh';
  if (!state) return null;
  const t = (zh, en) => (lang === 'en' ? en : zh);
  const open = state.unlocked;
  const title = !request ? (open ? word('open', lang) : word('locked', lang))
    : request.type === 'unlock' ? word('locked', lang)
      : request.type === 'propose' ? t('存一个新条目', 'Save a new entry')
        : request.op === 'browser' ? t('浏览器自动填充', 'Browser autofill')
        : t('有 agent 来取用', 'An agent is asking');
  return (
    <LangContext.Provider value={lang}>
      <div className="panel">
        <div className="panel-sheet glass">
          <div className="titlebar">
            <span className="mark"><LineIcon kind="key" size={20} /></span>
            <div className="title-name">Daykey</div>
            {request && <button type="button" className="btn ghost icon" aria-label={t('关闭（算作拒绝）', 'Close (counts as no)')} onClick={() => call('panel:dismiss', { id: request.id })}><LineIcon kind="close" /></button>}
          </div>
          <div className="panel-body">
            <div className="lock-art"><LineIcon kind={open ? 'open' : 'lock'} size={30} /></div>
            <div className="big">{title}</div>
            {request && (
              <div className="request">
                <span className="who"><LineIcon kind={request.type === 'unlock' && !request.agentName ? 'key' : 'agents'} /></span>
                <Describe request={request} />
              </div>
            )}
            {request?.waiting > 0 && <div className="muted small">{t(`后面还有 ${request.waiting} 个请求`, `${request.waiting} more waiting`)}</div>}
            {request?.type === 'unlock' && <Unlock lang={lang} request={request} />}
            {request?.type === 'confirm' && (request.op === 'browser'
              ? <BrowserApproval key={request.id} request={request} /> : <Approve request={request} />)}
            {request?.type === 'propose' && <Propose request={request} />}
            {!request && (
              <button type="button" className="btn" onClick={() => call('window:open-main')}>{t('打开 Daykey', 'Open Daykey')}</button>
            )}
            {request?.type === 'unlock' && (
              <div className="muted small">
                {t(`解锁后保持 ${settings.lockHours} 小时。重启电脑后需要重新输入。`, `Stays open for ${settings.lockHours} hours. After a restart you type it again.`)}
              </div>
            )}
          </div>
        </div>
      </div>
    </LangContext.Provider>
  );
}

createRoot(document.getElementById('root')).render(<StrictMode><Panel /></StrictMode>);

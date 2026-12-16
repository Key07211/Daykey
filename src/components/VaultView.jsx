import { useEffect, useMemo, useState } from 'react';
import { call } from '../api.js';
import { useT, errorText, when } from '../i18n.js';
import { TierBadge, EntryIcon, MasterPrompt, Confirm, LineIcon, useToast } from './shared.jsx';

const FILTERS = [
  ['all', '全部', 'All'],
  ['login', '登录', 'Logins'],
  ['apikey', 'API 密钥', 'API keys'],
  ['note', '笔记', 'Notes'],
  ['weak', '弱密码', 'Weak'],
  ['reused', '重复使用', 'Reused'],
  ['exposed', '已外露', 'Exposed'],
];

const AGENT_LABELS = [['claude', 'Claude'], ['codex', 'Codex'], ['gemini', 'Gemini'], ['cli', 'daykey run']];
const PROVIDERS = [['anthropic', 'Anthropic'], ['openai', 'OpenAI'], ['gemini', 'Google Gemini'], ['other', '其他 / Other']];

function matches(entry, filter, words) {
  if (filter === 'login' || filter === 'apikey' || filter === 'note') { if (entry.kind !== filter) return false; }
  if (filter === 'weak' && !(entry.kind === 'login' && (entry.health?.score ?? 0) <= 1)) return false;
  if (filter === 'reused' && !entry.health?.reused) return false;
  if (filter === 'exposed' && !entry.health?.exposed) return false;
  if (!words.length) return true;
  const hay = [entry.title, entry.url, entry.username, entry.envName, ...(entry.tags || [])].join(' ').toLowerCase();
  return words.every(word => hay.includes(word));
}

const BLANK = { kind: 'login', title: '', url: '', username: '', password: '', notes: '', tags: [], envName: '', provider: 'other', agents: { claude: true, codex: true, gemini: true, cli: true } };

function EntryEditor({ entry, onClose, onSaved, toast }) {
  const t = useT();
  const isNew = !entry;
  const [draft, setDraft] = useState(() => (entry ? { ...BLANK, ...entry, password: '' } : { ...BLANK }));
  const [loaded, setLoaded] = useState(isNew);
  const [history, setHistory] = useState([]);
  const [show, setShow] = useState(false);
  const [dirty, setDirty] = useState(isNew);
  const [error, setError] = useState('');
  const [askMaster, setAskMaster] = useState(false);
  const [askDelete, setAskDelete] = useState(false);

  useEffect(() => {
    if (isNew) return;
    call('vault:reveal', { id: entry.id }).then(({ password, history: past }) => {
      setDraft(current => ({ ...current, password }));
      setHistory(past);
      setLoaded(true);
    }).catch(caught => setError(errorText(caught, t)));
  }, [entry?.id]);

  const set = patch => { setDraft(current => ({ ...current, ...patch })); setDirty(true); };

  async function save() {
    setError('');
    try {
      const patch = { kind: draft.kind, title: draft.title, url: draft.url, username: draft.username, password: draft.password, notes: draft.notes,
        tags: String(Array.isArray(draft.tags) ? draft.tags.join(', ') : draft.tags).split(/[,，]/).map(tag => tag.trim()).filter(Boolean),
        envName: draft.envName, provider: draft.provider, agents: draft.agents };
      if (isNew) {
        const id = await call('vault:add', { entry: patch });
        onSaved(id);
      } else {
        await call('vault:update', { id: entry.id, patch });
        setDirty(false);
        onSaved(entry.id);
      }
      toast(t('已保存', 'Saved'));
    } catch (caught) {
      setError(errorText(caught, t));
    }
  }

  async function generate() {
    set({ password: await call('vault:generate', { length: draft.kind === 'apikey' ? 32 : 20 }) });
    setShow(true);
  }

  async function copy(field) {
    try {
      const seconds = await call('vault:copy', { id: entry.id, field });
      toast(t(`已复制，${seconds} 秒后清除剪贴板`, `Copied; the clipboard clears in ${seconds} s`));
    } catch (caught) { setError(errorText(caught, t)); }
  }

  async function setReadable(allow, master) {
    await call('vault:set-readable', { id: entry.id, allow, master });
    setAskMaster(false);
    onSaved(entry.id);
  }

  return (
    <div className="card col" aria-label={isNew ? t('新增条目', 'New entry') : entry.title}>
      <div className="row-flex">
        <div className="head grow">{isNew ? t('新增条目', 'New entry') : entry.title}</div>
        <button type="button" className="btn small ghost icon" aria-label={t('关闭', 'Close')} onClick={onClose}><LineIcon kind="close" size={16} /></button>
      </div>
      {!isNew && entry.exposedAt && (
        <div className="notice warn">{t(`这个密码 ${when(entry.exposedAt, t)} 被 agent 以明文读过，可能留在了对话记录里。建议换一个新密码。`,
          `An agent read this password as text ${when(entry.exposedAt, t)}; it may be kept in that conversation. Change it.`)}</div>
      )}
      {!isNew && entry.health?.reused && (
        <div className="notice warn">{t(`同一个密码还用在另外 ${entry.health.reusedOn} 个网站上。`, `The same password is used on ${entry.health.reusedOn} other site(s).`)}</div>
      )}
      <div className="kv">
        <label className="label" htmlFor="kind">{t('类型', 'Kind')}</label>
        <select id="kind" className="field" value={draft.kind} onChange={event => set({ kind: event.target.value })}>
          <option value="login">{t('网站登录', 'Website login')}</option>
          <option value="apikey">{t('API 密钥', 'API key')}</option>
          <option value="note">{t('安全笔记', 'Secure note')}</option>
        </select>
        <label className="label" htmlFor="title">{t('名称', 'Name')}</label>
        <input id="title" className="field" value={draft.title} onChange={event => set({ title: event.target.value })} />
        {draft.kind === 'login' && (
          <>
            <label className="label" htmlFor="url">{t('网址', 'Website')}</label>
            <input id="url" className="field" value={draft.url} placeholder="https://" onChange={event => set({ url: event.target.value })} />
            <label className="label" htmlFor="username">{t('账号', 'User name')}</label>
            <div className="row-flex">
              <input id="username" className="field grow" value={draft.username} onChange={event => set({ username: event.target.value })} />
              {!isNew && <button type="button" className="btn small" onClick={() => copy('username')}>{t('复制', 'Copy')}</button>}
            </div>
          </>
        )}
        {draft.kind === 'apikey' && (
          <>
            <label className="label" htmlFor="envName">{t('环境变量名', 'Variable name')}</label>
            <input id="envName" className="field mono" value={draft.envName} placeholder="OPENAI_API_KEY" onChange={event => set({ envName: event.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_') })} />
            <label className="label" htmlFor="provider">{t('服务商', 'Provider')}</label>
            <select id="provider" className="field" value={draft.provider || 'other'} onChange={event => set({ provider: event.target.value })}>
              {PROVIDERS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </>
        )}
        <label className="label" htmlFor="password">{draft.kind === 'apikey' ? t('密钥', 'Key') : t('密码', 'Password')}</label>
        <div className="row-flex">
          <input id="password" className="field grow mono" type={show ? 'text' : 'password'} autoComplete="off" value={draft.password} disabled={!loaded}
            onChange={event => set({ password: event.target.value })} />
          <button type="button" className="btn small" onClick={() => setShow(value => !value)}>{show ? t('隐藏', 'Hide') : t('显示', 'Show')}</button>
        </div>
        <span />
        <div className="row-flex wrap">
          <button type="button" className="btn small" onClick={generate}>{t('生成新密码', 'Generate')}</button>
          {!isNew && <button type="button" className="btn small" onClick={() => copy('password')}>{t('复制密码', 'Copy password')}</button>}
        </div>
        <label className="label" htmlFor="notes">{t('备注', 'Notes')}</label>
        <textarea id="notes" className="field" value={draft.notes} onChange={event => set({ notes: event.target.value })} />
        <label className="label" htmlFor="tags">{t('标签', 'Tags')}</label>
        <input id="tags" className="field" value={Array.isArray(draft.tags) ? draft.tags.join(', ') : draft.tags} placeholder={t('用逗号分开', 'comma separated')}
          onChange={event => set({ tags: event.target.value })} />
      </div>

      <fieldset className="col" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="label" style={{ marginBottom: 8 }}>{t('哪些 agent 可以用它（代填、复制、注入命令）', 'Which agents may use it (fill, copy, run)')}</legend>
        <div className="row-flex wrap">
          {AGENT_LABELS.map(([id, label]) => (
            <label key={id} className="check">
              <input type="checkbox" checked={draft.agents?.[id] !== false} onChange={event => set({ agents: { ...draft.agents, [id]: event.target.checked } })} />
              {label}
            </label>
          ))}
        </div>
      </fieldset>

      {!isNew && (
        <label className="check">
          <input type="checkbox" checked={Boolean(entry.allowPlaintext)}
            onChange={event => (event.target.checked ? setAskMaster(true) : setReadable(false))} />
          <span>{t('允许 agent 读明文（会进入对话，不推荐）', 'Let agents read it as text (it enters the conversation; not recommended)')}</span>
        </label>
      )}

      {error && <div className="error" role="alert">{error}</div>}
      <div className="row-flex wrap">
        <button type="button" className="btn primary" disabled={!dirty || !loaded} onClick={save}>{isNew ? t('保存', 'Save') : t('保存修改', 'Save changes')}</button>
        {!isNew && <button type="button" className="btn danger" onClick={() => setAskDelete(true)}>{t('删除', 'Delete')}</button>}
      </div>

      {!isNew && history.length > 0 && (
        <details>
          <summary className="muted">{t(`以前的密码（${history.length}）`, `Previous passwords (${history.length})`)}</summary>
          <table className="table small">
            <tbody>
              {history.map(item => (
                <tr key={item.replacedAt + item.password.length}>
                  <td className="mono">{show ? item.password : '••••••••'}</td>
                  <td className="muted">{t('换下于', 'replaced')} {new Date(item.replacedAt).toLocaleDateString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
      {!isNew && (
        <div className="muted small">
          {entry.source ? t(`来源：${entry.source}。`, `Source: ${entry.source}. `) : ''}
          {t(`密码更新于 ${new Date(entry.passwordChangedAt).toLocaleDateString()}`, `Password changed ${new Date(entry.passwordChangedAt).toLocaleDateString()}`)}
        </div>
      )}

      {askMaster && (
        <MasterPrompt
          title={t('允许读明文', 'Allow reading as text')}
          body={t('打开后，agent 用 daykey_read 能拿到这个密码的原文，它会进入对话并留在服务商那里。每次读取仍会弹窗问你。',
            'With this on, an agent can get this secret as text through daykey_read; it then enters the conversation and stays with the provider. You are still asked every time.')}
          confirmLabel={t('确认打开', 'Turn on')}
          onConfirm={master => setReadable(true, master)}
          onCancel={() => setAskMaster(false)}
        />
      )}
      {askDelete && (
        <Confirm danger title={t(`删除「${entry.title}」？`, `Delete "${entry.title}"?`)} body={t('删除后无法恢复，除非你有备份。', 'This cannot be undone unless you have a backup.')}
          confirmLabel={t('删除', 'Delete')} onCancel={() => setAskDelete(false)}
          onConfirm={async () => { await call('vault:remove', { id: entry.id }); setAskDelete(false); onClose(); }} />
      )}
    </div>
  );
}

export function VaultView({ lang, state }) {
  const t = useT();
  const [entries, setEntries] = useState([]);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [selected, setSelected] = useState(null);
  const [toast, toastView] = useToast();

  useEffect(() => { call('vault:list').then(setEntries).catch(() => {}); }, [state]);

  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = useMemo(() => entries.filter(entry => matches(entry, filter, words)), [entries, filter, query]);
  const current = selected && selected !== 'new' ? entries.find(entry => entry.id === selected) : null;

  async function quickCopy(event, entry) {
    event.stopPropagation();
    try {
      const seconds = await call('vault:copy', { id: entry.id, field: 'password' });
      toast(t(`已复制，${seconds} 秒后清除`, `Copied; clears in ${seconds} s`));
    } catch (caught) { toast(errorText(caught, t)); }
  }

  return (
    <div className="split">
      <div className="list-side">
        <div className="toolbar">
          <input className="field grow" type="search" aria-label={t('搜索网站或账号', 'Search sites or accounts')} placeholder={t('搜索网站或账号', 'Search sites or accounts')}
            value={query} onChange={event => setQuery(event.target.value)} />
          <button type="button" className="btn primary" onClick={() => setSelected('new')}>{t('新增', 'Add')}</button>
        </div>
        <div className="filters" role="group" aria-label={t('筛选', 'Filter')}>
          {FILTERS.map(([id, zh, en]) => (
            <button key={id} type="button" className={`btn small${filter === id ? ' active' : ''}`} onClick={() => setFilter(id)}>{lang === 'en' ? en : zh}</button>
          ))}
        </div>
        {shown.length === 0 ? (
          <div className="empty">
            {entries.length === 0
              ? t('密码箱还是空的。可以新增一个，或者去「导入导出」把浏览器里的密码一键搬进来。', 'The vault is empty. Add an entry, or bring your browser passwords in from "Import & export".')
              : t('没有符合的条目。', 'Nothing matches.')}
          </div>
        ) : (
          <div className="list" role="list">
            {shown.map(entry => (
              <div key={entry.id} role="listitem" className={`entry${selected === entry.id ? ' selected' : ''}`}>
                <button type="button" className="entry-main" aria-current={selected === entry.id ? 'true' : undefined} onClick={() => setSelected(entry.id)}>
                  <EntryIcon entry={entry} />
                  <span className="entry-text">
                    <span className="name">{entry.title}</span>
                    <span className="user">{entry.kind === 'apikey' ? entry.envName : entry.username || entry.site}</span>
                  </span>
                  {entry.health?.exposed && <span className="flag warn">{t('已外露', 'Exposed')}</span>}
                  {entry.health?.reused && <span className="flag warn">{t('重复使用', 'Reused')}</span>}
                  {entry.kind === 'login' && !entry.health?.reused && !entry.health?.exposed && (entry.health?.score ?? 0) <= 1 && <span className="flag warn">{t('弱', 'Weak')}</span>}
                  <TierBadge lang={lang} entry={entry} />
                </button>
                {entry.hasPassword && (
                  <button type="button" className="btn small ghost" aria-label={t(`复制 ${entry.title} 的密码`, `Copy the password of ${entry.title}`)} onClick={event => quickCopy(event, entry)}>
                    {t('复制', 'Copy')}
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
      {selected && (
        <div className="detail-side">
          <EntryEditor key={selected} entry={current} toast={toast} onClose={() => setSelected(null)}
            onSaved={id => { setSelected(id); call('vault:list').then(setEntries); }} />
        </div>
      )}
      {toastView}
    </div>
  );
}

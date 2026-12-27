import { useEffect, useState } from 'react';
import { call, on } from '../api.js';
import { useT, errorText } from '../i18n.js';
import { MasterPrompt, useToast } from './shared.jsx';

const FIELDS = [['title', '名称', 'Name'], ['url', '网址', 'Website'], ['username', '账号', 'User name'], ['password', '密码', 'Password'], ['notes', '备注', 'Notes']];

function Summary({ result, canUndo, onUndo, run, cancel }) {
  const t = useT();
  const s = result.summary;
  return (
    <div className="card col" role="status">
      <div className="head">{result.kind === 'preview' ? t('核对导入', 'Review import') : t('导入完成', 'Imported')} · {result.name} · {result.source || result.format.label}</div>
      <div className="row-flex wrap">
        <div className="stat"><b>{s.total}</b>{t('总行数', 'total')}</div>
        <div className="stat"><b>{s.added}</b>{t('新增', 'added')}</div>
        <div className="stat"><b>{s.merged}</b>{t('合并', 'merged')}</div>
        <div className="stat"><b>{s.updated}</b>{t('更新密码', 'updated')}</div>
        <div className="stat"><b>{s.keptOlder}</b>{t('保留较新', 'kept newer')}</div>
        <div className="stat"><b>{s.skipped}</b>{t('跳过', 'skipped')}</div>
      </div>
      <div className="muted small">
        {t('同一网站加同一账号算重复：密码相同就合并备注和标签；密码不同就换成新密码，旧的放进历史；导入的密码如果比现有的旧，就只放进历史。',
          'Same site plus same account is a duplicate: with the same password, notes and tags are joined; with a different one, the new password is used and the old one kept in history; an older imported password only goes into history.')}
      </div>
      {s.skipped > 0 && <details>
        <summary>{t('跳过的行（最多显示 200 行）', 'Skipped rows (up to 200)')}</summary>
        <ul>{s.skippedRows.map(row => <li key={row.line}>{row.line} · {{
          'no-password': t('没有密码', 'Missing password'), 'no-site': t('没有网站或名称', 'Missing site or name'),
          limit: t('字段超限或含无效字符', 'Field too long or invalid'), unsupported: t('不支持的记录', 'Unsupported record'),
        }[row.reason]}</li>)}</ul>
      </details>}
      {result.kind === 'preview' && <div className="row-flex">
        <button className="btn primary" disabled={s.total === s.skipped} onClick={() => run('import:commit', { id: result.id })}>{t('确认导入', 'Confirm import')}</button>
        <button className="btn" onClick={cancel}>{t('取消', 'Cancel')}</button>
      </div>}
      {canUndo && <div><button type="button" className="btn" onClick={onUndo}>{t('撤销这次导入', 'Undo this import')}</button></div>}
    </div>
  );
}

export function ImportView({ state }) {
  const t = useT();
  const [result, setResult] = useState(null);
  const [mapping, setMapping] = useState(null);
  const [backup, setBackup] = useState(null);
  const [error, setError] = useState('');
  const [over, setOver] = useState(false);
  const [exporting, setExporting] = useState(null);
  const [page, setPage] = useState(null);
  const [toast, toastView] = useToast();

  useEffect(() => on('import:guided-page', setPage), []);
  function cancel() {
    setResult(null);
    setMapping(null);
    setBackup(null);
    call('import:guided-cancel');
  }

  async function undo(batchId) {
    try {
      const { conflicts } = await call('import:undo', { batchId });
      setResult(null);
      toast(conflicts ? t(`已跳过 ${conflicts} 组有后续改动的条目`, `Skipped ${conflicts} changed groups`) : t('已撤销', 'Undone'));
    } catch (caught) { setError(errorText(caught, t)); }
  }

  function handle(value) {
    if (!value) return;
    setError('');
    if (value.kind === 'mapping') { setMapping({ id: value.id, name: value.name, headers: value.headers, choice: {} }); setResult(null); }
    else if (value.kind === 'backup') { setBackup(value); setResult(null); }
    else { setResult(value); setMapping(null); setBackup(null); }
  }

  async function run(channel, payload) {
    if (['import:file', 'import:text', 'import:select'].includes(channel)) { setMapping(null); setResult(null); setBackup(null); }
    try { handle(await call(channel, payload)); } catch (caught) { setError(errorText(caught, t)); }
  }

  async function drop(event) {
    event.preventDefault();
    setOver(false);
    const file = event.dataTransfer.files?.[0];
    if (!file) return;
    if (file.name.toLowerCase().endsWith('.dkv')) { setError(t('备份文件请用「选择文件」导入。', 'Choose backup files with "Choose a file".')); return; }
    if (file.size > state.importLimit) { setError(t('文件超过 20 MB', 'File exceeds 20 MB')); return; }
    try {
      const text = new TextDecoder('utf8', { fatal: true }).decode(await file.arrayBuffer());
      run('import:text', { generation: state.importGeneration, name: file.name, text });
    } catch { setError(t('文件不完整或编码不正确', 'Incomplete or invalid file')); }
  }

  async function guided(target) {
    setError('');
    setPage(null);
    setResult(null);
    setMapping(null);
    setBackup(null);
    try { await call('import:guided', { target }); } catch (caught) { setError(errorText(caught, t)); }
  }

  async function doExport(kind, master) {
    const file = await call(kind === 'env' ? 'export:env' : 'export:csv', { master });
    setExporting(null);
    if (file) toast(t('已导出。这个文件是明文，用完请删掉。', 'Exported. The file is plain text: delete it when done.'));
  }

  const waiting = state.guided;
  return (
    <div className="col" style={{ gap: 20 }}>
      <section className="card col" aria-labelledby="oneclick">
        <div className="head" id="oneclick">{t('一键导入 Google 和 Microsoft 的密码', 'Bring in Google and Microsoft passwords')}</div>
        <div className="muted">
          {t('Daykey 会打开浏览器并直接跳到它的密码设置页（跳转的几秒内请不要点别的窗口）。你点「导出密码」（浏览器会让你输一次 Windows 密码），存到「下载」文件夹，选择文件并核对导入摘要。Daykey 不会直接去读浏览器的密码库。',
            'Daykey opens the browser and takes it straight to its password settings (do not click another window for the few seconds this takes). Click Export passwords (the browser asks for your Windows password) and save to Downloads. Choose a file and check its summary. Daykey never reads the browser’s password store itself.')}
        </div>
        <div className="row-flex wrap">
          <button type="button" className="btn primary" disabled={Boolean(waiting)} onClick={() => guided('google')}>{t('Google 密码管理器', 'Google Password Manager')}</button>
          <button type="button" className="btn" disabled={Boolean(waiting)} onClick={() => guided('chrome')}>Chrome</button>
          <button type="button" className="btn" disabled={Boolean(waiting)} onClick={() => guided('edge')}>{t('Edge（Microsoft 账户）', 'Edge (Microsoft account)')}</button>
        </div>
        {waiting && page && page.status !== 'manual' && (
          <div className="notice">{page.how
            ? t(`浏览器已经在密码设置页了：${page.how[0]}，存到「下载」文件夹。`, `The browser is on its password settings: ${page.how[1]}, and save to Downloads.`)
            : t('浏览器已经在密码设置页了：点「导出密码」，存到「下载」文件夹。', 'The browser is on its password settings: choose Export passwords and save to Downloads.')}</div>
        )}
        {waiting && page && page.status === 'manual' && (
          <div className="notice warn row-flex wrap">
            <span className="grow">{t('没能自动跳到密码设置页。在刚打开的浏览器窗口里按 Ctrl+L，粘贴这个地址再按回车：', 'The browser did not go to its password settings by itself. In the window that just opened, press Ctrl+L, paste this address and press Enter:')}
              {' '}<span className="mono">{page.url}</span></span>
            <button type="button" className="btn small" onClick={() => navigator.clipboard.writeText(page.url).then(() => toast(t('地址已复制', 'Address copied')))}>{t('复制地址', 'Copy the address')}</button>
          </div>
        )}
        {waiting?.candidates.map(item => <button key={item.id} className="btn" onClick={() => run('import:select', { id: item.id })}>
          {t('预览', 'Preview')} · {waiting.target} · {item.name}
        </button>)}
        {waiting && (
          <div className="notice row-flex">
            <span className="grow">{t('正在等「下载」文件夹里出现导出的 CSV（最多 10 分钟）…', 'Waiting for the exported CSV in Downloads (up to 10 minutes)…')}</span>
            <button type="button" className="btn small" onClick={() => call('import:guided-cancel')}>{t('取消', 'Cancel')}</button>
          </div>
        )}
      </section>

      <section className="card col" aria-labelledby="fromfile">
        <div className="head" id="fromfile">{t('从文件导入', 'Import a file')}</div>
        <div className={`drop${over ? ' over' : ''}`} onDragOver={event => { event.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={drop}>
          <div>{t('把文件拖到这里，或者', 'Drop a file here, or')}</div>
          <button type="button" className="btn primary" onClick={() => run('import:file')}>{t('选择文件', 'Choose a file')}</button>
          <div className="small" style={{ marginTop: 8 }}>
            {t('支持 Chrome、Edge、Firefox、Safari、Bitwarden（CSV / JSON）、1Password、LastPass、KeePass 的导出，自己做的表格（列名中英文都行），.env 文件（变成 API 密钥），以及 Daykey 备份（.dkv）。',
              'Exports from Chrome, Edge, Firefox, Safari, Bitwarden (CSV / JSON), 1Password, LastPass and KeePass, your own sheets (Chinese or English column names), .env files (as API keys), and Daykey backups (.dkv).')}
          </div>
        </div>
        <div className="row-flex wrap">
          <button type="button" className="btn" onClick={async () => {
            try { const joined = await call('vault:dedupe'); toast(joined ? t(`合并了 ${joined} 个重复项，可以撤销`, `Joined ${joined} duplicates; you can undo`) : t('没有重复项', 'No duplicates')); }
            catch (caught) { setError(errorText(caught, t)); }
          }}>{t('整理重复项', 'Merge duplicates')}</button>
          {state.canUndo && result?.batchId !== state.undoId && <button type="button" className="btn" onClick={() => undo(state.undoId)}>{t('撤销上一次导入或整理', 'Undo the last import or merge')}</button>}
        </div>
        {mapping && (
          <div className="card deep col">
            <div>{t(`认不出「${mapping.name}」的列。请按列号选择对应字段，首行将作为表头跳过。`, `Daykey does not know the columns of "${mapping.name}". Choose by column number. The first row is treated as a header.`)}</div>
            <div className="kv">
              {FIELDS.map(([field, zh, en]) => (
                <label key={field} className="contents" style={{ display: 'contents' }}>
                  <span className="label">{t(zh, en)}</span>
                  <select className="field" value={mapping.choice[field] ?? ''} onChange={event => setMapping({ ...mapping, choice: { ...mapping.choice, [field]: event.target.value === '' ? undefined : Number(event.target.value) } })}>
                    <option value="">{t('（没有）', '(none)')}</option>
                    {mapping.headers.map((header, index) => <option key={index} value={index}>{header || t(`第 ${index + 1} 列`, `Column ${index + 1}`)}</option>)}
                  </select>
                </label>
              ))}
            </div>
            <div className="row-flex">
              <button type="button" className="btn primary" disabled={mapping.choice.password === undefined || (mapping.choice.url === undefined && mapping.choice.title === undefined)}
                onClick={() => run('import:mapping', { id: mapping.id, mapping: Object.fromEntries(Object.entries(mapping.choice).filter(([, value]) => value !== undefined)) })}>{t('预览', 'Preview')}</button>
              <button type="button" className="btn" onClick={cancel}>{t('取消', 'Cancel')}</button>
            </div>
          </div>
        )}
        <div className="notice warn">{t('Daykey 始终保留原文件。请核对导入结果，妥善保管或手动清理明文文件。', 'Daykey always keeps the source. Verify the result, then secure or manually remove plaintext exports.')}</div>
        {error && <div className="error" role="alert">{error}</div>}
        {result && <Summary result={result} run={run} cancel={cancel} canUndo={state.canUndo && state.undoId === result.batchId} onUndo={() => undo(result.batchId)} />}
      </section>

      <section className="card col" aria-labelledby="export">
        <div className="head" id="export">{t('导出和备份', 'Export and back up')}</div>
        <div className="muted">
          {t('加密备份（.dkv）用主密码加密，可以放网盘，换电脑时导入。CSV 和 .env 是明文，只在搬到别的密码管理器时用。',
            'An encrypted backup (.dkv) is locked with the master password: keep it in the cloud and import it on a new PC. CSV and .env are plain text: use them only to move to another manager.')}
        </div>
        <div className="row-flex wrap">
          <button type="button" className="btn primary" onClick={async () => { const file = await call('export:backup'); if (file) toast(t('备份已保存', 'Backup saved')); }}>{t('保存加密备份', 'Save an encrypted backup')}</button>
          <button type="button" className="btn" onClick={() => setExporting('csv')}>{t('导出 CSV（网站登录）', 'Export CSV (logins)')}</button>
          <button type="button" className="btn" onClick={() => setExporting('env')}>{t('导出 .env（API 密钥）', 'Export .env (API keys)')}</button>
        </div>
      </section>

      {backup && (
        <MasterPrompt title={t(`导入备份「${backup.name}」`, `Import backup "${backup.name}"`)} body={t('输入这个备份当时的主密码。', 'Type the master password this backup was made with.')}
          confirmLabel={t('预览', 'Preview')} onCancel={cancel}
          onConfirm={async master => { handle(await call('import:backup', { id: backup.id, master })); setBackup(null); }} />
      )}
      {exporting && (
        <MasterPrompt title={exporting === 'env' ? t('导出 API 密钥', 'Export API keys') : t('导出网站登录', 'Export logins')}
          body={t('导出的文件里密码是明文，任何拿到文件的人都能看到。', 'The file holds the secrets in plain text; anyone who gets it can read them.')}
          confirmLabel={t('导出', 'Export')} onCancel={() => setExporting(null)} onConfirm={master => doExport(exporting, master)} />
      )}
      {toastView}
    </div>
  );
}

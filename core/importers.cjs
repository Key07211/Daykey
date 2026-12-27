'use strict';
const { guessProvider, DEFAULT_ENV } = require('./entries.cjs');

const MAX_BYTES = 20 * 1024 * 1024;

// RFC 4180: quoted fields may hold commas, quotes ("") and line breaks. A byte-order mark is dropped.
function parseCsv(input, keepEmpty = false) {
  const source = String(input).replace(/^﻿/, '');
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (quoted) {
      if (ch === '"') {
        if (source[i + 1] === '"') { field += '"'; i += 2; continue; }
        quoted = false; i++; continue;
      }
      field += ch; i++; continue;
    }
    if (ch === '"' && field === '') { quoted = true; i++; continue; }
    if (ch === ',') { row.push(field); field = ''; i++; continue; }
    if (ch === '\r' || ch === '\n') {
      row.push(field); field = '';
      rows.push(row); row = [];
      i += ch === '\r' && source[i + 1] === '\n' ? 2 : 1;
      continue;
    }
    field += ch; i++;
  }
  if (quoted) throw new Error('Incomplete quoted CSV field.');
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return keepEmpty ? rows : rows.filter(cells => cells.some(cell => cell.trim() !== ''));
}

const norm = header => header.trim().toLowerCase().replace(/[\s_-]+/g, '');

// Known exports, by the exact set of columns each one writes. The first whose required columns are all present wins.
const FORMATS = [
  { id: 'bitwarden', label: 'Bitwarden', need: ['loginuri', 'loginusername', 'loginpassword'],
    map: { title: 'name', url: 'loginuri', username: 'loginusername', password: 'loginpassword', notes: 'notes', folder: 'folder', type: 'type' } },
  { id: 'firefox', label: 'Firefox', need: ['url', 'username', 'password', 'timepasswordchanged'],
    map: { url: 'url', username: 'username', password: 'password', changed: 'timepasswordchanged', created: 'timecreated' } },
  { id: 'lastpass', label: 'LastPass', need: ['url', 'username', 'password', 'extra', 'grouping'],
    map: { title: 'name', url: 'url', username: 'username', password: 'password', notes: 'extra', folder: 'grouping' } },
  { id: 'keepass', label: 'KeePass', need: ['group', 'title', 'username', 'password', 'url'],
    map: { title: 'title', url: 'url', username: 'username', password: 'password', notes: 'notes', folder: 'group', changed: 'lastmodified' } },
  { id: 'onepassword', label: '1Password', need: ['title', 'url', 'username', 'password', 'otpauth', 'archived'],
    map: { title: 'title', url: 'url', username: 'username', password: 'password', notes: 'notes', tags: 'tags' } },
  { id: 'safari', label: 'Safari', need: ['title', 'url', 'username', 'password', 'otpauth'],
    map: { title: 'title', url: 'url', username: 'username', password: 'password', notes: 'notes' } },
  // Chrome, Google Password Manager and Edge write the same columns (Edge leaves out note).
  { id: 'chromium', label: 'Chrome / Edge', need: ['name', 'url', 'username', 'password'],
    map: { title: 'name', url: 'url', username: 'username', password: 'password', notes: 'note' } },
];

// Column names a hand-made sheet may use, in either language. Used when no known format matches.
const SYNONYMS = {
  title: ['title', 'name', '名称', '标题', '名字', 'account', '条目'],
  url: ['url', 'website', 'site', 'uri', 'loginuri', 'address', 'domain', 'host', '网址', '网站', '地址', '域名', '链接'],
  username: ['username', 'user', 'login', 'email', 'loginname', 'userid', 'account name', '账号', '帐号', '用户名', '邮箱', '登录名'],
  password: ['password', 'pass', 'pwd', 'passwd', 'secret', 'loginpassword', '密码', '口令'],
  notes: ['notes', 'note', 'comment', 'comments', 'extra', 'remark', '备注', '说明'],
};

function guessMapping(headers) {
  const normalized = headers.map(norm);
  const mapping = {};
  for (const [field, names] of Object.entries(SYNONYMS)) {
    const index = normalized.findIndex(header => names.map(norm).includes(header));
    if (index >= 0) mapping[field] = index;
  }
  return mapping;
}

function detect(headers) {
  const normalized = headers.map(norm);
  for (const format of FORMATS) {
    if (!format.need.every(name => normalized.includes(name))) continue;
    const mapping = {};
    for (const [field, name] of Object.entries(format.map)) {
      const index = normalized.indexOf(name);
      if (index >= 0) mapping[field] = index;
    }
    return { id: format.id, label: format.label, mapping };
  }
  const mapping = guessMapping(headers);
  if (mapping.password !== undefined && (mapping.url !== undefined || mapping.title !== undefined)) {
    return { id: 'generic', label: 'CSV', mapping };
  }
  return null;
}

function changedAt(value) {
  if (!value) return null;
  const text = String(value).trim();
  // Firefox writes milliseconds since 1970.
  const ms = /^\d{12,14}$/.test(text) ? Number(text) : Date.parse(text);
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null;
}

function rowsFromTable(table, mapping, formatId, skippedRows) {
  const cell = (cells, field) => (mapping[field] === undefined ? '' : cells[mapping[field]] ?? '');
  const out = [];
  table.forEach((cells, index) => {
    // Bitwarden puts cards, notes and identities in the same file; only logins carry passwords.
    if (formatId === 'bitwarden' && cell(cells, 'type') && cell(cells, 'type') !== 'login') { skippedRows.push({ line: index + 2, reason: 'unsupported' }); return; }
    const folder = cell(cells, 'folder').trim();
    const tags = cell(cells, 'tags').split(/[;,]/).map(tag => tag.trim()).filter(Boolean);
    if (folder) tags.push(folder);
    out.push({
      line: index + 2,
      kind: 'login',
      title: cell(cells, 'title'),
      url: cell(cells, 'url'),
      username: cell(cells, 'username'),
      password: cell(cells, 'password'),
      notes: cell(cells, 'notes'),
      tags,
      passwordChangedAt: changedAt(cell(cells, 'changed')),
      createdAt: changedAt(cell(cells, 'created')),
    });
  });
  return out;
}

/**
 * Reads a password CSV. Returns { format, rows } when the columns are known (or given as `mapping`), or
 * { needsMapping, headers } when the user has to say which column is which. The headers are all that is returned
 * then: no cell of the file leaves this function before the user has picked the password column.
 */
function readCsv(text, { mapping } = {}) {
  if (Buffer.byteLength(String(text)) > MAX_BYTES) throw new Error('The file is larger than 20 MB.');
  const skippedRows = [];
  const table = parseCsv(text.trimStart(), true);
  if (!String(text).trim() || !table.length) throw new Error('The file is empty.');
  const [headers, ...body] = table;
  if (!body.length) throw new Error('CSV has a header but no data rows.');
  if (mapping) {
    if (Object.values(mapping).some(n => !Number.isInteger(n) || n < 0 || n >= headers.length)) throw new Error('Invalid column.');
    if (mapping.url === undefined && mapping.title === undefined && mapping.password !== undefined) throw new Error('Choose a website or name column.');
    if (mapping.password === undefined) throw new Error('Choose the password column.');
    return { format: { id: 'generic', label: 'CSV' }, rows: rowsFromTable(body, mapping, 'generic', skippedRows), skippedRows };
  }
  const found = detect(headers);
  if (!found) return { needsMapping: true, headers: headers.map(header => header.trim()).slice(0, 50) };
  return { format: { id: found.id, label: found.label }, rows: rowsFromTable(body, found.mapping, found.id, skippedRows), skippedRows };
}

// Bitwarden's unencrypted JSON export.
function readBitwardenJson(text) {
  let data;
  try { data = JSON.parse(String(text).replace(/^﻿/, '')); } catch { throw new Error('The file is not valid JSON.'); }
  if (data?.encrypted) throw new Error('This Bitwarden export is encrypted. Export it again as unencrypted JSON or CSV.');
  if (!Array.isArray(data?.items) || (data.folders != null && !Array.isArray(data.folders))) throw new Error('The file is not a Bitwarden export.');
  const folders = new Map((data.folders || []).map(folder => [folder.id, folder.name]));
  const skippedRows = [];
  const rows = data.items.map((item, index) => {
    if (item?.type !== 1 || !item.login) {
      skippedRows.push({ line: index + 1, reason: 'unsupported' });
      return null;
    }
    return {
      line: index + 1,
      kind: 'login',
      title: item.name,
      url: item.login.uris?.[0]?.uri || '',
      username: item.login.username || '',
      password: item.login.password || '',
      notes: item.notes || '',
      tags: folders.get(item.folderId) ? [folders.get(item.folderId)] : [],
      passwordChangedAt: changedAt(item.login.passwordRevisionDate || item.revisionDate),
      createdAt: changedAt(item.creationDate),
    };
  }).filter(Boolean);
  return { skippedRows, format: { id: 'bitwarden-json', label: 'Bitwarden' }, rows };
}

/**
 * .env files and pasted KEY=VALUE lines become API key entries. Comments, blank lines and `export ` are
 * skipped; single and double quotes are removed; values without a name are ignored.
 */
function readEnv(text) {
  const skippedRows = [];
  const rows = [];
  String(text).replace(/^﻿/, '').split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) { skippedRows.push({ line: index + 1, reason: 'unsupported' }); return; }
    let value = match[2].trim();
    if (/^"(.*)"$/s.test(value)) value = value.slice(1, -1).replace(/\\n/g, '\n').replace(/\\"/g, '"');
    else if (/^'(.*)'$/s.test(value)) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, '');
    if (!value) { skippedRows.push({ line: index + 1, reason: 'no-password' }); return; }
    const provider = guessProvider(match[1], value);
    rows.push({ line: index + 1, kind: 'apikey', title: match[1], envName: match[1], provider, password: value });
  });
  return { skippedRows, format: { id: 'env', label: '.env' }, rows };
}

// Picks a reader from the file's name and first characters.
function readFile(name, text, options = {}) {
  if (Buffer.byteLength(text) > MAX_BYTES) throw new Error('The file is larger than 20 MB.');
  if (!text.trim()) throw new Error('The file is empty.');
  const lower = String(name).toLowerCase();
  const head = String(text).replace(/^﻿/, '').trimStart();
  if (lower.endsWith('.json') || head.startsWith('{')) return readBitwardenJson(text);
  if (lower.endsWith('.env') || /(^|[\\/])\.env(\.[\w-]+)?$/.test(lower) || (!lower.endsWith('.csv') && /^(export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=/.test(head))) {
    return readEnv(text);
  }
  return readCsv(text, options);
}

// Chrome's own columns, so the file goes back into Chrome, Edge, Bitwarden or Daykey unchanged. Logins only:
// API keys go out through toEnv, since a browser has nowhere to put them.
function toCsv(entries) {
  const quote = value => `"${String(value ?? '').replace(/"/g, '""')}"`;
  const lines = [['name', 'url', 'username', 'password', 'note'].join(',')];
  for (const entry of entries) {
    if (entry.kind !== 'login' || !entry.password) continue;
    lines.push([entry.title, entry.url, entry.username, entry.password, entry.notes].map(quote).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

// API keys as a .env file, which readEnv reads back.
function toEnv(entries) {
  const seen = new Set();
  const lines = [];
  for (const entry of entries) {
    if (entry.kind !== 'apikey' || !entry.password || !entry.envName) continue;
    const name = seen.has(entry.envName) ? `# ${entry.title}\n# ${entry.envName}` : entry.envName;
    seen.add(entry.envName);
    lines.push(`${name}=${JSON.stringify(entry.password)}`);
  }
  return lines.length ? `${lines.join('\n')}\n` : '';
}

module.exports = { MAX_BYTES, FORMATS, parseCsv, detect, readCsv, readBitwardenJson, readEnv, readFile, toCsv, toEnv, DEFAULT_ENV };

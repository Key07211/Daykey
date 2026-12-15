'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { deriveKey, newKdf, seal, open, wipe, checkKdf, DEFAULT_KDF } = require('./crypto.cjs');
const { normalizeEntry, pushHistory } = require('./entries.cjs');
const { planImport, dedupe } = require('./merge.cjs');

const MAGIC = Buffer.from('DKV1', 'ascii');
const PLAIN = 0;   // master password only: backups, and machines without DPAPI
const SEALED = 1;  // master password inside a Windows DPAPI seal: the vault on this PC
const FORMAT = 'daykey-vault';
const VERSION = 1;
const AAD_KEY = 'daykey-vault/1/key';
const AAD_BODY = 'daykey-vault/1/body';
const MIN_MASTER = 8;
const MAX_MASTER = 256;
const LOG_LIMIT = 1000;
const MAX_ENTRIES = 20000;

class VaultError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function checkMaster(master) {
  if (typeof master !== 'string' || [...master].length < MIN_MASTER) {
    throw new VaultError('weak-master', `The master password needs at least ${MIN_MASTER} characters.`);
  }
  if ([...master].length > MAX_MASTER) throw new VaultError('weak-master', `The master password can have at most ${MAX_MASTER} characters.`);
}

function frame(flag, payload) {
  return Buffer.concat([MAGIC, Buffer.from([flag]), payload]);
}

function unframe(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 6 || !buffer.subarray(0, 4).equals(MAGIC)) {
    throw new VaultError('not-a-vault', 'This is not a Daykey vault file.');
  }
  return { flag: buffer[4], payload: buffer.subarray(5) };
}

function parseInner(payload) {
  let inner;
  try { inner = JSON.parse(payload.toString('utf8')); } catch { throw new VaultError('damaged', 'The vault file is damaged.'); }
  if (inner?.format !== FORMAT) throw new VaultError('not-a-vault', 'This is not a Daykey vault file.');
  if (inner.version !== VERSION) throw new VaultError('newer', 'This vault was made by a newer Daykey. Update Daykey to open it.');
  checkKdf(inner.kdf);
  return inner;
}

async function unwrap(inner, master) {
  const kek = await deriveKey(master, inner.kdf);
  try {
    return open(kek, inner.key, AAD_KEY);
  } catch {
    throw new VaultError('wrong-password', 'The master password is wrong.');
  } finally {
    wipe(kek);
  }
}

function readBody(key, inner) {
  let body;
  try { body = JSON.parse(open(key, inner.body, AAD_BODY).toString('utf8')); } catch { throw new VaultError('damaged', 'The vault file is damaged.'); }
  if (!Array.isArray(body?.entries)) throw new VaultError('damaged', 'The vault file is damaged.');
  return body;
}

/**
 * The vault on disk and, while it is open, in memory. Every entry is encrypted as one body with a random vault
 * key; the vault key is encrypted with a key derived from the master password (so changing the master password
 * rewrites only that); on Windows the whole file is sealed again with DPAPI, so a copied file is useless on
 * another account even to someone who knows the master password. `outer` is that seal ({ seal, open }), or
 * null where there is none.
 */
function createVault({ file, outer = null, now = () => new Date(), kdf = DEFAULT_KDF, fsImpl = fs } = {}) {
  if (!file) throw new TypeError('A vault file path is required.');
  let key = null;
  let inner = null;
  let data = null;
  let undo = null;
  const pendingLog = [];

  const iso = () => new Date(now()).toISOString();
  const unlocked = () => key !== null;
  const exists = () => fsImpl.existsSync(file);

  function needOpen() {
    if (!unlocked()) throw new VaultError('locked', 'The vault is locked.');
  }

  function encode(flag = outer ? SEALED : PLAIN) {
    const body = seal(key, Buffer.from(JSON.stringify(data), 'utf8'), AAD_BODY);
    const payload = Buffer.from(JSON.stringify({ format: FORMAT, version: VERSION, kdf: inner.kdf, key: inner.key, body }), 'utf8');
    return frame(flag, flag === SEALED ? outer.seal(payload) : payload);
  }

  // Written next to the old file and renamed over it, so a crash never leaves half a vault. The file before the
  // last save is kept as .prev (as strongly protected as the vault itself).
  function save() {
    needOpen();
    data.updatedAt = iso();
    const bytes = encode();
    fsImpl.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    const handle = fsImpl.openSync(temp, 'w', 0o600);
    try {
      fsImpl.writeSync(handle, bytes);
      fsImpl.fsyncSync(handle);
    } finally {
      fsImpl.closeSync(handle);
    }
    if (exists()) fsImpl.copyFileSync(file, `${file}.prev`);
    fsImpl.renameSync(temp, file);
  }

  function readInner() {
    const { flag, payload } = unframe(fsImpl.readFileSync(file));
    if (flag === SEALED) {
      if (!outer) throw new VaultError('sealed', 'This vault is sealed to a Windows account and cannot be opened here.');
      let opened;
      try { opened = outer.open(payload); } catch {
        throw new VaultError('sealed', 'This vault can only be opened by the Windows account that made it. Restore it from a backup.');
      }
      return parseInner(opened);
    }
    if (flag !== PLAIN) throw new VaultError('damaged', 'The vault file is damaged.');
    return parseInner(payload);
  }

  function flushLog() {
    if (!data) return;
    data.log = [...pendingLog.splice(0), ...data.log].slice(0, LOG_LIMIT);
  }

  async function create(master) {
    if (exists()) throw new VaultError('exists', 'A vault already exists.');
    checkMaster(master);
    const params = newKdf(kdf);
    const vaultKey = crypto.randomBytes(32);
    const kek = await deriveKey(master, params);
    inner = { kdf: params, key: seal(kek, vaultKey, AAD_KEY) };
    wipe(kek);
    key = vaultKey;
    data = { entries: [], log: [], createdAt: iso(), updatedAt: iso() };
    flushLog();
    save();
  }

  async function unlock(master) {
    if (unlocked()) return;
    if (!exists()) throw new VaultError('missing', 'There is no vault yet.');
    const read = readInner();
    const vaultKey = await unwrap(read, master);
    const body = readBody(vaultKey, read);
    inner = { kdf: read.kdf, key: read.key };
    key = vaultKey;
    data = {
      entries: body.entries.slice(0, MAX_ENTRIES).map(entry => normalizeEntry(entry, { now })),
      log: Array.isArray(body.log) ? body.log.slice(0, LOG_LIMIT) : [],
      createdAt: body.createdAt || iso(),
      updatedAt: body.updatedAt || iso(),
    };
    if (pendingLog.length) { flushLog(); save(); }
  }

  // Checks the master password without opening (or while already open): for exports and the settings that
  // change what agents may do.
  async function verify(master) {
    if (!exists()) return false;
    try {
      wipe(await unwrap(readInner(), master));
      return true;
    } catch (error) {
      if (error.code === 'wrong-password') return false;
      throw error;
    }
  }

  function lock() {
    wipe(key);
    key = null;
    inner = null;
    if (data) {
      for (const entry of data.entries) entry.password = '';
    }
    data = null;
    undo = null;
  }

  function find(id) {
    needOpen();
    return data.entries.find(entry => entry.id === id) || null;
  }

  function add(input) {
    needOpen();
    if (data.entries.length >= MAX_ENTRIES) throw new VaultError('full', `The vault holds at most ${MAX_ENTRIES} entries.`);
    const entry = normalizeEntry({ ...input, createdAt: undefined, updatedAt: undefined, passwordChangedAt: undefined }, { now, keepId: false });
    data.entries.unshift(entry);
    save();
    return entry;
  }

  function update(id, patch) {
    const entry = find(id);
    if (!entry) throw new VaultError('not-found', 'That entry no longer exists.');
    const at = iso();
    const next = normalizeEntry({ ...entry, ...patch, id: entry.id, createdAt: entry.createdAt, history: entry.history, updatedAt: at }, { now });
    if (next.password !== entry.password) {
      pushHistory(next, entry.password, at);
      next.passwordChangedAt = at;
      next.exposedAt = null;
    }
    Object.assign(entry, next);
    save();
    return entry;
  }

  function remove(id) {
    needOpen();
    const before = data.entries.length;
    data.entries = data.entries.filter(entry => entry.id !== id);
    if (data.entries.length === before) throw new VaultError('not-found', 'That entry no longer exists.');
    save();
  }

  // 导入: merges by the shared rules and keeps the list as it was before, for one-click undo until the next
  // import or lock.
  function importRows(rows, { source = '' } = {}) {
    needOpen();
    const { entries, summary } = planImport(data.entries, rows, { now, source });
    if (entries.length > MAX_ENTRIES) throw new VaultError('full', `The vault holds at most ${MAX_ENTRIES} entries.`);
    undo = { entries: structuredClone(data.entries), at: iso(), source };
    data.entries = entries;
    save();
    return summary;
  }

  function undoImport() {
    needOpen();
    if (!undo) throw new VaultError('no-undo', 'There is no import to undo.');
    data.entries = undo.entries;
    undo = null;
    save();
  }

  function removeDuplicates() {
    needOpen();
    const result = dedupe(data.entries, { now });
    if (result.joined) {
      undo = { entries: structuredClone(data.entries), at: iso(), source: 'dedupe' };
      data.entries = result.entries;
      save();
    }
    return result.joined;
  }

  function markExposed(id) {
    const entry = find(id);
    if (!entry) return;
    entry.exposedAt = iso();
    save();
  }

  // 取用日志: who asked for what and what happened, never the secret. Kept inside the encrypted body; records
  // made while locked wait in memory until the next unlock.
  function log(record) {
    const item = { at: iso(), agent: String(record.agent || ''), action: String(record.action || ''), ref: record.ref || null,
      title: String(record.title || '').slice(0, 200), result: String(record.result || ''), detail: String(record.detail || '').slice(0, 300) };
    if (!data) { pendingLog.unshift(item); pendingLog.splice(200); return; }
    data.log.unshift(item);
    data.log.splice(LOG_LIMIT);
    save();
  }

  async function changeMaster(current, next) {
    needOpen();
    checkMaster(next);
    if (!(await verify(current))) throw new VaultError('wrong-password', 'The master password is wrong.');
    const params = newKdf(kdf);
    const kek = await deriveKey(next, params);
    inner = { kdf: params, key: seal(kek, key, AAD_KEY) };
    wipe(kek);
    save();
  }

  // 加密备份: the same file without the DPAPI seal, so it opens on any PC with the master password.
  function backupBytes() {
    needOpen();
    return encode(PLAIN);
  }

  return {
    exists, unlocked, create, unlock, verify, lock, save,
    entries: () => { needOpen(); return data.entries; },
    logs: () => { needOpen(); return data.log; },
    find, add, update, remove, importRows, undoImport, canUndo: () => Boolean(undo), removeDuplicates, markExposed, log,
    changeMaster, backupBytes,
    info: () => ({ exists: exists(), unlocked: unlocked(), sealed: Boolean(outer), count: data ? data.entries.length : null }),
  };
}

// Reads the entries of a backup (or another Daykey vault file) with that file's own master password.
async function readBackup(buffer, master, { outer = null } = {}) {
  const { flag, payload } = unframe(buffer);
  let innerText = payload;
  if (flag === SEALED) {
    if (!outer) throw new VaultError('sealed', 'This vault is sealed to a Windows account and cannot be opened here.');
    try { innerText = outer.open(payload); } catch {
      throw new VaultError('sealed', 'This vault can only be opened by the Windows account that made it.');
    }
  }
  const inner = parseInner(innerText);
  const vaultKey = await unwrap(inner, master);
  try {
    return readBody(vaultKey, inner).entries;
  } finally {
    wipe(vaultKey);
  }
}

module.exports = { createVault, readBackup, checkMaster, VaultError, MIN_MASTER, MAX_MASTER, MAGIC };

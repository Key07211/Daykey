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
  let epoch = 0;
  let revision = 0;
  let serial = 0;
  const versions = new WeakMap();

  function stamp(id) {
    const item = lookup(id);
    if (!item) return null;
    if (!versions.has(item)) versions.set(item, ++serial);
    return versions.get(item);
  }

  function checkEpoch(expected) {
    if (expected !== epoch) throw new VaultError('locked', 'The vault session has changed.');
  }

  const iso = () => new Date(now()).toISOString();
  const unlocked = () => key !== null;
  const exists = () => fsImpl.existsSync(file);

  function needOpen() {
    if (!unlocked()) throw new VaultError('locked', 'The vault is locked.');
  }

  function encode(candidate, vaultKey, envelope, flag = outer ? SEALED : PLAIN) {
    const body = seal(vaultKey, Buffer.from(JSON.stringify(candidate), 'utf8'), AAD_BODY);
    const payload = Buffer.from(JSON.stringify({ format: FORMAT, version: VERSION, ...envelope, body }), 'utf8');
    return frame(flag, flag === SEALED ? outer.seal(payload) : payload);
  }

  function persist(bytes) {
    fsImpl.mkdirSync(path.dirname(file), { recursive: true });
    const temp = file + '.' + crypto.randomUUID() + '.tmp';
    const backup = temp + '.prev';
    const fd = fsImpl.openSync(temp, 'wx', 0o600);
    let copied = false;
    try {
      try {
        for (let pos = 0; pos < bytes.length;) {
          const n = fsImpl.writeSync(fd, bytes, pos, bytes.length - pos, pos);
          if (!Number.isInteger(n) || n <= 0) throw new Error('Short write');
          pos += n;
        }
        fsImpl.fsyncSync(fd);
      } finally {
        fsImpl.closeSync(fd);
      }
      if (exists()) {
        fsImpl.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
        copied = true;
        fsImpl.renameSync(backup, file + '.prev');
      }
      fsImpl.renameSync(temp, file);
    } catch (error) {
      for (const name of copied ? [temp, backup] : [temp]) {
        try { fsImpl.unlinkSync(name); } catch { /* already moved or unavailable */ }
      }
      throw error;
    }
  }

  // Single synchronous writer. The final rename is the commit point. Unchanged entries
  // are shared internally, never mutated in place or handed to callers.
  function commit(candidate, { vaultKey = key, envelope = inner, nextUndo = undo, load = false } = {}) {
    if (candidate.entries.length > MAX_ENTRIES) throw new VaultError('full', 'The vault holds at most 20000 entries.');
    const changed = candidate.entries !== data?.entries;
    if (changed && new Set(candidate.entries.map(e => e.id)).size !== candidate.entries.length) {
      throw new VaultError('damaged', 'Duplicate entry identifiers.');
    }
    if (pendingLog.length) candidate = { ...candidate, log: [...pendingLog, ...candidate.log].slice(0, LOG_LIMIT) };
    if (!load || pendingLog.length) {
      candidate = { ...candidate, updatedAt: iso() };
      try { persist(encode(candidate, vaultKey, envelope)); }
      catch { throw new VaultError('save-failed', 'Could not save the vault. No changes were committed.'); }
    }
    data = candidate;
    key = vaultKey;
    inner = envelope;
    undo = nextUndo;
    pendingLog.length = 0;
    if (changed) revision++;
  }

  function save() { needOpen(); commit(data); }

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

  async function create(master) {
    if (exists()) throw new VaultError('exists', 'A vault already exists.');
    checkMaster(master);
    const expected = epoch;
    const params = newKdf(kdf);
    const kek = await deriveKey(master, params);
    const vaultKey = crypto.randomBytes(32);
    try {
      checkEpoch(expected);
      if (exists()) throw new VaultError('exists', 'A vault already exists.');
      const envelope = { kdf: params, key: seal(kek, vaultKey, AAD_KEY) };
      commit({ entries: [], log: [], createdAt: iso() }, { vaultKey, envelope });
      epoch++;
    } finally {
      wipe(kek);
      if (key !== vaultKey) wipe(vaultKey);
    }
  }

  async function unlock(master, active = () => true) {
    if (unlocked()) return;
    if (!exists()) throw new VaultError('missing', 'There is no vault yet.');
    const expected = epoch;
    const read = readInner();
    const vaultKey = await unwrap(read, master);
    try {
      checkEpoch(expected);
      if (!active()) throw new VaultError('locked', 'The request expired.');
      const body = readBody(vaultKey, read);
      commit({
        entries: body.entries.map(entry => normalizeEntry(entry, { now })),
        log: Array.isArray(body.log) ? body.log.slice(0, LOG_LIMIT) : [],
        createdAt: body.createdAt || iso(),
        updatedAt: body.updatedAt || iso(),
      }, { vaultKey, envelope: { kdf: read.kdf, key: read.key }, load: true });
      epoch++;
    } finally {
      if (key !== vaultKey) wipe(vaultKey);
    }
  }

  // Checks the master password without opening (or while already open): for exports and the settings that
  // change what agents may do.
  async function verify(master) {
    if (!exists()) return false;
    try {
      const expected = epoch;
      const original = inner;
      wipe(await unwrap(readInner(), master));
      return epoch === expected && inner === original;
    } catch (error) {
      if (error.code === 'wrong-password') return false;
      throw error;
    }
  }

  function lock() {
    epoch++;
    wipe(key);
    key = null;
    inner = null;
    if (data) {
      for (const entry of data.entries) entry.password = '';
    }
    data = null;
    undo = null;
  }

  function find(id) { return structuredClone(lookup(id)); }

  function lookup(id) {
    needOpen();
    return data.entries.find(entry => entry.id === id) || null;
  }

  function add(input, proposedBy) {
    needOpen();
    if (data.entries.length >= MAX_ENTRIES) throw new VaultError('full', `The vault holds at most ${MAX_ENTRIES} entries.`);
    const entry = normalizeEntry({ ...input, createdAt: undefined, updatedAt: undefined, passwordChangedAt: undefined }, { now, keepId: false });
    const log = proposedBy ? [{ at: iso(), agent: proposedBy, action: 'propose', ref: entry.id,
      title: entry.title, result: 'ok', detail: '' }, ...data.log].slice(0, LOG_LIMIT) : data.log;
    commit({ ...data, entries: [entry, ...data.entries], log });
    return structuredClone(entry);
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
    commit({ ...data, entries: data.entries.map(e => e.id === id ? next : e) });
    return structuredClone(next);
  }

  function remove(id) {
    needOpen();
    const entries = data.entries.filter(entry => entry.id !== id);
    if (entries.length === data.entries.length) throw new VaultError('not-found', 'That entry no longer exists.');
    commit({ ...data, entries });
  }

  // Object identity acts as a version even for edits that set a field back to its old value.
  function applyBatch(entries, removed = new Map()) {
    const before = new Map(data.entries.map(item => [item.id, item]));
    const groups = [];
    for (const after of entries) {
      const original = before.get(after.id);
      if (original !== after) groups.push({ original, after, removed: removed.get(after.id) || [] });
    }
    if (!groups.length) return null;
    const id = crypto.randomUUID();
    const order = removed.size ? new Map(data.entries.map((item, i) => [item.id, i])) : null;
    commit({ ...data, entries }, { nextUndo: { id, groups, order } });
    return id;
  }

  function importRows(rows, { source = '' } = {}) {
    needOpen();
    const { entries, summary } = planImport(data.entries, rows, { now, source });
    return { ...summary, batchId: applyBatch(entries) };
  }

  function undoImport(batchId) {
    needOpen();
    if (!undo || batchId !== undo.id) throw new VaultError('no-undo', 'There is no matching import to undo.');
    const current = new Map(data.entries.map(item => [item.id, item]));
    let conflicts = 0;
    for (const { original, after, removed } of undo.groups) {
      if (current.get(after.id) !== after || removed.some(item => current.has(item.id))) {
        conflicts++;
        continue;
      }
      if (original) current.set(after.id, { ...original });
      else current.delete(after.id);
      for (const item of removed) current.set(item.id, { ...item });
    }
    const entries = [...current.values()];
    const order = undo.order;
    if (order) entries.sort((a, b) => (order.get(a.id) ?? -1) - (order.get(b.id) ?? -1));
    commit({ ...data, entries }, { nextUndo: null });
    return { conflicts };
  }

  function removeDuplicates() {
    needOpen();
    const result = dedupe(data.entries, { now });
    if (result.joined) applyBatch(result.entries, result.groups);
    return result.joined;
  }

  function exposed(id) {
    return data.entries.map(entry => entry.id === id ? { ...entry, exposedAt: iso() } : entry);
  }

  function markExposed(id) {
    if (lookup(id)) commit({ ...data, entries: exposed(id) });
  }

  // 取用日志: who asked for what and what happened, never the secret. Kept inside the encrypted body; records
  // made while locked wait in memory until the next unlock.
  function logBatch(records, exposeId) {
    const items = records.map(record => ({
      at: iso(), agent: String(record.agent || ''), action: String(record.action || ''), ref: record.ref || null,
      title: String(record.title || '').slice(0, 200), result: String(record.result || ''), detail: String(record.detail || '').slice(0, 300),
    })).reverse();
    if (exposeId && !lookup(exposeId)) throw new VaultError('not-found', 'Missing entry.');
    if (!data) { pendingLog.unshift(...items); pendingLog.splice(200); return; }
    commit({ ...data, entries: exposeId ? exposed(exposeId) : data.entries, log: items.concat(data.log).slice(0, LOG_LIMIT) });
  }

  function log(record) { logBatch([record]); }

  async function changeMaster(current, next) {
    needOpen();
    const expected = epoch;
    const original = inner;
    checkMaster(next);
    if (!(await verify(current))) throw new VaultError('wrong-password', 'The master password is wrong.');
    const params = newKdf(kdf);
    const kek = await deriveKey(next, params);
    try {
      checkEpoch(expected);
      if (original !== inner) throw new VaultError('stale', 'Master password already changed.');
      commit(data, { envelope: { kdf: params, key: seal(kek, key, AAD_KEY) } });
    } finally { wipe(kek); }
  }

  // 加密备份: the same file without the DPAPI seal, so it opens on any PC with the master password.
  function backupBytes() {
    needOpen();
    return encode(data, key, inner, PLAIN);
  }

  return {
    exists, unlocked, create, unlock, verify, lock, save,
    entries: () => { needOpen(); return structuredClone(data.entries); },
    logs: () => { needOpen(); return structuredClone(data.log); },
    find, add, update, remove, importRows, undoImport, canUndo: () => Boolean(undo), removeDuplicates, markExposed, log,
    changeMaster, backupBytes, logBatch, stamp,
    epoch: () => epoch, entryRevision: () => revision, undoId: () => undo?.id ?? null,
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

'use strict';
const { siteKey } = require('./sites.cjs');
const { normalizeEntry, pushHistory } = require('./entries.cjs');

function siteOf(entry) {
  return siteKey(entry.url) || siteKey(entry.title);
}

function userOf(entry) {
  return String(entry.username ?? '').trim().toLowerCase();
}

/**
 * 重复项: the same site plus the same account is one entry. Without an account on either side, the password has
 * to match too, so two different logins of a site that stores no user name are never joined. API keys match on
 * provider plus name.
 */
function sameAccount(a, b) {
  if (a.kind === 'apikey' || b.kind === 'apikey') {
    return a.kind === b.kind && a.provider === b.provider && a.title.trim().toLowerCase() === b.title.trim().toLowerCase();
  }
  if (a.kind !== b.kind) return false;
  const site = siteOf(a);
  if (!site || site !== siteOf(b)) return false;
  const userA = userOf(a);
  const userB = userOf(b);
  if (userA || userB) return userA === userB;
  return a.password === b.password;
}

function time(value) {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Folds `incoming` into `target` (both normalized). Returns what happened:
 * merged (same password, details joined), updated (new password, old one into history) or kept-older (the
 * imported password is dated before the current one, so it only goes into history).
 */
function mergeInto(target, incoming, { at, timestamped = false }) {
  if (!target.url && incoming.url) target.url = incoming.url;
  if (!target.username && incoming.username) target.username = incoming.username;
  if (incoming.notes && !target.notes.includes(incoming.notes)) target.notes = target.notes ? `${target.notes}\n${incoming.notes}` : incoming.notes;
  target.tags = [...new Set([...target.tags, ...incoming.tags])].slice(0, 20);
  if (!target.envName && incoming.envName) target.envName = incoming.envName;
  let result = 'merged';
  if (incoming.password && incoming.password !== target.password) {
    if (!target.password) {
      target.password = incoming.password;
      target.passwordChangedAt = timestamped ? incoming.passwordChangedAt : at;
      result = 'updated';
    } else if (timestamped && time(incoming.passwordChangedAt) < time(target.passwordChangedAt)) {
      // An older export of a password that was changed since: keep the current one, remember the old one.
      if (!target.history.some(item => item.password === incoming.password)) {
        target.history = [...target.history, { password: incoming.password, replacedAt: incoming.passwordChangedAt }].slice(0, 5);
      }
      result = 'kept-older';
    } else {
      const previous = target.password;
      target.password = incoming.password;
      pushHistory(target, previous, at);
      target.passwordChangedAt = timestamped ? incoming.passwordChangedAt : at;
      target.exposedAt = null;
      result = 'updated';
    }
  }
  target.updatedAt = at;
  return result;
}

/**
 * Imports rows into a copy of `existing`. Rows are processed in order against the growing list, so duplicates
 * inside one file are joined too. Rows without a site (or name) or without a password are skipped and listed.
 * Returns the new list and a summary; `existing` itself is not changed, which is what makes 撤销 possible.
 */
function planImport(existing, rows, { now = () => new Date(), source = '' } = {}) {
  const at = new Date(now()).toISOString();
  const entries = structuredClone(existing);
  const summary = { added: 0, merged: 0, updated: 0, keptOlder: 0, skipped: 0, changes: [], skippedRows: [] };
  rows.forEach((row, index) => {
    const timestamped = Boolean(row.passwordChangedAt);
    const incoming = normalizeEntry({ ...row, source: row.source || source, createdAt: row.createdAt || at, updatedAt: at,
      passwordChangedAt: row.passwordChangedAt || at }, { now, keepId: false });
    const line = row.line ?? index + 1;
    if (!incoming.password) {
      summary.skipped++;
      summary.skippedRows.push({ line, title: incoming.title, reason: 'no-password' });
      return;
    }
    // The site comes from the row itself: a missing name is filled in from the user name, which is not a site.
    if (incoming.kind !== 'apikey' && !(siteKey(row.url) || siteKey(row.title))) {
      summary.skipped++;
      summary.skippedRows.push({ line, title: incoming.title, reason: 'no-site' });
      return;
    }
    const target = entries.find(entry => sameAccount(entry, incoming));
    if (!target) {
      entries.push(incoming);
      summary.added++;
      return;
    }
    const result = mergeInto(target, incoming, { at, timestamped });
    if (result === 'merged') summary.merged++;
    if (result === 'updated') summary.updated++;
    if (result === 'kept-older') summary.keptOlder++;
    if (result !== 'merged') summary.changes.push({ id: target.id, title: target.title, username: target.username, result });
  });
  return { entries, summary };
}

// 整理重复项: the same rules over what is already in the box. The entry edited most recently keeps its password.
function dedupe(existing, { now = () => new Date() } = {}) {
  const at = new Date(now()).toISOString();
  const ordered = structuredClone(existing).sort((a, b) => time(a.passwordChangedAt) - time(b.passwordChangedAt));
  const kept = [];
  let joined = 0;
  for (const entry of ordered) {
    const target = kept.find(item => sameAccount(item, entry));
    if (!target) { kept.push(entry); continue; }
    for (const old of entry.history) pushHistory(target, old.password, old.replacedAt);
    mergeInto(target, entry, { at, timestamped: true });
    joined++;
  }
  // Back in the order the user had them.
  const order = new Map(existing.map((entry, index) => [entry.id, index]));
  kept.sort((a, b) => order.get(a.id) - order.get(b.id));
  return { entries: kept, joined };
}

module.exports = { sameAccount, mergeInto, planImport, dedupe, siteOf };

'use strict';
const { siteKey } = require('./sites.cjs');

// The passwords that appear first in every leaked-password list, plus the keyboard runs people build them from.
const COMMON = new Set([
  '123456', '123456789', '12345678', 'password', 'qwerty', '12345', '1234567', '111111', '123123', 'abc123',
  '1234567890', 'password1', '000000', 'iloveyou', '1q2w3e4r', 'qwertyuiop', '654321', '666666', '888888',
  'admin', 'welcome', 'monkey', 'dragon', 'letmein', 'football', 'sunshine', 'princess', 'qwerty123', 'aa123456',
  'woaini', 'woaini1314', '5201314', '1314520', 'a123456', 'qq123456', 'passw0rd', 'p@ssw0rd', 'zxcvbnm', 'asdfghjkl',
]);
const RUNS = ['abcdefghijklmnopqrstuvwxyz', '01234567890', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm', '1qaz2wsx3edc'];

function hasRun(lower, length = 4) {
  for (const run of RUNS) {
    for (let i = 0; i + length <= run.length; i++) {
      const piece = run.slice(i, i + length);
      if (lower.includes(piece) || lower.includes([...piece].reverse().join(''))) return true;
    }
  }
  return false;
}

/**
 * 强度: 0 (guessable in seconds) to 4 (strong). A rough estimate from length and the kinds of characters, cut
 * down for the patterns cracking tools try first. It never leaves the app, so it can be simple.
 */
function score(password) {
  const value = String(password ?? '');
  if (!value) return 0;
  const lower = value.toLowerCase();
  if (COMMON.has(lower) || COMMON.has(lower.replace(/[!@#.$]+$/, '').replace(/\d+$/, ''))) return 0;
  let pool = 0;
  if (/[a-z]/.test(value)) pool += 26;
  if (/[A-Z]/.test(value)) pool += 26;
  if (/\d/.test(value)) pool += 10;
  if (/[^A-Za-z0-9]/.test(value)) pool += 33;
  if (/[^\x00-\x7f]/.test(value)) pool += 100;
  const chars = [...value];
  let bits = chars.length * Math.log2(Math.max(pool, 10));
  if (new Set(chars).size <= Math.ceil(chars.length / 3)) bits *= 0.5;   // aaaa1111
  if (hasRun(lower)) bits -= 12;
  if (/^(19|20)\d{2}|(19|20)\d{2}$/.test(value)) bits -= 8;              // a year at either end
  if (/^[A-Za-z]+\d{1,4}[!@#.$]?$/.test(value)) bits -= 10;               // Word1234!
  if (bits < 28) return 0;
  if (bits < 40) return 1;
  if (bits < 60) return 2;
  if (bits < 80) return 3;
  return 4;
}

const OLD_DAYS = 365;

/**
 * Per-entry health for the list: strength, whether the same password is used on another site, whether an agent
 * has read it, and whether it is over a year old. Returns a Map of id → health.
 */
function health(entries, { now = () => new Date() } = {}) {
  const sitesByPassword = new Map();
  for (const entry of entries) {
    if (!entry.password || entry.kind !== 'login') continue;
    const site = siteKey(entry.url) || entry.title.toLowerCase();
    if (!sitesByPassword.has(entry.password)) sitesByPassword.set(entry.password, new Set());
    sitesByPassword.get(entry.password).add(site);
  }
  const current = Number(new Date(now()));
  const out = new Map();
  for (const entry of entries) {
    const reusedOn = entry.kind === 'login' && entry.password ? sitesByPassword.get(entry.password).size - 1 : 0;
    const changed = Date.parse(entry.passwordChangedAt);
    out.set(entry.id, {
      score: entry.kind === 'apikey' ? 4 : score(entry.password),
      reused: reusedOn > 0,
      reusedOn,
      exposed: Boolean(entry.exposedAt),
      old: Number.isFinite(changed) && current - changed > OLD_DAYS * 24 * 60 * 60 * 1000,
    });
  }
  return out;
}

// One tier per entry for the theme's badge: 0 worst, 3 best. Reused or read passwords count as the worst.
function tier(item) {
  if (!item) return 0;
  if (item.reused || item.exposed || item.score <= 1) return 0;
  if (item.score === 2) return 1;
  if (item.score === 3) return 2;
  return 3;
}

module.exports = { score, health, tier, COMMON };

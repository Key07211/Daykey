'use strict';
const { randomId } = require('./crypto.cjs');
const { siteKey, siteLabel } = require('./sites.cjs');

const KINDS = ['login', 'apikey', 'note'];
const PROVIDERS = ['anthropic', 'openai', 'gemini', 'other'];
const AGENTS = ['claude', 'codex', 'gemini', 'cli'];
const HISTORY_LIMIT = 5;
const LIMITS = { title: 200, url: 2000, username: 500, password: 10000, notes: 20000, tag: 40, tags: 20, source: 60 };

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;

function text(value, limit) {
  if (value === undefined || value === null) return '';
  return String(value).replace(/\u0000/g, '').slice(0, limit);
}

function trimmed(value, limit) {
  return text(value, limit * 2).trim().slice(0, limit);
}

function isoOrNull(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

// API 密钥: guesses which provider a key belongs to from its variable name or the key itself.
function guessProvider(name, value = '') {
  const label = String(name).toUpperCase();
  if (/ANTHROPIC|CLAUDE/.test(label) || /^sk-ant-/.test(value)) return 'anthropic';
  if (/OPENAI|CODEX|CHATGPT/.test(label) || /^sk-(proj-)?[A-Za-z0-9_-]{20,}/.test(value)) return 'openai';
  if (/GEMINI|GOOGLE_(GENAI|AI|API)/.test(label) || /^AIza[0-9A-Za-z_-]{20,}/.test(value)) return 'gemini';
  return 'other';
}

const DEFAULT_ENV = { anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', gemini: 'GEMINI_API_KEY' };

/**
 * Cleans one entry from the UI, an import or a stored vault. Unknown fields are dropped, every field is capped,
 * and the secret keeps its exact characters (no trimming: a password may start or end with a space).
 */
function normalizeEntry(input, { now = () => new Date(), keepId = true } = {}) {
  const at = new Date(now()).toISOString();
  const kind = KINDS.includes(input?.kind) ? input.kind : 'login';
  const entry = {
    id: keepId && typeof input?.id === 'string' && /^k_[0-9a-f]{6,32}$/.test(input.id) ? input.id : randomId('k'),
    kind,
    title: trimmed(input?.title, LIMITS.title),
    url: trimmed(input?.url, LIMITS.url),
    username: trimmed(input?.username, LIMITS.username),
    password: text(input?.password, LIMITS.password),
    notes: text(input?.notes, LIMITS.notes),
    tags: Array.isArray(input?.tags) ? [...new Set(input.tags.map(tag => trimmed(tag, LIMITS.tag)).filter(Boolean))].slice(0, LIMITS.tags) : [],
    provider: null,
    envName: '',
    allowPlaintext: input?.allowPlaintext === true,
    agents: Object.fromEntries(AGENTS.map(agent => [agent, input?.agents?.[agent] !== false])),
    exposedAt: isoOrNull(input?.exposedAt),
    history: [],
    source: trimmed(input?.source, LIMITS.source),
    createdAt: isoOrNull(input?.createdAt) || at,
    updatedAt: isoOrNull(input?.updatedAt) || at,
    passwordChangedAt: isoOrNull(input?.passwordChangedAt) || isoOrNull(input?.createdAt) || at,
  };
  if (ENV_NAME.test(String(input?.envName ?? ''))) entry.envName = String(input.envName);
  if (kind === 'apikey') {
    entry.provider = PROVIDERS.includes(input?.provider) ? input.provider : guessProvider(entry.envName || entry.title, entry.password);
    if (!entry.envName && DEFAULT_ENV[entry.provider]) entry.envName = DEFAULT_ENV[entry.provider];
  }
  if (!entry.title) entry.title = siteLabel(entry) || entry.envName || entry.username || (kind === 'apikey' ? 'API key' : 'Untitled');
  if (Array.isArray(input?.history)) {
    entry.history = input.history
      .filter(item => item && typeof item.password === 'string' && item.password !== entry.password)
      .slice(0, HISTORY_LIMIT)
      .map(item => ({ password: text(item.password, LIMITS.password), replacedAt: isoOrNull(item.replacedAt) || at }));
  }
  return entry;
}

// What an agent may see in a list: never the password, history or notes.
function agentView(entry) {
  return {
    ref: entry.id,
    kind: entry.kind,
    title: entry.title,
    site: siteKey(entry.url) || null,
    username: entry.username || null,
    envName: entry.envName || null,
    provider: entry.provider || undefined,
    canRead: entry.allowPlaintext,
  };
}

// What the window's list shows: everything except the secret itself and its history.
function listView(entry, extra = {}) {
  const { password, history, ...rest } = entry;
  return { ...rest, site: siteLabel(entry), hasPassword: password.length > 0, historyCount: history.length, ...extra };
}

function pushHistory(entry, oldPassword, at) {
  if (!oldPassword || oldPassword === entry.password) return;
  entry.history = [{ password: oldPassword, replacedAt: at }, ...entry.history.filter(item => item.password !== oldPassword && item.password !== entry.password)]
    .slice(0, HISTORY_LIMIT);
}

module.exports = { LIMITS, KINDS, PROVIDERS, AGENTS, HISTORY_LIMIT, ENV_NAME, DEFAULT_ENV, guessProvider, normalizeEntry, agentView, listView, pushHistory };

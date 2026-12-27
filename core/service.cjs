'use strict';
const { requests, checkRequest } = require('./request.cjs');
const { AGENTS, agentView, ENV_NAME } = require('./entries.cjs');
const { siteKey } = require('./sites.cjs');

const FIELDS = ['password', 'username', 'username_then_password'];
const LIST_LIMIT = 50;
const RUN_LIMIT = 10;
const AGENT_NAMES = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', cli: 'daykey run' };

class ServiceError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    Object.assign(this, extra);
  }
}

function text(value, limit = 500) {
  return typeof value === 'string' ? value.slice(0, limit) : '';
}

/**
 * What agents may do with the vault. Every request names the agent, is checked against that entry's settings,
 * asks the user (unless they said "12 小时内不再问" for this agent, entry and action) and is written to the
 * access log without the secret. Secrets leave only through the paired extension, the typer, the clipboard, or the environment of a
 * command the bridge starts; only daykey_read on an entry the user opened for reading returns one as text.
 *
 * `ask` is the right-side panel: unlock(request) → boolean, confirm(request) → 'once' | 'grant' | 'deny',
 * propose(request) → the new entry or null.
 */
function createService({ vault, session, ask, browser, typer, clipboard, settings = () => ({}), onAuditFailure = () => {}, version = '0.0.0' }) {
  const grants = new Set();

  let auditFailures = 0;
  function audit(agent, action, entries, result, detail = '', exposeId) {
    try {
      vault.logBatch(entries.map(entry => ({
        agent, action, ref: entry?.id || null, title: entry?.title || '', result, detail,
      })), exposeId);
    } catch {
      auditFailures++;
      try { onAuditFailure(auditFailures); } catch { /* notification only */ }
      const done = result === 'ok' && ['copy', 'fill'].includes(action);
      throw new ServiceError('audit-failed', done
        ? 'The action completed but its audit failed. Do not repeat the action.'
        : 'Could not save the access record. No secret was returned.');
    }
  }

  function record(agent, action, entry, result, detail = '') {
    // Never persist command lines, queries, form contents or raw helper errors.
    audit(agent, action, [entry], result, result === 'error' ? 'action failed' : detail);
  }

  async function ensureOpen(agent, reason) {
    if (vault.unlocked()) return;
    if (!vault.exists()) throw new ServiceError('no-vault', 'Daykey has no vault yet. Open Daykey and set a master password first.');
    const context = checkRequest();
    const opened = await ask.unlock({ agent, reason }, context);
    if (!opened || !vault.unlocked()) throw new ServiceError('locked', 'Daykey is locked and the user did not unlock it.');
    context.epoch = vault.epoch();
    context.check();
  }

  function visible(agent) {
    return vault.entries().filter(entry => entry.agents?.[agent] !== false);
  }

  function entryFor(agent, ref) {
    if (typeof ref !== 'string' || !ref) throw new ServiceError('bad-request', 'Give the ref of an entry from daykey_list.');
    const entry = vault.find(ref);
    if (!entry) throw new ServiceError('not-found', `No entry has the ref ${ref}. Call daykey_list again.`);
    if (entry.agents?.[agent] === false) throw new ServiceError('not-allowed', `The user has not allowed ${AGENT_NAMES[agent]} to use this entry.`);
    return entry;
  }

  function summary(entry) {
    return { ref: entry.id, kind: entry.kind, title: entry.title, site: siteKey(entry.url) || null, username: entry.username || null, envName: entry.envName || null };
  }

  async function approve(agent, op, entries, extra = {}, { grantable = true } = {}) {
    const context = checkRequest();
    context.targets = entries.map(entry => [entry.id, vault.stamp(entry.id)]);
    const key = JSON.stringify([context.epoch, agent, op, [...context.targets].sort()]);
    if (grantable && grants.has(key)) return 'granted';
    const answer = await ask.confirm({ agent, agentName: AGENT_NAMES[agent], op, entries: entries.map(summary), grantable, ...extra }, context);
    context.check();
    if (answer === 'grant' && grantable) grants.add(key);
    if (answer !== 'once' && answer !== 'grant') {
      audit(agent, op, entries, 'denied');
      throw new ServiceError('denied', 'The user declined this request.');
    }
    return answer;
  }

  const ops = {
    async status() {
      return {
        app: 'Daykey',
        version,
        vault: vault.exists(),
        unlocked: vault.unlocked(),
        locksAt: session.endsAt(),
        entries: vault.unlocked() ? vault.info().count : null,
        paused: Boolean(settings().agentsPaused),
      };
    },

    async list(agent, args) {
      await ensureOpen(agent, 'list');
      checkRequest();
      const query = text(args?.query, 200).trim().toLowerCase();
      const kind = ['login', 'apikey', 'note'].includes(args?.kind) ? args.kind : null;
      const words = query.split(/\s+/).filter(Boolean);
      const matches = visible(agent).filter(entry => {
        if (kind && entry.kind !== kind) return false;
        if (!words.length) return true;
        const hay = [entry.title, entry.url, entry.username, entry.envName, entry.provider, ...entry.tags].join(' ').toLowerCase();
        return words.every(word => hay.includes(word));
      });
      record(agent, 'list', null, 'ok');
      return { entries: matches.slice(0, LIST_LIMIT).map(agentView), more: Math.max(0, matches.length - LIST_LIMIT) };
    },

    async fill(agent, args) {
      await ensureOpen(agent, 'fill');
      const entry = entryFor(agent, args?.ref);
      if (args?.field === 'browser') {
        if (!browser) throw new ServiceError('no-browser', 'Connect the Daykey extension first.');
        const context = checkRequest();
        context.targets = [[entry.id, vault.stamp(entry.id)]];
        return browser.agentFill({ entry, agent, context, submit: args.submit });
      }
      if (args.field !== undefined && !FIELDS.includes(args.field)) throw new ServiceError('bad-request', 'Unknown fill mode.');
      const field = FIELDS.includes(args?.field) ? args.field : 'password';
      if (field !== 'password' && !entry.username) throw new ServiceError('bad-request', 'This entry has no user name.');
      if (field !== 'username' && !entry.password) throw new ServiceError('bad-request', 'This entry has no password.');
      // 直接提交: Enter is pressed by default, so the typed secret sits on the page as briefly as possible.
      const submit = typeof args?.submit === 'boolean' ? args.submit : field !== 'username';
      await approve(agent, 'fill', [entry], { field, submit });
      const name = { text: entry.username, password: false };
      const secret = { text: entry.password, password: true };
      const parts = field === 'username' ? [name] : field === 'password' ? [secret] : [name, secret];
      // 只填对的地方: the bridge types only into a text field of a page on this entry's site, and a password only
      // into a password box. An entry without an address is checked for the kind of field only.
      const address = String(entry.url || '').trim();
      const site = address ? siteKey(address) : '';
      const secure = !/^http:\/\//i.test(address);
      try {
        await typer.type({ parts, submit, site, secure });
      } catch (error) {
        record(agent, 'fill', entry, 'error', error.detail || error.code || error.message);
        throw new ServiceError(error.code || 'type-failed', error.message);
      }
      record(agent, 'fill', entry, 'ok', field);
      return {
        typed: field,
        submitted: submit,
        note: submit
          ? 'Typed into the focused field (checked: a field on this entry\'s site) and pressed Enter. Do not read the field or the form; continue with the page that follows.'
          : 'Typed into the focused field (checked: a field on this entry\'s site). Do not read the field or the form; fill the rest and submit.',
      };
    },

    async copy(agent, args) {
      await ensureOpen(agent, 'copy');
      const entry = entryFor(agent, args?.ref);
      const field = args?.field === 'username' ? 'username' : 'password';
      const value = field === 'username' ? entry.username : entry.password;
      if (!value) throw new ServiceError('bad-request', `This entry has no ${field}.`);
      await approve(agent, 'copy', [entry], { field });
      checkRequest();
      let seconds;
      try { seconds = await clipboard.copy(value); }
      catch {
        record(agent, 'copy', entry, 'error');
        throw new ServiceError('copy-failed', 'Clipboard operation failed.');
      }
      record(agent, 'copy', entry, 'ok', field);
      return { copied: field, clearsInSeconds: seconds };
    },

    // daykey_run: the bridge asks for the values it will put into the environment of the command it starts.
    async secrets(agent, args) {
      await ensureOpen(agent, 'run');
      const env = args?.env && typeof args.env === 'object' ? args.env : null;
      const names = env ? Object.keys(env) : [];
      if (!names.length) throw new ServiceError('bad-request', 'Name at least one environment variable, for example {"OPENAI_API_KEY": "<ref>"}.');
      if (names.length > RUN_LIMIT) throw new ServiceError('bad-request', `At most ${RUN_LIMIT} variables per command.`);
      const chosen = [];
      let available;
      for (const name of names) {
        if (!ENV_NAME.test(name)) throw new ServiceError('bad-request', `${name} is not a valid environment variable name.`);
        const ref = env[name];
        let entry;
        if (ref) {
          entry = entryFor(agent, ref);
        } else {
          available ??= visible(agent);
          const candidates = available.filter(item => item.envName === name);
          if (candidates.length !== 1) {
            throw new ServiceError(candidates.length ? 'ambiguous' : 'not-found',
              candidates.length ? `More than one entry fills ${name}. Pass one of these refs.` : `No entry fills ${name}. Call daykey_list to find a ref.`,
              { candidates: candidates.map(agentView) });
          }
          entry = candidates[0];
        }
        if (!entry.password) throw new ServiceError('bad-request', `${entry.title} has no secret.`);
        chosen.push({ name, entry });
      }
      const command = text(args?.command, 2000);
      const cwd = text(args?.cwd, 1000);
      await approve(agent, 'run', chosen.map(item => item.entry), { command, cwd, envNames: names });
      checkRequest();
      audit(agent, 'run', chosen.map(item => item.entry), 'ok');
      return { env: Object.fromEntries(chosen.map(({ name, entry }) => [name, entry.password])) };
    },

    async read(agent, args) {
      await ensureOpen(agent, 'read');
      const entry = entryFor(agent, args?.ref);
      if (!entry.allowPlaintext) {
        record(agent, 'read', entry, 'denied', 'reading is off for this entry');
        throw new ServiceError('no-plaintext', 'Reading this secret is off. Use daykey_fill, daykey_copy or daykey_run instead; the user can turn on reading for this entry in Daykey.');
      }
      await approve(agent, 'read', [entry], {}, { grantable: false });
      checkRequest();
      audit(agent, 'read', [entry], 'ok', 'secret returned to the agent', entry.id);
      return { ref: entry.id, username: entry.username || null, password: entry.password,
        warning: 'This secret is now in the conversation and may be kept by the model provider. Daykey marked it as exposed.' };
    },

    async propose(agent, args) {
      await ensureOpen(agent, 'propose');
      const request = {
        agent, agentName: AGENT_NAMES[agent],
        kind: ['login', 'apikey'].includes(args?.kind) ? args.kind : 'login',
        title: text(args?.title, 200), url: text(args?.url, 2000), username: text(args?.username, 500), envName: ENV_NAME.test(args?.envName || '') ? args.envName : '',
      };
      const entry = await ask.propose(request, checkRequest());
      checkRequest();
      if (!entry) {
        record(agent, 'propose', null, 'denied');
        throw new ServiceError('denied', 'The user did not save a new entry.');
      }
      if (!entry.audited) record(agent, 'propose', entry, 'ok');
      return { ref: entry.id, entry: agentView(entry) };
    },
  };

  /** One request from the bridge: { agent, op, args }. */
  async function handle(request, { signal, deadline = Infinity, requestId } = {}) {
    const agent = request?.agent;
    const op = request?.op;
    if (!AGENTS.includes(agent)) throw new ServiceError('bad-request', 'Unknown agent.');
    if (!Object.hasOwn(ops, op)) throw new ServiceError('bad-request', `Unknown action ${String(op).slice(0, 40)}.`);
    if (op !== 'status' && settings().agentsPaused) {
      record(agent, op, null, 'denied', 'agents paused');
      throw new ServiceError('paused', 'The user has paused agent access in Daykey.');
    }
    const context = {
      signal, deadline, requestId, epoch: vault.epoch(), targets: [],
      check() {
        if (signal?.aborted || Date.now() >= deadline || session.check() || vault.epoch() !== this.epoch) {
          throw new ServiceError('cancelled', 'The request has expired.');
        }
        if (op !== 'status' && settings().agentsPaused) throw new ServiceError('paused', 'Agent access paused.');
        for (const [id, version] of this.targets) {
          if (!version || vault.stamp(id) !== version) throw new ServiceError('changed', 'The entry changed. Request approval again.');
          entryFor(agent, id);
        }
      },
    };
    context.check();
    return requests.run(context, () => ops[op](agent, request.args || {}));
  }

  return { handle, auditFailures: () => auditFailures, clearGrants: () => grants.clear(), grantCount: () => grants.size };
}

module.exports = { createService, ServiceError, FIELDS, AGENT_NAMES };

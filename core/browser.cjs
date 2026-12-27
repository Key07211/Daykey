'use strict';
const crypto = require('node:crypto');
const net = require('node:net');
const fs = require('node:fs');
const { pipeAddress } = require('./pipe-server.cjs');

function originOf(value) {
  try {
    const text = String(value || '').trim();
    const url = new URL(text.includes('://') ? text : 'https://' + text);
    if (!/[\\\s]/.test(text) && url.protocol === 'https:' && !url.username && !url.password) return url.origin;
  } catch { /* no safe origin */ }
  return null;
}

function failure(code) {
  return Object.assign(new Error('Browser fill did not complete. Check Daykey and the selected sign-in tab. Do not retry automatically.'), { code });
}

// A paired extension signs a fresh challenge on each native connection.
// Only the public key is kept here. The agent RPC surface cannot register
// peers, approve a form, receive the payload or report a verified result.
function createBrowser({ vault, session, ask, settings, keysFile, notify = () => {}, auditFailure = () => {} }) {
  const sockets = new Set();
  const peers = new Set();
  let keys = [];
  try {
    const saved = JSON.parse(fs.readFileSync(keysFile, 'utf8'));
    if (Array.isArray(saved)) keys = saved.filter(key => typeof key === 'string').slice(0, 8);
  } catch { /* unpaired */ }
  let pairing;
  let current;

  function saveKeys(next) {
    const temp = keysFile + '.' + crypto.randomUUID();
    fs.writeFileSync(temp, JSON.stringify(next), { flag: 'wx', flush: true, mode: 0o600 });
    fs.renameSync(temp, keysFile);
    keys = next;
  }

  function pair() {
    if (!vault.unlocked() || session.check()) throw failure('locked');
    if (keys.length >= 8) throw failure('pair-limit');
    const code = String(crypto.randomInt(10000000, 100000000));
    pairing = { code, expires: Date.now() + 180000, tries: 3 };
    return { code, expires: pairing.expires };
  }

  function authenticate(message, nonce) {
    const { key, signature, code } = message;
    if (typeof key !== 'string' || key.length > 200 || typeof signature !== 'string') return false;
    const publicKey = crypto.createPublicKey({ key: Buffer.from(key, 'base64'), type: 'spki', format: 'der' });
    if (publicKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1' ||
        !crypto.verify('sha256', Buffer.from(nonce), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64'))) return false;
    if (keys.includes(key)) return true;
    if (!code || !pairing || !vault.unlocked() || session.check() || pairing.expires <= Date.now() || pairing.tries-- <= 0 ||
        code !== pairing.code || keys.length >= 8) return false;
    pairing = null;
    saveKeys([...keys, key]);
    return true;
  }

  function cancel() {
    pairing = null;
    current?.abort();
  }

  // One sign-in at a time. A page navigation, tab switch or disconnect
  // invalidates its approval even while the user is reading the panel.
  async function fill({ peer, origin, ref, agent, context, allowSubmit }) {
    if (current) throw failure('busy');
    if (!origin || originOf(origin) !== origin) throw failure('wrong-site');
    const controller = new AbortController();
    const { signal } = controller;
    const id = crypto.randomUUID();
    const deadline = Math.min(context?.deadline ?? Infinity, Date.now() + 345000);
    const abort = () => controller.abort();
    const timer = setTimeout(abort, Math.max(0, deadline - Date.now()));
    current = { abort, id };
    const check = () => {
      context?.check();
      if (signal.aborted || Date.now() >= deadline || session.check() || settings().agentsPaused) throw failure('cancelled');
    };
    const targets = peer ? [peer] : [...peers];
    context?.signal?.addEventListener('abort', abort, { once: true });
    let selected;
    let entry;
    let result = 'error';
    try {
      check();
      if (!targets.length) throw failure('no-browser');
      const matches = (await Promise.all(targets.map(async target => {
        const answer = await target.request({ type: 'probe', origin, id, manual: !!peer }, signal, 5000);
        return answer.status === 'ready' ? target : null;
      }))).filter(Boolean);
      check();
      if (matches.length !== 1) throw failure(matches.length ? 'ambiguous' : 'no-form');
      selected = matches[0];
      current.peer = selected;
      const waiting = { signal, deadline, requestId: id };
      if (!vault.unlocked()) {
        if (!vault.exists() || !(await ask.unlock({ agentName: 'Daykey · ' + origin, reason: 'fill' }, waiting))) throw failure('locked');
      }
      check();
      const epoch = vault.epoch();
      const eligible = item => item?.kind === 'login' && item.username && item.password &&
        originOf(item.url) === origin && (!agent || item.agents?.[agent] !== false);
      const candidates = (ref ? [vault.find(ref)] : vault.entries()).filter(eligible)
        .map(({ id, title, username }) => ({ ref: id, title, username }));
      if (!candidates.length) throw failure('no-match');
      const versions = new Map(candidates.map(item => [item.ref, vault.stamp(item.ref)]));
      const answer = await ask.confirm({
        op: 'browser', agent: agent || 'browser', agentName: agent || 'Daykey', origin,
        entries: candidates, allowSubmit,
      }, waiting);
      check();
      if (!versions.has(answer?.ref) || (answer.submit && !allowSubmit)) {
        result = 'denied';
        throw failure('denied');
      }
      entry = vault.find(answer.ref);
      if (vault.epoch() !== epoch || vault.stamp(answer.ref) !== versions.get(answer.ref) || !eligible(entry)) throw failure('changed');
      check();
      const receipt = await selected.request({ type: 'fill', id, origin, username: entry.username,
        password: entry.password, submit: answer.submit === true, expires: Math.min(deadline, Date.now() + 4500) }, signal, 5000);
      if (typeof receipt.submitted !== 'boolean' || receipt.status !== 'verified' || (receipt.submitted && answer.submit !== true)) throw failure('unverified');
      result = 'ok';
      return { verified: true, submitted: receipt.submitted === true };
    } finally {
      abort();
      for (const target of targets) target.send({ type: 'clear', id });
      clearTimeout(timer);
      context?.signal?.removeEventListener('abort', abort);
      current = null;
      try {
        vault.log({ agent: agent || 'browser', action: 'fill', ref: entry?.id, title: entry?.title, result, detail: 'browser' });
      } catch {
        auditFailure();
        throw Object.assign(new Error('Browser audit failed. Do not repeat this action.'), { code: 'audit-failed' });
      }
    }
  }

  const server = net.createServer(socket => {
    if (sockets.size >= 12) return socket.destroy();
    sockets.add(socket);
    const pending = new Map();
    const nonce = crypto.randomBytes(32).toString('base64');
    const send = message => {
      if (socket.writable && !socket.destroyed) socket.write(JSON.stringify(message) + '\n');
    };
    const peer = {
      send,
      request(message, signal, timeout) {
        return new Promise((resolve, reject) => {
          if (signal.aborted || socket.destroyed) return reject(failure('cancelled'));
          const done = answer => {
            clearTimeout(timer);
            signal.removeEventListener('abort', stop);
            pending.delete(message.type);
            if (answer) resolve(answer);
            else reject(failure('cancelled'));
          };
          const stop = () => done(null);
          const timer = setTimeout(stop, timeout);
          signal.addEventListener('abort', stop, { once: true });
          pending.set(message.type, { done, id: message.id });
          send(message);
        });
      },
    };
    const disconnected = () => {
      if (current?.peer === peer) current.abort();
      for (const item of pending.values()) item.done(null);
      sockets.delete(socket);
      if (peers.delete(peer)) notify();
    };
    socket.once('close', disconnected);
    socket.on('error', () => socket.destroy());
    socket.setTimeout(10000, () => socket.destroy());
    send({ type: 'challenge', nonce });
    let input = '';
    socket.setEncoding('utf8');
    socket.on('data', chunk => {
      input += chunk;
      if (input.length > 16384) return socket.destroy();
      try {
        while (input.includes('\n')) {
          const index = input.indexOf('\n');
          const msg = JSON.parse(input.slice(0, index));
          input = input.slice(index + 1);
          if (!peers.has(peer)) {
            if (msg.type !== 'auth' || !authenticate(msg, nonce)) {
              socket.pause();
              socket.end('{"type":"unpaired"}\n', () => socket.destroy());
              return;
            }
            socket.setTimeout(0);
            peers.add(peer);
            send({ type: 'connected' });
            notify();
          } else if (msg.type === 'manual') {
            fill({ origin: msg.origin, peer, allowSubmit: true })
              .then(receipt => send({ type: 'result', ...receipt }))
              .catch(error => send({ type: 'result', error: ['no-match', 'denied', 'busy', 'no-form', 'audit-failed'].includes(error.code) ? error.code : 'unverified' }));
          } else if (msg.type === 'cancel') {
            if (current?.id === msg.id && current.peer === peer) current.abort();
          } else {
            const item = pending.get(msg.type);
            if (item && item.id === msg.id) item.done(msg);
          }
        }
      } catch { socket.destroy(); }
    });
  });
  return {
    pair, cancel,
    state: () => ({ paired: keys.length, connected: peers.size, pairing: !!pairing && pairing.expires > Date.now() }),
    forget() {
      saveKeys([]);
      cancel();
      for (const socket of sockets) socket.destroy();
    },
    async listen(address = pipeAddress()) {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(address, resolve);
      });
      return address;
    },
    close() {
      cancel();
      for (const socket of sockets) socket.destroy();
      return new Promise(resolve => server.close(resolve));
    },
    async agentFill({ entry, agent, context, submit }) {
      return fill({ origin: originOf(entry.url), ref: entry.id, agent, context, allowSubmit: submit === true });
    },
  };
}
module.exports = { createBrowser, originOf };

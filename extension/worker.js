'use strict';

const host = 'com.daykey.autofill';
const pairAlgorithm = { name: 'ECDSA', namedCurve: 'P-256' };
const encode = buffer => btoa(String.fromCharCode(...new Uint8Array(buffer)));
let port;
let connected = false;
let pending;
let status = 'offline';
let manual;
const states = new Map();

// IndexedDB can hold non-extractable CryptoKeys. No vault data is stored here.
const database = new Promise((resolve, reject) => {
  const request = indexedDB.open('daykey', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('config');
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
async function config(key, value) {
  const db = await database;
  return new Promise((resolve, reject) => {
    const store = db.transaction('config', value === undefined ? 'readonly' : 'readwrite').objectStore('config');
    const request = value === undefined ? store.get(key) : store.put(value, key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function feedback(tabId, state) {
  if (!Number.isInteger(tabId)) return;
  states.set(tabId, state);
  const ok = ['verified', 'sent'].includes(state);
  chrome.action.setBadgeBackgroundColor({ tabId, color: ok ? '#14735d' : '#814c24' }).catch(() => {});
  chrome.action.setBadgeText({ tabId, text: ok ? '✓' : state === 'waiting' ? '…' : '!' }).catch(() => {});
  chrome.runtime.sendMessage({ type: 'update' }).catch(() => {});
}

async function active() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.url?.startsWith('https://') || tab.incognito || tab.pendingUrl) return null;
  const url = new URL(tab.url);
  if (url.username || url.password) return null;
  return { tabId: tab.id, origin: url.origin, windowId: tab.windowId };
}

async function sameTab(target) {
  const now = await active();
  return now && now.origin === target.origin && now.tabId === target.tabId && now.windowId === target.windowId;
}

async function invoke(target, message) {
  const [answer] = await chrome.scripting.executeScript({
    target: { tabId: target.tabId, documentIds: [target.documentId] },
    world: 'ISOLATED',
    func: input => globalThis.daykeyForm(input),
    args: [message],
  });
  return answer?.result;
}

function clear(id, cancel = false) {
  if (!pending || pending.id !== id) return;
  const target = pending;
  pending = null;
  invoke(target, { type: 'clear', id }).catch(() => {});
  if (cancel) {
    port?.postMessage({ type: 'cancel', id });
    feedback(target.tabId, 'cancelled');
  }
}

async function probe(msg) {
  const tab = await active();
  if (!tab || tab.origin !== msg.origin || pending) return false;
  if (msg.manual) {
    if (!manual || !await sameTab(manual)) return false;
  } else if (!await permitted(tab.origin)) return false;
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId: tab.tabId, frameIds: [0] }, world: 'ISOLATED', files: ['form.js'],
  });
  if (!injection?.documentId || !await sameTab(tab)) return false;
  const target = { ...tab, manual: msg.manual, documentId: injection.documentId, id: msg.id };
  if (pending) return false;
  pending = target;
  const result = await invoke(target, { type: 'probe', id: msg.id, origin: tab.origin });
  if (result?.status !== 'ready' || pending !== target) {
    clear(msg.id);
    return false;
  }
  feedback(tab.tabId, 'waiting');
  return true;
}

async function operate(msg, client) {
  const { id, type } = msg;
  const response = { id, type, status: 'unverified' };
  try {
    if (type === 'probe') {
      response.status = await probe(msg) ? 'ready' : 'no-form';
    } else if (type === 'fill') {
      const target = pending;
      if (target?.id === id && target.origin === msg.origin && (target.manual || await permitted(target.origin)) && await sameTab(target) &&
          pending === target && client === port && msg.expires > Date.now()) {
        const receipt = await invoke(target, msg);
        if (receipt?.status === 'verified' && pending === target) {
          response.status = 'verified';
          response.submitted = receipt.submitted === true;
        }
      }
      if (target) feedback(target.tabId, response.status === 'verified' && response.submitted ? 'sent' : response.status);
    }
  } catch {
    if (pending?.id === id) feedback(pending.tabId, 'unverified');
    clear(id);
  }
  if (client === port) client.postMessage(response);
}

async function connect(code) {
  if (port && !code) return;
  if (port) port.disconnect();
  connected = false;
  status = 'connecting';
  const client = chrome.runtime.connectNative(host);
  port = client;
  client.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    if (port !== client) return;
    port = null;
    connected = false;
    if (status !== 'unpaired') status = 'offline';
    if (pending) feedback(pending.tabId, 'offline');
    else if (manual) feedback(manual.tabId, 'offline');
    manual = null;
    clear(pending?.id);
  });
  client.onMessage.addListener(async msg => {
    if (port !== client) return;
    try {
      if (msg.type === 'challenge') {
        let pair = await config('identity');
        if (!pair && code) {
          pair = await crypto.subtle.generateKey(pairAlgorithm, false, ['sign', 'verify']);
          await config('identity', pair);
        }
        if (!pair) {
          status = 'unpaired';
          port = null;
          client.disconnect();
          return;
        }
        const key = encode(await crypto.subtle.exportKey('spki', pair.publicKey));
        const signature = encode(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey,
          new TextEncoder().encode(msg.nonce)));
        client.postMessage({ type: 'auth', key, signature, code });
        code = undefined;
      } else if (msg.type === 'connected') {
        connected = true;
        status = 'connected';
      } else if (msg.type === 'unpaired') status = 'unpaired';
      else if (msg.type === 'probe' || msg.type === 'fill') await operate(msg, client);
      else if (msg.type === 'clear') {
        if (pending?.id === msg.id && states.get(pending.tabId) === 'waiting') feedback(pending.tabId, 'cancelled');
        clear(msg.id);
      } else if (msg.type === 'result') {
        if (manual) feedback(manual.tabId, msg.error || (msg.submitted ? 'sent' : 'verified'));
        manual = null;
      }
    } catch {
      status = 'offline';
      connected = false;
      manual = null;
      port = null;
      client.disconnect();
      clear(pending?.id);
    }
  });
}

async function permitted(origin) {
  return !!await config('allow:' + origin) && await chrome.permissions.contains({ origins: ['https://' + new URL(origin).hostname + '/*'] });
}

async function command(message) {
  const tab = await active();
  if (message.type === 'pair' && /^[0-9]{8}$/.test(message.code) && !connected) await connect(message.code);
  if (message.type === 'open' && !port) await connect();
  if (message.type === 'allow' && tab && tab.origin === message.origin) {
    const allowed = message.allow && await chrome.permissions.contains({ origins: ['https://' + new URL(tab.origin).hostname + '/*'] });
    await config('allow:' + tab.origin, !!allowed);
    if (!allowed) clear(pending?.id, true);
  }
  if (message.type === 'manual' && tab && connected && !manual && !pending && tab.origin === message.origin) {
    manual = tab;
    feedback(tab.tabId, 'waiting');
    port.postMessage({ type: 'manual', origin: tab.origin });
  }
  return { status, origin: tab?.origin, result: states.get(tab?.tabId), allowed: !!(tab && await permitted(tab.origin)) };
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('popup.html')) return;
  command(message).then(reply, () => reply({ status: 'offline' }));
  return true;
});
chrome.tabs.onActivated.addListener(({ tabId }) => {
  if (pending && pending.tabId !== tabId) clear(pending.id, true);
});
function reset(tabId) {
  if (pending?.tabId === tabId) clear(pending.id, true);
  states.delete(tabId);
  chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
}
chrome.tabs.onUpdated.addListener((tabId, info) => { if (info.status === 'loading' || info.url) reset(tabId); });
chrome.tabs.onRemoved.addListener(reset);
chrome.permissions.onRemoved.addListener(() => { if (pending && !pending.manual) clear(pending.id, true); });
chrome.alarms.onAlarm.addListener(async alarm => {
  if (alarm.name === 'daykey' && !port && await config('identity')) await connect();
});
chrome.runtime.onStartup.addListener(async () => { if (await config('identity')) await connect(); });
chrome.alarms.create('daykey', { periodInMinutes: 1 });

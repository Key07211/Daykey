'use strict';

const TIMEOUTS = { unlock: 3 * 60 * 1000, confirm: 3 * 60 * 1000, propose: 10 * 60 * 1000 };
const EMPTY = { unlock: false, confirm: 'deny', propose: null };

/**
 * 右侧面板的队列: requests from agents wait here for the user, one at a time, unlocks first. A request the user
 * does not answer in time counts as no. `onShow(head)` is called whenever the request on screen changes and
 * `onHide()` when nothing is left.
 */
function createAskQueue({ isUnlocked, onShow = () => {}, onHide = () => {}, timeouts = TIMEOUTS, limit = 32, now = Date.now }) {
  let next = 1;
  let items = [];

  function view(item) {
    if (!item) return null;
    return { id: item.id, type: item.type, ...item.data, waiting: items.length - 1 };
  }

  function refresh() {
    items.sort((a, b) => (a.type === 'unlock' ? 0 : 1) - (b.type === 'unlock' ? 0 : 1) || a.id - b.id);
    if (items.length) onShow(view(items[0]));
    else onHide();
  }

  function settle(item, value) {
    if (!items.includes(item)) return;
    clearTimeout(item.timer);
    item.signal?.removeEventListener('abort', item.cancel);
    items = items.filter(other => other !== item);
    item.resolve(value);
  }

  function current() {
    const item = items[0];
    return item && !item.signal?.aborted && now() < item.expires ? item : null;
  }

  function enqueue(type, data, { signal, deadline = Infinity, requestId } = {}) {
    if (signal?.aborted || deadline <= now()) return Promise.resolve(EMPTY[type]);
    if (items.length >= limit) return Promise.reject(Object.assign(new Error('Daykey is busy.'), { code: 'busy' }));
    return new Promise(resolve => {
      const expires = Math.min(deadline, now() + timeouts[type]);
      const item = { id: next++, type, data: data || {}, resolve, signal, expires, requestId };
      item.cancel = () => { settle(item, EMPTY[type]); refresh(); };
      signal?.addEventListener('abort', item.cancel, { once: true });
      item.timer = setTimeout(item.cancel, expires - now());
      item.timer.unref?.();
      items.push(item);
      refresh();
    });
  }

  return {
    unlock(data, context) {
      if (isUnlocked()) return Promise.resolve(true);
      // One panel is enough for several agents waiting on the same unlock.
      return enqueue('unlock', data, context);
    },
    confirm: (data, context) => enqueue('confirm', data, context),
    propose: (data, context) => enqueue('propose', data, context),
    current: () => view(current()),
    cancel(requestId) {
      const item = items.find(other => requestId && other.requestId === requestId);
      item?.cancel();
      return Boolean(item);
    },
    answer(id, value) {
      const item = current();
      if (!item || item.id !== id) return false;
      settle(item, value);
      refresh();
      return true;
    },
    // After any unlock (panel, main window), every waiting unlock request is answered yes.
    unlocked() {
      for (const item of items.filter(other => other.type === 'unlock')) settle(item, now() < item.expires && !item.signal?.aborted);
      refresh();
    },
    // On lock: whatever was waiting for an open vault is refused.
    locked() {
      for (const item of [...items]) settle(item, EMPTY[item.type]);
      refresh();
    },
    cancelAll() {
      for (const item of [...items]) settle(item, EMPTY[item.type]);
      onHide();
    },
    size: () => items.length,
  };
}

module.exports = { createAskQueue, TIMEOUTS };

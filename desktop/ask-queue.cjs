'use strict';

const TIMEOUTS = { unlock: 3 * 60 * 1000, confirm: 3 * 60 * 1000, propose: 10 * 60 * 1000 };
const EMPTY = { unlock: false, confirm: 'deny', propose: null };

/**
 * 右侧面板的队列: requests from agents wait here for the user, one at a time, unlocks first. A request the user
 * does not answer in time counts as no. `onShow(head)` is called whenever the request on screen changes and
 * `onHide()` when nothing is left.
 */
function createAskQueue({ isUnlocked, onShow = () => {}, onHide = () => {}, timeouts = TIMEOUTS }) {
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
    clearTimeout(item.timer);
    items = items.filter(other => other !== item);
    item.resolve(value);
  }

  function enqueue(type, data) {
    return new Promise(resolve => {
      const item = { id: next++, type, data: data || {}, resolve };
      item.timer = setTimeout(() => { settle(item, EMPTY[type]); refresh(); }, timeouts[type]);
      item.timer.unref?.();
      items.push(item);
      refresh();
    });
  }

  return {
    unlock(data) {
      if (isUnlocked()) return Promise.resolve(true);
      // One panel is enough for several agents waiting on the same unlock.
      return enqueue('unlock', data);
    },
    confirm: data => enqueue('confirm', data),
    propose: data => enqueue('propose', data),
    current: () => view(items[0]),
    answer(id, value) {
      const item = items.find(other => other.id === id);
      if (!item) return false;
      settle(item, value);
      refresh();
      return true;
    },
    // After any unlock (panel, main window), every waiting unlock request is answered yes.
    unlocked() {
      for (const item of items.filter(other => other.type === 'unlock')) settle(item, true);
      refresh();
    },
    // On lock: whatever was waiting for an open vault is refused.
    locked() {
      for (const item of items.filter(other => other.type !== 'unlock')) settle(item, EMPTY[item.type]);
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

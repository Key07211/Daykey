'use strict';

const HOUR = 60 * 60 * 1000;
const DEFAULT_HOURS = 12;
const HOUR_CHOICES = [1, 4, 8, 12, 24];

/**
 * 12 小时上锁: the vault stays open for a fixed time after unlocking (not "since last use"), then locks by itself.
 * Long timers drift or stop while the PC sleeps, so the owner calls check() on an interval and whenever the
 * system wakes; check() compares wall-clock times only.
 */
function createSession({ now = () => Date.now(), hours = DEFAULT_HOURS, onExpire = () => {} } = {}) {
  let openedAt = null;
  let span = hoursToMs(hours);

  function hoursToMs(value) {
    const number = Number(value);
    return (HOUR_CHOICES.includes(number) ? number : DEFAULT_HOURS) * HOUR;
  }

  const time = () => Number(new Date(now()));

  function start() {
    openedAt = time();
  }

  function stop() {
    openedAt = null;
  }

  function remaining() {
    if (openedAt === null) return 0;
    return Math.max(0, openedAt + span - time());
  }

  // A clock set backwards (or a resumed PC whose clock was wrong) must not stretch the session either.
  function expired() {
    if (openedAt === null) return false;
    const current = time();
    return current < openedAt - 5 * 60 * 1000 || current >= openedAt + span;
  }

  function check() {
    if (!expired()) return false;
    openedAt = null;
    onExpire();
    return true;
  }

  function setHours(value) {
    span = hoursToMs(value);
  }

  return {
    start, stop, check, remaining, setHours,
    active: () => openedAt !== null,
    hours: () => span / HOUR,
    endsAt: () => (openedAt === null ? null : new Date(openedAt + span).toISOString()),
  };
}

module.exports = { createSession, DEFAULT_HOURS, HOUR_CHOICES };

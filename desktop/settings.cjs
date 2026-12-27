'use strict';
const fs = require('node:fs');
const path = require('node:path');

const APPEARANCES = ['system', 'light', 'dark'];
const DEFAULTS = Object.freeze({
  appearance: 'system',
  language: 'zh',
  lockHours: 12,
  autostart: true,
  agentsPaused: false,
});

/**
 * 设置: kept outside the vault, so the unlock panel can wear the chosen appearance and language while the vault is
 * locked. Nothing secret goes here.
 */
function createSettings(file) {
  let current = { ...DEFAULTS };
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    current = clean({ ...DEFAULTS, ...saved });
  } catch { /* first start, or a damaged file: defaults */ }

  function clean(input) {
    return {
      appearance: APPEARANCES.includes(input.appearance) ? input.appearance : DEFAULTS.appearance,
      language: input.language === 'en' ? 'en' : 'zh',
      lockHours: [1, 4, 8, 12, 24].includes(Number(input.lockHours)) ? Number(input.lockHours) : DEFAULTS.lockHours,
      autostart: input.autostart !== false,
      agentsPaused: input.agentsPaused === true,
    };
  }

  function update(patch) {
    const next = clean({ ...current, ...patch });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = file + '.' + require('node:crypto').randomUUID() + '.tmp';
    const fd = fs.openSync(temp, 'wx', 0o600);
    try {
      try {
        fs.writeFileSync(fd, JSON.stringify(next, null, 2) + '\n');
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(temp, file);
    } catch (error) {
      try { fs.unlinkSync(temp); } catch { /* best effort */ }
      throw error;
    }
    current = next;
    return { ...current };
  }

  return { get: () => ({ ...current }), update };
}

module.exports = { createSettings, APPEARANCES, DEFAULTS };

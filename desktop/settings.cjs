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
  deleteGuidedExport: true,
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
      deleteGuidedExport: input.deleteGuidedExport !== false,
    };
  }

  function update(patch) {
    current = clean({ ...current, ...patch });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(current, null, 2)}\n`);
    return current;
  }

  return { get: () => current, update };
}

module.exports = { createSettings, APPEARANCES, DEFAULTS };

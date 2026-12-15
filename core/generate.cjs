'use strict';
const crypto = require('node:crypto');

const SETS = {
  lower: 'abcdefghijkmnpqrstuvwxyz',
  upper: 'ABCDEFGHJKLMNPQRSTUVWXYZ',
  digits: '23456789',
  symbols: '!#$%&*+-=?@^_~',
};

/**
 * 生成密码: random characters from crypto.randomInt, at least one of each chosen kind. Look-alike characters
 * (0/O, 1/l/I) are left out so a password read off the screen is typed right the first time.
 */
function generatePassword({ length = 20, symbols = true, digits = true, upper = true } = {}) {
  const size = Math.min(128, Math.max(8, Math.floor(Number(length) || 20)));
  const groups = [SETS.lower];
  if (upper) groups.push(SETS.upper);
  if (digits) groups.push(SETS.digits);
  if (symbols) groups.push(SETS.symbols);
  const all = groups.join('');
  const chars = groups.map(group => group[crypto.randomInt(group.length)]);
  while (chars.length < size) chars.push(all[crypto.randomInt(all.length)]);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

module.exports = { generatePassword };

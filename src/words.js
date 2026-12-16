// The few words that name the vault's state, in both languages.
const WORDS = {
  open: ['已解锁', 'Unlocked'],
  locked: ['已上锁', 'Locked'],
  count: n => [`${n} 个条目`, `${n} entries`],
  timer: text => [`${text}后自动上锁`, `Locks in ${text}`],
  lock: ['立即上锁', 'Lock now'],
  unlock: ['解锁', 'Unlock'],
};

export const TIERS = [['弱', 'Weak'], ['一般', 'Fair'], ['较强', 'Good'], ['强', 'Strong']];

// Picks the word pair for the current language.
export function word(key, lang, ...args) {
  const value = WORDS[key];
  const pair = typeof value === 'function' ? value(...args) : value;
  return lang === 'en' ? pair[1] : pair[0];
}

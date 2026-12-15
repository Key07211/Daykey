import aChestClosed from './assets/sprites/a-chest-closed.png';
import aChestOpen from './assets/sprites/a-chest-open.png';
import aTorch from './assets/sprites/a-torch.png';
import aWall from './assets/sprites/a-wall.png';
import aKey from './assets/sprites/a-key.png';
import aGem from './assets/sprites/a-gem.png';
import aScroll from './assets/sprites/a-scroll.png';
import aSkull from './assets/sprites/a-skull.png';
import aPotion from './assets/sprites/a-potion.png';
import dClosed from './assets/sprites/d-vault-closed.png';
import dOpen from './assets/sprites/d-vault-open.png';
import dLamp from './assets/sprites/d-lamp.png';
import dWall from './assets/sprites/d-wall.png';
import dKey from './assets/sprites/d-key.png';
import dCoin from './assets/sprites/d-coin.png';
import dDoc from './assets/sprites/d-doc.png';
import dAlert from './assets/sprites/d-alert.png';
import dCard from './assets/sprites/d-card.png';

// Each theme names the same things in its own words: A 火把地牢, D 银行金库, E 简约.
export const THEMES = {
  dungeon: {
    pixel: true,
    sprites: { closed: aChestClosed, open: aChestOpen, light: aTorch, wall: aWall, login: aKey, apikey: aGem, note: aScroll, alert: aSkull, agent: aPotion },
    words: {
      name: ['DAYKEY 地牢宝箱', 'DAYKEY DUNGEON'],
      open: ['宝箱已打开', 'Chest open'],
      locked: ['宝箱已上锁', 'Chest locked'],
      count: n => [`${n} 件宝物`, `${n} treasures`],
      timer: text => [`火把还能烧 ${text}`, `Torch burns ${text} more`],
      lock: ['上锁', 'Lock'],
      unlock: ['开箱', 'Open'],
      tiers: [['诅咒', 'Cursed'], ['普通', 'Common'], ['稀有', 'Rare'], ['传说', 'Legendary']],
    },
  },
  bank: {
    pixel: true,
    sprites: { closed: dClosed, open: dOpen, light: dLamp, wall: dWall, login: dKey, apikey: dCoin, note: dDoc, alert: dAlert, agent: dCard },
    words: {
      name: ['DAYKEY 银行金库', 'DAYKEY VAULT'],
      open: ['金库已开放', 'Vault open'],
      locked: ['金库已上锁', 'Vault locked'],
      count: n => [`${n} 件保管物`, `${n} items in custody`],
      timer: text => [`今日营业还剩 ${text}`, `Open for ${text} more`],
      lock: ['锁库', 'Lock'],
      unlock: ['开库', 'Open'],
      tiers: [['风险', 'Risk'], ['B', 'B'], ['AA', 'AA'], ['AAA', 'AAA']],
    },
  },
  minimal: {
    pixel: false,
    sprites: {},
    words: {
      name: ['Daykey', 'Daykey'],
      open: ['已解锁', 'Unlocked'],
      locked: ['已上锁', 'Locked'],
      count: n => [`${n} 个条目`, `${n} entries`],
      timer: text => [`${text}后自动上锁`, `Locks in ${text}`],
      lock: ['立即上锁', 'Lock now'],
      unlock: ['解锁', 'Unlock'],
      tiers: [['弱', 'Weak'], ['一般', 'Fair'], ['较强', 'Good'], ['强', 'Strong']],
    },
  },
};

export function themeOf(id) {
  return THEMES[id] || THEMES.dungeon;
}

// Picks the word pair for the current language.
export function word(theme, key, lang, ...args) {
  const value = theme.words[key];
  const pair = typeof value === 'function' ? value(...args) : value;
  return lang === 'en' ? pair[1] : pair[0];
}

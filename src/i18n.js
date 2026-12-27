import { createContext, useContext } from 'react';

export const LangContext = createContext('zh');

// t('中文', 'English'): every string sits in both languages next to each other.
export function useT() {
  const lang = useContext(LangContext);
  return (zh, en) => (lang === 'en' ? en : zh);
}

const ERRORS = {
  'wrong-password': ['主密码不对。', 'The master password is wrong.'],
  'weak-master': ['主密码至少要 8 个字符。', 'The master password needs at least 8 characters.'],
  locked: ['密码箱已上锁。', 'The vault is locked.'],
  sealed: ['这个密码箱只能由创建它的 Windows 账户打开。请从备份恢复。', 'Only the Windows account that made this vault can open it. Restore it from a backup.'],
  damaged: ['密码箱文件损坏了。', 'The vault file is damaged.'],
  'not-a-vault': ['这不是 Daykey 的密码箱文件。', 'This is not a Daykey vault file.'],
  newer: ['这个文件来自更新版本的 Daykey，请先更新。', 'This file comes from a newer Daykey. Update first.'],
  'save-failed': ['密码箱保存失败，未提交更改。', 'Could not save the vault. No changes were committed.'],
  'no-undo': ['没有可以撤销的导入。', 'There is no import to undo.'],
  'no-browser': ['这台电脑上没找到这个浏览器。', 'That browser was not found on this PC.'],
  'not-found': ['这个条目已经不在了。', 'That entry no longer exists.'],
  full: ['密码箱最多存 20000 个条目。', 'The vault holds at most 20,000 entries.'],
};

export function errorText(error, t) {
  const known = ERRORS[error?.code];
  return known ? t(known[0], known[1]) : error?.message || t('出错了。', 'Something went wrong.');
}

export function timeLeft(locksAt, t) {
  if (!locksAt) return { hours: 0, minutes: 0, fraction: 0, text: '' };
  const ms = Math.max(0, Date.parse(locksAt) - Date.now());
  const hours = Math.floor(ms / 3600e3);
  const minutes = Math.floor((ms % 3600e3) / 60e3);
  return { hours, minutes, ms, text: t(`${hours} 小时 ${minutes} 分`, `${hours}h ${minutes}m`) };
}

export function when(iso, t) {
  if (!iso) return '';
  const ms = Date.now() - Date.parse(iso);
  if (ms < 60e3) return t('刚刚', 'just now');
  if (ms < 3600e3) return t(`${Math.floor(ms / 60e3)} 分钟前`, `${Math.floor(ms / 60e3)} min ago`);
  if (ms < 86400e3) return t(`${Math.floor(ms / 3600e3)} 小时前`, `${Math.floor(ms / 3600e3)} h ago`);
  return new Date(iso).toLocaleDateString();
}

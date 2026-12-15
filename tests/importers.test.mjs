import test from 'node:test';
import assert from 'node:assert/strict';
import { require } from './helpers.mjs';

const imp = require('../core/importers.cjs');

test('parseCsv handles quotes, commas, newlines and a BOM', () => {
  const rows = imp.parseCsv('﻿a,b,c\r\n"1,2","say ""hi""","line\nbreak"\n\n x ,,\n');
  assert.deepEqual(rows, [['a', 'b', 'c'], ['1,2', 'say "hi"', 'line\nbreak'], [' x ', '', '']]);
});

test('Chrome / Edge export', () => {
  const { format, rows } = imp.readCsv('name,url,username,password,note\nGitHub,https://github.com/,me,p@ss "1",hello\n');
  assert.equal(format.id, 'chromium');
  assert.deepEqual({ title: rows[0].title, url: rows[0].url, username: rows[0].username, password: rows[0].password, notes: rows[0].notes, line: rows[0].line },
    { title: 'GitHub', url: 'https://github.com/', username: 'me', password: 'p@ss "1"', notes: 'hello', line: 2 });
  const edge = imp.readCsv('name,url,username,password\nx,https://x.com,u,p\n');
  assert.equal(edge.format.id, 'chromium');
});

test('Firefox keeps the change time', () => {
  const { format, rows } = imp.readCsv('"url","username","password","httpRealm","formActionOrigin","guid","timeCreated","timeLastUsed","timePasswordChanged"\n"https://a.com","u","p",,"https://a.com","{x}","1700000000000","1700000000000","1710000000000"\n');
  assert.equal(format.id, 'firefox');
  assert.equal(rows[0].passwordChangedAt, new Date(1710000000000).toISOString());
});

test('Bitwarden CSV skips non-logins and keeps folders as tags', () => {
  const csv = 'folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\nWork,,login,Jira,,,0,https://jira.example,me,pw1,\n,,note,Secret note,text,,0,,,,\n';
  const { format, rows } = imp.readCsv(csv);
  assert.equal(format.id, 'bitwarden');
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].tags, ['Work']);
});

test('1Password, LastPass, KeePass and Safari are recognised', () => {
  assert.equal(imp.readCsv('Title,Url,Username,Password,OTPAuth,Favorite,Archived,Tags,Notes\nA,a.com,u,p,,,,x;y,\n').format.id, 'onepassword');
  assert.equal(imp.readCsv('url,username,password,totp,extra,name,grouping,fav\na.com,u,p,,,A,G,0\n').format.id, 'lastpass');
  assert.equal(imp.readCsv('"Group","Title","Username","Password","URL","Notes"\n"G","A","u","p","a.com",""\n').format.id, 'keepass');
  assert.equal(imp.readCsv('Title,URL,Username,Password,Notes,OTPAuth\nA,a.com,u,p,,\n').format.id, 'safari');
});

test('a Chinese hand-made sheet is matched by column names', () => {
  const { format, rows } = imp.readCsv('网站,账号,密码,备注\nhttps://weibo.com,我的号,秘密123,无\n');
  assert.equal(format.id, 'generic');
  assert.equal(rows[0].username, '我的号');
  assert.equal(rows[0].password, '秘密123');
});

test('unknown columns return only the headers until a mapping is given', () => {
  const text = 'colA,colB,colC\nsite.com,user,secret-value\n';
  const first = imp.readCsv(text);
  assert.equal(first.needsMapping, true);
  assert.deepEqual(first.headers, ['colA', 'colB', 'colC']);
  assert.ok(!JSON.stringify(first).includes('secret-value'));
  const mapped = imp.readCsv(text, { mapping: { url: 0, username: 1, password: 2 } });
  assert.equal(mapped.rows[0].password, 'secret-value');
  assert.throws(() => imp.readCsv(text, { mapping: { url: 0 } }), /password column/);
});

test('Bitwarden JSON', () => {
  const json = JSON.stringify({ encrypted: false, folders: [{ id: 'f1', name: 'Home' }], items: [
    { type: 1, name: 'A', folderId: 'f1', notes: null, login: { username: 'u', password: 'p', uris: [{ uri: 'https://a.com' }], passwordRevisionDate: '2025-05-01T00:00:00Z' } },
    { type: 2, name: 'Note' },
  ] });
  const { rows } = imp.readFile('export.json', json);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].tags, ['Home']);
  assert.equal(rows[0].passwordChangedAt, '2025-05-01T00:00:00.000Z');
  assert.throws(() => imp.readBitwardenJson('{"encrypted":true}'), /encrypted/);
});

test('.env lines become API keys', () => {
  const { rows } = imp.readFile('.env', '# keys\nexport OPENAI_API_KEY="sk-proj-abcdefghijklmnopqrstuvwxyz"\nANTHROPIC_API_KEY=sk-ant-123 # comment\nEMPTY=\nGEMINI_API_KEY=\'AIzaSyA-123\'\nnot a line\n');
  assert.deepEqual(rows.map(row => [row.envName, row.provider, row.password]), [
    ['OPENAI_API_KEY', 'openai', 'sk-proj-abcdefghijklmnopqrstuvwxyz'],
    ['ANTHROPIC_API_KEY', 'anthropic', 'sk-ant-123'],
    ['GEMINI_API_KEY', 'gemini', 'AIzaSyA-123'],
  ]);
  assert.equal(imp.readFile('keys.txt', 'FOO_TOKEN=abc').rows[0].kind, 'apikey');
});

test('toCsv writes Chrome columns that read back the same', () => {
  const entries = [
    { kind: 'login', title: 'A "quoted"', url: 'https://a.com', username: 'u', password: 'p,1\n2', notes: '' },
    { kind: 'apikey', title: 'OPENAI_API_KEY', url: '', envName: 'OPENAI_API_KEY', username: '', password: 'sk-1', notes: '' },
  ];
  const csv = imp.toCsv(entries);
  assert.ok(csv.startsWith('name,url,username,password,note\r\n'));
  const { rows } = imp.readCsv(csv);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].password, 'p,1\n2');
  assert.equal(rows[0].title, 'A "quoted"');
  const env = imp.toEnv(entries);
  assert.equal(env, 'OPENAI_API_KEY="sk-1"\n');
});

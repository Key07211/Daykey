'use strict';

// Second-level labels under which a registrable name sits one label deeper (example.co.uk, example.com.cn).
// A short hand-kept list instead of the whole public suffix list: it only decides which logins count as the same
// site when merging, and a miss means two entries stay apart, never that two different sites are joined.
const DEEP_SUFFIXES = new Set([
  'ac.uk', 'co.uk', 'gov.uk', 'ltd.uk', 'me.uk', 'net.uk', 'org.uk', 'plc.uk',
  'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn', 'ac.cn',
  'com.hk', 'org.hk', 'edu.hk', 'com.tw', 'org.tw', 'edu.tw', 'com.sg', 'edu.sg', 'com.my',
  'co.jp', 'ne.jp', 'or.jp', 'ac.jp', 'co.kr', 'or.kr', 'ac.kr',
  'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au', 'co.nz', 'org.nz',
  'com.br', 'com.mx', 'com.ar', 'co.in', 'net.in', 'org.in', 'co.za', 'com.tr', 'co.il', 'com.ua',
  // Hosting suffixes where every customer is a different site.
  'github.io', 'gitlab.io', 'pages.dev', 'vercel.app', 'netlify.app', 'web.app', 'firebaseapp.com',
  'herokuapp.com', 'azurewebsites.net', 'cloudfront.net', 'blogspot.com', 'appspot.com',
]);

function hostOf(value) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  // Chrome exports Android apps as android://<hash>@com.example.app/
  const android = /^android:\/\/(?:[^@/]*@)?([^/?#]+)/i.exec(text);
  if (android) return `android:${android[1].toLowerCase()}`;
  let url;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return '';
  }
  return url.hostname.toLowerCase().replace(/\.$/, '');
}

// 网站: logins match on the registrable name, so accounts.google.com and mail.google.com are both google.com.
function siteKey(value) {
  const host = hostOf(value);
  if (!host || host.startsWith('android:')) return host;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':') || !host.includes('.')) return host;
  const labels = host.replace(/^www\./, '').split('.');
  if (labels.length <= 2) return labels.join('.');
  const lastTwo = labels.slice(-2).join('.');
  return DEEP_SUFFIXES.has(lastTwo) ? labels.slice(-3).join('.') : lastTwo;
}

// The name shown in lists: the host without www, or the title when there is no address.
function siteLabel(entry) {
  const host = hostOf(entry?.url);
  if (host) return host.replace(/^www\./, '');
  return String(entry?.title ?? '').trim();
}

module.exports = { hostOf, siteKey, siteLabel };

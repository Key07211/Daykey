const $ = id => document.getElementById(id);
const t = (zh, en) => chrome.i18n.getUILanguage().startsWith('zh') ? zh : en;
const messages = {
  offline: t('请先打开 Daykey 桌面版，在设置中启用浏览器扩展。', 'Open Daykey on Windows and enable the extension in Settings.'),
  unpaired: t('请使用桌面版设置中生成的配对码。', 'Use the code generated in desktop Settings.'),
  waiting: t('请在 Daykey 桌面面板确认账号。', 'Confirm the account in the Daykey panel.'),
  verified: t('账号和密码已核对，未提交。', 'Both fields verified. Not submitted.'),
  sent: t('已核对并触发提交，请检查登录结果。', 'Verified and submitted. Check the sign-in result.'),
  'no-match': t('没有与此网址完全匹配的登录条目。', 'No matching login for this exact origin.'),
  'no-form': t('未找到唯一可用的登录表单。', 'No unambiguous sign-in form found.'),
  denied: t('已拒绝。', 'Declined.'),
  cancelled: t('页面或请求已变化，操作取消。', 'Page or request changed. Cancelled.'),
  busy: t('请先完成上一项请求。', 'Finish the current request first.'),
  'audit-failed': t('记录保存失败，请检查网页，勿重复操作。', 'Audit failed. Check the page before retrying.'),
  unverified: t('未能核对两项内容，请检查页面。', 'Could not verify both fields. Check the page.'),
};
$('help').textContent = t('输入 Daykey 设置中的 8 位配对码。', 'Enter the 8-digit code from Daykey Settings.');
$('pair').textContent = t('配对', 'Pair');
$('agent').textContent = t('允许 Agent 请求填写本站', 'Allow agent requests on this site');
$('fill').textContent = t('填写账号和密码', 'Fill username and password');
let origin;
async function refresh(type = 'state', data = {}) {
  const state = await chrome.runtime.sendMessage({ type, ...data });
  origin = state.origin;
  const ok = state.status === 'connected';
  $('status').textContent = ok ? t('已连接', 'Connected') : t('未连接', 'Disconnected');
  $('status').dataset.ready = ok;
  $('setup').hidden = ok;
  $('login').hidden = !ok || !origin;
  $('site').textContent = origin || '';
  $('allow').checked = state.allowed;
  $('fill').disabled = state.result === 'waiting';
  $('message').textContent = !ok ? messages[state.status] || '…' : !origin
    ? t('请打开 HTTPS 登录页。', 'Open an HTTPS sign-in page.')
    : messages[state.result] || t('仅在本页填写，每次由你确认。', 'Only on this page, with your approval.');
}
document.querySelector('form').onsubmit = event => {
  event.preventDefault();
  const code = document.querySelector('input[type=text]');
  refresh('pair', { code: code.value });
  code.value = '';
};
$('fill').onclick = () => refresh('manual', { origin });
$('allow').onchange = async event => {
  const site = origin;
  if (!site) return;
  const options = { origins: ['https://' + new URL(site).hostname + '/*'] };
  const allow = event.target.checked ? await chrome.permissions.request(options) : false;
  if (!allow) await chrome.permissions.remove(options);
  await refresh('allow', { origin: site, allow });
};
refresh('open');
setInterval(() => refresh(), 700);

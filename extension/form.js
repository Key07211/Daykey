// Adapted from Dayjob desktop/login.cjs (scopeOf, precedes, userBox, creates,
// renews and set). Runs only in the extension's isolated top-frame world.
// No capture, password-saving, or page-to-extension messaging hooks.
(() => {
  if (globalThis.daykeyForm) return;
  const USERISH = /user|email|e-mail|login|account|phone|mobile|账号|用户名|邮箱|手机/i;
  const SIGN_IN = /sign[ -]?in|log[ -]?in|登录|登入/i;
  const CREATE = /sign[ -]?up|register|registration|create (an |a |your |my |new )*account|join (us|now)|注册|创建账[号户]|新用户/i;
  const RESET = /reset|new password|(change|update|set|choose) (a |your |my |the )?(new )?password|找回|忘记|重置|重设|新密码|修改密码|设置密码/i;
  const describe = element => [element.name, element.id, element.placeholder, element.getAttribute('aria-label'),
    ...[...(element.labels || [])].map(label => label.innerText)].join(' ');
  const up = node => node.parentElement || node.getRootNode().host;
  function usable(element) {
    if (!element.isConnected || element.matches(':disabled, [readonly]') ||
        !element.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
    for (let node = element; node; node = up(node)) {
      if (node.matches('[hidden],[inert],[aria-hidden="true"],[aria-disabled="true"]') ||
          getComputedStyle(node).opacity === '0') return false;
    }
    const rect = element.getBoundingClientRect();
    return rect.width >= 12 && rect.height >= 8 && rect.left < innerWidth && rect.top < innerHeight &&
      rect.right > 0 && rect.bottom > 0;
  }
  function deepAll(scope, selector) {
    const found = [...scope.querySelectorAll(selector)];
    for (const el of scope.querySelectorAll('*')) {
      if (el.shadowRoot) found.push(...deepAll(el.shadowRoot, selector));
    }
    return found;
  }
  function scopeOf(box) {
    if (box.form) return box.form;
    for (let node = up(box); node; node = up(node)) {
      if (node.matches('form,[role="form"],[role="dialog"],section,main')) return node;
    }
    return box.getRootNode();
  }
  function precedes(one, two) {
    if (one.getRootNode() === two.getRootNode()) return !!(one.compareDocumentPosition(two) & Node.DOCUMENT_POSITION_FOLLOWING);
    const a = one.getBoundingClientRect();
    const b = two.getBoundingClientRect();
    return a.top < b.top - 2 || (Math.abs(a.top - b.top) <= 2 && a.left < b.left);
  }
  function userBox(password, scope) {
    const boxes = deepAll(scope, 'input').filter(input => usable(input) && ['text', 'email', 'tel'].includes(input.type) &&
      input.form === password.form && precedes(input, password) &&
      !/one-time-code|new-password|search|otp|验证码/i.test(input.autocomplete + ' ' + describe(input)));
    const explicit = boxes.filter(input => /username|email/.test(input.autocomplete));
    const likely = boxes.filter(input => input.type === 'email' || USERISH.test(describe(input)));
    const candidates = explicit.length ? explicit : likely.length ? likely : boxes;
    return candidates.length === 1 ? candidates[0] : null;
  }
  function form() {
    if (window !== top || !isSecureContext || location.protocol !== 'https:' || document.visibilityState !== 'visible') return null;
    const boxes = deepAll(document, 'input[type="password" i]').filter(usable);
    if (boxes.length !== 1) return null;
    const password = boxes[0];
    if (/new-password|one-time-code/i.test(password.autocomplete) || RESET.test(describe(password))) return null;
    const scope = scopeOf(password);
    const buttons = deepAll(scope, 'button,input[type="submit"],[role="button"]').filter(el =>
      usable(el) && (!password.form || el.form === password.form));
    const label = el => el.innerText || el.value || el.getAttribute('aria-label') || '';
    const submits = buttons.filter(el => el.type === 'submit');
    const says = (submits.length ? submits : buttons).map(label).join(' ');
    const heading = [...scope.querySelectorAll('h1,h2,h3,legend')].map(el => el.innerText).join(' ');
    const context = [heading, document.title, location.pathname.replace(/[-_/]+/g, ' ')].join(' ');
    if (CREATE.test(says) || RESET.test(says) || CREATE.test(heading) || RESET.test(heading) ||
        (!SIGN_IN.test(says) && (CREATE.test(context) || RESET.test(context)))) return null;
    if (!SIGN_IN.test(says + ' ' + context) && !/current-password/.test(password.autocomplete)) return null;
    const user = userBox(password, scope);
    if (!user) return null;
    const owner = password.form;
    if (owner && (new URL(owner.action || location.href).origin !== location.origin ||
        (owner.target && owner.target !== '_self') || owner.method === 'dialog')) return null;
    const login = submits.filter(el => SIGN_IN.test(label(el)));
    const button = login.length === 1 ? login[0] : submits.length === 1 ? submits[0] : null;
    if (button?.hasAttribute('formaction') && new URL(button.formAction).origin !== location.origin) return null;
    return { user, password, button, owner, action: owner?.action, href: location.href };
  }

  let pending;
  function current(item) {
    if (pending !== item || Date.now() >= item.expires) return false;
    const found = form();
    return !!found && ['user', 'password', 'owner', 'action', 'href'].every(key => found[key] === item[key]);
  }
  const set = (element, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

  globalThis.daykeyForm = async message => {
    const { type, id, origin } = message;
    if (type === 'clear') {
      if (pending?.id === id) pending = null;
      return;
    }
    if (origin !== location.origin) return { status: 'refused' };
    if (type === 'probe') {
      const found = form();
      if (!found || found.password.value) return { status: 'no-form' };
      pending = { ...found, id, expires: Date.now() + 345000 };
      return { status: 'ready' };
    }
    const item = pending;
    if (type !== 'fill' || !item || item.id !== id || !message.username || !message.password) return { status: 'refused' };
    item.expires = Math.min(item.expires, message.expires);
    const { user, password, owner } = item;
    const failed = { status: 'unverified' };
    // Legacy form encodings can silently submit numeric HTML references
    // instead of the actual password, even when the DOM values match.
    const encodable = () => !/[^\x00-\x7f]/.test(message.username + message.password) ||
      (owner?.acceptCharset?.trim() || document.characterSet).toLowerCase() === 'utf-8';
    try {
      if (!encodable() || !current(item) || password.value || (user.value && user.value !== message.username)) return failed;
      if (!user.value) set(user, message.username);
      await wait(50);
      if (!encodable() || !current(item) || user.value !== message.username || password.value) return failed;
      set(password, message.password);
      // Check the same live controls after input/change handlers and framework re-renders.
      for (const delay of [50, 300]) {
        await wait(delay);
        if (!encodable() || !current(item) || user.value !== message.username || password.value !== message.password ||
            !user.validity.valid || !password.validity.valid) return failed;
      }
      let submitted = false;
      if (message.submit && owner && owner.method === 'post' && owner.checkValidity() && encodable() && current(item)) {
        const { button } = form();
        if (button && button === item.button && !button.hasAttribute('formmethod') && !button.hasAttribute('formtarget') &&
            !button.hasAttribute('formaction') && !button.formNoValidate && password.value === message.password && user.value === message.username) {
          const sent = () => { submitted = true; };
          owner.addEventListener('submit', sent, { once: true, capture: true });
          try { owner.requestSubmit(button); } finally { owner.removeEventListener('submit', sent, true); }
        }
      }
      return { status: 'verified', submitted };
    } finally {
      if (pending === item) pending = null;
    }
  };
  addEventListener('pagehide', () => { pending = null; });
  document.addEventListener('visibilitychange', () => { if (document.hidden) pending = null; });
})();

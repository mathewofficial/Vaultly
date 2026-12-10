/* Vaultly extension — autofill for logins and one-time codes.
 * Nothing is filled automatically: a menu appears when you focus a login or code field, and a field is
 * only filled after a real (trusted) click on an entry. The service worker re-checks that the saved item
 * belongs to this site before it hands anything over. */
(() => {
  'use strict';
  if (window.top !== window) return;

  const OTP_RE = /(otp|totp|2fa|mfa|two.?factor|verification|security|auth(entication)?).?(code|token|pin)?|one.?time|authenticator|passcode/i;
  const USER_RE = /user|login|email|e-mail|account|identifier|signin|sign-in/i;
  let host = null, root = null, current = null, quietUntil = 0, quietEl = null;

  const send = (m) => { try { return chrome.runtime.sendMessage(m).then((r) => (r && r.error ? Promise.reject(r.error) : r)); } catch (e) { return Promise.reject(e); } };

  /* ---------- field detection ---------- */
  function visible(el) {
    if (!el.isConnected || el.disabled || el.readOnly || el.type === 'hidden') return false;
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && parseFloat(cs.opacity) > 0.05;
  }
  const attrs = (el) => [el.name, el.id, el.placeholder, el.getAttribute('aria-label'), el.autocomplete].filter(Boolean).join(' ');
  const isPassword = (el) => el.tagName === 'INPUT' && el.type === 'password' && !/new-password/.test(el.autocomplete || '');
  function isOtp(el) {
    if (el.tagName !== 'INPUT' || !/^(text|tel|number|)$/.test(el.type)) return false;
    if ((el.autocomplete || '') === 'one-time-code') return true;
    const max = Number(el.maxLength);
    if (max > 0 && max > 8) return false;
    return OTP_RE.test(attrs(el)) && !/user|email|login/i.test(attrs(el));
  }
  function isUsername(el) {
    if (el.tagName !== 'INPUT' || !/^(text|email|tel|)$/.test(el.type) || isOtp(el)) return false;
    if (/username|email/.test(el.autocomplete || '')) return true;
    return USER_RE.test(attrs(el)) && !/search|coupon|promo/i.test(attrs(el));
  }
  const scope = (el) => el.form || el.closest('form') || document;
  const visiblePasswords = (s) => Array.from(s.querySelectorAll('input[type=password]')).filter(visible);

  function usernameFieldFor(pw) {
    const s = scope(pw);
    const all = Array.from(s.querySelectorAll('input')).filter((i) => visible(i) && /^(text|email|tel|)$/.test(i.type));
    const idx = all.indexOf(pw);
    const before = (idx < 0 ? all : all.slice(0, idx)).reverse();
    return before.find(isUsername) || before.find((i) => !isOtp(i)) || null;
  }

  /* ---------- filling ---------- */
  function setValue(el, v) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function fillLogin(username, password, anchor) {
    quietUntil = Date.now() + 800; quietEl = null;
    let pw = anchor && isPassword(anchor) ? anchor : null;
    if (!pw) pw = visiblePasswords(anchor ? scope(anchor) : document)[0] || visiblePasswords(document)[0] || null;
    let user = anchor && !isPassword(anchor) && !isOtp(anchor) ? anchor : pw ? usernameFieldFor(pw) : null;
    if (user && username) setValue(user, username);
    if (pw && password) setValue(pw, password);
    if (!pw && !user) return false;
    quietEl = pw || user;
    quietEl.focus();
    return true;
  }

  function fillCode(code, anchor) {
    quietUntil = Date.now() + 800; quietEl = null;
    let f = anchor && isOtp(anchor) ? anchor : Array.from(document.querySelectorAll('input')).filter(visible).find(isOtp);
    if (f && Number(f.maxLength) === 1) { // one box per digit
      const boxes = Array.from(f.parentElement.querySelectorAll('input')).filter((i) => visible(i) && Number(i.maxLength) === 1);
      if (boxes.length >= code.length) { code.split('').forEach((d, i) => setValue(boxes[i], d)); quietEl = boxes[Math.min(code.length, boxes.length) - 1]; quietEl.focus(); return true; }
    }
    if (!f) return false;
    setValue(f, code);
    quietEl = f;
    f.focus();
    return true;
  }

  chrome.runtime.onMessage.addListener((m, sender, reply) => {
    if (sender.id !== chrome.runtime.id) return;
    const a = document.activeElement;
    if (m.cmd === 'fill') reply({ ok: fillLogin(m.username, m.password, a && a.tagName === 'INPUT' ? a : null) });
    else if (m.cmd === 'fillCode') reply({ ok: fillCode(m.code, a && a.tagName === 'INPUT' ? a : null) });
  });

  /* ---------- menu (closed shadow DOM; adopted stylesheet so page CSP can't interfere) ---------- */
  const CSS = `
    :host { all: initial; }
    .m { position: fixed; z-index: 2147483647; min-width: 230px; max-width: 320px; font: 13px/1.35 system-ui, -apple-system, "Segoe UI", sans-serif; color: #141926; background: #fff; border: 1px solid #d6dae6; border-radius: 10px; box-shadow: 0 10px 30px rgba(10,16,34,.22); padding: 4px; }
    .h { display: flex; align-items: center; gap: 6px; padding: 6px 8px 4px; font-size: 11px; font-weight: 700; letter-spacing: .04em; text-transform: uppercase; color: #667085; }
    .h i { width: 10px; height: 10px; border-radius: 3px; background: #3b6cf6; display: inline-block; }
    button { all: unset; box-sizing: border-box; display: flex; flex-direction: column; width: 100%; padding: 7px 8px; border-radius: 7px; cursor: pointer; }
    button:hover, button:focus-visible { background: #eef2ff; }
    b { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    span { color: #667085; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    @media (prefers-color-scheme: dark) { .m { background: #1a2030; color: #eef1f8; border-color: #34405c; } button:hover, button:focus-visible { background: #27324d; } span, .h { color: #98a3bd; } }`;

  function ensureHost() {
    if (host && host.isConnected) return;
    host = document.createElement('div');
    root = host.attachShadow({ mode: 'closed' });
    try { // constructable stylesheet: not subject to the page's CSP
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(CSS);
      root.adoptedStyleSheets = [sheet];
    } catch (e) { // some browsers refuse sheets made in the content-script realm: fall back to a <style> element
      const st = document.createElement('style');
      st.textContent = CSS;
      root.append(st);
    }
    host.addEventListener('mousedown', (e) => e.preventDefault(), true); // keep focus in the page's field
    (document.documentElement).appendChild(host);
  }

  function close() { if (host) { host.remove(); host = null; } current = null; }

  function place(box, el) {
    const r = el.getBoundingClientRect();
    box.style.left = Math.max(4, Math.min(r.left, innerWidth - 330)) + 'px';
    const below = r.bottom + 4;
    box.style.top = (below + box.offsetHeight > innerHeight - 4 ? Math.max(4, r.top - box.offsetHeight - 4) : below) + 'px';
  }

  function show(el, rows) {
    ensureHost();
    for (const n of Array.from(root.childNodes)) if (n.nodeName !== 'STYLE') n.remove();
    const box = document.createElement('div');
    box.className = 'm';
    box.setAttribute('role', 'menu');
    const head = document.createElement('div');
    head.className = 'h';
    head.append(document.createElement('i'), 'Vaultly');
    box.append(head);
    for (const r of rows) {
      const b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', 'menuitem');
      const t = document.createElement('b'); t.textContent = r.title;
      b.append(t);
      if (r.sub) { const s = document.createElement('span'); s.textContent = r.sub; b.append(s); }
      b.addEventListener('click', (e) => { if (!e.isTrusted) return; r.run(); });
      box.append(b);
    }
    root.append(box);
    place(box, el);
    current = el;
  }

  async function onFocus(el) {
    if (el === quietEl && Date.now() < quietUntil) return; // the focus we just caused by filling
    const pw = isPassword(el), otp = !pw && isOtp(el), user = !pw && !otp && isUsername(el);
    if (!pw && !otp && !user) return;
    if (!visible(el)) return;
    if (user && !visiblePasswords(scope(el)).length && !visiblePasswords(document).length && !el.autocomplete.includes('username')) {
      // a lone text box: only offer on fields that really look like a username step
      if (!USER_RE.test(attrs(el))) return;
    }
    let data;
    try { data = await send({ cmd: 'af.matches' }); } catch (e) { return; }
    if (document.activeElement !== el || !data || !data.enabled) return;
    if (data.locked) { show(el, [{ title: 'Unlock Vaultly', sub: 'Sign in to fill from your vault', run: () => { send({ cmd: 'af.unlock' }).catch(() => {}); close(); } }]); return; }
    const rows = [];
    if (otp) {
      for (const c of data.codes) rows.push({ title: c.title, sub: 'Fill one-time code' + (c.username ? ' · ' + c.username : ''), run: async () => { try { const r = await send({ cmd: 'af.code', id: c.id }); fillCode(r.code, el); } catch (e) { /* ignore */ } close(); } });
    } else {
      for (const l of data.logins) rows.push({ title: l.title, sub: l.username || 'No username', run: async () => { try { const r = await send({ cmd: 'af.fill', id: l.id }); fillLogin(r.username, r.password, el); } catch (e) { /* ignore */ } close(); } });
    }
    if (rows.length) show(el, rows); else close();
  }

  document.addEventListener('focusin', (e) => { if (e.isTrusted && e.target instanceof HTMLInputElement) onFocus(e.target); else if (!(host && e.composedPath().includes(host))) close(); }, true);
  document.addEventListener('mousedown', (e) => { if (host && !e.composedPath().includes(host) && e.target !== current) close(); }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); }, true);
  window.addEventListener('scroll', () => { if (host && current) { const b = root.querySelector('.m'); if (b) place(b, current); } }, true);
  window.addEventListener('resize', close);
  // field already focused when the script loads (autofocus)
  if (document.activeElement instanceof HTMLInputElement) onFocus(document.activeElement);
})();

/* Vaultly extension — the window that asks before a passkey is created or used.
 * A passkey is only ever created or used after a click here. */
(() => {
  'use strict';
  const id = new URLSearchParams(location.search).get('id');
  const app = document.getElementById('app');
  const call = async (m) => { const r = await chrome.runtime.sendMessage(m); if (r && r.error) throw Object.assign(new Error(r.error.message), { code: r.error.code }); return r; };
  const el = (tag, attrs, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k.startsWith('on')) e.addEventListener(k.slice(2).toLowerCase(), v); else if (k === 'class') e.className = v; else if (k in e) e[k] = v; else e.setAttribute(k, v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) e.append(kid);
    return e;
  };
  const LOGO = '<svg viewBox="0 0 32 32" width="22" height="22" aria-hidden="true"><path d="M16 2.5 5 6.6v8.2c0 7.1 4.6 12.6 11 14.7 6.4-2.1 11-7.6 11-14.7V6.6L16 2.5Z" fill="currentColor"/><circle cx="16" cy="13.5" r="3.2" fill="#fff"/><path d="M14.6 15.8h2.8l.9 6.2h-4.6l.9-6.2Z" fill="#fff"/></svg>';
  const top = () => { const b = el('div', { class: 'brand' }); b.innerHTML = LOGO; b.append('Vaultly'); return el('div', { class: 'top' }, b); };
  const err = el('div', { class: 'err', hidden: true, role: 'alert' });
  const showErr = (m) => { err.textContent = m || ''; err.hidden = !m; };
  const keepAlive = setInterval(() => { call({ cmd: 'ping' }).catch(() => {}); }, 20000);
  window.addEventListener('pagehide', () => clearInterval(keepAlive));

  const decline = (fallback) => async () => { try { await call({ cmd: 'prompt.decline', id, fallback }); } catch (e) { /* ignore */ } window.close(); };
  const siteLine = (s) => el('div', { class: 'siteline' }, VL_LOGO.fill(el('div', { class: 'av' }, (s.rpName[0] || '?').toUpperCase()), s.rpId, s.siteIcons !== false), el('div', { class: 'row__t' }, el('b', null, s.rpName), el('span', null, s.rpId)));
  const other = (s) => el('button', { class: 'btn btn--block', type: 'button', 'data-testid': 'fallback', onClick: decline(true) }, 'Use another method');
  const cancel = () => el('button', { class: 'btn btn--block', type: 'button', onClick: decline(false) }, 'Cancel');

  function signIn(s) {
    const em = el('input', { class: 'input', type: 'email', value: s.email, autocomplete: 'username', placeholder: 'you@example.com' });
    const pw = el('input', { class: 'input', type: 'password', autocomplete: 'current-password', placeholder: 'Master password' });
    const go = el('button', { class: 'btn btn--primary btn--block', type: 'submit' }, 'Unlock');
    app.replaceChildren(top(), el('form', { class: 'pad', novalidate: true, onSubmit: async (e) => {
      e.preventDefault(); showErr(''); go.disabled = true;
      try { await call({ cmd: 'signIn', email: em.value, password: pw.value }); init(); } catch (ex) { showErr(ex.message); go.disabled = false; pw.select(); }
    } }, siteLine(s), el('p', null, 'Unlock your vault to continue.'), err, el('label', null, 'Email', em), el('label', null, 'Master password', pw), go, other(s), cancel()));
    setTimeout(() => (em.value ? pw : em).focus(), 30);
  }

  function create(s) {
    const go = el('button', { class: 'btn btn--primary btn--block', type: 'button', 'data-testid': 'approve' }, 'Save passkey');
    go.addEventListener('click', async () => {
      showErr(''); go.disabled = true; go.textContent = 'Saving…';
      try { await call({ cmd: 'prompt.approve', id }); window.close(); }
      catch (e) { showErr(e.code === 'OFFLINE' ? 'Can’t reach the server, so the passkey was NOT saved. Check your connection and try again.' : e.message); go.disabled = false; go.textContent = 'Try again'; }
    });
    app.replaceChildren(top(), el('div', { class: 'pad' }, siteLine(s), el('h1', null, 'Create a passkey?'),
      el('p', null, 'Vaultly will save a new passkey for ', el('b', null, s.user.name || 'this account'), ' on ', el('b', null, s.rpId), ' in your encrypted vault, so it works on all your devices.'),
      s.existing ? el('div', { class: 'note' }, 'You already have a Vaultly passkey for this account. It will be replaced.') : null,
      err, go, other(s), cancel()));
    go.focus();
  }

  function get(s) {
    if (!s.candidates.length) {
      app.replaceChildren(top(), el('div', { class: 'pad' }, siteLine(s), el('h1', null, 'No passkey in Vaultly'), el('p', null, 'You have no saved passkey for this site that it accepts.'), other(s), cancel()));
      return;
    }
    app.replaceChildren(top(), el('div', { class: 'pad' }, siteLine(s), el('h1', null, 'Sign in with a passkey'), err,
      el('div', { class: 'stack' }, s.candidates.map((c) => el('button', { class: 'pk', type: 'button', 'data-testid': 'candidate', onClick: async () => {
        showErr('');
        try { await call({ cmd: 'prompt.approve', id, itemId: c.id }); window.close(); } catch (e) { showErr(e.message); }
      } }, el('b', null, c.username || c.displayName || 'Account'), el('span', null, c.lastUsedAt ? 'Last used ' + new Date(c.lastUsedAt).toLocaleDateString() : 'Not used yet')))),
      other(s), cancel()));
    const first = app.querySelector('.pk'); if (first) first.focus();
  }

  async function init() {
    let s;
    try { s = await call({ cmd: 'prompt.get', id }); } catch (e) { app.replaceChildren(top(), el('div', { class: 'pad' }, el('div', { class: 'err' }, e.code === 'GONE' ? 'This request has ended. You can close this window.' : e.message))); return; }
    if (!s.unlocked) signIn(s); else if (s.kind === 'create') create(s); else get(s);
  }
  init();
})();

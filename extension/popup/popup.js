/* Vaultly extension — toolbar popup. A thin UI: every action is a message to the service worker. */
(() => {
  'use strict';
  const app = document.getElementById('app');
  const call = async (m) => { const r = await chrome.runtime.sendMessage(m); if (r && r.error) throw Object.assign(new Error(r.error.message), { code: r.error.code }); return r; };
  const el = (tag, attrs, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k.startsWith('on')) e.addEventListener(k.slice(2).toLowerCase(), v); else if (k === 'class') e.className = v; else if (k in e && k !== 'list') e[k] = v; else e.setAttribute(k, v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) e.append(kid);
    return e;
  };
  const LOGO = '<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M16 2.5 5 6.6v8.2c0 7.1 4.6 12.6 11 14.7 6.4-2.1 11-7.6 11-14.7V6.6L16 2.5Z" fill="currentColor"/><circle cx="16" cy="13.5" r="3.2" fill="#fff"/><path d="M14.6 15.8h2.8l.9 6.2h-4.6l.9-6.2Z" fill="#fff"/></svg>';
  const brand = () => { const b = el('div', { class: 'brand' }); b.innerHTML = LOGO; b.append('Vaultly'); return b; };
  let tab = null, tabUrl = '', tabHost = '';
  let toastTimer;
  function toast(msg) { document.querySelectorAll('.toast').forEach((t) => t.remove()); const t = el('div', { class: 'toast', role: 'status' }, msg); document.body.append(t); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.remove(), 1800); }

  async function loadTab() {
    try {
      const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
      tab = t || null; tabUrl = (t && t.url) || '';
      tabHost = /^https?:/.test(tabUrl) ? new URL(tabUrl).hostname : '';
    } catch (e) { /* ignore */ }
  }

  /* ---------- sign in ---------- */
  function signIn(email) {
    const err = el('div', { class: 'err', hidden: true, role: 'alert' });
    const em = el('input', { class: 'input', type: 'email', autocomplete: 'username', value: email || '', placeholder: 'you@example.com', id: 'email' });
    const pw = el('input', { class: 'input', type: 'password', autocomplete: 'current-password', placeholder: 'Master password', id: 'pw' });
    const go = el('button', { class: 'btn btn--primary btn--block', type: 'submit' }, 'Unlock');
    const form = el('form', { class: 'pad', novalidate: true, onSubmit: async (e) => {
      e.preventDefault(); err.hidden = true; go.disabled = true; go.textContent = 'Unlocking…';
      try { await call({ cmd: 'signIn', email: em.value, password: pw.value }); pw.value = ''; await render(); }
      catch (ex) { err.textContent = ex.message; err.hidden = false; go.disabled = false; go.textContent = 'Unlock'; pw.select(); }
    } },
    el('div', { class: 'stack' }, el('h1', null, 'Unlock your vault'), el('p', null, 'Sign in with your Vaultly email and master password.')),
    err, el('label', null, 'Email', em), el('label', null, 'Master password', pw), go,
    el('div', { class: 'links' }, el('a', { href: VL_EXT.appUrl, target: '_blank', rel: 'noopener' }, 'Create account'), el('a', { href: VL_EXT.appUrl, target: '_blank', rel: 'noopener' }, 'Forgot password?')));
    app.replaceChildren(el('div', { class: 'top' }, brand()), form);
    setTimeout(() => (em.value ? pw : em).focus(), 30);
  }

  /* ---------- main list ---------- */
  async function main(status) {
    const search = el('input', { class: 'input', type: 'search', placeholder: 'Search your vault', 'aria-label': 'Search' });
    const list = el('div', { class: 'list', 'data-testid': 'list' });
    const lockBtn = el('button', { class: 'icon-btn', title: 'Lock', 'aria-label': 'Lock vault', onClick: async () => { await call({ cmd: 'lock' }); render(); } }, 'Lock');
    const setBtn = el('button', { class: 'icon-btn', title: 'Settings', 'aria-label': 'Settings', onClick: () => settings(status) }, 'Settings');
    app.replaceChildren(...[
      el('div', { class: 'top' }, brand(), setBtn, lockBtn),
      tabHost ? el('div', { class: 'site' }, 'On ', el('b', null, tabHost)) : null,
      el('div', { class: 'search' }, search), list].filter(Boolean));

    const copy = async (id, field, label) => {
      try { const r = await call({ cmd: 'reveal', id, field }); await navigator.clipboard.writeText(field === 'code' ? r.code : r.value); toast(label + ' copied'); } catch (e) { toast(e.message); }
    };
    const act = (label, title, fn) => el('button', { class: 'btn btn--sm', title, onClick: fn }, label);

    async function draw() {
      let r;
      try { r = await call({ cmd: 'list', q: search.value, url: tabUrl }); } catch (e) { if (e.code === 'LOCKED') return render(); list.replaceChildren(el('div', { class: 'err' }, e.message)); return; }
      if (!r.items.length) { list.replaceChildren(el('div', { class: 'empty' }, search.value ? 'Nothing matches.' : 'Your vault has no logins, passkeys or codes yet. Add them on the Vaultly website.')); return; }
      const rows = [];
      let lastHead = null;
      for (const it of r.items) {
        const head = it.match ? 'For this site' : 'All items';
        if (head !== lastHead) { rows.push(el('div', { class: 'head' }, head)); lastHead = head; }
        const acts = [];
        if (it.match && tab && it.hasPassword) acts.push(act('Fill', 'Fill login on this page', async () => { try { await call({ cmd: 'fillActive', id: it.id, tabId: tab.id }); window.close(); } catch (e) { toast(e.message); } }));
        if (it.match && tab && it.hasTotp) acts.push(act('Fill code', 'Fill the one-time code on this page', async () => { try { await call({ cmd: 'fillCode', id: it.id, tabId: tab.id }); window.close(); } catch (e) { toast(e.message); } }));
        if (it.username) acts.push(act('User', 'Copy username', () => copy(it.id, 'username', 'Username')));
        if (it.hasPassword) acts.push(act('Pass', 'Copy password', () => copy(it.id, 'password', 'Password')));
        if (it.hasTotp) acts.push(act('Code', 'Copy one-time code', () => copy(it.id, 'code', 'Code')));
        rows.push(el('div', { class: 'row', 'data-testid': 'item', 'data-title': it.title },
          VL_LOGO.fill(el('div', { class: 'av' }, (it.title[0] || '?').toUpperCase()), it.host, status.settings.siteIcons !== false),
          el('div', { class: 'row__t' }, el('b', null, it.title), el('span', null, (it.hasPasskey ? 'Passkey · ' : '') + (it.username || it.host))),
          el('div', { class: 'row__a' }, acts)));
      }
      list.replaceChildren(...rows);
    }
    search.addEventListener('input', draw);
    await draw();
    search.focus();
  }

  /* ---------- settings ---------- */
  async function settings(status) {
    const s = await call({ cmd: 'settings.get' });
    const save = async (patch) => { Object.assign(s, await call({ cmd: 'settings.set', patch })); };
    const toggle = (label, hint, key) => { const c = el('input', { type: 'checkbox', checked: !!s[key], onChange: () => save({ [key]: c.checked }) }); return el('label', { class: 'sw' }, el('div', null, label, el('span', null, hint)), c); };
    const lockSel = el('select', { class: 'input', onChange: () => save({ autolockMin: Number(lockSel.value) }) }, [[1, '1 minute'], [5, '5 minutes'], [15, '15 minutes'], [60, '1 hour'], [240, '4 hours'], [0, 'Never (until browser closes)']].map(([v, t]) => el('option', { value: v, selected: s.autolockMin === v }, t)));
    const base = tabHost.split('.').slice(-2).join('.');
    const off = (s.disabledSites || []).includes(base);
    app.replaceChildren(
      el('div', { class: 'top' }, el('button', { class: 'icon-btn', 'aria-label': 'Back', onClick: () => render() }, '← Back'), el('div', { class: 'brand' }, 'Settings')),
      el('div', { class: 'pad' },
        toggle('Passkeys', 'Offer to save and use passkeys from your vault', 'passkeys'),
        toggle('Autofill', 'Show a menu on login and code fields', 'autofill'),
        toggle('Website logos', 'Ask DuckDuckGo’s icon service for each site’s logo (only the domain is sent)', 'siteIcons'),
        el('label', null, 'Auto-lock after inactivity', lockSel),
        tabHost ? el('button', { class: 'btn', onClick: async () => { const set = new Set(s.disabledSites || []); if (off) set.delete(base); else set.add(base); await save({ disabledSites: Array.from(set) }); settings(status); } }, off ? 'Turn Vaultly back on for ' + base : 'Turn off Vaultly on ' + base) : null,
        el('p', null, 'Signed in as ' + status.email), el('a', { href: VL_EXT.appUrl, target: '_blank', rel: 'noopener' }, 'Open the Vaultly website (backups, recovery, settings)')));
  }

  async function render() {
    await loadTab();
    let st;
    try { st = await call({ cmd: 'status' }); } catch (e) { app.replaceChildren(el('div', { class: 'pad' }, el('div', { class: 'err' }, 'Could not reach the extension: ' + e.message))); return; }
    if (!st.unlocked) signIn(st.email); else main(st);
  }
  render();
})();

/* Vaultly — guided product tour (spotlight steps, with a real "download your backup" step) */
(function (g) {
  'use strict';
  const VL = (g.VL = g.VL || {});
  const { h, icon } = VL.ui;
  const doc = g.document;
  let active = null;

  const small = () => !!(g.matchMedia && g.matchMedia('(max-width: 640px)').matches);
  const needsDrawer = () => !!(g.matchMedia && g.matchMedia('(max-width: 900px)').matches);

  function steps(app) {
    const B = () => VL.views.backup;
    return [
      { icon: 'shieldCheck', title: 'Welcome to Vaultly', text: 'Your vault is encrypted on this device before it is saved to the cloud, so you can sign in from any device and nobody else can read it. This 1-minute tour shows the essentials, including how to keep your own backup file.' },
      { target: '#sidebar', drawer: true, title: 'Your vault, organised', text: 'Browse everything, favorites, and categories on the left. Use vaults (like Personal or Family) to keep groups of items apart.' },
      { target: '[data-tour="new"]', title: 'Add your first item', text: 'Create a Login, a Passkey, an Authenticator code or a Secure note. Importing from another password manager? Use Settings → Import from CSV.' },
      { target: '[data-nav="codes"]', drawer: true, title: 'Authenticator codes', text: 'Store the secret key (or scan the QR code) from a site’s two-factor setup and Vaultly shows the 6-digit code that refreshes every 30 seconds. Click a code to copy it.' },
      { target: '[data-nav="type:passkey"]', drawer: true, title: 'Passkeys', text: 'Keep passkey records alongside your logins. Separately, in Settings you can unlock Vaultly itself with Touch ID, Windows Hello or a security key on this device.' },
      { target: '[data-nav="watchtower"]', drawer: true, title: 'Watchtower', text: 'Finds weak, reused and unsafe passwords, and can check whether a password appeared in a known data breach without ever sending the password itself.' },
      { target: '[data-nav="settings"]', drawer: true, title: 'Download your encrypted backup (JSON)', accent: true,
        text: 'Your data lives in the cloud, but you should also keep a copy of your own. In Settings → Backup & restore, “Download encrypted backup” saves a .json file. It stays encrypted, so it is useless without your master password or Recovery Code. Keep it somewhere safe, like a USB stick or your own cloud drive.',
        action: { label: 'Download backup now', icon: 'download', run: () => B().download(app) } },
      { target: '[data-nav="settings"]', drawer: true, title: 'Restoring from a JSON backup', text: 'Lost something or moving to a new account? Settings → Backup & restore → “Restore…”, pick your .json file, and enter the master password you had when you made it (or your Recovery Code). Items are merged in. Nothing is deleted.',
        action: { label: 'Open the restore guide', icon: 'info', run: () => { finish(true); app.go('help'); } } },
      { target: '[data-nav="settings"]', drawer: true, title: 'Your Recovery Code', text: 'If you forget your master password, the Recovery Code is the only way back in. Print it or store it in a safe place, and generate a new one any time from Settings → Security.',
        action: { label: 'Open Settings', icon: 'sliders', run: () => { finish(true); app.go('settings'); } } },
      { icon: 'check', title: 'You’re all set', text: 'Replay this tour or read the step-by-step guides any time from “Help & tour” in the sidebar. Tip: press / to search, and Ctrl+Shift+L to lock.' },
    ];
  }

  function finish(markDone) {
    if (!active) return;
    const t = active; active = null;
    g.removeEventListener('resize', t.onResize);
    doc.removeEventListener('keydown', t.onKey, true);
    t.root.remove();
    if (needsDrawer()) app_setNav(t.app, false);
    if (t.prevFocus && t.prevFocus.focus) { try { t.prevFocus.focus(); } catch (e) { /* ignore */ } }
    if (markDone !== false && VL.vault.isUnlocked()) VL.vault.markTourDone().catch(() => {});
  }
  const app_setNav = (app, open) => { if (app.setNav) app.setNav(open); };

  function start(app) {
    if (active) finish(false);
    const list = steps(app);
    let i = 0;
    const spot = h('div', { class: 'tour__spot' });
    const dots = h('div', { class: 'tour__dots', 'aria-hidden': 'true' });
    const title = h('h2', { class: 'tour__title', id: 'tour-title' });
    const text = h('p', { class: 'tour__text' });
    const actionSlot = h('div', { class: 'tour__action' });
    const skip = h('button', { class: 'btn btn--ghost btn--sm', type: 'button', onClick: () => finish(true) }, 'Skip tour');
    const back = h('button', { class: 'btn btn--sm', type: 'button', onClick: () => go(i - 1) }, 'Back');
    const next = h('button', { class: 'btn btn--primary btn--sm', type: 'button', 'data-testid': 'tour-next', onClick: () => (i === list.length - 1 ? finish(true) : go(i + 1)) }, 'Next');
    const badge = h('span', { class: 'tour__badge' });
    const card = h('div', { class: 'tour__card', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'tour-title' },
      h('div', { class: 'tour__head' }, badge, h('span', { class: 'tour__step' })), title, text, actionSlot,
      h('div', { class: 'tour__foot' }, dots, h('div', { class: 'tour__btns' }, skip, back, next)));
    const rootEl = h('div', { class: 'tour', 'data-testid': 'tour' }, spot, card);

    function place() {
      const s = list[i];
      const el = s.target ? doc.querySelector(s.target) : null;
      const r = el && el.getBoundingClientRect();
      const visible = r && r.width > 0 && r.height > 0;
      rootEl.classList.toggle('is-centered', !visible);
      if (!visible) card.classList.remove('is-top');
      if (!visible) { spot.style.opacity = '0'; card.style.left = ''; card.style.top = ''; return; }
      const pad = 6;
      spot.style.opacity = '1';
      spot.style.left = r.left - pad + 'px'; spot.style.top = r.top - pad + 'px';
      spot.style.width = r.width + pad * 2 + 'px'; spot.style.height = r.height + pad * 2 + 'px';
      if (small()) { card.style.left = ''; card.style.top = ''; card.classList.toggle('is-top', r.top > g.innerHeight * 0.45); return; }
      card.classList.remove('is-top');
      const cw = card.offsetWidth, ch = card.offsetHeight, vw = g.innerWidth, vh = g.innerHeight, gap = 16;
      let left, top;
      if (r.right + gap + cw <= vw - 12) { left = r.right + gap; top = r.top; }
      else if (r.bottom + gap + ch <= vh - 12) { left = r.left; top = r.bottom + gap; }
      else { left = r.left; top = r.top - gap - ch; }
      card.style.left = Math.max(12, Math.min(left, vw - cw - 12)) + 'px';
      card.style.top = Math.max(12, Math.min(top, vh - ch - 12)) + 'px';
    }

    function go(n) {
      i = Math.max(0, Math.min(list.length - 1, n));
      const s = list[i];
      if (s.drawer && needsDrawer()) app_setNav(app, true); else if (needsDrawer()) app_setNav(app, false);
      const el = s.target ? doc.querySelector(s.target) : null;
      if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
      VL.ui.fill(badge, icon(s.icon || (s.accent ? 'download' : 'info'), 18));
      badge.classList.toggle('is-accent', !!s.accent);
      card.querySelector('.tour__step').textContent = 'Step ' + (i + 1) + ' of ' + list.length;
      title.textContent = s.title;
      text.textContent = s.text;
      VL.ui.fill(actionSlot, s.action ? h('button', { class: 'btn btn--sm tour__act', type: 'button', onClick: () => s.action.run() }, icon(s.action.icon, 14), s.action.label) : null);
      VL.ui.fill(dots, list.map((_, k) => h('span', { class: 'tour__dot' + (k === i ? ' is-on' : '') })));
      back.hidden = i === 0;
      skip.hidden = i === list.length - 1;
      next.textContent = i === list.length - 1 ? 'Finish' : i === 0 ? 'Start' : 'Next';
      // layout after the drawer transition has begun
      place();
      setTimeout(() => { if (active && active.root === rootEl) place(); }, 300);
      next.focus();
    }

    const onResize = () => place();
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(true); }
      else if (e.key === 'ArrowRight' && !(e.target && e.target.tagName === 'INPUT')) { e.preventDefault(); next.click(); }
      else if (e.key === 'ArrowLeft' && i > 0) { e.preventDefault(); back.click(); }
      else if (e.key === 'Tab') {
        const f = Array.from(card.querySelectorAll('button:not([hidden]):not([disabled])'));
        if (!f.length) return;
        const first = f[0], last = f[f.length - 1];
        if (!card.contains(doc.activeElement)) { e.preventDefault(); first.focus(); }
        else if (e.shiftKey && doc.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && doc.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    active = { root: rootEl, app, onResize, onKey, prevFocus: doc.activeElement };
    g.addEventListener('resize', onResize);
    doc.addEventListener('keydown', onKey, true);
    doc.body.append(rootEl);
    go(0);
  }

  VL.tour = { start, stop: () => finish(false), isActive: () => !!active };
})(globalThis);

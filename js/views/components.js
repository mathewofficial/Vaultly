/* Vaultly — shared view components */
(function (g) {
  'use strict';
  const VL = (g.VL = g.VL || {});
  VL.views = VL.views || {};
  const { h, cx, icon } = VL.ui;

  const TYPE_LABEL = { login: 'Login', passkey: 'Passkey', totp: 'Authenticator', note: 'Secure Note' };
  const TYPE_ICON = { login: 'key', passkey: 'fingerprint', totp: 'clock', note: 'note' };

  /* Site logos come from DuckDuckGo's icon service (only the domain is sent). Letters are the fallback. */
  const iconOk = new Set();
  const iconBad = new Set();
  function clearIcon(el) { const old = el.querySelector('img'); if (old) old.remove(); el.classList.remove('has-img'); }
  function setIcon(el, host) {
    el._host = host;
    clearIcon(el);
    if (!host || !VL.prefs.get('siteIcons') || iconBad.has(host)) return;
    const img = new Image();
    img.alt = ''; img.decoding = 'async'; img.draggable = false; img.referrerPolicy = 'no-referrer';
    const show = () => { if (el._host !== host) return; clearIcon(el); el.append(img); el.classList.add('has-img'); };
    img.onload = () => { if (img.naturalWidth < 8) { iconBad.add(host); return; } iconOk.add(host); show(); };
    img.onerror = () => { iconBad.add(host); if (el._host === host) clearIcon(el); };
    img.src = VL.util.iconUrl(host);
    if (iconOk.has(host)) show(); // already fetched this session: no flicker
  }
  /** (Re)draw an avatar from an item's current title / website. */
  function refreshAvatar(el, item) {
    const seed = (item.type === 'passkey' && item.passkey && item.passkey.rpId) || item.title || '?';
    el.style.setProperty('--hue', String(VL.util.hashHue(String(seed).toLowerCase())));
    const t = el.querySelector('.avatar__t');
    t.replaceChildren(item.type === 'note' ? icon('note', Math.round((parseFloat(el.style.getPropertyValue('--size')) || 40) * 0.5)) : VL.util.initials(item.title || seed));
    const host = VL.util.siteHost(item);
    if (host !== el._host || !el.querySelector('img')) setIcon(el, host);
  }
  function avatar(item, size) {
    size = size || 40;
    const el = h('span', { class: 'avatar', style: { '--size': size + 'px' } }, h('span', { class: 'avatar__t' }));
    refreshAvatar(el, item);
    return el;
  }

  function strengthMeter() {
    const label = h('span', { class: 'meter__label' });
    const bars = h('div', { class: 'meter__bars', 'data-score': '0' }, h('i'), h('i'), h('i'), h('i'), h('i'));
    const el = h('div', { class: 'meter is-empty' }, bars, label);
    function set(pw) {
      if (!pw) { bars.dataset.score = '0'; label.textContent = ''; el.classList.add('is-empty'); el.title = ''; return; }
      const s = VL.strength.estimate(pw);
      el.classList.remove('is-empty');
      bars.dataset.score = String(s.score);
      label.textContent = s.label + ' · ' + Math.round(s.bits) + ' bits';
      el.title = s.hints.join(' ');
    }
    return { el, set };
  }

  function passwordInput(o) {
    o = o || {};
    const input = h('input', {
      class: 'input input--mono', type: 'password', id: o.id, value: o.value || '', placeholder: o.placeholder || '',
      autocomplete: o.autocomplete || 'new-password', spellcheck: false, autocapitalize: 'off', autofocus: o.autofocus,
    });
    const eye = h('button', {
      type: 'button', class: 'icon-btn icon-btn--sm', 'aria-label': 'Show password', title: 'Show password',
      onClick: () => {
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        eye.replaceChildren(icon(show ? 'eyeOff' : 'eye', 16));
        eye.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
        eye.title = show ? 'Hide password' : 'Show password';
      },
    }, icon('eye', 16));
    const wrap = h('div', { class: 'input-wrap' }, input, h('div', { class: 'input-adorn' }, o.extra || null, eye));
    if (o.onInput) input.addEventListener('input', () => o.onInput(input.value));
    return { el: wrap, input };
  }

  /** Colour digits and symbols so a password is easy to read aloud / transcribe. */
  function colorize(text) {
    const frag = document.createDocumentFragment();
    for (const ch of String(text)) {
      const cls = /[0-9]/.test(ch) ? 'ch-d' : /[A-Za-z]/.test(ch) ? '' : 'ch-s';
      frag.append(h('span', { class: cls }, ch));
    }
    return frag;
  }

  function ring() {
    const wrap = h('span', { class: 'ring' });
    wrap.innerHTML = '<svg viewBox="0 0 36 36" aria-hidden="true"><circle class="ring__track" cx="18" cy="18" r="15.5"/><circle class="ring__bar" data-ringbar cx="18" cy="18" r="15.5" pathLength="100" stroke-dasharray="100" stroke-dashoffset="0"/></svg>';
    wrap.append(h('span', { class: 'ring__secs', 'data-secs': '' }, ''));
    return wrap;
  }

  /** Live one-time-code widget; values are filled in by VL.live. */
  function totpWidget(item, size) {
    const kids = [h('span', { class: 'totp__code', 'data-code': '' }, '••• •••'), ring()];
    if (size === 'detail') kids.push(h('span', { class: 'totp__next' }, 'Next: ', h('b', { 'data-next': '' }, '——')));
    return h('span', { class: cx('totp', 'totp--' + size), 'data-totp': item.id }, kids);
  }

  function frow(o) {
    return h('div', { class: cx('frow', o.className) },
      h('div', { class: 'frow__main' }, h('div', { class: 'frow__label' }, o.label), h('div', { class: 'frow__value' }, o.children)),
      h('div', { class: 'frow__actions' }, o.actions || null));
  }
  function copyBtn(getText, label) {
    return h('button', {
      type: 'button', class: 'icon-btn icon-btn--sm', 'aria-label': 'Copy ' + (label || ''), title: 'Copy',
      onClick: (e) => { e.stopPropagation(); VL.ui.copy(typeof getText === 'function' ? getText() : getText, (label || 'Copied')); },
    }, icon('copy', 16));
  }

  function emptyState(o) {
    return h('div', { class: 'empty' },
      h('div', { class: 'empty__icon' }, icon(o.icon || 'vault', 28)),
      h('h3', { class: 'empty__title' }, o.title),
      o.text ? h('p', { class: 'empty__text' }, o.text) : null,
      o.actions ? h('div', { class: 'empty__actions' }, o.actions) : null);
  }

  function field(label, control, hint, id) {
    return h('label', { class: 'field', for: id }, h('span', { class: 'field__label' }, label), control,
      hint ? h('span', { class: 'field__hint' }, hint) : null);
  }

  function switchEl(checked, onChange, labelText, hint) {
    const input = h('input', { type: 'checkbox', checked: !!checked, class: 'switch__input', onChange: () => onChange(input.checked) });
    return h('label', { class: 'switch-row' },
      h('span', { class: 'switch-row__text' }, h('span', { class: 'switch-row__label' }, labelText), hint ? h('span', { class: 'switch-row__hint' }, hint) : null),
      h('span', { class: 'switch' }, input, h('span', { class: 'switch__track' })));
  }

  function segmented(options, value, onChange, label) {
    const wrap = h('div', { class: 'seg', role: 'group', 'aria-label': label || null });
    const btns = options.map((o) => h('button', {
      type: 'button', class: 'seg__btn', 'aria-pressed': String(o.value === value),
      onClick: () => { btns.forEach((b, i) => b.setAttribute('aria-pressed', String(options[i].value === o.value))); onChange(o.value); },
    }, o.icon ? icon(o.icon, 15) : null, o.label));
    wrap.append(...btns);
    return wrap;
  }

  /** Printable Recovery Kit (DOM version; styled by .kit rules in views.css). */
  function recoveryKit(email, code) {
    const box = (label, val, cls) => h('div', { class: 'kit__box' }, h('div', { class: 'kit__label' }, label), cls === 'line' ? h('div', { class: 'kit__line' }) : h('div', { class: 'kit__val' }, val));
    return h('div', { class: 'kit' },
      h('h1', null, 'Vaultly Recovery Kit'), h('p', { class: 'kit__sub' }, 'Generated ' + new Date().toLocaleDateString()),
      box('Account email', email), box('Recovery Code', code),
      box('Master password (write it here by hand, or leave blank)', '', 'line'),
      h('ol', null,
        h('li', null, 'Keep this page somewhere safe, away from your computer.'),
        h('li', null, 'If you forget your master password: use “Forgot master password” on the sign-in page, open the email link, and enter this Recovery Code.'),
        h('li', null, 'Nobody, including Vaultly, can recover your data without your master password or this code.')));
  }

  /** Standalone HTML version for the “Download” button (the saved file isn't subject to the app's CSP). */
  function recoveryKitHtml(email, code) {
    const esc = (x) => String(x).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    return '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Vaultly Recovery Kit</title><style>' +
      'body{font:16px/1.5 system-ui,sans-serif;color:#151a27;max-width:680px;margin:40px auto;padding:0 24px}h1{font-size:28px;margin:0 0 4px}.sub{color:#667085;margin:0 0 28px}' +
      '.box{border:2px solid #151a27;border-radius:14px;padding:18px 24px;margin:16px 0}.lbl{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#667085;margin-bottom:6px}' +
      '.val{font:600 22px ui-monospace,Menlo,Consolas,monospace;word-break:break-all}.line{border-bottom:2px dashed #98a2b3;height:34px}ol{padding-left:20px;color:#344054}' +
      '</style></head><body><h1>Vaultly Recovery Kit</h1><p class="sub">Generated ' + esc(new Date().toLocaleDateString()) + '</p>' +
      '<div class="box"><div class="lbl">Account email</div><div class="val">' + esc(email) + '</div></div>' +
      '<div class="box"><div class="lbl">Recovery Code</div><div class="val">' + esc(code) + '</div></div>' +
      '<div class="box"><div class="lbl">Master password (write it here by hand, or leave blank)</div><div class="line"></div></div>' +
      '<ol><li>Keep this page somewhere safe, away from your computer.</li><li>If you forget your master password: choose “Forgot master password” on the sign-in page, open the email link, then enter this Recovery Code.</li>' +
      '<li>Nobody, including Vaultly, can recover your data without your master password or this code.</li></ol></body></html>';
  }

  VL.comp = { recoveryKit, recoveryKitHtml, TYPE_LABEL, TYPE_ICON, avatar, refreshAvatar, strengthMeter, passwordInput, colorize, totpWidget, ring, frow, copyBtn, emptyState, field, switchEl, segmented };
})(globalThis);

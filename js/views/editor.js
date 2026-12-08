/* Vaultly — item editor (create / edit for all four item types) */
(function (g) {
  'use strict';
  const VL = (g.VL = g.VL || {});
  VL.views = VL.views || {};
  const { h, cx, icon } = VL.ui;
  const C = VL.comp;

  const NEW_TITLES = { login: 'New login', passkey: 'New passkey', totp: 'New authenticator', note: 'New secure note' };

  function render(app, original, isNew) {
    const item = JSON.parse(JSON.stringify(original));
    if (!item.urls || !item.urls.length) item.urls = [''];
    if (!item.fields) item.fields = [];
    const err = h('div', { class: 'banner banner--bad', role: 'alert', hidden: true });
    const showErr = (m) => { err.textContent = m; err.hidden = !m; if (m) err.scrollIntoView({ block: 'nearest' }); };

    const bind = (key) => (e) => { item[key] = e.target.value; };
    const textInput = (key, o) => h('input', Object.assign({ class: 'input', type: 'text', value: item[key] || '', onInput: bind(key), spellcheck: false, autocomplete: 'off' }, o || {}));

    const av = C.avatar(Object.assign({}, item, { title: item.title || '?' }), 48);
    const syncAvatar = () => C.refreshAvatar(av, item);
    const syncAvatarSoon = VL.util.debounce(syncAvatar, 600); // wait until you stop typing before asking for a logo
    Object.defineProperty(item, '_onUrls', { value: syncAvatarSoon, enumerable: false, writable: true, configurable: true });
    const title = textInput('title', { id: 'f-title', placeholder: item.type === 'totp' ? 'e.g. GitHub' : item.type === 'note' ? 'Note title' : 'e.g. Netflix', autofocus: true, onInput: (e) => { item.title = e.target.value; syncAvatar(); } });
    const vaultSel = h('select', { class: 'select', id: 'f-vault', value: item.vaultId, onChange: (e) => { item.vaultId = e.target.value; } },
      VL.vault.vaults().map((v) => h('option', { value: v.id }, v.name)));

    const sections = [];

    /* ----- login ----- */
    if (item.type === 'login') {
      const meter = C.strengthMeter();
      meter.set(item.password);
      const pw = C.passwordInput({
        id: 'f-password', value: item.password, autocomplete: 'new-password',
        onInput: (v) => { item.password = v; meter.set(v); },
        extra: h('button', { class: 'icon-btn icon-btn--sm', type: 'button', 'aria-label': 'Generate a password', title: 'Generate', onClick: () => VL.views.generator.dialog((v) => { pw.input.value = v; item.password = v; meter.set(v); pw.input.type = 'text'; }) }, icon('dice', 16)),
      });
      sections.push(h('section', { class: 'card card--pad stack' },
        C.field('Username or email', textInput('username', { id: 'f-user', autocomplete: 'off', placeholder: 'you@example.com' }), null, 'f-user'),
        C.field('Password', [pw.el, meter.el], null, 'f-password')));
      sections.push(urlsBlock(item));
      sections.push(h('section', { class: 'card card--pad stack' }, h('h3', { class: 'card__h' }, icon('clock', 16), 'One-time password'), totpEditor(item, showErr)));
    }

    /* ----- authenticator ----- */
    if (item.type === 'totp') {
      sections.push(h('section', { class: 'card card--pad stack' }, h('h3', { class: 'card__h' }, icon('clock', 16), 'Authenticator'), totpEditor(item, showErr, true)));
    }

    /* ----- passkey ----- */
    if (item.type === 'passkey') sections.push(passkeyEditor(item, showErr));

    /* ----- note & custom fields ----- */
    const notes = h('textarea', { class: 'textarea', id: 'f-notes', rows: item.type === 'note' ? 12 : 4, spellcheck: true, onInput: bind('notes'), placeholder: item.type === 'note' ? 'Write something private…' : 'Add notes' });
    notes.value = item.notes || '';
    sections.push(h('section', { class: 'card card--pad stack' }, C.field('Notes', notes, null, 'f-notes')));
    sections.push(fieldsBlock(item));

    async function save() {
      showErr('');
      item.title = (item.title || '').trim();
      if (!item.title) { showErr('Give this item a title.'); title.focus(); return; }
      item.urls = (item.urls || []).map((u) => u.trim()).filter(Boolean);
      item.fields = (item.fields || []).filter((f) => f.label.trim() || f.value.trim());
      if (item.type === 'totp' && !item.totp) { showErr('Add a setup key, otpauth:// link or QR code image.'); return; }
      if (item.type === 'passkey' && !item.passkey) { showErr('Create the passkey before saving.'); return; }
      if (item.type === 'passkey') { item.username = item.passkey.username; }
      try {
        const saved = await VL.vault.saveItem(item);
        app.afterSave(saved, isNew);
      } catch (e) { showErr(e.message || 'Could not save.'); }
    }

    const form = h('form', { class: 'editor', novalidate: true, onSubmit: (e) => { e.preventDefault(); save(); } },
      h('header', { class: 'dhead dhead--edit' },
        h('button', { class: 'icon-btn only-mobile', type: 'button', 'aria-label': 'Cancel', onClick: () => app.cancelEdit(item.id, isNew) }, icon('arrowLeft')),
        av,
        h('div', { class: 'dhead__text' }, h('h1', { class: 'dhead__title' }, isNew ? NEW_TITLES[item.type] : 'Edit item'), h('div', { class: 'chips' }, h('span', { class: 'chip' }, icon(C.TYPE_ICON[item.type], 13), C.TYPE_LABEL[item.type]))),
        h('div', { class: 'dhead__actions' },
          h('button', { class: 'btn', type: 'button', onClick: () => app.cancelEdit(item.id, isNew) }, 'Cancel'),
          h('button', { class: 'btn btn--primary', type: 'submit' }, 'Save'))),
      h('div', { class: 'dbody' },
        err,
        h('section', { class: 'card card--pad stack' },
          C.field('Title', title, null, 'f-title'),
          VL.vault.vaults().length > 1 ? C.field('Vault', vaultSel, null, 'f-vault') : null),
        sections,
        h('div', { class: 'editor__foot' },
          h('button', { class: 'btn', type: 'button', onClick: () => app.cancelEdit(item.id, isNew) }, 'Cancel'),
          h('button', { class: 'btn btn--primary', type: 'submit' }, 'Save item'))));
    return form;
  }

  /* ---------- website list ---------- */
  function urlsBlock(item) {
    const list = h('div', { class: 'stack stack--tight' });
    function draw() {
      list.replaceChildren(...item.urls.map((u, i) => h('div', { class: 'input-wrap' },
        h('input', { class: 'input', type: 'text', value: u, placeholder: 'example.com', 'aria-label': 'Website ' + (i + 1), spellcheck: false, autocomplete: 'off', inputmode: 'url', onInput: (e) => { item.urls[i] = e.target.value; if (item._onUrls) item._onUrls(); } }),
        item.urls.length > 1 ? h('div', { class: 'input-adorn' }, h('button', { class: 'icon-btn icon-btn--sm', type: 'button', 'aria-label': 'Remove website', onClick: () => { item.urls.splice(i, 1); draw(); } }, icon('x', 16))) : null)));
    }
    draw();
    return h('section', { class: 'card card--pad stack' }, h('h3', { class: 'card__h' }, icon('globe', 16), 'Websites'), list,
      h('button', { class: 'btn btn--ghost btn--sm', type: 'button', onClick: () => { item.urls.push(''); draw(); list.lastChild.querySelector('input').focus(); } }, icon('plus', 14), 'Add website'));
  }

  /* ---------- custom fields ---------- */
  function fieldsBlock(item) {
    const list = h('div', { class: 'stack stack--tight' });
    function draw() {
      list.replaceChildren(...item.fields.map((f, i) => h('div', { class: 'cf' },
        h('input', { class: 'input', type: 'text', value: f.label, placeholder: 'Label', 'aria-label': 'Field label', onInput: (e) => { f.label = e.target.value; } }),
        h('input', { class: 'input input--mono', type: f.secret ? 'password' : 'text', value: f.value, placeholder: 'Value', 'aria-label': 'Field value', autocomplete: 'off', spellcheck: false, onInput: (e) => { f.value = e.target.value; } }),
        h('label', { class: 'check check--sm' }, h('input', { type: 'checkbox', checked: !!f.secret, onChange: (e) => { f.secret = e.target.checked; draw(); } }), h('span', null, 'Hide')),
        h('button', { class: 'icon-btn icon-btn--sm', type: 'button', 'aria-label': 'Remove field', onClick: () => { item.fields.splice(i, 1); draw(); } }, icon('x', 16)))));
    }
    draw();
    return h('section', { class: 'card card--pad stack' }, h('h3', { class: 'card__h' }, icon('sliders', 16), 'Custom fields'), list,
      h('button', { class: 'btn btn--ghost btn--sm', type: 'button', onClick: () => { item.fields.push({ label: '', value: '', secret: false }); draw(); list.lastChild.querySelector('input').focus(); } }, icon('plus', 14), 'Add field'));
  }

  /* ---------- authenticator setup ---------- */
  function totpEditor(item, showErr, standalone) {
    const wrap = h('div', { class: 'stack' });
    const status = h('div', { class: 'totp-edit__status' });

    function applyCfg(cfg, silent) {
      item.totp = cfg;
      if (standalone && !item.title) { item.title = cfg.issuer || cfg.account || ''; const t = document.getElementById('f-title'); if (t) { t.value = item.title; t.dispatchEvent(new Event('input')); } }
      if (!silent) VL.ui.toast('Authenticator added', { icon: 'check' });
      draw();
    }
    function fromText(raw) {
      raw = (raw || '').trim();
      if (!raw) return;
      try {
        if (/^otpauth:/i.test(raw)) applyCfg(VL.totp.parseURI(raw));
        else if (VL.totp.isValidSecret(raw)) applyCfg({ secret: VL.totp.normalizeSecret(raw), algo: 'SHA1', digits: 6, period: 30, issuer: '', account: '' });
        else throw new Error('That does not look like a valid setup key (base32, e.g. JBSWY3DPEHPK3PXP) or otpauth:// link.');
        showErr('');
      } catch (e) { showErr(e.message); }
    }

    function draw() {
      wrap.replaceChildren();
      if (item.totp) {
        wrap.append(
          h('div', { class: 'totp-edit' }, h('div', null, h('div', { class: 'totp-edit__label' }, [item.totp.issuer, item.totp.account].filter(Boolean).join(' · ') || 'Authenticator ready'),
            h('div', { class: 'field__hint' }, (item.totp.algo || 'SHA1') + ' · ' + (item.totp.digits || 6) + ' digits · ' + (item.totp.period || 30) + 's')),
          previewCode(item)),
          h('div', { class: 'btn-row' }, h('button', { class: 'btn btn--sm btn--danger-ghost', type: 'button', onClick: () => { item.totp = null; draw(); } }, icon('trash', 14), 'Remove authenticator')));
        return;
      }
      const input = h('input', { class: 'input input--mono', type: 'text', placeholder: 'Setup key or otpauth:// link', 'aria-label': 'Setup key or otpauth link', autocomplete: 'off', spellcheck: false });
      const add = () => fromText(input.value);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
      input.addEventListener('paste', () => setTimeout(() => { if (/^otpauth:/i.test(input.value.trim())) add(); }, 0));
      const file = h('input', { type: 'file', accept: 'image/*', hidden: true, onChange: async (e) => {
        const f = e.target.files[0]; if (!f) return;
        try { const v = await VL.scanner.scanFile(f); if (!v) throw new Error('No QR code found in that image.'); fromText(v); } catch (er) { showErr(er.message); }
        file.value = '';
      } });
      wrap.append(
        h('div', { class: 'input-wrap' }, input, h('div', { class: 'input-adorn' }, h('button', { class: 'btn btn--sm', type: 'button', onClick: add }, 'Add'))),
        h('div', { class: 'btn-row' },
          h('button', { class: 'btn btn--sm', type: 'button', onClick: () => file.click() }, icon('image', 14), 'Scan QR image'),
          VL.scanner.supported() ? h('button', { class: 'btn btn--sm', type: 'button', onClick: () => cameraDialog(fromText) }, icon('camera', 14), 'Use camera') : null, file),
        h('p', { class: 'field__hint' }, 'In the service’s two-factor setup, choose “can’t scan the QR code” to get the setup key, or paste the full otpauth:// link.'));
    }
    draw();
    return wrap;
  }

  /** A code display for unsaved items: computes directly instead of relying on the vault lookup. */
  function previewCode(item) {
    const code = h('span', { class: 'totp__code' }, '••• •••');
    const secs = h('span', { class: 'ring__secs' }, '');
    const r = C.ring();
    const bar = r.querySelector('[data-ringbar]');
    const root = h('span', { class: 'totp totp--detail' }, code, r);
    let stop = false;
    async function tick() {
      if (stop || !root.isConnected && root._seen) { stop = true; return; }
      if (root.isConnected) root._seen = true;
      const t = item.totp;
      if (!t) return;
      const period = t.period || 30;
      const rem = VL.totp.remaining(period);
      try { code.textContent = VL.totp.formatCode(await VL.totp.generate(t)); } catch (e) { code.textContent = 'Error'; }
      r.querySelector('[data-secs]').textContent = String(Math.ceil(rem));
      bar.style.strokeDashoffset = String(100 * (1 - rem / period));
      root.classList.toggle('is-low', rem <= 5);
      setTimeout(tick, 500);
    }
    tick();
    return root;
  }

  function cameraDialog(onResult) {
    const video = h('video', { class: 'camera', playsinline: true, muted: true });
    let stop = null;
    const msg = h('p', { class: 'field__hint' }, 'Point the camera at the QR code shown by the service.');
    const m = VL.ui.modal({ title: 'Scan QR code', size: 'sm', body: h('div', { class: 'stack' }, video, msg), onClose: () => { if (stop) stop(); } });
    VL.scanner.startCamera(video, (value) => { m.close(); onResult(value); }).then((s) => { stop = s; if (m.closed) s(); })
      .catch((e) => { msg.textContent = e.message || 'Could not open the camera.'; msg.classList.add('is-error'); });
  }

  /* ---------- passkey creation ---------- */
  function passkeyEditor(item, showErr) {
    const box = h('section', { class: 'card card--pad stack' }, h('h3', { class: 'card__h' }, icon('fingerprint', 16), 'Passkey'));
    function draw() {
      const body = h('div', { class: 'stack' });
      if (item.passkey) {
        const pk = item.passkey;
        const fp = h('span', { class: 'mono' }, '…');
        VL.passkeys.fingerprint(pk).then((v) => { fp.textContent = v; });
        body.append(h('div', { class: 'banner banner--ok' }, icon('shieldCheck', 18), h('span', null, 'Passkey ready for ', h('b', null, pk.rpId), ' · key ', fp)),
          h('button', { class: 'btn btn--sm btn--danger-ghost', type: 'button', onClick: () => { item.passkey = null; draw(); } }, icon('refresh', 14), 'Discard and create a new one'));
      } else {
        const rp = h('input', { class: 'input', type: 'text', id: 'pk-rp', placeholder: 'example.com', autocomplete: 'off', spellcheck: false, inputmode: 'url' });
        const user = h('input', { class: 'input', type: 'text', id: 'pk-user', placeholder: 'you@example.com', autocomplete: 'off', spellcheck: false });
        const disp = h('input', { class: 'input', type: 'text', id: 'pk-disp', placeholder: 'Optional', autocomplete: 'off' });
        const btn = h('button', { class: 'btn btn--primary', type: 'button', onClick: async () => {
          showErr('');
          btn.disabled = true;
          try {
            item.passkey = await VL.passkeys.createStoredPasskey({ rpId: rp.value, username: user.value.trim(), displayName: disp.value.trim() });
            item.username = item.passkey.username;
            if (!item.title) { item.title = item.passkey.rpId; const t = document.getElementById('f-title'); if (t) { t.value = item.title; t.dispatchEvent(new Event('input')); } }
            draw();
          } catch (e) { showErr(e.message); btn.disabled = false; }
        } }, icon('fingerprint', 16), 'Create passkey');
        body.append(
          C.field('Website', rp, 'The domain that issued the passkey, e.g. github.com', 'pk-rp'),
          C.field('Username or email', user, null, 'pk-user'), C.field('Display name', disp, null, 'pk-disp'),
          h('div', { class: 'btn-row' }, btn),
          h('p', { class: 'field__hint' }, 'Generates a new ECDSA P-256 key pair in your browser. The private key is encrypted in your vault and never leaves it.'));
      }
      box.replaceChildren(h('h3', { class: 'card__h' }, icon('fingerprint', 16), 'Passkey'), body);
    }
    draw();
    return box;
  }

  VL.views.editor = { render };
})(globalThis);

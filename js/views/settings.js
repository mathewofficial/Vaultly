/* Vaultly — settings page */
(function (g) {
  'use strict';
  const VL = (g.VL = g.VL || {});
  VL.views = VL.views || {};
  const { h, cx, icon } = VL.ui;
  const C = VL.comp;

  const ACCENTS = [['blue', '#3b6cf6'], ['violet', '#7c5cf5'], ['green', '#12a36b'], ['orange', '#e8730c'], ['rose', '#e0386b'], ['teal', '#0e9fb5']];

  const fail = (e) => VL.ui.toast(e && e.message ? e.message : 'Something went wrong', { type: 'error', icon: 'alert', duration: 5000 });
  const guard = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { fail(e); } };

  function card(title, sub, ...kids) {
    return h('section', { class: 'card card--pad stack set' }, h('div', null, h('h2', { class: 'set__title' }, title), sub ? h('p', { class: 'set__sub' }, sub) : null), ...kids);
  }
  function row(label, hint, control) {
    return h('div', { class: 'set-row' }, h('div', { class: 'set-row__text' }, h('b', null, label), hint ? h('span', null, hint) : null), h('div', { class: 'set-row__ctl' }, control));
  }
  function select(options, value, onChange, label) {
    const s = h('select', { class: 'select select--auto', 'aria-label': label, value: String(value), onChange: () => onChange(s.value) },
      options.map((o) => h('option', { value: String(o[0]) }, o[1])));
    return s;
  }
  const askPassword = (title, message) => VL.ui.promptDialog({
    title, message, type: 'password', label: 'Master password', confirmText: 'Continue',
    validate: async (v) => ((await VL.vault.verifyMasterPassword(v)) ? '' : 'Incorrect master password.'),
  });

  /* ---------- dialogs ---------- */
  function changePassword(app) {
    const err = h('div', { class: 'banner banner--bad', role: 'alert', hidden: true });
    const cur = C.passwordInput({ id: 'cp-cur', autocomplete: 'current-password', autofocus: true });
    const meter = C.strengthMeter();
    const nw = C.passwordInput({ id: 'cp-new', autocomplete: 'new-password', onInput: (v) => meter.set(v) });
    const nw2 = h('input', { class: 'input input--mono', id: 'cp-new2', type: 'password', autocomplete: 'new-password' });
    const submit = h('button', { class: 'btn btn--primary', type: 'submit' }, 'Change password');
    const m = VL.ui.modal({
      title: 'Change master password', size: 'sm',
      body: h('form', { class: 'stack', novalidate: true, onSubmit: async (e) => {
        e.preventDefault(); err.hidden = true;
        if (nw.input.value !== nw2.value) { err.textContent = 'The new passwords do not match.'; err.hidden = false; return; }
        submit.disabled = true;
        try {
          await VL.vault.changeMasterPassword(cur.input.value, nw.input.value);
          m.close(); VL.ui.toast('Master password changed', { icon: 'check' }); app.refresh();
        } catch (ex) { err.textContent = ex.message; err.hidden = false; submit.disabled = false; }
      } }, err,
      h('p', { class: 'field__hint' }, 'Your Recovery Code stays the same. Device passkeys will need to be added again.'),
      C.field('Current master password', cur.el, null, 'cp-cur'), C.field('New master password', [nw.el, meter.el], null, 'cp-new'), C.field('Confirm new password', nw2, null, 'cp-new2'),
      h('div', { class: 'modal__foot modal__foot--inline' }, h('button', { class: 'btn', type: 'button', onClick: () => m.close() }, 'Cancel'), submit)),
    });
  }

  /** Verify the master password, mint a new Recovery Code, and make the user save it. */
  async function newRecoveryCode(app, opts) {
    opts = opts || {};
    const pw = await askPassword(opts.title || 'New Recovery Code', 'Enter your master password. Your old Recovery Code will stop working.');
    if (pw == null) return;
    let code;
    try { code = await VL.vault.regenerateRecoveryCode(); } catch (e) { fail(e); return; }
    const email = VL.vault.current().email;
    const done = h('button', { class: 'btn btn--primary', type: 'button', disabled: true }, 'Done');
    const ack = h('input', { type: 'checkbox', onChange: () => { done.disabled = !ack.checked; } });
    let confirmed = false;
    const m = VL.ui.modal({
      title: 'Your new Recovery Code', size: 'md', dismissible: false,
      body: h('div', { class: 'stack' },
        h('p', { class: 'modal__text' }, 'Save this somewhere safe. It is shown only once and is the only way back in if you forget your master password.'),
        h('div', { class: 'secretkey' }, h('div', { class: 'secretkey__label' }, 'Recovery Code'), h('div', { class: 'secretkey__value', 'data-testid': 'recovery-code' }, C.colorize(code)),
          h('div', { class: 'btn-row btn-row--center' },
            h('button', { class: 'btn btn--sm', type: 'button', onClick: () => VL.ui.copy(code, 'Recovery Code copied') }, icon('copy', 14), 'Copy'),
            h('button', { class: 'btn btn--sm', type: 'button', onClick: () => VL.ui.printNode(C.recoveryKit(email, code)) }, icon('printer', 14), 'Print'),
            h('button', { class: 'btn btn--sm', type: 'button', onClick: () => VL.ui.download('Vaultly-Recovery-Kit.html', C.recoveryKitHtml(email, code), 'text/html') }, icon('download', 14), 'Download'))),
        h('label', { class: 'check check--block' }, ack, h('span', null, 'I’ve saved my new Recovery Code.'))),
      footer: [done],
      onClose: () => { if (confirmed) app.refresh(); },
    });
    done.addEventListener('click', guard(async () => { await VL.vault.confirmRecoveryCode(); confirmed = true; m.close(); VL.ui.toast('Recovery Code saved', { icon: 'check' }); }));
  }

  async function addPasskey(app) {
    const sup = VL.passkeys.deviceSupport();
    if (!sup.ok) { VL.ui.toast(sup.reason, { type: 'error', icon: 'alert', duration: 6000 }); return; }
    const label = await VL.ui.promptDialog({ title: 'Add a passkey', message: 'Name this passkey so you can recognise it later. Your device will ask you to verify with biometrics, PIN or a security key.', label: 'Name', value: navigator.platform || 'This device', confirmText: 'Continue' });
    if (label == null) return;
    try { await VL.vault.addDevicePasskey(label.trim() || 'This device'); VL.ui.toast('Passkey added. You can now unlock with it on this device.', { icon: 'check' }); app.refresh(); }
    catch (e) { VL.ui.toast(e.name === 'NotAllowedError' ? 'Passkey setup was cancelled' : e.message, { type: 'error', icon: 'alert', duration: 6000 }); }
  }

  function importDialog(app) {
    const err = h('div', { class: 'banner banner--bad', role: 'alert', hidden: true });
    const showErr = (m) => { err.textContent = m || ''; err.hidden = !m; };
    const file = h('input', { type: 'file', accept: '.csv,.json,.1pux,.zip,text/csv,application/json', class: 'input', id: 'im-file' });
    const preview = h('div', { class: 'stack' });
    const vaultSel = h('select', { class: 'select', id: 'im-vault', 'aria-label': 'Import into' }, VL.vault.vaults().map((v) => h('option', { value: v.id }, v.name)));
    const go = h('button', { class: 'btn btn--primary', type: 'button', disabled: true }, 'Import');
    let result = null;

    file.addEventListener('change', async () => {
      showErr(''); preview.replaceChildren(); result = null; go.disabled = true; go.textContent = 'Import';
      const f = file.files[0];
      if (!f) return;
      try {
        const r = await VL.importers.parseFile(f);
        const { fresh, dupes } = VL.importers.splitDuplicates(r.items, VL.vault.items());
        result = { fresh, r };
        const count = (t) => fresh.filter((i) => i.type === t).length;
        const bits = [count('login') + ' login' + (count('login') === 1 ? '' : 's')];
        if (count('passkey')) bits.push(count('passkey') + ' passkey' + (count('passkey') === 1 ? '' : 's'));
        if (count('note')) bits.push(count('note') + ' note' + (count('note') === 1 ? '' : 's'));
        const withCode = fresh.filter((i) => i.totp).length;
        preview.append(
          h('div', { class: cx('banner', fresh.length ? 'banner--ok' : 'banner--warn') }, icon(fresh.length ? 'shieldCheck' : 'alert', 18), h('span', null, (fresh.length ? 'Ready to import from ' + r.label + ': ' + bits.join(', ') : 'Nothing new to import') + (withCode ? ' (' + withCode + ' with authenticator codes)' : '') + '.')),
          dupes.length ? h('p', { class: 'field__hint' }, dupes.length + ' item' + (dupes.length === 1 ? ' is' : 's are') + ' already in your vault and will be skipped.') : null,
          r.skipped.length ? h('details', { class: 'field__hint' }, h('summary', null, r.skipped.length + ' item' + (r.skipped.length === 1 ? '' : 's') + ' can’t be imported'),
            h('ul', { class: 'guide__list' }, r.skipped.slice(0, 30).map((x) => h('li', null, h('b', null, x.title), ': ', x.reason)), r.skipped.length > 30 ? h('li', null, '…and ' + (r.skipped.length - 30) + ' more') : null)) : null,
          fresh.length ? C.field('Import into', vaultSel, null, 'im-vault') : null);
        go.disabled = !fresh.length;
        go.textContent = fresh.length ? 'Import ' + fresh.length + ' item' + (fresh.length === 1 ? '' : 's') : 'Import';
      } catch (e) { showErr(e.message); }
    });

    go.addEventListener('click', async () => {
      if (!result) return;
      go.disabled = true; go.textContent = 'Importing…';
      try {
        const n = await VL.vault.importLogins(result.fresh, vaultSel.value);
        m.close(); VL.ui.toast('Imported ' + n + ' item' + (n === 1 ? '' : 's'), { icon: 'check' }); app.refresh();
        if (VL.views.backup && !VL.views.backup.lastBackup()) setTimeout(() => VL.ui.toast('Tip: download a backup now (Settings → Backup & restore)', { icon: 'info', duration: 6000 }), 1200);
      } catch (e) { showErr(e.message); go.disabled = false; go.textContent = 'Try again'; }
    });

    const m = VL.ui.modal({ title: 'Import from another password manager', size: 'md', body: h('div', { class: 'stack' },
      h('p', { class: 'modal__text' }, 'Choose the file you exported: 1Password (.1pux or .csv), Bitwarden (.json, unencrypted, includes passkeys), or a .csv from Chrome, Firefox, LastPass, Dashlane and others. The file is read on this device only.'),
      h('div', { class: 'banner banner--info' }, icon('info', 18), h('span', null, 'Passkeys from Chrome, Google Password Manager and iCloud Keychain can’t be exported by those apps. Save a new passkey on each site instead (the Vaultly extension makes that quick).')),
      err, C.field('Export file', file, 'Delete the file afterwards. It contains your passwords unencrypted.', 'im-file'), preview),
      footer: [h('button', { class: 'btn', type: 'button', onClick: () => m.close() }, 'Cancel'), go] });
  }

  async function exportCsv() {
    const ok = await VL.ui.confirmDialog({ title: 'Export unencrypted CSV?', message: 'The file will contain all your passwords and one-time password secrets in plain text. Anyone who gets it can read them. Delete it as soon as you’re done. For safekeeping, use “Download encrypted backup” instead.', confirmText: 'Export anyway', danger: true });
    if (!ok) return;
    VL.ui.download('vaultly-export.csv', VL.csv.fromItems(VL.vault.items()), 'text/csv');
  }

  async function deleteAccount(app) {
    const acc = VL.vault.current();
    const typed = await VL.ui.promptDialog({ title: 'Delete account', message: 'This permanently erases “' + acc.email + '” and everything in it from the cloud. Download a backup first if you might want it later. Type DELETE to continue.', label: 'Confirmation', confirmText: 'Continue', danger: true,
      validate: (v) => (v.trim() === 'DELETE' ? '' : 'Type DELETE in capitals.') });
    if (typed == null) return;
    const pw = await askPassword('Confirm with your password', 'Enter your master password to delete the account.');
    if (pw == null) return;
    try { await VL.vault.deleteAccount(); app.boot({ notice: 'Your account was deleted.' }); } catch (e) { fail(e); }
  }

  /* ---------- page ---------- */
  function page(app) {
    const acc = VL.vault.current();
    const P = VL.prefs;
    const applyTheme = (t) => { P.set('theme', t); document.documentElement.setAttribute('data-theme', t); };
    const applyAccent = (a) => { P.set('accent', a); document.documentElement.setAttribute('data-accent', a); };
    const sup = VL.passkeys.deviceSupport();
    const rec = VL.vault.recoveryStatus();
    const sync = VL.vault.syncStatus();
    const B = VL.views.backup;

    const passkeyList = VL.vault.devicePasskeys().map((p) => h('div', { class: 'pk-row' },
      h('span', { class: 'pk-row__icon' }, icon('fingerprint', 18)),
      h('div', { class: 'pk-row__text' }, h('b', null, p.label), h('span', null, 'Added ' + VL.util.fmtDate(p.created))),
      h('button', { class: 'btn btn--sm btn--danger-ghost', type: 'button', onClick: async () => {
        if (await VL.ui.confirmDialog({ title: 'Remove passkey?', message: 'You will no longer be able to unlock with “' + p.label + '” on this device. Your master password still works.', confirmText: 'Remove', danger: true })) { VL.vault.removeDevicePasskey(p.id); app.refresh(); }
      } }, 'Remove')));

    const syncText = sync.state === 'ok' ? 'Synced' + (sync.last ? ' ' + VL.util.timeAgo(sync.last) : '') : sync.state === 'offline' ? 'Offline: changes can’t be saved' : sync.state === 'expired' ? 'Session expired' : 'Sync problem' + (sync.message ? ': ' + sync.message : '');

    return h('div', { class: 'page__inner' },
      h('header', { class: 'page__head' }, h('div', null, h('h1', { class: 'page__title' }, 'Settings'), h('p', { class: 'page__sub' }, acc.email))),

      card('Account', null,
        h('div', { class: 'acct-chip' }, h('span', { class: 'acct-avatar acct-avatar--lg', style: { background: acc.color } }, VL.util.initials(acc.name)), h('div', null, h('b', null, acc.email), h('span', null, 'Your vault is stored encrypted in the cloud'))),
        row('Sync', syncText, h('button', { class: 'btn btn--sm', type: 'button', onClick: guard(async () => { const r = await VL.vault.syncNow(); VL.ui.toast(r.error ? 'Sync failed: ' + r.error.message : 'Up to date', { icon: r.error ? 'alert' : 'check', type: r.error ? 'error' : undefined }); app.refresh(); }) }, icon('refresh', 14), 'Sync now'))),

      card('Backup & restore', 'The safest habit: keep a recent encrypted backup file. It is useless to anyone without your master password or Recovery Code.',
        h('div', { class: cx('banner', B.isStale() ? 'banner--warn' : 'banner--ok') }, icon(B.isStale() ? 'alert' : 'shieldCheck', 18), h('span', null, B.describe() + (B.isStale() ? ' · time for a new one' : ''))),
        row('Download encrypted backup (JSON)', 'Everything in your vault, still encrypted.', h('button', { class: 'btn btn--primary btn--sm', type: 'button', onClick: () => B.download(app) }, icon('download', 14), 'Download')),
        row('Restore from backup', 'Merge a backup file into this vault. Also opens files from the old local version.', h('button', { class: 'btn btn--sm', type: 'button', onClick: () => B.restoreDialog(app) }, icon('upload', 14), 'Restore…')),
        row('Not sure how?', 'A short guided walkthrough.', h('button', { class: 'btn btn--sm', type: 'button', onClick: () => app.go('help') }, icon('info', 14), 'Open Help'))),

      card('Security', 'Your master password and Recovery Code protect everything.',
        row('Master password', 'Change the password used to unlock this vault.', h('button', { class: 'btn btn--sm', type: 'button', onClick: () => changePassword(app) }, 'Change…')),
        row('Recovery Code', !rec.hasCode ? 'No Recovery Code on file.' : rec.confirmed ? 'Saved. It lets you reset a forgotten master password.' : 'Not saved yet. Without it a forgotten password can’t be reset.',
          h('button', { class: cx('btn btn--sm', !rec.confirmed && 'btn--primary'), type: 'button', onClick: () => newRecoveryCode(app) }, icon('key', 14), rec.confirmed ? 'Generate new…' : 'Save one now…')),
        row('Auto-lock', 'Sign out of this device after a period of inactivity.', select([[0, 'Never'], [1, '1 minute'], [5, '5 minutes'], [15, '15 minutes'], [30, '30 minutes'], [60, '1 hour']], P.get('autolockMin'), (v) => { P.set('autolockMin', Number(v)); app.resetIdle(); }, 'Auto-lock')),
        row('Lock when tab is hidden', 'Lock as soon as you switch away.', C.switchEl(P.get('lockOnHide'), (v) => P.set('lockOnHide', v), 'Lock when hidden').querySelector('.switch')),
        row('Clear clipboard', 'Wipe copied passwords after a delay.', select([[0, 'Never'], [15, '15 seconds'], [30, '30 seconds'], [60, '1 minute'], [120, '2 minutes']], P.get('clipboardClearSec'), (v) => P.set('clipboardClearSec', Number(v)), 'Clipboard clear delay'))),

      card('Passkey unlock (this device)', 'Unlock with Touch ID, Windows Hello, Face ID or a security key instead of typing your master password.',
        sup.ok ? null : h('div', { class: 'banner banner--warn' }, icon('alert', 18), h('span', null, sup.reason)),
        passkeyList.length ? h('div', { class: 'stack stack--tight' }, passkeyList) : null,
        h('div', { class: 'btn-row' }, h('button', { class: 'btn', type: 'button', disabled: !sup.ok, onClick: () => addPasskey(app) }, icon('fingerprint', 16), passkeyList.length ? 'Add another passkey' : 'Add a passkey')),
        h('p', { class: 'field__hint' }, 'Uses the WebAuthn PRF extension. Passkeys are per device, and your master password always works as a fallback.')),

      card('Appearance', null,
        row('Theme', null, C.segmented([{ value: 'auto', label: 'Auto', icon: 'laptop' }, { value: 'light', label: 'Light', icon: 'sun' }, { value: 'dark', label: 'Dark', icon: 'moon' }], P.get('theme'), applyTheme, 'Theme')),
        row('Accent colour', null, h('div', { class: 'swatches', role: 'group', 'aria-label': 'Accent colour' }, ACCENTS.map(([k, c]) => {
          const b = h('button', { type: 'button', class: 'swatch', style: { '--c': c }, title: k, 'aria-label': k, 'aria-pressed': String(P.get('accent') === k), onClick: () => { applyAccent(k); b.parentNode.querySelectorAll('.swatch').forEach((x) => x.setAttribute('aria-pressed', 'false')); b.setAttribute('aria-pressed', 'true'); } });
          return b;
        }))),
        row('Website logos', 'Show each site’s logo instead of letters. This asks DuckDuckGo’s icon service for the logo of each site’s domain (nothing else), so turn it off if you’d rather not share which sites you use.', C.switchEl(P.get('siteIcons'), (v) => { P.set('siteIcons', v); app.refresh(); }, 'Website logos').querySelector('.switch')),
        row('Product tour', 'Replay the quick walkthrough.', h('button', { class: 'btn btn--sm', type: 'button', onClick: () => VL.tour.start(app) }, icon('info', 14), 'Start tour'))),

      card('Import & export', null,
        row('Import from another password manager', '1Password, Bitwarden (with passkeys), Chrome, Firefox, LastPass and more.', h('button', { class: 'btn btn--sm', type: 'button', onClick: () => importDialog(app) }, icon('upload', 14), 'Import…')),
        row('Export to CSV', 'Plain-text export of every item. Handle with care.', h('button', { class: 'btn btn--sm', type: 'button', onClick: exportCsv }, icon('download', 14), 'Export…'))),

      card('Danger zone', null,
        row('Sign out', 'Lock the vault and sign out of this device.', h('button', { class: 'btn btn--sm', type: 'button', onClick: () => app.lock() }, icon('lock', 14), 'Sign out')),
        row('Delete account', 'Erase this account and all its data from the cloud.', h('button', { class: 'btn btn--sm btn--danger', type: 'button', onClick: () => deleteAccount(app) }, icon('trash', 14), 'Delete…'))));
  }

  VL.views.settings = { page, newRecoveryCode, askPassword };
})(globalThis);

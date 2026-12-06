/* Vaultly — backup helpers shared by Settings, Help, the tour and the reminder banner */
(function (g) {
  'use strict';
  const VL = (g.VL = g.VL || {});
  VL.views = VL.views || {};
  const { h, cx, icon } = VL.ui;
  const C = VL.comp;

  const STALE_DAYS = 30;

  function daysSince(ts) { return ts ? Math.floor((Date.now() - ts) / 86400000) : Infinity; }
  function lastBackup() { const m = VL.vault.meta(); return m ? m.lastBackup : null; }
  const isStale = () => daysSince(lastBackup()) >= STALE_DAYS;
  const describe = () => { const t = lastBackup(); return t ? 'Last backup ' + VL.util.timeAgo(t) + ' (' + VL.util.fmtDate(t) + ')' : 'You haven’t downloaded a backup yet'; };

  /** Download the encrypted backup (.json) and remember when. */
  async function download(app) {
    try {
      const b = await VL.vault.exportBackup();
      const day = new Date().toISOString().slice(0, 10);
      VL.ui.download('vaultly-backup-' + day + '.json', JSON.stringify(b, null, 2), 'application/json');
      await VL.vault.markBackedUp();
      VL.ui.toast('Encrypted backup downloaded', { icon: 'check' });
      if (app) app.refresh();
      return true;
    } catch (e) {
      VL.ui.toast('Backup failed: ' + e.message, { type: 'error', icon: 'alert', duration: 5000 });
      return false;
    }
  }

  /** Restore dialog: read a .json backup (new or old format), ask for the right credentials, merge it in. */
  function restoreDialog(app) {
    let parsed = null;
    const err = h('div', { class: 'banner banner--bad', role: 'alert', hidden: true });
    const showErr = (m) => { err.textContent = m || ''; err.hidden = !m; };
    const info = h('div', { class: 'field__hint' }, 'Choose a vaultly-backup-….json file.');
    const credBox = h('div', { class: 'stack' });
    const file = h('input', { type: 'file', accept: '.json,application/json', class: 'input', id: 'rs-file' });
    const go = h('button', { class: 'btn btn--primary', type: 'button', disabled: true }, icon('upload', 16), 'Restore');
    let mode = 'password';

    function drawCreds() {
      credBox.replaceChildren();
      if (!parsed) return;
      if (parsed.version === 2) {
        const pw = C.passwordInput({ id: 'rs-pw', autocomplete: 'off', placeholder: 'Master password at the time of the backup' });
        const rc = h('input', { class: 'input input--mono', id: 'rs-rc', type: 'text', placeholder: 'R1-XXXXXX-XXXXX-XXXXX-XXXXX-XXXXX', autocomplete: 'off', spellcheck: false });
        const seg = C.segmented([{ value: 'password', label: 'Master password' }, { value: 'recovery', label: 'Recovery Code' }], mode, (v) => { mode = v; drawCreds(); }, 'Unlock backup with');
        credBox.append(seg, mode === 'password'
          ? C.field('Master password', pw.el, 'The password you had when you downloaded this file (it may differ from your current one).', 'rs-pw')
          : C.field('Recovery Code', rc, 'The Recovery Code from that time.', 'rs-rc'));
        credBox._get = () => (mode === 'password' ? { password: pw.input.value } : { recoveryCode: rc.value });
      } else {
        const pw = C.passwordInput({ id: 'rs-pw', autocomplete: 'off', placeholder: 'Old master password' });
        const sk = h('input', { class: 'input input--mono', id: 'rs-sk', type: 'text', placeholder: 'V1-XXXXXX-XXXXX-XXXXX-XXXXX-XXXXX', autocomplete: 'off', spellcheck: false });
        credBox.append(h('div', { class: 'banner banner--info' }, icon('info', 18), h('span', null, 'This file comes from the old, local-only version of Vaultly. It needs the old master password and the Secret Key from your old Emergency Kit.')),
          C.field('Old master password', pw.el, null, 'rs-pw'), C.field('Secret Key', sk, null, 'rs-sk'));
        credBox._get = () => ({ password: pw.input.value, secretKey: sk.value });
      }
    }

    file.addEventListener('change', async () => {
      showErr(''); parsed = null; go.disabled = true;
      const f = file.files[0];
      if (!f) { info.textContent = ''; drawCreds(); return; }
      try {
        const obj = JSON.parse(await f.text());
        if (obj.format !== 'vaultly-backup' || !Array.isArray(obj.records)) throw new Error('That file is not a Vaultly backup.');
        parsed = obj;
        const n = obj.records.filter((r) => r.kind === 'item').length;
        info.textContent = (obj.version === 2 ? 'Backup of ' + obj.email : 'Old local backup of ' + (obj.account && obj.account.email || 'an account')) + ' · ' + n + ' item' + (n === 1 ? '' : 's') + (obj.exportedAt ? ' · ' + VL.util.fmtDate(Date.parse(obj.exportedAt)) : '');
        go.disabled = false;
      } catch (e) { info.textContent = ''; showErr(e instanceof SyntaxError ? 'That file isn’t valid JSON.' : e.message); }
      drawCreds();
    });

    go.addEventListener('click', async () => {
      showErr('');
      go.disabled = true; go.classList.add('is-busy');
      try {
        const data = await VL.vault.readBackup(parsed, credBox._get ? credBox._get() : {});
        const r = await VL.vault.applyImport(data);
        m.close();
        const bits = [r.added + ' added'];
        if (r.updated) bits.push(r.updated + ' updated');
        if (r.same) bits.push(r.same + ' already up to date');
        if (data.skipped) bits.push(data.skipped + ' couldn’t be read');
        VL.ui.toast('Restored: ' + bits.join(', '), { icon: 'check', duration: 5000 });
        app.refresh();
      } catch (e) { showErr(e.message); go.disabled = false; go.classList.remove('is-busy'); }
    });

    const m = VL.ui.modal({
      title: 'Restore from backup', size: 'md',
      body: h('div', { class: 'stack' },
        h('p', { class: 'modal__text' }, 'Items from the file are merged into your vault. Nothing is deleted, and items you already have are only replaced if the backup’s copy is newer.'),
        err, C.field('Backup file', [file, info], null, 'rs-file'), credBox),
      footer: [h('button', { class: 'btn', type: 'button', onClick: () => m.close() }, 'Cancel'), go],
    });
    return m;
  }

  VL.views.backup = { download, restoreDialog, isStale, describe, daysSince, lastBackup, STALE_DAYS };
})(globalThis);

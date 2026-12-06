/* Vaultly — account screens: sign in, sign up, confirm email, Recovery Code, forgot / reset password */
(function (g) {
  'use strict';
  const VL = (g.VL = g.VL || {});
  VL.views = VL.views || {};
  const { h, cx, icon, fill } = VL.ui;
  const C = VL.comp;

  function shell(children, wide) {
    return h('main', { class: 'auth' },
      h('div', { class: 'auth__bg', 'aria-hidden': 'true' }),
      h('div', { class: cx('auth__card', wide && 'auth__card--wide') },
        h('div', { class: 'auth__brand' }, VL.ui.brandMark(34), h('span', null, 'Vaultly')), children),
      h('p', { class: 'auth__foot' }, 'End-to-end encrypted · your master password never leaves this device'));
  }
  const errorBox = () => h('div', { class: 'banner banner--bad', role: 'alert', hidden: true });
  const setErr = (box, m) => { box.textContent = m || ''; box.hidden = !m; };
  function busy(btn, on, label) {
    btn.disabled = on;
    btn.classList.toggle('is-busy', on);
    if (label && btn.lastChild) btn.lastChild.textContent = on ? label : btn.dataset.label;
  }
  const emailInput = (id, value) => h('input', { class: 'input', id, type: 'email', autocomplete: 'username', value: value || '', placeholder: 'you@example.com', spellcheck: false, autocapitalize: 'off', inputmode: 'email' });

  /* ---------- sign in ---------- */
  function signIn(app, opts) {
    opts = opts || {};
    const err = errorBox();
    const email = emailInput('si-email', opts.email || VL.device.getEmail());
    const pw = C.passwordInput({ id: 'si-pw', autocomplete: 'current-password', placeholder: 'Master password' });
    const submit = h('button', { class: 'btn btn--primary btn--block', type: 'submit', 'data-label': 'Unlock' }, icon('unlock', 16), 'Unlock');
    const pkSlot = h('div');

    function drawPasskey() {
      const has = VL.device.getPasskeys(email.value.trim()).length > 0;
      fill(pkSlot, has ? h('button', { class: 'btn btn--block', type: 'button', onClick: async () => {
        setErr(err, '');
        try { app.afterSignIn(await VL.vault.unlockWithPasskey(email.value)); }
        catch (ex) { setErr(err, ex.name === 'NotAllowedError' ? 'Passkey sign-in was cancelled.' : ex.message); }
      } }, icon('fingerprint', 16), 'Unlock with passkey') : null);
    }
    email.addEventListener('input', VL.util.debounce(drawPasskey, 150));
    drawPasskey();

    async function go(e) {
      e.preventDefault();
      setErr(err, '');
      busy(submit, true, 'Unlocking…');
      try { app.afterSignIn(await VL.vault.signIn(email.value, pw.input.value)); } catch (ex) {
        setErr(err, ex.message);
        busy(submit, false);
        if (ex.code === 'EMAIL_NOT_CONFIRMED') { /* keep fields */ } else if (ex.code === 'BAD_EMAIL') email.focus(); else { pw.input.select(); }
      }
    }

    const root = shell([
      h('h1', { class: 'auth__title' }, 'Welcome back'),
      opts.notice ? h('div', { class: 'banner banner--ok' }, icon('check', 18), h('span', null, opts.notice)) : null,
      h('form', { class: 'stack', onSubmit: go, novalidate: true },
        err, C.field('Email', email, null, 'si-email'), C.field('Master password', pw.el, null, 'si-pw'), submit),
      pkSlot,
      h('div', { class: 'auth__links' },
        h('button', { class: 'link', type: 'button', onClick: () => app.showForgot(email.value) }, 'Forgot master password?'),
        h('span', { 'aria-hidden': 'true' }, '·'),
        h('button', { class: 'link', type: 'button', onClick: () => app.showSignUp(email.value) }, 'Create account')),
    ]);
    setTimeout(() => (email.value ? pw.input : email).focus(), 30);
    return root;
  }

  /* ---------- sign up ---------- */
  function signUp(app, prefill) {
    const err = errorBox();
    const email = emailInput('su-email', prefill);
    email.setAttribute('autofocus', '');
    const meter = C.strengthMeter();
    const confirm = h('input', { class: 'input input--mono', id: 'su-pw2', type: 'password', autocomplete: 'new-password', placeholder: 'Repeat master password' });
    const pw = C.passwordInput({
      id: 'su-pw', autocomplete: 'new-password', placeholder: 'At least 10 characters', onInput: (v) => meter.set(v),
      extra: h('button', { class: 'icon-btn icon-btn--sm', type: 'button', title: 'Suggest a passphrase', 'aria-label': 'Suggest a passphrase', onClick: () => { const p = VL.generator.passphrase({ words: 5, separator: '-', capitalize: true, number: true }).value; pw.input.value = p; pw.input.type = 'text'; meter.set(p); confirm.value = p; } }, icon('dice', 16)),
    });
    const ack = h('input', { type: 'checkbox' });
    const submit = h('button', { class: 'btn btn--primary btn--block', type: 'submit', 'data-label': 'Create account' }, icon('shield', 16), 'Create account');

    async function go(e) {
      e.preventDefault();
      setErr(err, '');
      if (pw.input.value !== confirm.value) { setErr(err, 'The two passwords do not match.'); confirm.focus(); return; }
      if (!ack.checked) { setErr(err, 'Please tick the box to confirm you understand how recovery works.'); return; }
      busy(submit, true, 'Creating account…');
      try {
        const r = await VL.vault.signUp(email.value, pw.input.value);
        if (r.needsConfirm) { app.showConfirm(email.value.trim().toLowerCase()); return; }
        app.afterSignIn(await VL.vault.signIn(email.value, pw.input.value));
      } catch (ex) { setErr(err, ex.message); busy(submit, false); if (ex.code === 'user_already_exists') app.noteExisting && app.noteExisting(); }
    }

    return shell([
      h('h1', { class: 'auth__title' }, 'Create your account'),
      h('p', { class: 'auth__lead' }, 'Your vault is encrypted on this device before it’s saved to the cloud, so you can sign in from anywhere and nobody else can read it.'),
      h('form', { class: 'stack', onSubmit: go, novalidate: true },
        err, C.field('Email', email, null, 'su-email'),
        C.field('Master password', [pw.el, meter.el], 'Make it long and memorable. It is never sent to us, so we can’t reset it for you.', 'su-pw'),
        C.field('Confirm master password', confirm, null, 'su-pw2'),
        h('label', { class: 'check check--block' }, ack, h('span', null, 'I understand that if I lose both my master password and my Recovery Code, nobody can recover my data.')),
        submit),
      h('div', { class: 'auth__links' }, h('button', { class: 'link', type: 'button', onClick: () => app.boot({ email: email.value }) }, 'I already have an account')),
    ]);
  }

  /* ---------- check your inbox ---------- */
  function confirmEmail(app, email) {
    const msg = h('div', { class: 'field__hint', role: 'status' });
    const resend = h('button', { class: 'btn btn--block', type: 'button', onClick: async () => {
      resend.disabled = true;
      try { await VL.vault.resendConfirmation(email); msg.textContent = 'Sent again. It can take a minute, and check your spam folder.'; msg.classList.remove('is-error'); }
      catch (e) { msg.textContent = e.message; msg.classList.add('is-error'); }
      setTimeout(() => { resend.disabled = false; }, 15000);
    } }, icon('refresh', 16), 'Resend email');
    return shell([
      h('div', { class: 'auth__badge' }, icon('shieldCheck', 22)),
      h('h1', { class: 'auth__title' }, 'Check your inbox'),
      h('p', { class: 'auth__lead' }, 'We sent a confirmation link to ', h('b', null, email), '. Open it, then come back here and sign in with your master password.'),
      h('button', { class: 'btn btn--primary btn--block', type: 'button', onClick: () => app.boot({ email }) }, 'I’ve confirmed — sign in'),
      resend, msg,
    ]);
  }

  /* ---------- Recovery Code (shown once, right after the vault is created) ---------- */
  function recovery(app, code, email) {
    const go = h('button', { class: 'btn btn--primary btn--block', type: 'button', disabled: true, 'data-label': 'Continue' }, 'Continue to my vault');
    const ack = h('input', { type: 'checkbox', onChange: () => { go.disabled = !ack.checked; } });
    go.addEventListener('click', async () => {
      go.disabled = true; go.classList.add('is-busy');
      try { await VL.vault.confirmRecoveryCode(); } catch (e) { /* non-fatal: banner will remind later */ }
      app.onUnlocked({ tour: true });
    });
    return shell([
      h('div', { class: 'auth__badge' }, icon('key', 22)),
      h('h1', { class: 'auth__title' }, 'Save your Recovery Code'),
      h('p', { class: 'auth__lead' }, 'This is the only way back into your vault if you forget your master password. Vaultly can’t show it to you again, so save it now.'),
      h('div', { class: 'secretkey' },
        h('div', { class: 'secretkey__label' }, 'Recovery Code'),
        h('div', { class: 'secretkey__value', 'data-testid': 'recovery-code' }, C.colorize(code)),
        h('div', { class: 'btn-row btn-row--center' },
          h('button', { class: 'btn btn--sm', type: 'button', onClick: () => VL.ui.copy(code, 'Recovery Code copied') }, icon('copy', 14), 'Copy'),
          h('button', { class: 'btn btn--sm', type: 'button', onClick: () => VL.ui.printNode(C.recoveryKit(email, code)) }, icon('printer', 14), 'Print'),
          h('button', { class: 'btn btn--sm', type: 'button', onClick: () => VL.ui.download('Vaultly-Recovery-Kit.html', C.recoveryKitHtml(email, code), 'text/html') }, icon('download', 14), 'Download'))),
      h('label', { class: 'check check--block' }, ack, h('span', null, 'I’ve saved my Recovery Code somewhere safe (not just on this computer).')),
      go,
      h('div', { class: 'auth__links' }, h('button', { class: 'link', type: 'button', onClick: () => app.onUnlocked({ tour: true }) }, 'Skip for now (not recommended)')),
    ], true);
  }

  /* ---------- forgot password ---------- */
  function forgot(app, prefill) {
    const err = errorBox();
    const email = emailInput('fp-email', prefill || VL.device.getEmail());
    const submit = h('button', { class: 'btn btn--primary btn--block', type: 'submit', 'data-label': 'Send reset link' }, icon('key', 16), 'Send reset link');
    const root = shell([]);
    const card = root.querySelector('.auth__card');
    const form = h('form', { class: 'stack', novalidate: true, onSubmit: async (e) => {
      e.preventDefault(); setErr(err, '');
      busy(submit, true, 'Sending…');
      try {
        await VL.vault.requestPasswordReset(email.value);
        fill(card, h('div', { class: 'auth__brand' }, VL.ui.brandMark(34), h('span', null, 'Vaultly')),
          h('div', { class: 'auth__badge' }, icon('check', 22)),
          h('h1', { class: 'auth__title' }, 'Check your inbox'),
          h('p', { class: 'auth__lead' }, 'If an account exists for ', h('b', null, email.value.trim()), ', a reset link is on its way. Open it and have your ', h('b', null, 'Recovery Code'), ' ready.'),
          h('button', { class: 'btn btn--block', type: 'button', onClick: () => app.boot({ email: email.value }) }, 'Back to sign in'));
      } catch (ex) { setErr(err, ex.message); busy(submit, false); }
    } }, err, C.field('Email', email, null, 'fp-email'), submit);
    fill(card, h('div', { class: 'auth__brand' }, VL.ui.brandMark(34), h('span', null, 'Vaultly')),
      h('h1', { class: 'auth__title' }, 'Reset your master password'),
      h('div', { class: 'banner banner--info' }, icon('info', 18), h('span', null, 'Resetting needs your ', h('b', null, 'Recovery Code'), ' — it’s what unlocks your data. Without it, your old data can’t be recovered (you can still start a fresh vault).')),
      form,
      h('div', { class: 'auth__links' }, h('button', { class: 'link', type: 'button', onClick: () => app.boot({ email: email.value }) }, 'Back to sign in')));
    return root;
  }

  /* ---------- choose a new password (arrived from the email link) ---------- */
  function reset(app, tokens) {
    const err = errorBox();
    const rc = h('input', { class: 'input input--mono', id: 'rp-code', type: 'text', placeholder: 'R1-XXXXXX-XXXXX-XXXXX-XXXXX-XXXXX', autocomplete: 'off', spellcheck: false, autofocus: true });
    const meter = C.strengthMeter();
    const confirm = h('input', { class: 'input input--mono', id: 'rp-pw2', type: 'password', autocomplete: 'new-password', placeholder: 'Repeat new master password' });
    const pw = C.passwordInput({ id: 'rp-pw', autocomplete: 'new-password', placeholder: 'At least 10 characters', onInput: (v) => meter.set(v) });
    const submit = h('button', { class: 'btn btn--primary btn--block', type: 'submit', 'data-label': 'Set new password' }, icon('key', 16), 'Set new password');
    return shell([
      h('h1', { class: 'auth__title' }, 'Choose a new master password'),
      h('p', { class: 'auth__lead' }, 'Enter your Recovery Code to reopen your vault, then pick a new master password.'),
      h('form', { class: 'stack', novalidate: true, onSubmit: async (e) => {
        e.preventDefault(); setErr(err, '');
        if (pw.input.value !== confirm.value) { setErr(err, 'The two passwords do not match.'); return; }
        busy(submit, true, 'Re-encrypting…');
        try {
          const email = await VL.vault.completePasswordReset(tokens, rc.value, pw.input.value);
          app.boot({ email, notice: 'Password changed. Sign in with your new master password.' });
        } catch (ex) { setErr(err, ex.message); busy(submit, false); }
      } }, err, C.field('Recovery Code', rc, null, 'rp-code'), C.field('New master password', [pw.el, meter.el], null, 'rp-pw'), C.field('Confirm new password', confirm, null, 'rp-pw2'), submit),
      h('div', { class: 'auth__links' }, h('button', { class: 'link', type: 'button', onClick: async () => {
        const ok = await VL.ui.confirmDialog({ title: 'Erase this vault and start over?', message: 'Without your Recovery Code, the old data can’t be decrypted by anyone. This permanently erases the account and everything stored in it, so you can sign up again with the same email.', confirmText: 'Erase and start over', danger: true });
        if (!ok) return;
        try { await VL.vault.eraseAfterReset(tokens); app.showSignUp(''); VL.ui.toast('Old account erased. Create a new one.', { icon: 'trash' }); }
        catch (ex) { setErr(err, ex.message); }
      } }, 'I don’t have my Recovery Code')),
    ]);
  }

  function fatal(message) {
    return shell([h('h1', { class: 'auth__title' }, 'Can’t start Vaultly'), h('div', { class: 'banner banner--bad' }, icon('alert', 18), h('span', null, message))]);
  }

  VL.views.auth = { signIn, signUp, confirmEmail, recovery, forgot, reset, fatal };
})(globalThis);

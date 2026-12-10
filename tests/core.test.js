// Node tests: crypto, TOTP, generator, passkeys, and the full cloud vault against the mock Supabase backend.
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const { createMockBackend } = require('./mock-backend');

const JS = path.join(__dirname, '..', 'js') + '/';
const store = {};
globalThis.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
for (const f of ['config', 'util', 'crypto', 'totp', 'generator', 'strength', 'passkeys', 'cloud', 'vault', 'watchtower', 'csv', 'importers']) {
  vm.runInThisContext(fs.readFileSync(JS + f + '.js', 'utf8'), { filename: f + '.js' });
}
vm.runInThisContext(fs.readFileSync(path.join(__dirname, '..', 'extension', 'js', 'match.js'), 'utf8'), { filename: 'match.js' });
const VL = globalThis.VL;
VL.config.kdfIterations = 1000; // fast for tests
const BASE = VL.config.supabase.url;
const KEY = VL.config.supabase.key;

let fails = 0;
const ok = (name, cond, extra) => { console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + extra : '')); if (!cond) fails++; };
const rejects = async (p) => { try { await p; return null; } catch (e) { return e; } };
const fresh = (o) => { const m = createMockBackend(Object.assign({ key: KEY }, o)); m.installFetch(BASE); return m; };

(async () => {
  /* ========== TOTP: RFC 6238 Appendix B vectors ========== */
  const b32 = (s) => VL.util.b32encode(new TextEncoder().encode(s));
  const s1 = b32('12345678901234567890');
  const s256 = b32('12345678901234567890123456789012');
  const s512 = b32('1234567890123456789012345678901234567890123456789012345678901234');
  ok('TOTP SHA1 t=59', (await VL.totp.generate({ secret: s1, algo: 'SHA1', digits: 8 }, 59000)) === '94287082');
  ok('TOTP SHA256 t=59', (await VL.totp.generate({ secret: s256, algo: 'SHA256', digits: 8 }, 59000)) === '46119246');
  ok('TOTP SHA512 t=59', (await VL.totp.generate({ secret: s512, algo: 'SHA512', digits: 8 }, 59000)) === '90693936');
  ok('TOTP SHA1 t=1111111109', (await VL.totp.generate({ secret: s1, algo: 'SHA1', digits: 8 }, 1111111109000)) === '07081804');
  ok('TOTP SHA1 t=20000000000', (await VL.totp.generate({ secret: s1, algo: 'SHA1', digits: 8 }, 20000000000000)) === '65353130');
  const u = VL.totp.parseURI('otpauth://totp/GitHub:octo%40cat.com?secret=JBSWY3DPEHPK3PXP&issuer=GitHub&digits=6&period=30&algorithm=SHA1');
  ok('parseURI', u.issuer === 'GitHub' && u.account === 'octo@cat.com' && u.secret === 'JBSWY3DPEHPK3PXP');
  ok('buildURI roundtrip', VL.totp.parseURI(VL.totp.buildURI(u)).secret === u.secret);

  /* ========== key derivation + recovery code ========== */
  const k1 = await VL.crypto.deriveKeys('correct horse battery', 'Ada@Example.com');
  const k2 = await VL.crypto.deriveKeys('correct horse battery', ' ada@example.com ');
  const k3 = await VL.crypto.deriveKeys('correct horse battery', 'bob@example.com');
  const k4 = await VL.crypto.deriveKeys('different password!!', 'ada@example.com');
  ok('same email+password → same authKey on any device (case/space-insensitive email)', k1.authKey === k2.authKey);
  ok('different email or password → different authKey', k1.authKey !== k3.authKey && k1.authKey !== k4.authKey);
  ok('authKey is URL-safe and fits bcrypt limit', /^[A-Za-z0-9_-]{43}$/.test(k1.authKey));
  const sealed = await VL.crypto.seal(k1.encKey, new Uint8Array([1, 2, 3]), 'x');
  ok('encKey is independent of authKey (cannot decrypt with another account\'s key)', !!(await rejects(VL.crypto.open(k3.encKey, sealed, 'x'))));
  const rc = VL.crypto.generateRecoveryCode();
  ok('recovery code roundtrip + tolerant parsing', Buffer.from(VL.crypto.parseRecoveryCode(rc.text.toLowerCase().replace(/-/g, ' '))).equals(Buffer.from(rc.bytes)), rc.text);
  ok('recovery code format', /^R1-[A-Z2-7]{6}(-[A-Z2-7]{5}){4}$/.test(rc.text));

  /* ========== generator / strength / passkeys ========== */
  const p = VL.generator.password({ length: 24 });
  ok('password length + classes', p.value.length === 24 && /[a-z]/.test(p.value) && /[A-Z]/.test(p.value) && /\d/.test(p.value) && /[^A-Za-z0-9]/.test(p.value));
  const pp = VL.generator.passphrase({ words: 6 });
  ok('passphrase words', pp.value.split('-').length === 6);
  ok('strength: common', VL.strength.estimate('password1').score === 0);
  ok('strength: generated strong', VL.strength.estimate(p.value).score >= 3);
  const pk = await VL.passkeys.createStoredPasskey({ rpId: 'https://www.Example.com/login', username: 'me@example.com' });
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const asr = await VL.passkeys.signAssertion(pk, challenge);
  const v = await VL.passkeys.verifyAssertion(pk.publicKeyJwk, asr, { challenge, rpId: 'example.com', origin: 'https://example.com' });
  ok('passkey assertion verifies', v.ok);
  ok('wrong challenge is rejected', !(await VL.passkeys.verifyAssertion(pk.publicKeyJwk, asr, { challenge: crypto.getRandomValues(new Uint8Array(32)), rpId: 'example.com', origin: 'https://example.com' })).ok);

  /* ========== cloud vault ========== */
  let mock = fresh();
  const EMAIL = 'ada@example.com';
  const PW = 'correct horse battery staple';

  ok('cloud client is configured', VL.cloud.configured());
  const su = await VL.vault.signUp(EMAIL, PW);
  ok('sign up (auto-confirm) ok', su.signedIn === true && !VL.vault.isUnlocked());
  const dup = await rejects(VL.vault.signUp(EMAIL, PW));
  ok('duplicate sign up is reported', !!dup && dup.code === 'user_already_exists');
  ok('weak master password rejected before any request', (await rejects(VL.vault.signUp('x@y.co', 'short'))).code === 'WEAK');

  const bad = await rejects(VL.vault.signIn(EMAIL, 'wrong password!!'));
  ok('wrong password rejected', !!bad && bad.code === 'BAD_CREDENTIALS');
  const first = await VL.vault.signIn(EMAIL, PW);
  ok('first sign-in creates the vault + recovery code', first.firstTime && /^R1-/.test(first.recoveryCode) && VL.vault.isUnlocked());
  const RECOVERY = first.recoveryCode;
  ok('recovery code starts unconfirmed', VL.vault.recoveryStatus().hasCode && !VL.vault.recoveryStatus().confirmed);
  await VL.vault.confirmRecoveryCode();
  ok('recovery code can be confirmed', VL.vault.recoveryStatus().confirmed);

  const it = VL.vault.blankItem('login');
  Object.assign(it, { title: 'GitHub', username: 'ada', password: 'hunter2hunter2', urls: ['github.com'], totp: u });
  const saved = await VL.vault.saveItem(it);
  const it2 = VL.vault.blankItem('login'); Object.assign(it2, { title: 'Other', password: 'hunter2hunter2' });
  await VL.vault.saveItem(it2);
  await VL.vault.saveItem(Object.assign({}, saved, { password: 'new-password-123' }));
  ok('password history kept', VL.vault.getItem(saved.id).history.length === 1);

  const serverDump = JSON.stringify([...mock.state.items.values()]) + JSON.stringify([...mock.state.profiles.values()]) + JSON.stringify([...mock.state.users.values()].map((x) => x.password));
  ok('server never sees plaintext (items, profile, or master password)', !/hunter2|GitHub|ada@example.com\b.*hunter|JBSWY3|new-password|correct horse/.test(serverDump.replace(/"email":"ada@example\.com"/g, '')), serverDump.length + ' bytes inspected');
  ok('server stores the derived authKey, not the master password', [...mock.state.users.values()][0].password === (await VL.crypto.deriveKeys(PW, EMAIL)).authKey && [...mock.state.users.values()][0].password !== PW);

  await VL.vault.lock();
  ok('lock wipes memory + session', !VL.vault.isUnlocked() && VL.vault.items().length === 0 && !VL.cloud.isSignedIn());

  const again = await VL.vault.signIn(EMAIL, PW);
  ok('sign in from "another device" restores everything from the cloud', !again.firstTime && VL.vault.items().length === 2 && VL.vault.getItem(saved.id).password === 'new-password-123');

  // ---- multi-device sync
  const keys = await VL.crypto.deriveKeys(PW, EMAIL);
  const uid = [...mock.state.users.keys()][0];
  const vkRaw = await VL.crypto.open(keys.encKey, mock.state.profiles.get(uid).wrapped_vk, 'vk:' + uid);
  const vkKey = await VL.crypto.importAes(vkRaw);
  const remote = Object.assign(VL.vault.blankItem('note'), { id: 'i_remote1', title: 'From my phone', notes: 'hello' });
  const rs = await VL.crypto.sealJSON(vkKey, remote, remote.id);
  mock.state.items.set(uid + '/' + remote.id, { user_id: uid, id: remote.id, kind: 'item', iv: rs.iv, ct: rs.ct, updated_at: new Date().toISOString() });
  let sres = await VL.vault.syncNow();
  ok('sync pulls an item added on another device', sres.changed && VL.vault.getItem('i_remote1') && VL.vault.getItem('i_remote1').title === 'From my phone');
  mock.state.items.delete(uid + '/' + remote.id);
  sres = await VL.vault.syncNow();
  ok('sync removes an item deleted on another device', sres.changed && !VL.vault.getItem('i_remote1'));
  sres = await VL.vault.syncNow();
  ok('sync is a no-op when nothing changed', !sres.changed);

  // ---- expired access token is refreshed transparently
  mock.state.tokens.clear();
  const afterRefresh = await VL.vault.saveItem(Object.assign({}, VL.vault.getItem(it2.id), { notes: 'after refresh' }));
  ok('expired token refreshes transparently', afterRefresh.notes === 'after refresh');

  // ---- offline: writes fail loudly and leave state untouched
  mock.opts.offline = true;
  const offErr = await rejects(VL.vault.saveItem(Object.assign({}, VL.vault.getItem(it2.id), { notes: 'offline edit' })));
  ok('offline write fails (not silently lost)', !!offErr && VL.vault.getItem(it2.id).notes === 'after refresh');
  await VL.vault.syncNow();
  ok('sync status reports problem while server is down', VL.vault.syncStatus().state !== 'ok');
  mock.opts.offline = false;
  await VL.vault.syncNow();
  ok('sync status recovers', VL.vault.syncStatus().state === 'ok');

  // ---- trash, vaults, meta
  await VL.vault.setTrashed(it2.id, true);
  ok('trash item', VL.vault.getItem(it2.id).trashed > 0);
  const vlt = await VL.vault.addVault('Family');
  await VL.vault.saveItem(Object.assign({}, VL.vault.getItem(saved.id), { vaultId: vlt.id }));
  await VL.vault.deleteVault(vlt.id);
  ok('deleting a vault moves its items', VL.vault.getItem(saved.id).vaultId === 'personal' && VL.vault.vaults().length === 1);
  await VL.vault.emptyTrash();
  ok('empty trash removes from server', !VL.vault.getItem(it2.id) && ![...mock.state.items.keys()].some((k) => k.endsWith('/' + it2.id)));

  // ---- RLS: another user sees nothing of ours
  const A_COUNT = [...mock.state.items.values()].length;
  await VL.vault.lock();
  await VL.vault.signUp('bob@example.com', 'bobs long password!');
  const bobFirst = await VL.vault.signIn('bob@example.com', 'bobs long password!');
  ok('another account starts empty (RLS isolation)', bobFirst.firstTime && VL.vault.items().length === 0);
  const leak = await VL.cloud.listItems();
  ok('server returns only the caller\'s rows', leak.length === 1 && leak[0].id === 'meta'); // Bob's own meta record only
  const forgedRes = await fetch(BASE + '/rest/v1/vault_items?select=*', { headers: { apikey: KEY, Authorization: 'Bearer at_forged' } });
  ok('forged token is rejected', forgedRes.status === 401);
  const noKeyRes = await fetch(BASE + '/rest/v1/vault_items?select=*', { headers: { Authorization: 'Bearer ' + [...mock.state.tokens.keys()][0] } });
  ok('requests without the project key are rejected', noKeyRes.status === 401);
  await VL.vault.lock();
  ok('ada\'s data untouched by bob', [...mock.state.items.values()].filter((r) => r.user_id === uid).length === A_COUNT);

  // ---- change master password (and crash safety)
  await VL.vault.signIn(EMAIL, PW);
  const wrongOld = await rejects(VL.vault.changeMasterPassword('not my password', 'a brand new master password'));
  ok('change password requires the current one', !!wrongOld);
  // simulate a crash between "profile re-wrapped" and "password updated"
  const realUpdate = VL.cloud.updatePassword;
  VL.cloud.updatePassword = async () => { throw new Error('network died'); };
  const crashed = await rejects(VL.vault.changeMasterPassword(PW, 'a brand new master password'));
  VL.cloud.updatePassword = realUpdate;
  ok('interrupted password change reports failure', !!crashed);
  await VL.vault.lock();
  const healed = await rejects(VL.vault.signIn(EMAIL, PW));
  ok('…and the OLD password still opens the vault (no lock-out)', healed === null && VL.vault.items().length === 1);
  ok('…which also heals the profile', !mock.state.profiles.get(uid).prev_wrapped_vk);
  await VL.vault.changeMasterPassword(PW, 'a brand new master password');
  await VL.vault.lock();
  ok('old password rejected after change', (await rejects(VL.vault.signIn(EMAIL, PW))).code === 'BAD_CREDENTIALS');
  await VL.vault.signIn(EMAIL, 'a brand new master password');
  ok('new password works and data intact', VL.vault.items().length === 1 && VL.vault.getItem(saved.id).title === 'GitHub');
  const NEWPW = 'a brand new master password';

  // ---- backup v2 + restore into a brand-new account
  const backup = JSON.parse(JSON.stringify(await VL.vault.exportBackup()));
  await VL.vault.markBackedUp();
  ok('backup contains ciphertext only', backup.version === 2 && backup.records.length >= 2 && !JSON.stringify(backup).includes('GitHub') && !JSON.stringify(backup).includes('new-password'));
  ok('backup date recorded in the vault', VL.vault.meta().lastBackup > 0);
  await VL.vault.deleteAccount();
  ok('account deleted on the server', ![...mock.state.users.values()].some((x) => x.email === EMAIL) && mock.state.profiles.size === 1 /* bob */);

  await VL.vault.signUp(EMAIL, 'yet another long password');
  await VL.vault.signIn(EMAIL, 'yet another long password');
  ok('fresh account is empty', VL.vault.items().length === 0);
  ok('wrong password for backup rejected', (await rejects(VL.vault.readBackup(backup, { password: 'nope nope nope nope' }))).code === 'BAD_BACKUP_KEY');
  ok('garbage file rejected', (await rejects(VL.vault.readBackup({ hello: 1 }, {}))).code === 'BAD_FILE');
  const dec = await VL.vault.readBackup(backup, { password: NEWPW });
  const res1 = await VL.vault.applyImport(dec);
  ok('restore from backup with the password it had', res1.added === 1 && VL.vault.getItem(saved.id).password === 'new-password-123' && VL.vault.getItem(saved.id).totp.secret === 'JBSWY3DPEHPK3PXP');
  const res2 = await VL.vault.applyImport(await VL.vault.readBackup(backup, { recoveryCode: RECOVERY }));
  ok('restore with the Recovery Code works; re-import does not duplicate', res2.added === 0 && res2.same === 1 && VL.vault.items().length === 1);

  // ---- legacy v1 (old local-only app) backup import
  const C = VL.crypto;
  const legacyAcc = { id: 'a_legacy', name: 'Old', email: 'old@example.com', kdf: null };
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const sk = C.generateSecretKey();
  const lUnlock = await C.deriveUnlockKey('old master pw', sk.bytes, salt, 1000);
  const lvk = crypto.getRandomValues(new Uint8Array(32));
  legacyAcc.kdf = { alg: 'PBKDF2-SHA256', iter: 1000, salt: VL.util.b64e(salt) };
  legacyAcc.wrappedVK = await C.seal(await C.importAes(lUnlock), lvk, 'a_legacy:vk');
  const lkey = await C.importAes(lvk);
  const lItem = Object.assign(VL.vault.blankItem('login'), { id: 'i_old1', title: 'Old Bank', username: 'me', password: 'legacy-pass-1' });
  const lrec = await C.sealJSON(lkey, lItem, 'a_legacy:i_old1');
  const lmeta = await C.sealJSON(lkey, { vaults: [{ id: 'personal', name: 'Personal' }, { id: 'v_old', name: 'Work' }] }, 'a_legacy:meta:a_legacy');
  const legacy = { format: 'vaultly-backup', version: 1, account: legacyAcc, records: [
    { id: 'i_old1', accountId: 'a_legacy', kind: 'item', iv: lrec.iv, ct: lrec.ct },
    { id: 'meta:a_legacy', accountId: 'a_legacy', kind: 'meta', iv: lmeta.iv, ct: lmeta.ct }] };
  ok('legacy backup: wrong Secret Key rejected', (await rejects(VL.vault.readBackup(legacy, { password: 'old master pw', secretKey: C.generateSecretKey().text }))).code === 'BAD_BACKUP_KEY');
  const lres = await VL.vault.applyImport(await VL.vault.readBackup(legacy, { password: 'old master pw', secretKey: sk.text }));
  ok('legacy (v1) backup imports into the cloud vault', lres.added === 1 && VL.vault.getItem('i_old1').password === 'legacy-pass-1' && VL.vault.vaults().some((x) => x.name === 'Work'));

  // ---- forgot password: email link + Recovery Code
  const lostEmail = EMAIL;
  await VL.vault.lock();
  await VL.vault.requestPasswordReset(lostEmail);
  const mail = mock.state.outbox.filter((m) => m.type === 'recovery').pop();
  ok('reset email was sent', !!mail && mail.email === lostEmail);
  const tokens = { access_token: mail.access_token, refresh_token: mail.refresh_token, expires_in: 3600 };
  ok('reset needs a valid Recovery Code', (await rejects(VL.vault.completePasswordReset(tokens, 'R1-AAAAAA-AAAAA-AAAAA-AAAAA-AAAAA', 'my reset password 123'))).code === 'BAD_RECOVERY');
  // the first account's Recovery Code died with that account; mint a fresh one for this account
  await VL.vault.signIn(lostEmail, 'yet another long password');
  const newRecovery = await VL.vault.regenerateRecoveryCode();
  ok('regenerating gives a new code and marks it unconfirmed', /^R1-/.test(newRecovery) && !VL.vault.recoveryStatus().confirmed);
  await VL.vault.confirmRecoveryCode();
  await VL.vault.lock();
  await VL.vault.requestPasswordReset(lostEmail);
  const mail3 = mock.state.outbox.filter((m) => m.type === 'recovery').pop();
  const tokens3 = { access_token: mail3.access_token, refresh_token: mail3.refresh_token, expires_in: 3600 };
  ok('reset rejects the OLD (replaced) Recovery Code', (await rejects(VL.vault.completePasswordReset(tokens3, RECOVERY, 'my reset password 123'))).code === 'BAD_RECOVERY');
  const mail4 = (await VL.vault.requestPasswordReset(lostEmail), mock.state.outbox.filter((m) => m.type === 'recovery').pop());
  const done = await VL.vault.completePasswordReset({ access_token: mail4.access_token, refresh_token: mail4.refresh_token, expires_in: 3600 }, newRecovery, 'my reset password 123');
  ok('password reset with Recovery Code succeeds', done === lostEmail);
  ok('old password no longer works after reset', (await rejects(VL.vault.signIn(lostEmail, 'yet another long password'))).code === 'BAD_CREDENTIALS');
  await VL.vault.signIn(lostEmail, 'my reset password 123');
  ok('vault contents survive the reset', VL.vault.getItem(saved.id) && VL.vault.getItem(saved.id).title === 'GitHub');
  await VL.vault.lock();

  // ---- email confirmation mode
  mock = fresh({ confirmEmail: true });
  const cu = await VL.vault.signUp('carol@example.com', 'carols long password');
  ok('sign up with email confirmation asks to confirm', cu.needsConfirm === true);
  ok('cannot sign in before confirming', (await rejects(VL.vault.signIn('carol@example.com', 'carols long password'))).code === 'EMAIL_NOT_CONFIRMED');
  await VL.vault.resendConfirmation('carol@example.com');
  ok('confirmation email can be resent', mock.state.outbox.filter((m) => m.type === 'signup').length === 2);
  [...mock.state.users.values()][0].confirmed = true;
  ok('sign in works after confirming', (await VL.vault.signIn('carol@example.com', 'carols long password')).firstTime);
  await VL.vault.lock();

  /* ========== extension support: registration response, session snapshot, no-create sign-in ========== */
  {
    const { b64uD, b64uE } = VL.util;
    const rpk = await VL.passkeys.createStoredPasskey({ rpId: 'localhost', username: 'u', userHandle: b64uE(new Uint8Array([9, 8, 7])) });
    ok('localhost allowed + RP-supplied userHandle kept', rpk.rpId === 'localhost' && rpk.userHandle === b64uE(new Uint8Array([9, 8, 7])));
    const ch = crypto.getRandomValues(new Uint8Array(32));
    const reg = await VL.passkeys.createRegistration(rpk, ch, 'https://localhost');
    // minimal CBOR reader
    const rd = (b) => { let p = 0; const val = () => { const ib = b[p++]; const mt = ib >> 5; let n = ib & 31; if (n === 24) n = b[p++]; else if (n === 25) { n = (b[p] << 8) | b[p + 1]; p += 2; }
      if (mt === 0) return n; if (mt === 1) return -1 - n; if (mt === 2) { const r = b.slice(p, p + n); p += n; return r; }
      if (mt === 3) { const r = Buffer.from(b.slice(p, p + n)).toString(); p += n; return r; }
      if (mt === 5) { const m = new Map(); for (let i = 0; i < n; i++) { const k = val(); m.set(k, val()); } return m; } throw new Error('cbor'); }; return { val, pos: () => p }; };
    const att = rd(b64uD(reg.response.attestationObject)).val();
    const ad = att.get('authData');
    ok('attestation: fmt none + authData flags (UP,UV,AT)', att.get('fmt') === 'none' && (ad[32] & 0x45) === 0x45);
    const credLen = (ad[53] << 8) | ad[54];
    ok('attestation: credential id embedded', Buffer.from(ad.slice(55, 55 + credLen)).toString('base64url') === rpk.credentialId);
    const cose = rd(ad.slice(55 + credLen)).val();
    ok('attestation: COSE key is ES256 with the right point', cose.get(3) === -7 && Buffer.from(cose.get(-2)).toString('base64url') === rpk.publicKeyJwk.x && Buffer.from(cose.get(-3)).toString('base64url') === rpk.publicKeyJwk.y);
    ok('registration clientData', JSON.parse(Buffer.from(b64uD(reg.response.clientDataJSON)).toString()).type === 'webauthn.create');
    const asr = await VL.passkeys.signAssertion(rpk, ch, 'https://localhost');
    ok('assertion for the registered key verifies', (await VL.passkeys.verifyAssertion(rpk.publicKeyJwk, asr, { challenge: ch, origin: 'https://localhost', rpId: 'localhost' })).ok);

    mock = fresh();
    await VL.vault.signUp('eve@example.com', 'eves long password!');
    const ne = await rejects(VL.vault.signIn('eve@example.com', 'eves long password!', { noCreate: true }));
    ok('extension sign-in refuses to create a vault (user would never see the Recovery Code)', ne && ne.code === 'NO_VAULT' && mock.state.profiles.size === 0 && !VL.cloud.isSignedIn());
    await VL.vault.signIn('eve@example.com', 'eves long password!');
    const it = VL.vault.blankItem('login'); it.title = 'Site'; it.password = 'pw-123';
    await VL.vault.saveItem(it);
    const snap = JSON.parse(JSON.stringify(await VL.vault.exportSession()));
    await VL.vault.lock();
    ok('locked after lock()', !VL.vault.isUnlocked());
    await VL.vault.restoreSession(snap);
    ok('session snapshot restores an unlocked vault with items', VL.vault.isUnlocked() && VL.vault.getItem(it.id).password === 'pw-123');
    const ne2 = await rejects(VL.vault.signIn('eve@example.com', 'eves long password!', { noCreate: true }));
    ok('noCreate sign-in still works when a vault exists', !ne2 && VL.vault.isUnlocked());
    await VL.vault.lock();
    ok('restoring a bad snapshot fails cleanly', !!(await rejects(VL.vault.restoreSession({ cloud: { access: 'x', refresh: 'y', expiresAt: 0, user: { id: 'u', email: 'a@b.co' } }, vk: VL.util.b64e(new Uint8Array(32)), profile: {} }))) && !VL.vault.isUnlocked());
  }

  // ---- throttling after repeated failures
  mock = fresh();
  await VL.vault.signUp('dan@example.com', 'dans long password!');
  for (let i = 0; i < 4; i++) await rejects(VL.vault.signIn('dan@example.com', 'wrong wrong wrong ' + i));
  ok('repeated failures are throttled client-side', (await rejects(VL.vault.signIn('dan@example.com', 'dans long password!'))).code === 'THROTTLED');

  /* ========== extension: site matching + RP ID rules ========== */
  {
    const M = VL.match;
    ok('baseDomain', M.baseDomain('login.accounts.example.com') === 'example.com' && M.baseDomain('www.bbc.co.uk') === 'bbc.co.uk' && M.baseDomain('localhost') === 'localhost');
    const it = { urls: ['https://example.com/login', 'github.com'] };
    ok('item matches subdomain over https', M.itemMatches(it, 'https://accounts.example.com/signin'));
    ok('item matches bare-domain entry', M.itemMatches(it, 'https://gist.github.com/'));
    ok('lookalike domains do not match', !M.itemMatches(it, 'https://example.com.evil.net/') && !M.itemMatches(it, 'https://notexample.com/') && !M.itemMatches(it, 'https://example.org/'));
    ok('https item never fills an http page', !M.itemMatches({ urls: ['https://example.com'] }, 'http://example.com/'));
    ok('no autofill on other schemes', !M.itemMatches(it, 'file:///etc/x') && !M.itemMatches(it, 'ftp://example.com/'));
    ok('local dev over http is allowed', M.itemMatches({ urls: ['http://localhost:3000'] }, 'http://localhost:3000/'));
    ok('rpId: own host and parent domain', M.validRpId('login.example.com', 'https://login.example.com') && M.validRpId('example.com', 'https://login.example.com'));
    ok('rpId: other sites are refused', !M.validRpId('example.com', 'https://evil.com') && !M.validRpId('evil.example.com', 'https://example.com') && !M.validRpId('login.example.com.evil.com', 'https://login.example.com'));
    ok('rpId: public suffixes are refused', !M.validRpId('com', 'https://example.com') && !M.validRpId('co.uk', 'https://bbc.co.uk') && M.validRpId('bbc.co.uk', 'https://www.bbc.co.uk'));
    ok('rpId: insecure origins are refused', !M.validRpId('example.com', 'http://example.com') && M.validRpId('localhost', 'http://localhost:8080'));
    ok('rpId: malformed values refused', !M.validRpId('', 'https://a.com') && !M.validRpId('.a.com', 'https://a.com') && !M.validRpId('a..com', 'https://a.com') && !M.validRpId(null, 'https://a.com'));
  }
  const { execFileSync } = require('child_process');
  let libOk = true; try { execFileSync(process.execPath, [path.join(__dirname, '..', 'extension', 'build.js'), '--check'], { stdio: 'pipe' }); } catch (e) { libOk = false; }
  ok('extension/lib matches the shared web-app code (run: node extension/build.js)', libOk);
  let zipOk = true; try { execFileSync(process.execPath, [path.join(__dirname, '..', 'extension', 'pack.js'), '--check'], { stdio: 'pipe' }); } catch (e) { zipOk = false; }
  ok('downloads/*.zip (Chrome and Firefox) match the extension folder (run: node extension/pack.js)', zipOk);
  { // Firefox manifest must stay in step with the Chrome one
    const fs2 = require('fs'); const ext = path.join(__dirname, '..', 'extension');
    const cm = JSON.parse(fs2.readFileSync(path.join(ext, 'manifest.json'), 'utf8'));
    const fm = JSON.parse(fs2.readFileSync(path.join(ext, 'manifest.firefox.json'), 'utf8'));
    const same = (k) => JSON.stringify(cm[k]) === JSON.stringify(fm[k]);
    ok('firefox manifest: same version, name, content scripts, host permissions, icons, CSP and action as Chrome', ['version', 'name', 'content_scripts', 'host_permissions', 'icons', 'action', 'content_security_policy'].every(same));
    ok('firefox manifest: Chrome permissions are all present (plus only clipboardWrite)', cm.permissions.every((x) => fm.permissions.includes(x)) && fm.permissions.filter((x) => !cm.permissions.includes(x)).every((x) => x === 'clipboardWrite'));
    ok('firefox manifest: event page (background.scripts), no service_worker', Array.isArray(fm.background.scripts) && !fm.background.service_worker && !!cm.background.service_worker);
    ok('chrome manifest has no gecko settings', !cm.browser_specific_settings);
    const g = fm.browser_specific_settings && fm.browser_specific_settings.gecko;
    ok('firefox manifest: gecko id and min version 128+ (MAIN-world content scripts)', !!g && /^[^@\s]+@[^@\s]+$/.test(g.id) && parseInt(g.strict_min_version, 10) >= 128);
    const bg = fs2.readFileSync(path.join(ext, 'background.js'), 'utf8');
    const imp = (bg.match(/importScripts\(([^)]*)\)/) || [, ''])[1].match(/'([^']+)'/g) || [];
    const impFiles = imp.map((x) => x.slice(1, -1));
    ok('firefox background.scripts = the importScripts list + background.js, in the same order', JSON.stringify(fm.background.scripts) === JSON.stringify(impFiles.concat('background.js')) && impFiles.length >= 8);
    ok('every file the firefox manifest names exists', [].concat(fm.background.scripts, fm.action.default_popup, Object.values(fm.icons), ...fm.content_scripts.map((c) => c.js)).every((f) => fs2.existsSync(path.join(ext, f))));
  }

  /* ========== importers: Bitwarden (with passkeys), 1Password .1pux, CSV, duplicates ========== */
  {
    const zlib = require('zlib');
    const { b64uE } = VL.util;
    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', kp.privateKey)).toString('base64url');
    const uuid = '7c6f1c3a-9a41-4d57-8f0e-0a1b2c3d4e5f';
    const bw = { encrypted: false, folders: [], items: [
      { type: 1, name: 'Example', notes: 'n', favorite: true, fields: [{ name: 'PIN', value: '1234', type: 1 }], login: { username: 'ada', password: 'pw1', totp: 'JBSWY3DPEHPK3PXP', uris: [{ uri: 'https://example.com/login' }] } },
      { type: 1, name: 'GitHub', login: { username: 'ada', password: '', uris: [{ uri: 'https://github.com' }], fido2Credentials: [{ credentialId: uuid, keyType: 'public-key', keyAlgorithm: 'ECDSA', keyCurve: 'P-256', keyValue: pkcs8, rpId: 'github.com', rpName: 'GitHub', userHandle: 'dXNlci0x', userName: 'ada', userDisplayName: 'Ada L', counter: '0', discoverable: 'true', creationDate: '2024-05-01T10:00:00Z' }] } },
      { type: 1, name: 'Old RSA', login: { uris: [{ uri: 'https://rsa.example.org' }], fido2Credentials: [{ credentialId: 'abc', keyAlgorithm: 'RSASSA-PKCS1-v1_5', keyCurve: 'P-256', keyValue: 'AAAA', rpId: 'rsa.example.org' }] } },
      { type: 2, name: 'Wifi', notes: 'secret words' },
      { type: 3, name: 'Visa', card: {} },
    ] };
    const r = await VL.importers.fromBitwarden(bw);
    const by = (t) => r.items.filter((i) => i.type === t);
    ok('bitwarden: login with totp + custom field', by('login').some((i) => i.title === 'Example' && i.password === 'pw1' && i.totp && i.totp.secret && i.fields[0].label === 'PIN' && i.fields[0].secret === true && i.favorite));
    ok('bitwarden: note imported', by('note').length === 1 && by('note')[0].notes === 'secret words');
    ok('bitwarden: passkey becomes its own item (no empty login left behind)', by('passkey').length === 1 && !by('login').some((i) => i.title === 'GitHub'));
    const ipk = by('passkey')[0].passkey;
    ok('bitwarden: GUID credential id becomes the same bytes, base64url', ipk.credentialId === b64uE(Buffer.from(uuid.replace(/-/g, ''), 'hex')) && ipk.rpId === 'github.com' && ipk.userHandle === 'dXNlci0x');
    const ch = crypto.getRandomValues(new Uint8Array(32));
    const asr = await VL.passkeys.signAssertion(ipk, ch, 'https://github.com');
    const pubOrig = await crypto.subtle.exportKey('jwk', kp.publicKey);
    ok('imported passkey signs with the ORIGINAL key pair', ipk.publicKeyJwk.x === pubOrig.x && ipk.publicKeyJwk.y === pubOrig.y && (await VL.passkeys.verifyAssertion(pubOrig, asr, { challenge: ch, origin: 'https://github.com', rpId: 'github.com' })).ok);
    ok('bitwarden: RSA passkey and card are reported as skipped', r.skipped.length === 2 && /ES256/.test(r.skipped.find((x) => /passkey/.test(x.title)).reason) && /cards/.test(r.skipped.find((x) => x.title === 'Visa').reason));
    ok('bitwarden: encrypted export is refused with instructions', !!(await rejects(VL.importers.fromBitwarden({ encrypted: true, items: [] }))));

    // 1Password .1pux built by hand (zip, deflate)
    const crc = (b) => (zlib.crc32 ? zlib.crc32(b) : 0);
    function makeZip(files) {
      const parts = [], cd = []; let off = 0;
      for (const [name, data] of Object.entries(files)) {
        const nm = Buffer.from(name), raw = Buffer.from(data), def = zlib.deflateRawSync(raw);
        const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(crc(raw) >>> 0, 14); lh.writeUInt32LE(def.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(nm.length, 26);
        const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(crc(raw) >>> 0, 16); ch.writeUInt32LE(def.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(off, 42);
        parts.push(lh, nm, def); cd.push(ch, nm); off += 30 + nm.length + def.length;
      }
      const cdb = Buffer.concat(cd), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(cd.length / 2, 8); end.writeUInt16LE(cd.length / 2, 10); end.writeUInt32LE(cdb.length, 12); end.writeUInt32LE(off, 16);
      return Buffer.concat([...parts, cdb, end]);
    }
    const onep = { accounts: [{ vaults: [{ items: [
      { item: { categoryUuid: '001', overview: { title: 'Netflix', url: 'https://netflix.com', urls: [{ label: 'x', url: 'https://www.netflix.com/login' }] }, details: { loginFields: [{ designation: 'username', value: 'ada@x.com' }, { designation: 'password', value: 'nf-pass' }], notesPlain: 'hi', sections: [{ fields: [{ title: 'one-time password', value: { totp: 'otpauth://totp/Netflix:ada?secret=JBSWY3DPEHPK3PXP&issuer=Netflix' } }, { title: 'PIN', value: { concealed: '9999' } }] }] } } },
      { item: { categoryUuid: '003', overview: { title: 'Safe note' }, details: { notesPlain: 'combo 1-2-3' } } },
      { item: { categoryUuid: '002', overview: { title: 'My card' }, details: {} } },
      { trashed: true, item: { categoryUuid: '001', overview: { title: 'Deleted' }, details: { loginFields: [{ designation: 'password', value: 'x' }] } } },
    ] }] }] };
    const zipBuf = makeZip({ 'export.attributes': '{}', 'export.data': JSON.stringify(onep) });
    const f1 = { name: 'x.1pux', arrayBuffer: async () => zipBuf.buffer.slice(zipBuf.byteOffset, zipBuf.byteOffset + zipBuf.length) };
    const pr = await VL.importers.parseFile(f1);
    const nf = pr.items.find((i) => i.title === 'Netflix');
    ok('1pux: unzips and reads login, both urls, totp, custom field', pr.format === '1pux' && nf.username === 'ada@x.com' && nf.password === 'nf-pass' && nf.urls.length === 2 && nf.totp && nf.totp.issuer === 'Netflix' && nf.fields[0].label === 'PIN');
    ok('1pux: note kept, card skipped, trashed ignored', pr.items.some((i) => i.type === 'note' && i.notes === 'combo 1-2-3') && pr.skipped.length === 1 && !pr.items.some((i) => i.title === 'Deleted'));
    let cliOk = true;
    try {
      const os = require('os'), fsx = require('fs'), cp = require('child_process');
      const dir = fsx.mkdtempSync(path.join(os.tmpdir(), 'vl-1pux-'));
      fsx.writeFileSync(path.join(dir, 'export.data'), JSON.stringify(onep));
      cp.execFileSync('zip', ['-q', path.join(dir, 'a.1pux'), 'export.data'], { cwd: dir });
      const b = fsx.readFileSync(path.join(dir, 'a.1pux'));
      const r2 = await VL.importers.parseFile({ name: 'a.1pux', arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) });
      cliOk = r2.items.length === 2;
    } catch (e) { if (e.code !== 'ENOENT') cliOk = false; }
    ok('1pux: reads a zip made by the real zip tool too', cliOk);
    ok('zip without export.data is refused', !!(await rejects(VL.importers.parseFile({ name: 'a.zip', arrayBuffer: async () => { const z = makeZip({ 'other.txt': 'x' }); return z.buffer.slice(z.byteOffset, z.byteOffset + z.length); } }))));

    const ab = (str) => { const b = Buffer.from(str); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); };
    const csvF = { name: 'chrome.csv', arrayBuffer: async () => ab('name,url,username,password,note\nGmail,https://mail.google.com,me,pw,\n') };
    const cr = await VL.importers.parseFile(csvF);
    ok('csv: chrome format', cr.format === 'csv' && cr.items.length === 1 && cr.items[0].title === 'Gmail');
    const jf = await rejects(VL.importers.parseFile({ name: 'b.json', arrayBuffer: async () => ab(JSON.stringify({ format: 'vaultly-backup', records: [] })) }));
    ok('a Vaultly backup is pointed to Restore', jf && /Restore/.test(jf.message));

    const d = VL.importers.splitDuplicates([...r.items, ...r.items.slice(0, 2)], [{ type: 'login', title: 'Example', username: 'ada', password: 'pw1', urls: ['https://example.com'] }]);
    ok('duplicates: existing login and repeated rows are dropped', d.fresh.length === r.items.length - 1 && d.dupes.length === 3);
  }

  /* ========== CSV ========== */
  const rows = VL.csv.parse('Title,URL,Username,Password,Notes\r\n"Quote ""Inc""",https://a.com,bob,"p,w",line\r\nB,b.com,x,y,');
  const logins = VL.csv.toLogins(rows);
  ok('csv parse', logins.length === 2 && logins[0].title === 'Quote "Inc"' && logins[0].password === 'p,w');
  ok('csv formula guard', VL.csv.stringify([['=1+1']]).startsWith("'="));

  console.log(fails ? `\n${fails} FAILED` : '\nAll core tests passed');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error('ERROR', e); process.exit(1); });

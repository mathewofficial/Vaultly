/* Vaultly — vault session: accounts, sync, items, backups, recovery
 *
 * Key hierarchy (everything is encrypted in the browser; the server only stores ciphertext)
 *   master password ─PBKDF2(salt = f(email))─▶ master key ─HKDF─▶ authKey  (sent to the server as the "password")
 *                                                          └─HKDF─▶ encKey   (never leaves the browser)
 *   Vault Key (random 256-bit AES-GCM) ── wrapped by encKey          → profiles.wrapped_vk
 *                                      └─ wrapped by Recovery Code   → profiles.recovery_wrapped_vk (optional)
 *   Every item is sealed with the Vault Key (AAD = item id) and stored as a row in vault_items.
 *   Optional device passkey (WebAuthn PRF) seals {authKey, vault key} for one-touch unlock on that device. */
(function (g) {
  'use strict';
  const VL = (g.VL = g.VL || {});
  const { b64e, b64d, randomBytes, uid } = VL.util;
  const C = VL.crypto;
  const cloud = () => VL.cloud;

  const COLORS = ['#3b6cf6', '#7c5cf5', '#12a36b', '#e8730c', '#e0386b', '#0e9fb5', '#b45309', '#6d28d9'];
  const TRASH_DAYS = 30;
  const DEFAULT_META = () => ({ vaults: [{ id: 'personal', name: 'Personal' }], recoveryAck: null, lastBackup: null, tourDone: false });

  const state = { user: null, vk: null, authKey: null, profile: null, items: new Map(), meta: null, sig: new Map(), corrupt: 0 };
  const syncInfo = { state: 'ok', last: 0, message: '' };
  const syncListeners = new Set();
  let writeSeq = 0;
  let syncing = false;
  let failures = 0;
  let blockedUntil = 0;

  const err = (msg, code) => Object.assign(new Error(msg), { code });
  const isUnlocked = () => !!(state.vk && state.user);
  function need() { if (!isUnlocked()) throw err('The vault is locked.', 'LOCKED'); }
  const normEmail = (e) => String(e || '').trim().toLowerCase();
  const validEmail = (e) => /^\S+@\S+\.\S+$/.test(e);

  function checkThrottle() {
    const left = Math.ceil((blockedUntil - Date.now()) / 1000);
    if (left > 0) throw err('Too many attempts. Try again in ' + left + 's.', 'THROTTLED');
  }
  function recordFailure() {
    failures++;
    if (failures >= 4) blockedUntil = Date.now() + Math.min(30, Math.pow(2, failures - 4)) * 1000;
  }

  /* ---------- sync status ---------- */
  function setSync(st, message) {
    if (syncInfo.state === st && !message && st === 'ok') { syncInfo.last = Date.now(); return; }
    syncInfo.state = st; syncInfo.message = message || ''; if (st === 'ok') syncInfo.last = Date.now();
    syncListeners.forEach((fn) => { try { fn(Object.assign({}, syncInfo)); } catch (e) { /* ignore */ } });
  }
  const EXPIRED = new Set(['NO_SESSION', 'bad_jwt', 'session_not_found', 'refresh_token_not_found', 'session_expired', 'refresh_token_already_used']);
  const sessionLost = (e) => e && (EXPIRED.has(e.code) || (e.status === 401 && e.code !== 'OFFLINE'));

  /* ---------- records ---------- */
  async function sealRecord(id, kind, obj) {
    const s = await C.sealJSON(state.vk, obj, id);
    return { id, kind, iv: s.iv, ct: s.ct };
  }
  async function writeRecords(recs) {
    writeSeq++;
    try { await cloud().upsertItems(recs); } catch (e) { if (sessionLost(e)) setSync('expired', e.message); throw e; } finally { writeSeq++; }
    for (const r of recs) state.sig.set(r.id, r.iv);
  }
  async function persistItems(list) { await writeRecords(await Promise.all(list.map((it) => sealRecord(it.id, 'item', it)))); }
  async function persistMetaObj(meta) { await writeRecords([await sealRecord('meta', 'meta', meta)]); }
  async function updateMeta(mutator) {
    need();
    const next = JSON.parse(JSON.stringify(state.meta));
    mutator(next);
    await persistMetaObj(next);
    state.meta = next;
  }

  async function loadAll() {
    const rows = await cloud().listItems();
    const items = new Map();
    const sig = new Map();
    let meta = null;
    let bad = 0;
    for (const r of rows) {
      sig.set(r.id, r.iv);
      try {
        const obj = await C.openJSON(state.vk, r, r.id);
        if (r.kind === 'meta') meta = obj; else items.set(obj.id, obj);
      } catch (e) { bad++; }
    }
    state.items = items; state.sig = sig; state.corrupt = bad;
    state.meta = Object.assign(DEFAULT_META(), meta || {});
    if (!meta) await persistMetaObj(state.meta);
    // auto-purge old trash
    const cutoff = Date.now() - TRASH_DAYS * 86400000;
    const old = Array.from(items.values()).filter((it) => it.trashed && it.trashed < cutoff).map((it) => it.id);
    if (old.length) {
      try { await cloud().deleteItems(old); old.forEach((id) => { items.delete(id); sig.delete(id); }); } catch (e) { /* retry next time */ }
    }
  }

  /** Pull remote changes (other devices). Returns {changed}. */
  async function syncNow() {
    if (!isUnlocked() || syncing) return { changed: false };
    syncing = true;
    const seq = writeSeq;
    try {
      const rows = await cloud().listItems();
      const decoded = [];
      for (const r of rows) {
        if (state.sig.get(r.id) === r.iv) continue;
        try { decoded.push({ r, obj: await C.openJSON(state.vk, r, r.id) }); } catch (e) { /* undecryptable: skip */ }
      }
      if (seq !== writeSeq || !isUnlocked()) return { changed: false }; // a local write happened meanwhile; next poll will catch up
      let changed = false;
      const seen = new Set(rows.map((r) => r.id));
      for (const { r, obj } of decoded) {
        if (r.kind === 'meta') state.meta = Object.assign(DEFAULT_META(), obj); else state.items.set(obj.id, obj);
        state.sig.set(r.id, r.iv); changed = true;
      }
      for (const id of Array.from(state.sig.keys())) {
        if (!seen.has(id)) { state.sig.delete(id); state.items.delete(id); changed = true; }
      }
      setSync('ok');
      return { changed };
    } catch (e) {
      setSync(sessionLost(e) ? 'expired' : e.code === 'OFFLINE' ? 'offline' : 'error', e.message);
      return { changed: false, error: e };
    } finally { syncing = false; }
  }

  /* ---------- account: sign up / sign in ---------- */
  async function signUp(email, password) {
    email = normEmail(email);
    if (!validEmail(email)) throw err('Enter a valid email address.', 'BAD_EMAIL');
    if (String(password || '').length < 10) throw err('Your master password must be at least 10 characters.', 'WEAK');
    const r = await cloud().signUp(email, (await C.deriveKeys(password, email)).authKey);
    VL.device.setEmail(email);
    cloud().clear(); // sign in explicitly so the vault gets set up in one place
    return { signedIn: r.signedIn, needsConfirm: !r.signedIn };
  }
  const resendConfirmation = (email) => cloud().resend(normEmail(email));

  async function begin(user, profile, vkRaw, authKey) {
    state.user = { id: user.id, email: user.email, name: user.email.split('@')[0], color: COLORS[VL.util.hashHue(user.email) % COLORS.length], created: user.created_at ? Date.parse(user.created_at) : Date.now() };
    state.vk = await C.importAes(vkRaw, true);
    state.authKey = authKey;
    state.profile = profile;
    await loadAll();
    VL.device.setEmail(user.email);
    setSync('ok');
  }

  async function unwrapProfile(profile, keys, userId) {
    try {
      const raw = await C.open(keys.encKey, profile.wrapped_vk, 'vk:' + userId);
      if (profile.prev_wrapped_vk) cloud().updateProfile({ prev_wrapped_vk: null }).catch(() => {});
      return raw;
    } catch (e) {
      // A password change that was interrupted half-way: the old wrap still matches the password in use.
      if (profile.prev_wrapped_vk) {
        try {
          const raw = await C.open(keys.encKey, profile.prev_wrapped_vk, 'vk:' + userId);
          await cloud().updateProfile({ wrapped_vk: profile.prev_wrapped_vk, prev_wrapped_vk: null });
          profile.wrapped_vk = profile.prev_wrapped_vk; profile.prev_wrapped_vk = null;
          return raw;
        } catch (e2) { /* fall through */ }
      }
      throw err('Your vault key could not be unlocked with this password. If you changed your password on another device, use that one, or reset with your Recovery Code.', 'VK_UNWRAP');
    }
  }

  async function signInWithKeys(email, keys, knownVk, opts) {
    try { await cloud().signIn(email, keys.authKey); } catch (e) {
      if (e.code === 'invalid_credentials' || (e.status === 400 && /invalid login/i.test(e.message))) { recordFailure(); throw err('Incorrect email or master password.', 'BAD_CREDENTIALS'); }
      if (e.code === 'email_not_confirmed' || /not confirmed/i.test(e.message)) throw err('Please confirm your email first. Check your inbox for the link from Vaultly.', 'EMAIL_NOT_CONFIRMED');
      throw e;
    }
    failures = 0;
    const user = cloud().user();
    let profile = await cloud().getProfile();
    let recoveryCode = null;
    let vkRaw;
    if (!profile && opts && opts.noCreate) {
      cloud().signOut().catch(() => {});
      throw err('This account has no vault yet. Open the Vaultly website once, finish creating it (and save your Recovery Code), then come back.', 'NO_VAULT');
    }
    if (!profile) { // first sign-in ever: create the vault
      vkRaw = randomBytes(32);
      const rec = C.generateRecoveryCode();
      const row = {
        email, kdf: 'pbkdf2-sha256-v2',
        wrapped_vk: await C.seal(keys.encKey, vkRaw, 'vk:' + user.id),
        recovery_wrapped_vk: await C.seal(await C.recoveryKey(rec.bytes, email), vkRaw, 'vkr:' + user.id),
      };
      try { await cloud().createProfile(row); profile = Object.assign({ user_id: user.id }, row); recoveryCode = rec.text; } catch (e) {
        profile = await cloud().getProfile(); // another device won the race
        if (!profile) throw e;
        vkRaw = null;
      }
    }
    if (!vkRaw) vkRaw = knownVk || await unwrapProfile(profile, keys, user.id);
    await begin(user, profile, vkRaw, keys.authKey);
    if (recoveryCode) await updateMeta((m) => { m.recoveryAck = false; });
    return { firstTime: !!recoveryCode, recoveryCode };
  }

  async function signIn(email, password, opts) {
    checkThrottle();
    email = normEmail(email);
    if (!validEmail(email)) throw err('Enter a valid email address.', 'BAD_EMAIL');
    if (!password) throw err('Enter your master password.', 'NO_PASSWORD');
    return signInWithKeys(email, await C.deriveKeys(password, email), null, opts);
  }

  /* Browser-extension support: snapshot / restore an unlocked session (kept in memory-only extension storage). */
  async function exportSession() {
    need();
    return { cloud: cloud().exportSession(), vk: b64e(await exportVkRaw()), profile: state.profile };
  }
  async function restoreSession(snap) {
    if (!snap || !snap.cloud || !snap.vk) throw err('No session to restore.', 'NO_SESSION');
    cloud().restoreSession(snap.cloud);
    try { await begin(snap.cloud.user, snap.profile, b64d(snap.vk), null); } catch (e) { state.user = null; state.vk = null; cloud().clear(); throw e; }
  }

  async function lock() {
    const wasIn = cloud().isSignedIn();
    state.user = null; state.vk = null; state.authKey = null; state.profile = null; state.items = new Map(); state.meta = null; state.sig = new Map();
    if (wasIn) cloud().signOut().catch(() => {}); else cloud().clear();
  }

  async function verifyMasterPassword(pw) {
    need();
    try {
      const keys = await C.deriveKeys(pw, state.user.email);
      await C.open(keys.encKey, state.profile.wrapped_vk, 'vk:' + state.user.id);
      return true;
    } catch (e) { return false; }
  }

  const exportVkRaw = async () => new Uint8Array(await g.crypto.subtle.exportKey('raw', state.vk));

  async function changeMasterPassword(oldPw, newPw) {
    need();
    if (String(newPw).length < 10) throw new Error('Your new master password must be at least 10 characters.');
    const email = state.user.email;
    const profile = (await cloud().getProfile()) || state.profile;
    const oldKeys = await C.deriveKeys(oldPw, email);
    let vkRaw;
    try { vkRaw = await C.open(oldKeys.encKey, profile.wrapped_vk, 'vk:' + state.user.id); } catch (e) { throw new Error('Your current master password is incorrect.'); }
    const newKeys = await C.deriveKeys(newPw, email);
    const wrapped = await C.seal(newKeys.encKey, vkRaw, 'vk:' + state.user.id);
    // Order matters: keep the old wrap until the password change is confirmed, so a crash can never lock you out.
    await cloud().updateProfile({ prev_wrapped_vk: profile.wrapped_vk, wrapped_vk: wrapped });
    await cloud().updatePassword(newKeys.authKey);
    await cloud().updateProfile({ prev_wrapped_vk: null }).catch(() => {});
    state.profile = Object.assign({}, profile, { wrapped_vk: wrapped, prev_wrapped_vk: null });
    state.authKey = newKeys.authKey;
    VL.device.setPasskeys(email, []); // device passkeys were sealed with the old password's auth key
  }

  /* ---------- recovery code ---------- */
  const recoveryStatus = () => ({ hasCode: !!(state.profile && state.profile.recovery_wrapped_vk), confirmed: !!(state.meta && state.meta.recoveryAck) });

  async function regenerateRecoveryCode() {
    need();
    const rec = C.generateRecoveryCode();
    const wrapped = await C.seal(await C.recoveryKey(rec.bytes, state.user.email), await exportVkRaw(), 'vkr:' + state.user.id);
    await cloud().updateProfile({ recovery_wrapped_vk: wrapped });
    state.profile = Object.assign({}, state.profile, { recovery_wrapped_vk: wrapped });
    await updateMeta((m) => { m.recoveryAck = false; });
    return rec.text;
  }
  const confirmRecoveryCode = () => updateMeta((m) => { m.recoveryAck = true; });

  /* ---------- forgot password (email link + Recovery Code) ---------- */
  const requestPasswordReset = (email) => cloud().recover(normEmail(email));

  async function completePasswordReset(tokens, recoveryCodeText, newPassword) {
    if (String(newPassword).length < 10) throw err('Your new master password must be at least 10 characters.', 'WEAK');
    const user = await cloud().adoptSession(tokens);
    const email = normEmail(user.email);
    const profile = await cloud().getProfile();
    const newKeys = await C.deriveKeys(newPassword, email);
    if (profile) {
      if (!profile.recovery_wrapped_vk) throw err('This account has no Recovery Code, so the existing vault can’t be reopened. You can erase it and start over.', 'NO_RECOVERY');
      let vkRaw;
      try { vkRaw = await C.open(await C.recoveryKey(C.parseRecoveryCode(recoveryCodeText), email), profile.recovery_wrapped_vk, 'vkr:' + user.id); }
      catch (e) { throw err(/not valid/.test(e.message) ? e.message : 'That Recovery Code is not correct.', 'BAD_RECOVERY'); }
      await cloud().updateProfile({ wrapped_vk: await C.seal(newKeys.encKey, vkRaw, 'vk:' + user.id), prev_wrapped_vk: null });
    }
    await cloud().updatePassword(newKeys.authKey);
    VL.device.setPasskeys(email, []);
    await cloud().signOut();
    return email;
  }

  /** Forgot everything: erase the account behind a reset link so the email can be used for a fresh start. */
  async function eraseAfterReset(tokens) {
    await cloud().adoptSession(tokens);
    await cloud().deleteAccount();
  }

  /* ---------- device passkey (WebAuthn PRF) one-touch unlock ---------- */
  const passkeyKey = async (prf, email) => C.importAes(await C.hkdf(prf, VL.util.enc.encode(normEmail(email)), 'vaultly/passkey-unlock/v2', 32));

  async function addDevicePasskey(label) {
    need();
    const u = state.user;
    const { credentialId, prfSalt } = await VL.passkeys.registerDevicePasskey({ id: u.id, email: u.email, name: u.email });
    const prf = await VL.passkeys.derivePrf(credentialId, prfSalt);
    const sealed = await C.sealJSON(await passkeyKey(prf, u.email), { authKey: state.authKey, vk: b64e(await exportVkRaw()) }, 'dpk:' + credentialId);
    const entry = { id: credentialId, label: label || 'This device', prfSalt, wrapped: sealed, created: Date.now() };
    VL.device.setPasskeys(u.email, VL.device.getPasskeys(u.email).concat([entry]));
    return entry;
  }
  function removeDevicePasskey(id) { const e = state.user.email; VL.device.setPasskeys(e, VL.device.getPasskeys(e).filter((p) => p.id !== id)); }

  async function unlockWithPasskey(email) {
    checkThrottle();
    email = normEmail(email);
    const entries = VL.device.getPasskeys(email);
    if (!entries.length) throw err('No passkey is set up for this account on this device.', 'NO_PASSKEY');
    const { id, prfOutput } = await VL.passkeys.unlockWithDevicePasskey(entries);
    const entry = entries.find((p) => p.id === id);
    if (!entry) throw err('That passkey is not registered for this account.', 'NO_PASSKEY');
    let payload;
    try { payload = await C.openJSON(await passkeyKey(prfOutput, email), entry.wrapped, 'dpk:' + id); } catch (e) { throw err('The passkey could not unlock this vault.', 'PASSKEY'); }
    try {
      return await signInWithKeys(email, { authKey: payload.authKey }, b64d(payload.vk));
    } catch (e) {
      if (e.code === 'BAD_CREDENTIALS') { VL.device.setPasskeys(email, entries.filter((p) => p.id !== id)); throw err('This passkey is out of date because your master password changed. Sign in with your password, then add the passkey again.', 'PASSKEY_STALE'); }
      throw e;
    }
  }

  async function deleteAccount() {
    need();
    const email = state.user.email;
    await cloud().deleteAccount();
    VL.device.setPasskeys(email, []);
    VL.device.setEmail('');
    await lock();
  }

  /* ---------- items ---------- */
  function blankItem(type, vaultId) {
    const now = Date.now();
    return {
      id: uid('i'), type, vaultId: vaultId || state.meta.vaults[0].id,
      title: '', username: '', password: '', urls: [''], notes: '', totp: null, passkey: null, fields: [],
      favorite: false, trashed: null, created: now, updated: now, pwChangedAt: now, history: [],
    };
  }

  async function saveItem(item) {
    need();
    const prev = state.items.get(item.id);
    const now = Date.now();
    const next = Object.assign({}, item, { updated: now });
    if (prev) {
      if (prev.password && next.password !== prev.password) {
        next.history = [{ password: prev.password, replacedAt: now }].concat(prev.history || []).slice(0, 20);
        next.pwChangedAt = now;
      }
    } else next.pwChangedAt = now;
    await persistItems([next]);
    state.items.set(next.id, next);
    return next;
  }

  async function patchItem(id, patch) {
    const it = state.items.get(id);
    if (!it) return null;
    const next = Object.assign({}, it, patch);
    await persistItems([next]);
    state.items.set(id, next);
    return next;
  }
  const setTrashed = (id, on) => patchItem(id, { trashed: on ? Date.now() : null });
  const toggleFavorite = (id) => patchItem(id, { favorite: !state.items.get(id).favorite });

  async function deleteRecordsRemote(ids) {
    writeSeq++;
    try { await cloud().deleteItems(ids); } catch (e) { if (sessionLost(e)) setSync('expired', e.message); throw e; } finally { writeSeq++; }
    ids.forEach((id) => { state.items.delete(id); state.sig.delete(id); });
  }
  async function removeItem(id) { need(); await deleteRecordsRemote([id]); }
  async function emptyTrash() {
    need();
    const ids = Array.from(state.items.values()).filter((it) => it.trashed).map((it) => it.id);
    if (ids.length) await deleteRecordsRemote(ids);
  }
  async function duplicateItem(id) {
    const it = state.items.get(id);
    const copy = Object.assign(JSON.parse(JSON.stringify(it)), { id: uid('i'), title: it.title + ' (copy)', created: Date.now(), favorite: false, trashed: null, history: [] });
    if (copy.passkey) copy.passkey = null; // never clone a passkey credential
    return saveItem(copy);
  }

  /* ---------- vaults (folders) ---------- */
  async function addVault(name) {
    const v = { id: uid('v'), name: String(name || '').trim() || 'Untitled vault' };
    await updateMeta((m) => { m.vaults.push(v); });
    return v;
  }
  async function renameVault(id, name) {
    if (!String(name).trim()) return;
    await updateMeta((m) => { const v = m.vaults.find((x) => x.id === id); if (v) v.name = String(name).trim(); });
  }
  async function deleteVault(id) {
    need();
    if (state.meta.vaults.length < 2) throw new Error('You need at least one vault.');
    const target = state.meta.vaults.find((v) => v.id !== id).id;
    const moved = Array.from(state.items.values()).filter((it) => it.vaultId === id).map((it) => Object.assign({}, it, { vaultId: target }));
    if (moved.length) { await persistItems(moved); moved.forEach((it) => state.items.set(it.id, it)); }
    await updateMeta((m) => { m.vaults = m.vaults.filter((v) => v.id !== id); });
  }

  /* ---------- backups ---------- */
  async function exportBackup() {
    need();
    const [profile, rows] = await Promise.all([cloud().getProfile(), cloud().listItems()]);
    return {
      format: 'vaultly-backup', version: 2, exportedAt: new Date().toISOString(),
      email: state.user.email, userId: state.user.id, kdf: (profile && profile.kdf) || 'pbkdf2-sha256-v2',
      wrappedVK: profile.wrapped_vk, recoveryWrappedVK: profile.recovery_wrapped_vk || null,
      records: rows.map((r) => ({ id: r.id, kind: r.kind, iv: r.iv, ct: r.ct })),
    };
  }
  const markBackedUp = () => updateMeta((m) => { m.lastBackup = Date.now(); });

  /** Decrypt a backup file (new v2 format, or an old local v1 file) into plain items. Nothing is uploaded yet. */
  async function readBackup(obj, creds) {
    creds = creds || {};
    if (!obj || obj.format !== 'vaultly-backup' || !Array.isArray(obj.records)) throw err('That file is not a Vaultly backup.', 'BAD_FILE');
    let vk;
    let aadFor;
    if (obj.version === 2) {
      if (!obj.email || !obj.userId || !obj.wrappedVK) throw err('The backup is missing account information.', 'BAD_FILE');
      aadFor = (r) => r.id;
      try {
        if (creds.recoveryCode) {
          if (!obj.recoveryWrappedVK) throw new Error('no recovery');
          vk = await C.importAes(await C.open(await C.recoveryKey(C.parseRecoveryCode(creds.recoveryCode), obj.email), obj.recoveryWrappedVK, 'vkr:' + obj.userId));
        } else {
          const keys = await C.deriveKeys(creds.password || '', obj.email);
          vk = await C.importAes(await C.open(keys.encKey, obj.wrappedVK, 'vk:' + obj.userId));
        }
      } catch (e) { throw err(creds.recoveryCode ? 'That Recovery Code does not match this backup.' : 'That master password does not match this backup. Use the password you had when you downloaded it.', 'BAD_BACKUP_KEY'); }
    } else if (obj.version === 1 && obj.account) {
      const a = obj.account;
      aadFor = (r) => a.id + ':' + r.id;
      try {
        const raw = await C.open(await C.importAes(await C.deriveUnlockKey(creds.password || '', C.parseSecretKey(creds.secretKey), b64d(a.kdf.salt), a.kdf.iter)), a.wrappedVK, a.id + ':vk');
        vk = await C.importAes(raw);
      } catch (e) { throw err('The master password or Secret Key does not match this old backup.', 'BAD_BACKUP_KEY'); }
    } else throw err('This backup version is not supported.', 'BAD_FILE');

    const items = [];
    let vaults = [];
    let bad = 0;
    for (const r of obj.records) {
      try {
        const o = await C.openJSON(vk, r, aadFor(r));
        if (r.kind === 'meta') vaults = (o.vaults || []).filter((v) => v && v.id && v.name); else items.push(o);
      } catch (e) { bad++; }
    }
    return { items, vaults, skipped: bad, from: obj.version === 2 ? obj.email : obj.account.email };
  }

  /** Merge decrypted backup contents into the signed-in vault (newer copy of an item wins). */
  async function applyImport(data) {
    need();
    const have = new Set(state.meta.vaults.map((v) => v.id));
    const newVaults = data.vaults.filter((v) => !have.has(v.id));
    if (newVaults.length) await updateMeta((m) => { m.vaults.push(...newVaults); });
    const valid = new Set(state.meta.vaults.map((v) => v.id));
    const fallback = state.meta.vaults[0].id;
    let added = 0, updated = 0, same = 0;
    const toWrite = [];
    for (const raw of data.items) {
      if (!raw || !raw.id || !raw.type) continue;
      const it = Object.assign(blankItem(raw.type, fallback), raw, { urls: raw.urls && raw.urls.length ? raw.urls : [''] });
      if (!valid.has(it.vaultId)) it.vaultId = fallback;
      const cur = state.items.get(it.id);
      if (!cur) { toWrite.push(it); added++; } else if ((it.updated || 0) > (cur.updated || 0)) { toWrite.push(it); updated++; } else same++;
    }
    for (let i = 0; i < toWrite.length; i += 50) {
      const chunk = toWrite.slice(i, i + 50);
      await persistItems(chunk);
      chunk.forEach((it) => state.items.set(it.id, it));
    }
    return { added, updated, same };
  }

  async function importLogins(list, vaultId) {
    need();
    const items = list.map((p) => {
      const it = Object.assign(blankItem(p.type || 'login', vaultId), p);
      if (!it.urls || !it.urls.length) it.urls = [''];
      return it;
    });
    for (let i = 0; i < items.length; i += 50) {
      const chunk = items.slice(i, i + 50);
      await persistItems(chunk);
      chunk.forEach((it) => state.items.set(it.id, it));
    }
    return items.length;
  }

  const markTourDone = () => updateMeta((m) => { m.tourDone = true; });

  VL.vault = {
    isUnlocked, current: () => state.user, items: () => Array.from(state.items.values()),
    getItem: (id) => state.items.get(id), vaults: () => (state.meta ? state.meta.vaults : []), meta: () => state.meta, corrupt: () => state.corrupt,
    signUp, resendConfirmation, signIn, lock, verifyMasterPassword, changeMasterPassword,
    recoveryStatus, regenerateRecoveryCode, confirmRecoveryCode, requestPasswordReset, completePasswordReset, eraseAfterReset,
    addDevicePasskey, removeDevicePasskey, unlockWithPasskey, devicePasskeys: () => (state.user ? VL.device.getPasskeys(state.user.email) : []), deleteAccount,
    blankItem, saveItem, setTrashed, toggleFavorite, removeItem, emptyTrash, duplicateItem,
    addVault, renameVault, deleteVault, exportBackup, markBackedUp, readBackup, applyImport, importLogins, markTourDone,
    exportSession, restoreSession,
    syncNow, syncStatus: () => Object.assign({}, syncInfo), onSync: (fn) => { syncListeners.add(fn); return () => syncListeners.delete(fn); },
    TRASH_DAYS,
  };
})(globalThis);

/* Vaultly extension — background service worker (Chrome) / event page (Firefox). The only place the vault is unlocked.
 * Popup, passkey prompt and page scripts all talk to it by message, so there is exactly one session
 * (refresh tokens are single-use). The unlocked session lives in chrome.storage.session, which is
 * memory-only, never synced, and not readable by content scripts. */
// Chrome/Edge/Brave run this as a service worker and load the libraries here; Firefox runs it as an event
// page whose manifest lists the same files in the same order, so there is nothing to import.
if (typeof importScripts === 'function') importScripts('lib/config.js', 'lib/util.js', 'lib/crypto.js', 'lib/totp.js', 'lib/passkeys.js', 'lib/cloud.js', 'lib/vault.js', 'js/match.js');

const VL = globalThis.VL;
const V = VL.vault;
const M = VL.match;
const { b64uD } = VL.util;
const DEFAULTS = { autolockMin: 15, passkeys: true, autofill: true, siteIcons: true, disabledSites: [] };
const CONTENT_CMDS = new Set(['af.matches', 'af.fill', 'af.code', 'af.unlock', 'pk.request', 'pk.cancel', 'pk.config']);
const pending = new Map(); // passkey requests waiting for the user

/* ---------------- settings & session ---------------- */
async function settings() {
  const { settings: s } = await chrome.storage.local.get('settings');
  return Object.assign({}, DEFAULTS, s || {});
}

VL.cloud.onSession(async (s) => { // keep the stored snapshot in step with refreshed tokens
  if (s && V.isUnlocked()) { try { await chrome.storage.session.set({ sess: await V.exportSession() }); } catch (e) { /* ignore */ } }
});

async function persist() { await chrome.storage.session.set({ sess: await V.exportSession() }); }

async function touch() {
  const min = (await settings()).autolockMin;
  if (!min) { await chrome.storage.session.remove('lockAt'); await chrome.alarms.clear('autolock'); return; }
  const when = Date.now() + min * 60000;
  await chrome.storage.session.set({ lockAt: when });
  await chrome.alarms.create('autolock', { when });
}

async function doLock() {
  await V.lock();
  await chrome.storage.session.remove(['sess', 'lockAt']);
  await chrome.alarms.clear('autolock');
}

let restoring = null;
function ensure() {
  if (V.isUnlocked()) return Promise.resolve(true);
  if (restoring) return restoring;
  restoring = (async () => {
    try {
      const { sess, lockAt } = await chrome.storage.session.get(['sess', 'lockAt']);
      if (!sess) return false;
      if (lockAt && Date.now() > lockAt) { await doLock(); return false; }
      await V.restoreSession(sess);
      return true;
    } catch (e) {
      if (e.code !== 'OFFLINE') await chrome.storage.session.remove(['sess', 'lockAt']); // keep it when merely offline
      return false;
    } finally { restoring = null; }
  })();
  return restoring;
}

chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name !== 'autolock') return;
  const { lockAt } = await chrome.storage.session.get('lockAt');
  if (lockAt && Date.now() >= lockAt - 500) await doLock();
});
chrome.idle.setDetectionInterval(60);
chrome.idle.onStateChanged.addListener((st) => { if (st === 'locked') doLock(); });

/* ---------------- helpers ---------------- */
const fail = (message, code) => Object.assign(new Error(message), { code });
const needUnlocked = async () => { if (!(await ensure())) throw fail('Vaultly is locked.', 'LOCKED'); };
const live = () => V.items().filter((i) => !i.trashed);
const siteDisabled = (s, host) => (s.disabledSites || []).includes(M.baseDomain(host));

function brief(it, url) {
  return {
    id: it.id, type: it.type, title: it.title || 'Untitled', username: it.username || '', host: (it.urls || []).map((u) => { const p = u && M.parse(u); return p ? p.hostname : ''; }).find(Boolean) || '',
    hasPassword: !!it.password, hasTotp: !!it.totp, hasPasskey: !!it.passkey, favorite: !!it.favorite, updated: it.updated || 0,
    match: url ? M.itemMatches(it, url) : false,
  };
}

async function codeFor(it) {
  const period = it.totp.period || 30;
  const code = await VL.totp.generate(it.totp);
  return { code, remaining: period - (Math.floor(Date.now() / 1000) % period) };
}

async function activeTabUrl(tabId) {
  const tab = await chrome.tabs.get(tabId);
  return tab && tab.url;
}

/* ---------------- passkeys ---------------- */
function candidates(r) {
  const allow = (r.options.allowCredentials || []).map((c) => c.id);
  return live().filter((i) => i.passkey && i.passkey.rpId === r.rpId && (!allow.length || allow.includes(i.passkey.credentialId)));
}

function finish(id, result) {
  const r = pending.get(id);
  if (!r) return;
  pending.delete(id);
  clearTimeout(r.timer);
  if (r.windowId != null) chrome.windows.remove(r.windowId).catch(() => {});
  r.resolve(result);
}

async function passkeyRequest(msg, sender) {
  const s = await settings();
  if (!s.passkeys || !sender.url) return { fallback: true };
  const url = new URL(sender.url);
  if (!M.secure(url) || siteDisabled(s, url.hostname)) return { fallback: true };
  const o = msg.options || {};
  const rpId = String((msg.kind === 'create' ? o.rp && o.rp.id : o.rpId) || url.hostname).toLowerCase();
  if (!M.validRpId(rpId, url.origin)) return { error: 'SecurityError' };
  if (msg.kind === 'create') {
    const algs = o.pubKeyCredParams || [];
    if (algs.length && !algs.some((a) => a.alg === -7)) return { fallback: true };
    if (o.authenticatorSelection && o.authenticatorSelection.authenticatorAttachment === 'cross-platform') return { fallback: true };
    if (!o.user || !o.user.id || !o.challenge) return { fallback: true };
  } else if (!o.challenge) return { fallback: true };

  const id = crypto.randomUUID();
  const r = { id, kind: msg.kind, origin: url.origin, rpId, options: o, tabId: sender.tab && sender.tab.id, windowId: null };
  if (msg.kind === 'get' && (await ensure()) && !candidates(r).length) return { fallback: true }; // nothing of ours for this site: let the browser handle it
  const result = new Promise((resolve) => {
    r.resolve = resolve;
    const ms = Math.min(Math.max(Number(o.timeout) || 300000, 15000), 600000);
    r.timer = setTimeout(() => finish(id, { error: 'NotAllowedError' }), ms);
  });
  pending.set(id, r);
  try {
    const w = await chrome.windows.create({ url: chrome.runtime.getURL('prompt/prompt.html?id=' + id), type: 'popup', width: 440, height: 600, focused: true });
    r.windowId = w.id;
  } catch (e) { finish(id, { fallback: true }); }
  r.cancelId = msg.reqId;
  return result;
}

chrome.windows.onRemoved.addListener((winId) => {
  for (const r of pending.values()) if (r.windowId === winId) { r.windowId = null; finish(r.id, { error: 'NotAllowedError' }); }
});

async function approve(id, itemId) {
  const r = pending.get(id);
  if (!r) throw fail('This request is no longer active.', 'GONE');
  await needUnlocked();
  const o = r.options;
  if (r.kind === 'create') {
    const userHandle = o.user.id;
    const excluded = (o.excludeCredentials || []).map((c) => c.id);
    if (live().some((i) => i.passkey && i.passkey.rpId === r.rpId && excluded.includes(i.passkey.credentialId))) { finish(id, { error: 'InvalidStateError' }); return { ok: true }; }
    const pk = await VL.passkeys.createStoredPasskey({ rpId: r.rpId, rpName: (o.rp && o.rp.name) || r.rpId, username: o.user.name || '', displayName: o.user.displayName || o.user.name || '', userHandle });
    pk.rpId = r.rpId; // keep exactly what the site asked for (no "www." stripping): the RP ID hash must match
    const existing = live().find((i) => i.passkey && i.passkey.rpId === r.rpId && i.passkey.userHandle === userHandle);
    let item;
    if (existing) item = Object.assign({}, existing, { passkey: pk, username: o.user.name || existing.username });
    else {
      item = V.blankItem('passkey');
      Object.assign(item, { title: (o.rp && o.rp.name) || r.rpId, username: o.user.name || '', urls: ['https://' + r.rpId], passkey: pk });
    }
    await V.saveItem(item); // saved BEFORE the site gets the credential, so a failed save never orphans a passkey
    finish(id, { ok: true, result: await VL.passkeys.createRegistration(pk, b64uD(o.challenge), r.origin) });
  } else {
    const it = V.getItem(itemId);
    if (!it || !it.passkey || !candidates(r).some((c) => c.id === it.id)) throw fail('That passkey is not valid for this site.', 'BAD_ITEM');
    const result = await VL.passkeys.signAssertion(it.passkey, b64uD(o.challenge), r.origin);
    V.saveItem(Object.assign({}, it, { passkey: Object.assign({}, it.passkey, { lastUsedAt: Date.now() }) })).catch(() => {});
    finish(id, { ok: true, result });
  }
  await touch();
  return { ok: true };
}

/* ---------------- message router ---------------- */
async function handle(msg, sender) {
  const ownPage = sender.url && sender.url.startsWith(chrome.runtime.getURL(''));
  if (!ownPage && !CONTENT_CMDS.has(msg.cmd)) throw fail('Not allowed.', 'FORBIDDEN');
  switch (msg.cmd) {
    /* --- shared by popup and prompt --- */
    case 'status': {
      const unlocked = await ensure();
      const { email } = await chrome.storage.local.get('email');
      return { unlocked, email: unlocked ? V.current().email : email || '', settings: await settings() };
    }
    case 'signIn': {
      await V.signIn(msg.email, msg.password, { noCreate: true });
      await persist(); await touch();
      await chrome.storage.local.set({ email: V.current().email });
      return { ok: true, email: V.current().email };
    }
    case 'lock': await doLock(); return { ok: true };
    case 'settings.get': return settings();
    case 'settings.set': {
      const next = Object.assign(await settings(), msg.patch || {});
      next.autolockMin = Math.max(0, Math.min(1440, Number(next.autolockMin) || 0));
      await chrome.storage.local.set({ settings: next });
      if (V.isUnlocked()) await touch();
      return next;
    }
    /* --- popup --- */
    case 'list': {
      await needUnlocked(); await touch();
      const q = String(msg.q || '').trim().toLowerCase();
      let items = live().filter((i) => i.type === 'login' || i.type === 'totp' || i.passkey || i.totp);
      if (q) items = items.filter((i) => [i.title, i.username, (i.urls || []).join(' ')].join(' ').toLowerCase().includes(q));
      const out = items.map((i) => brief(i, msg.url)).sort((a, b) => (b.match - a.match) || (b.favorite - a.favorite) || (b.updated - a.updated));
      return { items: out.slice(0, 300), total: out.length };
    }
    case 'reveal': {
      await needUnlocked(); await touch();
      const it = V.getItem(msg.id);
      if (!it) throw fail('Item not found.', 'NOT_FOUND');
      if (msg.field === 'code') { if (!it.totp) throw fail('No authenticator code on this item.', 'NO_TOTP'); return codeFor(it); }
      if (msg.field === 'password') return { value: it.password || '' };
      if (msg.field === 'username') return { value: it.username || '' };
      throw fail('Unknown field.', 'BAD_FIELD');
    }
    case 'fillActive': {
      await needUnlocked(); await touch();
      const it = V.getItem(msg.id);
      const url = await activeTabUrl(msg.tabId);
      if (!it || !M.itemMatches(it, url)) throw fail('This item is not saved for this website, so Vaultly won’t fill it here.', 'NO_MATCH');
      await chrome.tabs.sendMessage(msg.tabId, { cmd: 'fill', username: it.username || '', password: it.password || '' });
      return { ok: true };
    }
    case 'fillCode': {
      await needUnlocked();
      const it = V.getItem(msg.id);
      const url = await activeTabUrl(msg.tabId);
      if (!it || !it.totp || !M.itemMatches(it, url)) throw fail('No matching authenticator code for this website.', 'NO_MATCH');
      await chrome.tabs.sendMessage(msg.tabId, { cmd: 'fillCode', code: (await codeFor(it)).code });
      return { ok: true };
    }
    /* --- passkey prompt window --- */
    case 'prompt.get': {
      const r = pending.get(msg.id);
      if (!r) throw fail('This request has ended.', 'GONE');
      const unlocked = await ensure();
      const o = r.options;
      const { email } = await chrome.storage.local.get('email');
      return {
        kind: r.kind, origin: r.origin, rpId: r.rpId, unlocked, email: email || '', siteIcons: (await settings()).siteIcons,
        user: r.kind === 'create' ? { name: (o.user && o.user.name) || '', displayName: (o.user && o.user.displayName) || '' } : null,
        rpName: r.kind === 'create' ? (o.rp && o.rp.name) || r.rpId : r.rpId,
        candidates: unlocked && r.kind === 'get' ? candidates(r).map((i) => ({ id: i.id, username: i.passkey.username || i.username || '', displayName: i.passkey.displayName || '', lastUsedAt: i.passkey.lastUsedAt || null })) : [],
        existing: unlocked && r.kind === 'create' ? live().filter((i) => i.passkey && i.passkey.rpId === r.rpId && i.passkey.userHandle === o.user.id).length : 0,
      };
    }
    case 'prompt.approve': return approve(msg.id, msg.itemId);
    case 'prompt.decline': finish(msg.id, msg.fallback ? { fallback: true } : { error: 'NotAllowedError' }); return { ok: true };
    case 'ping': return { ok: true };
    /* --- content scripts (page-adjacent: every request is re-checked against the sender's URL) --- */
    case 'pk.request': return passkeyRequest(msg, sender);
    case 'pk.cancel': for (const r of pending.values()) if (r.cancelId === msg.reqId && r.tabId === (sender.tab && sender.tab.id)) finish(r.id, { error: 'AbortError' }); return { ok: true };
    case 'pk.config': { const s = await settings(); return { passkeys: s.passkeys }; }
    case 'af.unlock': try { await chrome.action.openPopup(); } catch (e) { /* needs a recent Chrome; the toolbar icon still works */ } return { ok: true };
    case 'af.matches': {
      const s = await settings();
      const url = sender.url;
      if (!s.autofill || !url || !M.secure(new URL(url)) || siteDisabled(s, new URL(url).hostname)) return { enabled: false };
      if (!(await ensure())) return { enabled: true, locked: true };
      const m = live().filter((i) => M.itemMatches(i, url));
      return {
        enabled: true, locked: false,
        logins: m.filter((i) => i.password || i.username).map((i) => ({ id: i.id, title: i.title || 'Untitled', username: i.username || '' })),
        codes: m.filter((i) => i.totp).map((i) => ({ id: i.id, title: i.title || 'Untitled', username: (i.totp.account || i.username || '') })),
      };
    }
    case 'af.fill': case 'af.code': {
      await needUnlocked();
      const it = V.getItem(msg.id);
      if (!it || it.trashed || !M.itemMatches(it, sender.url)) throw fail('Not saved for this site.', 'NO_MATCH');
      await touch();
      if (msg.cmd === 'af.code') { if (!it.totp) throw fail('No code.', 'NO_TOTP'); return codeFor(it); }
      return { username: it.username || '', password: it.password || '' };
    }
    default: throw fail('Unknown command.', 'BAD_CMD');
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handle(msg || {}, sender).then(sendResponse, (e) => sendResponse({ error: { message: e.message, code: e.code || '' } }));
  return true;
});

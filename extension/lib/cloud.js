/* Vaultly — Supabase REST client (no dependencies).
 * Talks to Supabase Auth (GoTrue) and the database (PostgREST) with plain fetch(),
 * so the strict Content-Security-Policy can stay free of third-party scripts.
 * Only ciphertext and an auth key derived from your master password are ever sent. */
(function (g) {
  'use strict';
  const VL = (g.VL = g.VL || {});

  const session = { access: null, refresh: null, expiresAt: 0, user: null };
  let refreshing = null;
  let sessionListener = null;

  const cfg = () => VL.config.supabase;
  const configured = () => !!(cfg() && /^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(cfg().url) && cfg().key && !/YOUR_/i.test(cfg().key));

  function apiError(message, status, code) {
    const e = new Error(message);
    e.status = status;
    e.code = code || '';
    return e;
  }

  function messageFrom(data, status) {
    if (data && typeof data === 'object') {
      const m = data.msg || data.error_description || data.message || (typeof data.error === 'string' ? data.error : '');
      if (m) return String(m);
    }
    if (status === 429) return 'Too many attempts. Please wait a minute and try again.';
    return 'The server returned an error (' + status + ').';
  }
  const codeFrom = (data) => (data && typeof data === 'object' ? String(data.error_code || (typeof data.code === 'string' ? data.code : '') || '') : '');

  async function raw(path, opts) {
    opts = opts || {};
    const headers = Object.assign({ apikey: cfg().key }, opts.headers || {});
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    if (opts.auth) {
      if (!session.access) throw apiError('You are signed out.', 401, 'NO_SESSION');
      headers.Authorization = 'Bearer ' + session.access;
    }
    let res;
    try {
      res = await fetch(cfg().url + path, {
        method: opts.method || 'GET', headers, cache: 'no-store', referrerPolicy: 'no-referrer',
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      });
    } catch (e) {
      throw apiError('Can’t reach the server. Check your internet connection.', 0, 'OFFLINE');
    }
    const text = await res.text();
    let data = null;
    if (text) { try { data = JSON.parse(text); } catch (e) { data = text; } }
    if (!res.ok) throw apiError(messageFrom(data, res.status), res.status, codeFrom(data));
    return data;
  }

  function setSession(d) {
    session.access = d.access_token;
    session.refresh = d.refresh_token || session.refresh;
    session.expiresAt = Date.now() + (Number(d.expires_in) || 3600) * 1000;
    if (d.user) session.user = d.user;
    notify();
  }

  /* The browser extension keeps the session in memory-only extension storage between service-worker wake-ups. */
  const exportSession = () => (session.access ? { access: session.access, refresh: session.refresh, expiresAt: session.expiresAt, user: session.user } : null);
  function notify() { if (sessionListener) { try { sessionListener(exportSession()); } catch (e) { /* ignore */ } } }
  function restoreSession(s) { session.access = s.access; session.refresh = s.refresh; session.expiresAt = s.expiresAt || 0; session.user = s.user || null; }
  const onSession = (fn) => { sessionListener = fn; };

  function refresh() {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      try {
        if (!session.refresh) throw apiError('You are signed out.', 401, 'NO_SESSION');
        setSession(await raw('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: session.refresh } }));
      } finally { refreshing = null; }
    })();
    return refreshing;
  }

  async function authed(path, opts) {
    if (session.access && session.refresh && Date.now() > session.expiresAt - 60000) await refresh();
    try {
      return await raw(path, Object.assign({ auth: true }, opts));
    } catch (e) {
      if (e.status === 401 && session.refresh && e.code !== 'NO_SESSION') {
        await refresh();
        return raw(path, Object.assign({ auth: true }, opts));
      }
      throw e;
    }
  }

  const redirectUrl = () => (g.location && /^https?:/.test(g.location.protocol) ? g.location.origin + g.location.pathname : '');
  const rq = (r) => (r ? '?redirect_to=' + encodeURIComponent(r) : '');

  /* ---------------- auth ---------------- */
  async function signUp(email, password) {
    const d = await raw('/auth/v1/signup' + rq(redirectUrl()), { method: 'POST', body: { email, password } });
    if (d && d.access_token) { setSession(d); return { signedIn: true }; }
    const u = d && (d.user || d);
    if (u && Array.isArray(u.identities) && u.identities.length === 0) throw apiError('An account with this email already exists. Try signing in instead.', 422, 'user_already_exists');
    return { signedIn: false };
  }

  async function signIn(email, password) {
    const d = await raw('/auth/v1/token?grant_type=password', { method: 'POST', body: { email, password } });
    setSession(d);
    return session.user;
  }

  async function signOut() {
    const token = session.access;
    clear(); // wipe tokens from memory immediately, whatever the network does next
    if (!token) return;
    try { await raw('/auth/v1/logout?scope=local', { method: 'POST', headers: { Authorization: 'Bearer ' + token } }); } catch (e) { /* best effort */ }
  }

  function clear() { session.access = null; session.refresh = null; session.expiresAt = 0; session.user = null; notify(); }

  const resend = (email) => raw('/auth/v1/resend' + rq(redirectUrl()), { method: 'POST', body: { type: 'signup', email } });
  const recover = (email) => raw('/auth/v1/recover' + rq(redirectUrl()), { method: 'POST', body: { email } });

  /** Use the temporary session Supabase puts in the URL of a password-reset email link. */
  async function adoptSession(tokens) {
    setSession({ access_token: tokens.access_token, refresh_token: tokens.refresh_token, expires_in: tokens.expires_in });
    session.user = await raw('/auth/v1/user', { auth: true });
    return session.user;
  }

  const updatePassword = (password) => authed('/auth/v1/user', { method: 'PUT', body: { password } });
  const deleteAccount = async () => { await authed('/rest/v1/rpc/delete_my_account', { method: 'POST', body: {} }); clear(); };

  /* ---------------- database ---------------- */
  const requireUser = () => { if (!session.user) throw apiError('You are signed out.', 401, 'NO_SESSION'); return session.user.id; };

  async function getProfile() {
    const rows = await authed('/rest/v1/profiles?select=*&limit=1');
    return rows && rows[0] ? rows[0] : null;
  }
  const createProfile = (row) => authed('/rest/v1/profiles', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: Object.assign({ user_id: requireUser() }, row) });
  const updateProfile = (patch) => authed('/rest/v1/profiles?user_id=eq.' + encodeURIComponent(requireUser()), { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: patch });

  async function listItems() {
    const out = [];
    const page = 1000;
    for (let offset = 0; ; offset += page) {
      const rows = await authed('/rest/v1/vault_items?select=id,kind,iv,ct,updated_at&order=updated_at.asc,id.asc&limit=' + page + '&offset=' + offset);
      out.push(...rows);
      if (rows.length < page) break;
    }
    return out;
  }

  async function upsertItems(rows) {
    for (let i = 0; i < rows.length; i += 100) {
      await authed('/rest/v1/vault_items?on_conflict=user_id,id', {
        method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: rows.slice(i, i + 100).map((r) => ({ id: r.id, kind: r.kind, iv: r.iv, ct: r.ct })),
      });
    }
  }

  async function deleteItems(ids) {
    for (let i = 0; i < ids.length; i += 50) {
      await authed('/rest/v1/vault_items?id=in.(' + ids.slice(i, i + 50).map((x) => encodeURIComponent(x)).join(',') + ')', { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
    }
  }

  VL.cloud = {
    configured, redirectUrl,
    user: () => session.user, isSignedIn: () => !!session.access,
    exportSession, restoreSession, onSession,
    signUp, signIn, signOut, clear, resend, recover, adoptSession, updatePassword, deleteAccount,
    getProfile, createProfile, updateProfile, listItems, upsertItems, deleteItems,
  };
})(globalThis);

/* Vaultly — in-memory mock of the parts of Supabase the app uses (Auth + PostgREST + RLS).
 * Used by the Node tests (via a fake fetch) and by the browser test (via Playwright routing).
 * It is a test double only: it is NOT shipped to the browser. */
'use strict';
const crypto = require('crypto');

function createMockBackend(opts) {
  opts = Object.assign({ key: 'sb_publishable_test', confirmEmail: false, offline: false }, opts);
  const state = { users: new Map(), tokens: new Map(), refresh: new Map(), profiles: new Map(), items: new Map(), outbox: [], requests: [] };
  const CORS = {
    'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
    'access-control-expose-headers': '*',
  };
  const rid = () => crypto.randomBytes(24).toString('base64url');
  const uuid = () => crypto.randomUUID();
  const res = (status, body, extra) => ({ status, headers: Object.assign({ 'content-type': 'application/json' }, CORS, extra || {}), body: body === undefined || body === null ? '' : JSON.stringify(body) });
  const authErr = (status, error_code, msg) => res(status, { code: status, error_code, msg });

  function newSession(user) {
    const access = 'at_' + rid();
    const refresh = 'rt_' + rid();
    state.tokens.set(access, user.id);
    state.refresh.set(refresh, user.id);
    return { access_token: access, refresh_token: refresh, expires_in: 3600, token_type: 'bearer', user: publicUser(user) };
  }
  const publicUser = (u) => ({ id: u.id, email: u.email, email_confirmed_at: u.confirmed ? new Date().toISOString() : null, identities: [{ id: u.id }] });
  const byEmail = (email) => Array.from(state.users.values()).find((u) => u.email === String(email).toLowerCase());

  function userFor(headers) {
    const m = /^Bearer (.+)$/.exec(headers.authorization || '');
    return m && state.tokens.has(m[1]) ? state.users.get(state.tokens.get(m[1])) : null;
  }

  function filterRows(rows, params) {
    for (const [k, v] of params) {
      if (['select', 'order', 'limit', 'offset', 'on_conflict'].includes(k)) continue;
      let m;
      if ((m = /^eq\.(.*)$/.exec(v))) rows = rows.filter((r) => String(r[k]) === m[1]);
      else if ((m = /^in\.\((.*)\)$/.exec(v))) { const set = new Set(m[1].split(',').map(decodeURIComponent)); rows = rows.filter((r) => set.has(String(r[k]))); }
    }
    return rows;
  }
  function page(rows, params) {
    const order = params.get('order');
    if (order) {
      const keys = order.split(',').map((o) => o.split('.')[0]);
      rows = rows.slice().sort((a, b) => { for (const k of keys) { if (a[k] < b[k]) return -1; if (a[k] > b[k]) return 1; } return 0; });
    }
    const off = Number(params.get('offset') || 0);
    const lim = params.get('limit') ? Number(params.get('limit')) : 1000;
    return rows.slice(off, off + lim);
  }

  function handle(req) {
    const u = new URL(req.url);
    const method = (req.method || 'GET').toUpperCase();
    const headers = {};
    for (const k of Object.keys(req.headers || {})) headers[k.toLowerCase()] = req.headers[k];
    const body = req.body ? (typeof req.body === 'string' ? JSON.parse(req.body) : req.body) : null;
    state.requests.push(method + ' ' + u.pathname);

    if (method === 'OPTIONS') return { status: 204, headers: CORS, body: '' };
    if (opts.offline) return res(503, { message: 'down' });
    if (headers.apikey !== opts.key) return res(401, { message: 'Invalid API key', hint: 'bad apikey' });
    const p = u.pathname;

    /* ---------- auth ---------- */
    if (p === '/auth/v1/signup' && method === 'POST') {
      const email = String(body.email || '').toLowerCase();
      if (!/^\S+@\S+\.\S+$/.test(email)) return authErr(400, 'validation_failed', 'Unable to validate email address: invalid format');
      if (String(body.password || '').length < 6) return authErr(422, 'weak_password', 'Password should be at least 6 characters.');
      const existing = byEmail(email);
      if (existing) return res(200, { id: uuid(), email, identities: [] }); // Supabase's obfuscated "already registered" reply
      const user = { id: uuid(), email, password: body.password, confirmed: !opts.confirmEmail };
      state.users.set(user.id, user);
      if (opts.confirmEmail) { state.outbox.push({ type: 'signup', email }); return res(200, publicUser(user)); }
      return res(200, newSession(user));
    }
    if (p === '/auth/v1/token' && method === 'POST') {
      const grant = u.searchParams.get('grant_type');
      if (grant === 'password') {
        const user = byEmail(body.email);
        if (!user || user.password !== body.password) return authErr(400, 'invalid_credentials', 'Invalid login credentials');
        if (!user.confirmed) return authErr(400, 'email_not_confirmed', 'Email not confirmed');
        return res(200, newSession(user));
      }
      if (grant === 'refresh_token') {
        const id = state.refresh.get(body.refresh_token);
        if (!id) return authErr(400, 'refresh_token_not_found', 'Invalid Refresh Token: Refresh Token Not Found');
        state.refresh.delete(body.refresh_token);
        return res(200, newSession(state.users.get(id)));
      }
    }
    if (p === '/auth/v1/logout' && method === 'POST') {
      const m = /^Bearer (.+)$/.exec(headers.authorization || '');
      if (m) state.tokens.delete(m[1]);
      return res(204);
    }
    if (p === '/auth/v1/resend' && method === 'POST') {
      const user = byEmail(body.email);
      if (user && !user.confirmed) state.outbox.push({ type: 'signup', email: user.email });
      return res(200, {});
    }
    if (p === '/auth/v1/recover' && method === 'POST') {
      const user = byEmail(body.email);
      if (user) { const s = newSession(user); state.outbox.push({ type: 'recovery', email: user.email, access_token: s.access_token, refresh_token: s.refresh_token }); }
      return res(200, {});
    }
    if (p === '/auth/v1/user') {
      const user = userFor(headers);
      if (!user) return authErr(401, 'bad_jwt', 'invalid JWT');
      if (method === 'GET') return res(200, publicUser(user));
      if (method === 'PUT') {
        if (body.password) {
          if (String(body.password).length < 6) return authErr(422, 'weak_password', 'Password should be at least 6 characters.');
          if (body.password === user.password) return authErr(422, 'same_password', 'New password should be different from the old password.');
          user.password = body.password;
        }
        return res(200, publicUser(user));
      }
    }

    /* ---------- database (RLS: every row is scoped to the caller) ---------- */
    if (p.startsWith('/rest/v1/')) {
      const user = userFor(headers);
      if (!user) return res(401, { code: 'PGRST301', message: 'JWT required', hint: null });
      const table = p.slice('/rest/v1/'.length);

      if (table === 'rpc/delete_my_account' && method === 'POST') {
        state.users.delete(user.id); state.profiles.delete(user.id);
        for (const [k, r] of state.items) if (r.user_id === user.id) state.items.delete(k);
        return res(204);
      }
      if (table === 'profiles') {
        if (method === 'GET') { const row = state.profiles.get(user.id); return res(200, row ? filterRows([row], u.searchParams) : []); }
        if (method === 'POST') {
          if (state.profiles.has(user.id)) return res(409, { code: '23505', message: 'duplicate key value violates unique constraint "profiles_pkey"' });
          if (body.user_id !== user.id) return res(403, { code: '42501', message: 'new row violates row-level security policy for table "profiles"' });
          if (!body.wrapped_vk || !body.wrapped_vk.iv || !body.wrapped_vk.ct) return res(400, { code: '23514', message: 'violates check constraint "wrapped_vk_shape"' });
          state.profiles.set(user.id, Object.assign({ kdf: 'pbkdf2-sha256-v2', recovery_wrapped_vk: null, created_at: new Date().toISOString() }, body, { updated_at: new Date().toISOString() }));
          return res(201);
        }
        if (method === 'PATCH') {
          const row = state.profiles.get(user.id);
          if (row) Object.assign(row, body, { user_id: user.id, updated_at: new Date().toISOString() });
          return res(204);
        }
      }
      if (table === 'vault_items') {
        const mine = () => Array.from(state.items.values()).filter((r) => r.user_id === user.id);
        if (method === 'GET') return res(200, page(filterRows(mine(), u.searchParams), u.searchParams).map((r) => ({ id: r.id, kind: r.kind, iv: r.iv, ct: r.ct, updated_at: r.updated_at })));
        if (method === 'POST') {
          const rows = Array.isArray(body) ? body : [body];
          for (const r of rows) {
            if (!r.id || !['item', 'meta'].includes(r.kind) || !r.iv || !r.ct) return res(400, { code: '23514', message: 'violates check constraint' });
            if (r.user_id && r.user_id !== user.id) return res(403, { code: '42501', message: 'new row violates row-level security policy for table "vault_items"' });
          }
          for (const r of rows) {
            const key = user.id + '/' + r.id;
            const prev = state.items.get(key);
            state.items.set(key, { user_id: user.id, id: r.id, kind: r.kind, iv: r.iv, ct: r.ct, updated_at: new Date().toISOString() });
            if (!prev && opts.onInsert) opts.onInsert(r);
          }
          return res(201);
        }
        if (method === 'DELETE') {
          for (const r of filterRows(mine(), u.searchParams)) state.items.delete(user.id + '/' + r.id);
          return res(204);
        }
      }
    }
    return res(404, { message: 'mock: no route for ' + method + ' ' + p });
  }

  /* Adapters */
  function installFetch(baseUrl) {
    globalThis.fetch = async (url, init) => {
      init = init || {};
      if (!String(url).startsWith(baseUrl)) throw new TypeError('fetch blocked in tests: ' + url);
      const r = handle({ method: init.method, url: String(url), headers: init.headers, body: init.body });
      return new Response(r.status === 204 || r.status === 201 && !r.body ? null : r.body, { status: r.status, headers: r.headers });
    };
  }
  async function playwrightRoute(page, baseUrl) {
    await page.route(baseUrl + '/**', async (route) => {
      if (opts.offline) { await route.abort('internetdisconnected'); return; }
      const rq = route.request();
      const r = handle({ method: rq.method(), url: rq.url(), headers: rq.headers(), body: rq.postData() });
      await route.fulfill({ status: r.status, headers: r.headers, body: r.body });
    });
  }

  return { handle, state, installFetch, playwrightRoute, opts };
}

module.exports = { createMockBackend };

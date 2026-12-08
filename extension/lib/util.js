/* Vaultly — shared helpers (no DOM required) */
(function (g) {
  'use strict';
  const VL = (g.VL = g.VL || {});
  VL.config = VL.config || {};
  VL.config.kdfIterations = 650000;

  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

  /* ---------- bytes ---------- */
  function concat(...parts) {
    let n = 0;
    for (const p of parts) n += p.length;
    const out = new Uint8Array(n);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
  function randomBytes(n) {
    const b = new Uint8Array(n);
    crypto.getRandomValues(b);
    return b;
  }
  /** Unbiased random integer in [0, max). */
  function randomInt(max) {
    if (!(max > 0) || max > 0x100000000) throw new RangeError('randomInt: bad max');
    const limit = Math.floor(0x100000000 / max) * max;
    const a = new Uint32Array(1);
    do { crypto.getRandomValues(a); } while (a[0] >= limit);
    return a[0] % max;
  }
  function hex(bytes) {
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  /* ---------- base64 / base32 ---------- */
  function b64e(bytes) {
    const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let s = '';
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function b64d(str) {
    const s = atob(str);
    const u = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
    return u;
  }
  function b64uE(bytes) {
    return b64e(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function b64uD(str) {
    let s = String(str).replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    return b64d(s);
  }
  function b32encode(bytes) {
    let bits = 0, value = 0, out = '';
    for (const b of bytes) {
      value = ((value << 8) | b) & 0xffff;
      bits += 8;
      while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
    }
    if (bits > 0) out += B32[(value << (5 - bits)) & 31];
    return out;
  }
  function b32decode(str) {
    const s = String(str).toUpperCase().replace(/[\s=-]+/g, '');
    let bits = 0, value = 0;
    const out = [];
    for (const ch of s) {
      const i = B32.indexOf(ch);
      if (i < 0) throw new Error('Invalid base32 character: ' + ch);
      value = ((value << 5) | i) & 0xffff;
      bits += 5;
      if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
    }
    return new Uint8Array(out);
  }

  /* ---------- ids / strings ---------- */
  function uid(prefix) { return (prefix || 'x') + '_' + b64uE(randomBytes(9)); }
  function normalizeUrl(u) {
    u = (u || '').trim();
    if (!u) return '';
    if (!/^[a-z][a-z0-9+.-]*:/i.test(u)) u = 'https://' + u;
    return u;
  }
  function hostFromUrl(u) {
    try { return new URL(normalizeUrl(u)).hostname.replace(/^www\./, ''); } catch (e) { return ''; }
  }
  /** A real public hostname (not an IP, localhost or an intranet name), else ''. */
  function publicHost(h) {
    h = String(h || '').toLowerCase();
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(h)) return '';
    return /\.(local|localhost|internal|lan|home|corp|test|invalid|example)$/.test(h) ? '' : h;
  }
  /** Which website's logo belongs to this item: the passkey's site, else the first usable website. */
  function siteHost(item) {
    if (!item || item.type === 'note') return '';
    if (item.type === 'passkey' && item.passkey && item.passkey.rpId) { const r = publicHost(item.passkey.rpId); if (r) return r; }
    for (const u of item.urls || []) { const hst = publicHost(hostFromUrl(u)); if (hst) return hst; }
    return '';
  }
  const iconUrl = (host) => 'https://icons.duckduckgo.com/ip3/' + encodeURIComponent(host) + '.ico';

  function isHttpUrl(u) {
    try { const p = new URL(normalizeUrl(u)).protocol; return p === 'https:' || p === 'http:'; } catch (e) { return false; }
  }
  function hashHue(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return Math.abs(h) % 360;
  }
  function initials(text) {
    const t = String(text || '').trim();
    if (!t) return '?';
    const parts = t.split(/[\s._-]+/).filter(Boolean);
    if (parts.length > 1) return (parts[0][0] + parts[1][0]).toUpperCase();
    return t.slice(0, 2).charAt(0).toUpperCase() + (t.length > 1 ? t.charAt(1).toLowerCase() : '');
  }
  function debounce(fn, ms) {
    let t;
    return function (...a) { clearTimeout(t); t = setTimeout(() => fn.apply(this, a), ms); };
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /* ---------- dates ---------- */
  function fmtDate(ts) {
    if (!ts) return '—';
    return new Date(ts).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  }
  function fmtDateTime(ts) {
    if (!ts) return '—';
    return new Date(ts).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }
  function timeAgo(ts) {
    if (!ts) return '—';
    const diff = (ts - Date.now()) / 1000;
    const units = [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]];
    const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
    for (const [u, s] of units) if (Math.abs(diff) >= s) return rtf.format(Math.round(diff / s), u);
    return 'just now';
  }

  /* ---------- device-local storage (preferences + Secret Keys) ---------- */
  const PREF_KEY = 'vaultly.prefs.v1';
  const DEFAULT_PREFS = {
    theme: 'auto', accent: 'blue', autolockMin: 5, lockOnHide: false,
    clipboardClearSec: 30, sort: 'updated', backupNudgeUntil: 0, siteIcons: true,
  };
  function ls() { try { return g.localStorage || null; } catch (e) { return null; } }
  let prefCache = null;
  function loadPrefs() {
    if (prefCache) return prefCache;
    let saved = {};
    try { saved = JSON.parse(ls().getItem(PREF_KEY) || '{}'); } catch (e) { /* ignore */ }
    prefCache = Object.assign({}, DEFAULT_PREFS, saved);
    return prefCache;
  }
  VL.prefs = {
    get(k) { return loadPrefs()[k]; },
    all() { return Object.assign({}, loadPrefs()); },
    set(k, v) {
      loadPrefs()[k] = v;
      try { ls().setItem(PREF_KEY, JSON.stringify(prefCache)); } catch (e) { /* ignore */ }
    },
  };
  /* Per-device, non-secret conveniences. Nothing here is needed to recover an account:
   * the vault itself lives in the cloud. Passkey entries are sealed under the passkey's own secret. */
  const store = (k, v) => { try { if (v == null) ls().removeItem(k); else ls().setItem(k, v); } catch (e) { /* ignore */ } };
  VL.device = {
    getEmail() { try { return ls().getItem('vaultly.email') || ''; } catch (e) { return ''; } },
    setEmail(email) { store('vaultly.email', email || null); },
    getPasskeys(email) { try { return JSON.parse(ls().getItem('vaultly.dpk.' + String(email).toLowerCase()) || '[]'); } catch (e) { return []; } },
    setPasskeys(email, list) { store('vaultly.dpk.' + String(email).toLowerCase(), list && list.length ? JSON.stringify(list) : null); },
  };

  VL.util = {
    enc, dec, concat, randomBytes, randomInt, hex,
    b64e, b64d, b64uE, b64uD, b32encode, b32decode,
    uid, normalizeUrl, hostFromUrl, publicHost, siteHost, iconUrl, isHttpUrl, hashHue, initials, debounce, sleep,
    fmtDate, fmtDateTime, timeAgo,
  };
})(globalThis);

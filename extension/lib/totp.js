/* Vaultly — TOTP (RFC 6238) / HOTP (RFC 4226) */
(function (g) {
  'use strict';
  const VL = (g.VL = g.VL || {});
  const { b32decode } = VL.util;

  const ALGOS = { SHA1: 'SHA-1', SHA256: 'SHA-256', SHA512: 'SHA-512' };
  const keyCache = new Map();

  function normalizeSecret(s) {
    return String(s || '').toUpperCase().replace(/[\s=-]+/g, '');
  }
  function isValidSecret(s) {
    const n = normalizeSecret(s);
    if (n.length < 8 || !/^[A-Z2-7]+$/.test(n)) return false;
    try { return b32decode(n).length >= 5; } catch (e) { return false; }
  }

  async function hmacKey(secret, algo) {
    const id = algo + ':' + secret;
    let k = keyCache.get(id);
    if (!k) {
      const raw = b32decode(secret);
      if (!raw.length) throw new Error('Empty secret');
      k = await g.crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: ALGOS[algo] }, false, ['sign']);
      if (keyCache.size > 200) keyCache.clear();
      keyCache.set(id, k);
    }
    return k;
  }

  async function hotp(secret, counter, algo = 'SHA1', digits = 6) {
    if (!ALGOS[algo]) throw new Error('Unsupported algorithm: ' + algo);
    const key = await hmacKey(normalizeSecret(secret), algo);
    const buf = new ArrayBuffer(8);
    const dv = new DataView(buf);
    dv.setUint32(0, Math.floor(counter / 4294967296));
    dv.setUint32(4, counter >>> 0);
    const mac = new Uint8Array(await g.crypto.subtle.sign('HMAC', key, buf));
    const off = mac[mac.length - 1] & 15;
    const bin = ((mac[off] & 0x7f) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
    return String(bin % Math.pow(10, digits)).padStart(digits, '0');
  }

  function counterAt(period, timeMs = Date.now()) { return Math.floor(timeMs / 1000 / period); }

  async function generate(cfg, timeMs = Date.now()) {
    const period = cfg.period || 30;
    return hotp(cfg.secret, counterAt(period, timeMs), cfg.algo || 'SHA1', cfg.digits || 6);
  }

  function remaining(period = 30, timeMs = Date.now()) {
    return period - ((timeMs / 1000) % period);
  }

  function formatCode(code) {
    const half = Math.ceil(code.length / 2);
    return code.slice(0, half) + ' ' + code.slice(half);
  }

  /** Parse otpauth://totp/Issuer:account?secret=…&issuer=…&algorithm=SHA1&digits=6&period=30 */
  function parseURI(uri) {
    const m = String(uri || '').trim().match(/^otpauth:\/\/(totp|hotp)\/([^?]*)\??(.*)$/i);
    if (!m) throw new Error('Not an otpauth:// link');
    if (m[1].toLowerCase() === 'hotp') throw new Error('Counter-based (HOTP) codes are not supported');
    let label = m[2];
    try { label = decodeURIComponent(label); } catch (e) { /* keep raw */ }
    const q = new URLSearchParams(m[3]);
    let issuer = q.get('issuer') || '';
    let account = label;
    const ci = label.indexOf(':');
    if (ci >= 0) {
      if (!issuer) issuer = label.slice(0, ci).trim();
      account = label.slice(ci + 1).trim();
    }
    const secret = normalizeSecret(q.get('secret'));
    if (!isValidSecret(secret)) throw new Error('The link does not contain a valid secret');
    const algo = (q.get('algorithm') || 'SHA1').toUpperCase().replace('-', '');
    if (!ALGOS[algo]) throw new Error('Unsupported algorithm: ' + algo);
    const digits = parseInt(q.get('digits') || '6', 10);
    const period = parseInt(q.get('period') || '30', 10);
    if (![6, 7, 8].includes(digits)) throw new Error('Unsupported digit count');
    if (!(period >= 5 && period <= 300)) throw new Error('Unsupported period');
    return { issuer, account, secret, algo, digits, period };
  }

  function buildURI(t, title) {
    const label = (t.issuer ? encodeURIComponent(t.issuer) + ':' : '') + encodeURIComponent(t.account || title || 'account');
    const q = new URLSearchParams({ secret: t.secret, algorithm: t.algo || 'SHA1', digits: String(t.digits || 6), period: String(t.period || 30) });
    if (t.issuer) q.set('issuer', t.issuer);
    return 'otpauth://totp/' + label + '?' + q.toString();
  }

  VL.totp = { ALGOS, normalizeSecret, isValidSecret, hotp, generate, remaining, formatCode, parseURI, buildURI, counterAt };
})(globalThis);

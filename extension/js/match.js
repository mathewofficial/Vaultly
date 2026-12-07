/* Vaultly extension — which saved items belong to which page, and which relying-party IDs a page may use */
(function (g) {
  'use strict';
  const VL = (g.VL = g.VL || {});

  // Not the full Public Suffix List: the common multi-part suffixes, which is enough to avoid
  // treating "co.uk" as one site. Unknown suffixes fall back to "last two labels".
  const SLD = new Set(['co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'com.au', 'net.au', 'org.au', 'edu.au', 'co.jp', 'ne.jp', 'or.jp', 'co.nz', 'co.in', 'com.br', 'com.mx', 'com.ar', 'co.za', 'com.cn', 'com.tr', 'co.kr', 'com.sg', 'com.hk', 'com.tw', 'com.ua', 'co.id', 'com.my', 'com.ph', 'com.vn']);
  const isIp = (h) => /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':');
  const isLocal = (h) => h === 'localhost' || h === '127.0.0.1' || h === '[::1]';

  function baseDomain(host) {
    host = String(host || '').toLowerCase().replace(/\.$/, '');
    if (!host || isIp(host) || isLocal(host)) return host;
    const p = host.split('.');
    if (p.length <= 2) return host;
    return SLD.has(p.slice(-2).join('.')) ? p.slice(-3).join('.') : p.slice(-2).join('.');
  }

  function parse(u) {
    try { return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(u) ? u : 'https://' + String(u).trim()); } catch (e) { return null; }
  }
  /** https, or plain http only for local development. */
  const secure = (url) => !!url && (url.protocol === 'https:' || (url.protocol === 'http:' && isLocal(url.hostname)));

  /** Does a saved item belong to this page? Same registrable domain; an https item never fills an http page. */
  function itemMatches(item, pageUrl) {
    const page = parse(pageUrl);
    if (!page || !secure(page)) return false;
    return (item.urls || []).some((u) => {
      if (!u) return false;
      const iu = parse(u);
      if (!iu) return false;
      if (iu.protocol === 'https:' && page.protocol !== 'https:' && !isLocal(page.hostname)) return false;
      return baseDomain(iu.hostname) === baseDomain(page.hostname);
    });
  }

  /** WebAuthn: the RP ID must be the page's host or a parent domain of it, and not a public suffix. */
  function validRpId(rpId, origin) {
    const o = parse(origin);
    if (!o || !secure(o) || typeof rpId !== 'string') return false;
    rpId = rpId.toLowerCase();
    if (!/^[a-z0-9.-]+$/.test(rpId) || rpId.startsWith('.') || rpId.endsWith('.') || rpId.includes('..')) return false;
    const host = o.hostname.toLowerCase();
    if (!(host === rpId || host.endsWith('.' + rpId))) return false;
    if (host === rpId) return true;
    if (!rpId.includes('.') || SLD.has(rpId)) return false; // would be a public suffix
    return true;
  }

  VL.match = { baseDomain, itemMatches, validRpId, secure, parse, isLocal };
})(globalThis);

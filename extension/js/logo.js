/* Vaultly extension — site logo for a list row (DuckDuckGo icon service; letter fallback). */
globalThis.VL_LOGO = (function () {
  'use strict';
  const okHost = (h) => /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(h) && !/\.(local|localhost|internal|lan|home|corp|test|invalid|example)$/.test(h);
  function fill(av, host, enabled) {
    host = String(host || '').toLowerCase().replace(/^www\./, '');
    if (!enabled || !okHost(host)) return av;
    const img = new Image();
    img.alt = ''; img.decoding = 'async'; img.referrerPolicy = 'no-referrer';
    img.onload = () => { if (img.naturalWidth >= 8) { av.classList.add('has-img'); av.replaceChildren(img); } };
    img.src = 'https://icons.duckduckgo.com/ip3/' + encodeURIComponent(host) + '.ico';
    return av;
  }
  return { fill };
})();

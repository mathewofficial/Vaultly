/* Vaultly — install page: browser tabs, copy-address button, and the version label. */
(function () {
  'use strict';
  const addr = document.getElementById('addr');
  const tabs = Array.from(document.querySelectorAll('.inst__tab'));
  const copy = document.getElementById('copy');

  // Pre-select the visitor's browser.
  const ua = navigator.userAgent || '';
  const guess = /Edg\//.test(ua) ? 'edge' : (navigator.brave ? 'brave' : 'chrome');
  function select(btn) {
    tabs.forEach((t) => { const on = t === btn; t.classList.toggle('is-on', on); t.setAttribute('aria-selected', String(on)); });
    addr.textContent = btn.dataset.addr;
    copy.textContent = 'Copy';
  }
  tabs.forEach((t) => t.addEventListener('click', () => select(t)));
  const first = tabs.find((t) => t.dataset.addr.startsWith(guess)) || tabs[0];
  select(first);
  if (navigator.brave && navigator.brave.isBrave) navigator.brave.isBrave().then((is) => { if (is) select(tabs.find((t) => t.dataset.addr.startsWith('brave'))); }).catch(() => {});

  copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(addr.textContent); copy.textContent = 'Copied'; }
    catch (e) { // clipboard blocked: select the text so Ctrl+C works
      const r = document.createRange(); r.selectNodeContents(addr);
      const s = getSelection(); s.removeAllRanges(); s.addRange(r);
      copy.textContent = 'Press Ctrl+C';
    }
  });
})();

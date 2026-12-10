/* Vaultly — install page: browser tabs, copy-address button, and the version label. */
(function () {
  'use strict';
  const addr = document.getElementById('addr');
  const tabs = Array.from(document.querySelectorAll('.inst__tab'));
  const copy = document.getElementById('copy');
  const dl = document.getElementById('dl');
  const chromiumSteps = document.getElementById('steps-chromium');
  const ffSteps = document.getElementById('steps-firefox');
  const ffWarn = document.getElementById('ff-warn');
  const addrFf = document.getElementById('addr-ff');
  const copyFf = document.getElementById('copy-ff');

  // Pre-select the visitor's browser.
  const ua = navigator.userAgent || '';
  const guess = /Firefox\//.test(ua) ? 'about' : /Edg\//.test(ua) ? 'edge' : (navigator.brave ? 'brave' : 'chrome');
  function select(btn) {
    tabs.forEach((t) => { const on = t === btn; t.classList.toggle('is-on', on); t.setAttribute('aria-selected', String(on)); });
    const ff = btn.dataset.ff === '1';
    chromiumSteps.hidden = ff; ffSteps.hidden = !ff; ffWarn.hidden = !ff;
    dl.href = ff ? 'downloads/vaultly-firefox.zip' : 'downloads/vaultly-extension.zip';
    dl.textContent = ff ? 'Download for Firefox (.zip)' : 'Download the extension (.zip)';
    addr.textContent = btn.dataset.addr;
    copy.textContent = 'Copy'; copyFf.textContent = 'Copy';
  }
  tabs.forEach((t) => t.addEventListener('click', () => select(t)));
  const first = tabs.find((t) => t.dataset.addr.startsWith(guess)) || tabs[0];
  select(first);
  if (navigator.brave && navigator.brave.isBrave) navigator.brave.isBrave().then((is) => { if (is) select(tabs.find((t) => t.dataset.addr.startsWith('brave'))); }).catch(() => {});

  function wireCopy(btn, el) {
    btn.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(el.textContent); btn.textContent = 'Copied'; }
      catch (e) { // clipboard blocked: select the text so Ctrl+C works
        const r = document.createRange(); r.selectNodeContents(el);
        const s = getSelection(); s.removeAllRanges(); s.addRange(r);
        btn.textContent = 'Press Ctrl+C';
      }
    });
  }
  wireCopy(copy, addr); wireCopy(copyFf, addrFf);
})();

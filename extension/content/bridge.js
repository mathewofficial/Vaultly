/* Vaultly extension — isolated-world relay between the page-side wrapper and the service worker.
 * The service worker decides the origin from the sender's URL, never from anything the page says. */
(() => {
  'use strict';
  if (window.top !== window) return; // top frame only
  const post = (m) => window.postMessage(Object.assign({ vaultly: 'response' }, m), '*');
  try { chrome.runtime.sendMessage({ cmd: 'pk.config' }).then((c) => { if (c && !c.error) window.postMessage({ vaultly: 'config', passkeys: c.passkeys }, '*'); }, () => {}); } catch (e) { /* extension reloaded */ }
  window.postMessage({ vaultly: 'config', passkeys: true }, '*');

  window.addEventListener('message', async (e) => {
    const d = e.data;
    if (e.source !== window || !d || typeof d !== 'object') return;
    if (d.vaultly === 'cancel') { try { await chrome.runtime.sendMessage({ cmd: 'pk.cancel', reqId: d.reqId }); } catch (err) { /* ignore */ } return; }
    if (d.vaultly !== 'request' || (d.kind !== 'create' && d.kind !== 'get') || typeof d.reqId !== 'string') return;
    let payload;
    try {
      payload = await chrome.runtime.sendMessage({ cmd: 'pk.request', reqId: d.reqId, kind: d.kind, options: d.options });
      if (!payload || payload.error && typeof payload.error === 'object') payload = { fallback: true };
    } catch (err) { payload = { fallback: true }; }
    post({ reqId: d.reqId, payload });
  });
})();

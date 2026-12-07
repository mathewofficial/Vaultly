/* Vaultly extension — runs in the page's own JS world. Wraps navigator.credentials.create/get so that
 * passkey ceremonies can be answered from the Vaultly vault. Anything it can't or shouldn't handle is
 * passed straight to the browser's original implementation. It never sees keys: it only forwards the
 * request to the extension and builds the result object from what comes back. */
(() => {
  'use strict';
  if (!window.CredentialsContainer || window.__vaultlyPasskeys) return;
  Object.defineProperty(window, '__vaultlyPasskeys', { value: true });

  const proto = CredentialsContainer.prototype;
  const origCreate = proto.create;
  const origGet = proto.get;
  const b64u = (buf) => {
    const u = buf instanceof ArrayBuffer ? new Uint8Array(buf) : new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    let s = '';
    for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  };
  const unb64u = (s) => {
    const t = atob(String(s).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(s).length + 3) % 4));
    const u = new Uint8Array(t.length);
    for (let i = 0; i < t.length; i++) u[i] = t.charCodeAt(i);
    return u.buffer;
  };
  const rid = () => { const a = new Uint8Array(16); crypto.getRandomValues(a); return b64u(a); };

  let enabled = true;
  let bridgeReady = false;
  const waiting = new Map();
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (e.source !== window || !d || typeof d !== 'object') return;
    if (d.vaultly === 'config') { bridgeReady = true; enabled = d.passkeys !== false; return; }
    if (d.vaultly !== 'response') return;
    const w = waiting.get(d.reqId);
    if (w) { waiting.delete(d.reqId); w.resolve(d.payload); }
  });

  function ask(kind, options, signal) {
    return new Promise((resolve) => {
      const reqId = rid();
      waiting.set(reqId, { resolve });
      const onAbort = () => { waiting.delete(reqId); window.postMessage({ vaultly: 'cancel', reqId }, '*'); resolve({ error: 'AbortError' }); };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      window.postMessage({ vaultly: 'request', reqId, kind, options }, '*');
      setTimeout(() => { if (waiting.has(reqId) && !bridgeReady) { waiting.delete(reqId); resolve({ fallback: true }); } }, 1500);
    });
  }

  const idList = (list) => (list || []).map((c) => ({ id: b64u(c.id), type: c.type, transports: c.transports }));

  function define(obj, props) {
    for (const k of Object.keys(props)) Object.defineProperty(obj, k, { value: props[k], enumerable: true, configurable: true, writable: true });
    return obj;
  }

  function credentialFrom(kind, r) {
    const raw = unb64u(r.rawId);
    const resp = Object.create((kind === 'create' ? window.AuthenticatorAttestationResponse : window.AuthenticatorAssertionResponse).prototype);
    const cred = Object.create(window.PublicKeyCredential.prototype);
    const json = { id: r.id, rawId: r.rawId, type: 'public-key', authenticatorAttachment: 'platform', clientExtensionResults: {} };
    if (kind === 'create') {
      define(resp, {
        clientDataJSON: unb64u(r.response.clientDataJSON), attestationObject: unb64u(r.response.attestationObject),
        getTransports: () => r.response.transports.slice(), getAuthenticatorData: () => unb64u(r.response.authenticatorData),
        getPublicKey: () => unb64u(r.response.publicKey), getPublicKeyAlgorithm: () => r.response.publicKeyAlgorithm,
      });
      json.response = { clientDataJSON: r.response.clientDataJSON, attestationObject: r.response.attestationObject, transports: r.response.transports, authenticatorData: r.response.authenticatorData, publicKey: r.response.publicKey, publicKeyAlgorithm: r.response.publicKeyAlgorithm };
    } else {
      define(resp, {
        clientDataJSON: unb64u(r.response.clientDataJSON), authenticatorData: unb64u(r.response.authenticatorData),
        signature: unb64u(r.response.signature), userHandle: r.response.userHandle ? unb64u(r.response.userHandle) : null,
      });
      json.response = { clientDataJSON: r.response.clientDataJSON, authenticatorData: r.response.authenticatorData, signature: r.response.signature, userHandle: r.response.userHandle };
    }
    return define(cred, { id: r.id, rawId: raw, type: 'public-key', authenticatorAttachment: 'platform', response: resp, getClientExtensionResults: () => ({}), toJSON: () => json });
  }

  const fail = (name) => new DOMException(name === 'InvalidStateError' ? 'The authenticator was previously registered.' : name === 'AbortError' ? 'The operation was aborted.' : name === 'SecurityError' ? 'The relying party ID is not valid for this origin.' : 'The operation either timed out or was not allowed.', name);

  async function wrapped(kind, orig, self, args) {
    const opts = args[0];
    const pk = opts && opts.publicKey;
    if (!enabled || !pk || !pk.challenge || (opts.signal && opts.signal.aborted) || opts.mediation === 'conditional') return orig.apply(self, args);
    let res;
    try {
      const options = kind === 'create'
        ? { challenge: b64u(pk.challenge), rp: pk.rp && { id: pk.rp.id, name: pk.rp.name }, user: pk.user && { id: b64u(pk.user.id), name: pk.user.name, displayName: pk.user.displayName }, pubKeyCredParams: pk.pubKeyCredParams, excludeCredentials: idList(pk.excludeCredentials), authenticatorSelection: pk.authenticatorSelection && { authenticatorAttachment: pk.authenticatorSelection.authenticatorAttachment }, timeout: pk.timeout }
        : { challenge: b64u(pk.challenge), rpId: pk.rpId, allowCredentials: idList(pk.allowCredentials), timeout: pk.timeout };
      res = await ask(kind, options, opts.signal);
    } catch (e) { res = { fallback: true }; }
    if (res && res.fallback) return orig.apply(self, args);
    if (res && res.ok && res.result) return credentialFrom(kind, res.result);
    throw fail(res && res.error);
  }

  const mk = (name, fn) => Object.defineProperty(fn, 'name', { value: name });
  Object.defineProperty(proto, 'create', { value: mk('create', function () { return wrapped('create', origCreate, this, arguments); }), configurable: true, writable: true });
  Object.defineProperty(proto, 'get', { value: mk('get', function () { return wrapped('get', origGet, this, arguments); }), configurable: true, writable: true });

  // Sites use this to decide whether to show their passkey UI.
  if (window.PublicKeyCredential && PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable) {
    const origUv = PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable.bind(PublicKeyCredential);
    PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable = () => (enabled ? Promise.resolve(true) : origUv());
  }
})();

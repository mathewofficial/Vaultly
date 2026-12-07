/* Vaultly — passkeys
 *
 * 1. Stored passkeys (vault items): software FIDO2/WebAuthn-style credentials. Each one is an
 *    ECDSA P-256 key pair + credential ID. The private key lives encrypted in your vault, like a
 *    synced passkey in a password manager. We can sign and verify WebAuthn-format assertions.
 * 2. Device passkey unlock: a REAL WebAuthn credential (Touch ID / Windows Hello / security key)
 *    that uses the PRF extension to derive a key which wraps your vault key.
 */
(function (g) {
  'use strict';
  const VL = (g.VL = g.VL || {});
  const { enc, dec, concat, randomBytes, b64uE, b64uD } = VL.util;
  const subtle = () => g.crypto.subtle;

  /* ----------------------- stored (software) passkeys ----------------------- */

  function normalizeRpId(input) {
    let s = String(input || '').trim().toLowerCase();
    if (!s) return '';
    try { if (/^[a-z][a-z0-9+.-]*:\/\//.test(s)) s = new URL(s).hostname; } catch (e) { /* ignore */ }
    return s.replace(/^www\./, '').replace(/\/.*$/, '').replace(/:\d+$/, '');
  }

  async function createStoredPasskey({ rpId, rpName, username, displayName, userHandle }) {
    const id = normalizeRpId(rpId);
    if (!id || !/^[a-z0-9.-]+$/.test(id) || (!id.includes('.') && id !== 'localhost')) throw new Error('Enter a valid website domain, e.g. example.com');
    const kp = await subtle().generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    return {
      rpId: id,
      rpName: rpName || id,
      username: username || '',
      displayName: displayName || username || '',
      credentialId: b64uE(randomBytes(32)),
      userHandle: userHandle || b64uE(randomBytes(16)),
      publicKeyJwk: await subtle().exportKey('jwk', kp.publicKey),
      privateKeyJwk: await subtle().exportKey('jwk', kp.privateKey),
      alg: -7,
      createdAt: Date.now(),
      lastUsedAt: null,
    };
  }

  // WebAuthn wants DER-encoded ECDSA signatures; WebCrypto gives raw r||s.
  function intToDer(bytes) {
    let i = 0;
    while (i < bytes.length - 1 && bytes[i] === 0) i++;
    let v = bytes.slice(i);
    if (v[0] & 0x80) v = concat([0], v);
    return concat([0x02, v.length], v);
  }
  function rawToDer(raw) {
    const body = concat(intToDer(raw.slice(0, 32)), intToDer(raw.slice(32, 64)));
    return concat([0x30, body.length], body);
  }
  function derToRaw(der) {
    let p = 2;
    if (der[0] !== 0x30) throw new Error('Bad signature');
    if (der[1] & 0x80) p = 2 + (der[1] & 0x7f);
    const readInt = () => {
      if (der[p++] !== 0x02) throw new Error('Bad signature');
      const len = der[p++];
      let v = der.slice(p, p + len);
      p += len;
      while (v.length > 32 && v[0] === 0) v = v.slice(1);
      const out = new Uint8Array(32);
      out.set(v, 32 - v.length);
      return out;
    };
    const r = readInt();
    const s = readInt();
    return concat(r, s);
  }

  async function sha256(bytes) { return new Uint8Array(await subtle().digest('SHA-256', bytes)); }

  /** Produce a WebAuthn-format assertion for a stored passkey (what a login ceremony would return). */
  async function signAssertion(pk, challenge, origin) {
    const rpIdHash = await sha256(enc.encode(pk.rpId));
    const flags = 0x01 | 0x04 | 0x08 | 0x10; // UP | UV | BE | BS (backed-up, synced passkey)
    const authData = concat(rpIdHash, [flags], [0, 0, 0, 0]); // signCount stays 0 for synced passkeys
    const clientDataJSON = enc.encode(JSON.stringify({
      type: 'webauthn.get', challenge: b64uE(challenge), origin: origin || 'https://' + pk.rpId, crossOrigin: false,
    }));
    const key = await subtle().importKey('jwk', pk.privateKeyJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    const raw = new Uint8Array(await subtle().sign({ name: 'ECDSA', hash: 'SHA-256' }, key, concat(authData, await sha256(clientDataJSON))));
    return {
      id: pk.credentialId,
      rawId: pk.credentialId,
      type: 'public-key',
      response: {
        authenticatorData: b64uE(authData),
        clientDataJSON: b64uE(clientDataJSON),
        signature: b64uE(rawToDer(raw)),
        userHandle: pk.userHandle,
      },
    };
  }

  /* ---- registration (navigator.credentials.create) response, attestation format "none" ---- */
  function cborHead(major, n) {
    if (n < 24) return [(major << 5) | n];
    if (n < 256) return [(major << 5) | 24, n];
    if (n < 65536) return [(major << 5) | 25, n >> 8, n & 255];
    throw new Error('cbor: too long');
  }
  const cborInt = (n) => (n >= 0 ? cborHead(0, n) : cborHead(1, -1 - n));
  const cborBytes = (b) => concat(cborHead(2, b.length), b);
  const cborText = (t) => { const e = enc.encode(t); return concat(cborHead(3, e.length), e); };

  async function createRegistration(pk, challenge, origin) {
    const rpIdHash = await sha256(enc.encode(pk.rpId));
    const credId = b64uD(pk.credentialId);
    const cose = concat(cborHead(5, 5), cborInt(1), cborInt(2), cborInt(3), cborInt(-7), cborInt(-1), cborInt(1),
      cborInt(-2), cborBytes(b64uD(pk.publicKeyJwk.x)), cborInt(-3), cborBytes(b64uD(pk.publicKeyJwk.y)));
    const flags = 0x01 | 0x04 | 0x08 | 0x10 | 0x40; // UP | UV | BE | BS | AT
    const authData = concat(rpIdHash, [flags], [0, 0, 0, 0], new Uint8Array(16), [credId.length >> 8, credId.length & 255], credId, cose);
    const attestationObject = concat(cborHead(5, 3), cborText('fmt'), cborText('none'), cborText('attStmt'), cborHead(5, 0), cborText('authData'), cborBytes(authData));
    const clientDataJSON = enc.encode(JSON.stringify({ type: 'webauthn.create', challenge: b64uE(challenge), origin, crossOrigin: false }));
    const pub = await subtle().importKey('jwk', pk.publicKeyJwk, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['verify']);
    const spki = new Uint8Array(await subtle().exportKey('spki', pub));
    return {
      id: pk.credentialId, rawId: pk.credentialId, type: 'public-key',
      response: { clientDataJSON: b64uE(clientDataJSON), attestationObject: b64uE(attestationObject), authenticatorData: b64uE(authData), publicKey: b64uE(spki), publicKeyAlgorithm: -7, transports: ['internal', 'hybrid'] },
    };
  }

  /** What a website (relying party) does with the assertion. */
  async function verifyAssertion(publicKeyJwk, assertion, expected) {
    const authData = b64uD(assertion.response.authenticatorData);
    const clientDataJSON = b64uD(assertion.response.clientDataJSON);
    const cd = JSON.parse(dec.decode(clientDataJSON));
    const checks = [];
    checks.push(['Ceremony type is webauthn.get', cd.type === 'webauthn.get']);
    checks.push(['Challenge matches the one issued', cd.challenge === b64uE(expected.challenge)]);
    checks.push(['Origin matches the site', cd.origin === expected.origin]);
    const rpHash = await sha256(enc.encode(expected.rpId));
    checks.push(['RP ID hash matches', rpHash.every((b, i) => b === authData[i])]);
    checks.push(['User presence + verification flags set', (authData[32] & 0x05) === 0x05]);
    const key = await subtle().importKey('jwk', publicKeyJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const sigOk = await subtle().verify({ name: 'ECDSA', hash: 'SHA-256' }, key, derToRaw(b64uD(assertion.response.signature)),
      concat(authData, await sha256(clientDataJSON)));
    checks.push(['Signature verifies with the public key', sigOk]);
    return { ok: checks.every((c) => c[1]), checks };
  }

  async function fingerprint(pk) {
    const h = await sha256(enc.encode(pk.credentialId));
    return Array.from(h.slice(0, 8), (b) => b.toString(16).padStart(2, '0')).join(':');
  }

  /* ------------------------ real device passkey (WebAuthn + PRF) ------------------------ */

  function deviceSupport() {
    if (!g.window || !g.PublicKeyCredential || !g.navigator || !navigator.credentials) return { ok: false, reason: 'This browser does not support passkeys (WebAuthn).' };
    if (!g.isSecureContext) return { ok: false, reason: 'Passkeys need a secure context (https:// or http://localhost).' };
    if (location.protocol === 'file:') return { ok: false, reason: 'Passkeys do not work from file:// — start the included server (see README) and open http://localhost:5173.' };
    return { ok: true };
  }

  async function registerDevicePasskey(account) {
    const sup = deviceSupport();
    if (!sup.ok) throw new Error(sup.reason);
    const prfSalt = randomBytes(32);
    const cred = await navigator.credentials.create({
      publicKey: {
        rp: { name: 'Vaultly', id: location.hostname },
        user: { id: enc.encode(account.id).slice(0, 64), name: account.email, displayName: account.name },
        challenge: randomBytes(32),
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
        attestation: 'none',
        timeout: 60000,
        extensions: { prf: {} },
      },
    });
    const ext = cred.getClientExtensionResults();
    if (!ext.prf || !ext.prf.enabled) {
      throw new Error('This authenticator or browser does not support the WebAuthn PRF extension, which is needed to unlock the vault. Try a recent Chrome, Edge or Safari with a platform passkey or a FIDO2 key that supports hmac-secret.');
    }
    return { credentialId: b64uE(new Uint8Array(cred.rawId)), prfSalt: b64uE(prfSalt) };
  }

  function prfFrom(assertion) {
    const r = assertion.getClientExtensionResults();
    const out = r.prf && r.prf.results && r.prf.results.first;
    if (!out) throw new Error('The passkey did not return a PRF secret. It may not support unlocking.');
    return new Uint8Array(out);
  }

  async function derivePrf(credentialId, prfSalt) {
    const a = await navigator.credentials.get({
      publicKey: {
        challenge: randomBytes(32),
        rpId: location.hostname,
        allowCredentials: [{ type: 'public-key', id: b64uD(credentialId) }],
        userVerification: 'required',
        timeout: 60000,
        extensions: { prf: { eval: { first: b64uD(prfSalt) } } },
      },
    });
    return prfFrom(a);
  }

  async function unlockWithDevicePasskey(entries) {
    const sup = deviceSupport();
    if (!sup.ok) throw new Error(sup.reason);
    const evalByCredential = {};
    for (const e of entries) evalByCredential[e.id] = { first: b64uD(e.prfSalt) };
    const a = await navigator.credentials.get({
      publicKey: {
        challenge: randomBytes(32),
        rpId: location.hostname,
        allowCredentials: entries.map((e) => ({ type: 'public-key', id: b64uD(e.id) })),
        userVerification: 'required',
        timeout: 60000,
        extensions: { prf: { evalByCredential } },
      },
    });
    return { id: b64uE(new Uint8Array(a.rawId)), prfOutput: prfFrom(a) };
  }

  VL.passkeys = {
    normalizeRpId, createStoredPasskey, signAssertion, createRegistration, verifyAssertion, fingerprint, rawToDer, derToRaw,
    deviceSupport, registerDevicePasskey, derivePrf, unlockWithDevicePasskey,
  };
})(globalThis);

/* Vaultly — import from other password managers.
 * Reads a file the user picked (CSV, Bitwarden JSON, 1Password .1pux) and turns it into Vaultly items.
 * Everything happens in the browser; nothing is uploaded until the items are saved to the vault (encrypted). */
(function (g) {
  'use strict';
  const VL = (g.VL = g.VL || {});
  const { b64uE, b64uD } = VL.util;
  const dec = new TextDecoder('utf-8');
  const subtle = () => g.crypto.subtle;

  /* ---------- tiny ZIP reader (1Password .1pux is a zip) ---------- */
  async function unzip(bytes) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let eocd = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('That file isn’t a valid .1pux (zip) file.');
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const files = new Map();
    for (let n = 0; n < count; n++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), usize = dv.getUint32(p + 24, true);
      const nlen = dv.getUint16(p + 28, true), elen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
      const name = dec.decode(bytes.subarray(p + 46, p + 46 + nlen));
      files.set(name, { method, csize, usize, off });
      p += 46 + nlen + elen + clen;
    }
    return {
      names: () => Array.from(files.keys()),
      async read(name) {
        const f = files.get(name);
        if (!f) return null;
        if (f.usize > 200 * 1024 * 1024) throw new Error('That export is too large to import in the browser.');
        const lh = f.off, start = lh + 30 + dv.getUint16(lh + 26, true) + dv.getUint16(lh + 28, true);
        const raw = bytes.subarray(start, start + f.csize);
        if (f.method === 0) return raw;
        if (f.method !== 8) throw new Error('Unsupported zip compression.');
        if (typeof g.DecompressionStream !== 'function') throw new Error('This browser can’t unzip files. Use a recent Chrome, Edge, Firefox or Safari.');
        const stream = new Blob([raw]).stream().pipeThrough(new g.DecompressionStream('deflate-raw'));
        return new Uint8Array(await new Response(stream).arrayBuffer());
      },
    };
  }

  /* ---------- helpers ---------- */
  function parseTotp(t) {
    t = String(t || '').trim();
    if (!t) return null;
    try {
      if (/^otpauth:/i.test(t)) return VL.totp.parseURI(t);
      if (VL.totp.isValidSecret(t)) return { secret: VL.totp.normalizeSecret(t), algo: 'SHA1', digits: 6, period: 30, issuer: '', account: '' };
    } catch (e) { /* ignore */ }
    return null;
  }
  const hexToBytes = (hex) => Uint8Array.from(hex.match(/../g).map((h) => parseInt(h, 16)));
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const b64any = (s) => { s = String(s).replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); };

  /** Bitwarden passkey -> Vaultly passkey record (ES256 / P-256 only). */
  async function bitwardenPasskey(f) {
    if (!f || !f.keyValue || !f.rpId) throw new Error('incomplete passkey');
    if (String(f.keyAlgorithm || 'ECDSA').toUpperCase() !== 'ECDSA' || String(f.keyCurve || 'P-256') !== 'P-256') throw new Error('only ES256 (P-256) passkeys can be imported');
    let priv;
    try { priv = await subtle().importKey('pkcs8', b64any(f.keyValue), { name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']); } catch (e) { throw new Error('the passkey’s private key could not be read'); }
    const jwk = await subtle().exportKey('jwk', priv);
    const credentialId = UUID.test(String(f.credentialId)) ? b64uE(hexToBytes(String(f.credentialId).replace(/-/g, ''))) : String(f.credentialId || '').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
    if (!credentialId) throw new Error('missing credential id');
    const pk = {
      rpId: String(f.rpId).toLowerCase(), rpName: f.rpName || f.rpId, username: f.userName || '', displayName: f.userDisplayName || f.userName || '',
      credentialId, userHandle: f.userHandle ? String(f.userHandle).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_') : b64uE(g.crypto.getRandomValues(new Uint8Array(16))),
      publicKeyJwk: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, ext: true, key_ops: ['verify'] }, privateKeyJwk: jwk, alg: -7,
      createdAt: Date.parse(f.creationDate) || Date.now(), lastUsedAt: null,
    };
    // prove the key pair really works before accepting it
    const ch = g.crypto.getRandomValues(new Uint8Array(32));
    const asr = await VL.passkeys.signAssertion(pk, ch, 'https://' + pk.rpId);
    if (!(await VL.passkeys.verifyAssertion(pk.publicKeyJwk, asr, { challenge: ch, origin: 'https://' + pk.rpId, rpId: pk.rpId })).ok) throw new Error('the passkey’s key pair doesn’t verify');
    return pk;
  }

  /* ---------- Bitwarden (unencrypted JSON) ---------- */
  async function fromBitwarden(data) {
    if (data.encrypted) throw new Error('This is an encrypted Bitwarden export. In Bitwarden choose Tools → Export vault → File format “.json” (not “encrypted”).');
    const items = [], skipped = [];
    for (const b of data.items || []) {
      const title = b.name || 'Untitled';
      const extra = (b.fields || []).filter((f) => f && f.name && f.value != null && f.type !== 3).map((f) => ({ label: String(f.name), value: String(f.value), secret: f.type === 1 }));
      if (b.type === 1) {
        const l = b.login || {};
        const uris = (l.uris || []).map((u) => u && u.uri).filter(Boolean);
        const keys = (l.fido2Credentials || []);
        for (const k of keys) {
          try {
            const pk = await bitwardenPasskey(k);
            items.push({ type: 'passkey', title: k.rpName || title, username: pk.username, urls: ['https://' + pk.rpId], notes: '', passkey: pk, favorite: !!b.favorite });
          } catch (e) { skipped.push({ title: title + ' (passkey)', reason: e.message }); }
        }
        if (l.password || l.totp || !keys.length) { // a passkey-only entry doesn't also leave an empty login behind
          items.push({ type: 'login', title, username: l.username || '', password: l.password || '', urls: uris.length ? uris : [''], notes: b.notes || '', totp: parseTotp(l.totp), fields: extra, favorite: !!b.favorite });
        }
      } else if (b.type === 2) {
        items.push({ type: 'note', title, notes: b.notes || '', fields: extra, favorite: !!b.favorite });
      } else {
        skipped.push({ title, reason: b.type === 3 ? 'payment cards aren’t supported yet' : b.type === 4 ? 'identities aren’t supported yet' : 'unsupported item type' });
      }
    }
    return { items, skipped };
  }

  /* ---------- 1Password (.1pux) ---------- */
  function fromOnePassword(data) {
    const items = [], skipped = [];
    for (const acct of data.accounts || []) for (const vault of acct.vaults || []) for (const entry of vault.items || []) {
      const it = entry.item || entry;
      const o = it.overview || {}, d = it.details || {};
      const title = o.title || 'Untitled';
      if (entry.trashed || it.trashed) continue;
      const cat = String(it.categoryUuid || entry.categoryUuid || '');
      const notes = d.notesPlain || '';
      const urls = [o.url].concat((o.urls || []).map((u) => u && u.url)).filter(Boolean);
      const uniq = Array.from(new Set(urls));
      if (cat === '001' || cat === '005') {
        const lf = d.loginFields || [];
        const find = (des) => { const f = lf.find((x) => x.designation === des); return f ? String(f.value || '') : ''; };
        let totp = null; const extra = [];
        for (const s of d.sections || []) for (const f of s.fields || []) {
          const v = f.value || {};
          if (v.totp && !totp) totp = parseTotp(v.totp);
          else if (v.concealed && f.title) extra.push({ label: String(f.title), value: String(v.concealed), secret: true });
          else if (typeof v.string === 'string' && v.string && f.title) extra.push({ label: String(f.title), value: v.string, secret: false });
        }
        const password = find('password') || (cat === '005' ? String(d.password || '') : '');
        items.push({ type: 'login', title, username: find('username'), password, urls: uniq.length ? uniq : [''], notes, totp, fields: extra, favorite: !!it.favIndex });
      } else if (cat === '003') {
        items.push({ type: 'note', title, notes, favorite: !!it.favIndex });
      } else {
        const names = { '002': 'payment cards', '004': 'identities', '006': 'documents', '100': 'software licenses', '101': 'bank accounts', '102': 'databases', '103': 'driver licenses', '104': 'outdoor licenses', '105': 'memberships', '106': 'passports', '107': 'rewards', '108': 'social security numbers', '109': 'wireless routers', '110': 'servers', '111': 'email accounts', '112': 'API credentials', '113': 'medical records' };
        skipped.push({ title, reason: (names[cat] || 'this item type') + ' aren’t supported yet' });
      }
    }
    return { items, skipped };
  }

  /* ---------- entry point ---------- */
  /** Read a File/Blob and return { format, label, items, skipped }. Throws a user-readable Error. */
  async function parseFile(file) {
    const name = (file.name || '').toLowerCase();
    const bytes = new Uint8Array(await file.arrayBuffer());
    const isZip = bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
    if (isZip || /\.(1pux|zip)$/.test(name)) {
      const z = await unzip(bytes);
      const raw = await z.read('export.data');
      if (!raw) throw new Error('That zip isn’t a 1Password export (no export.data inside). Export from 1Password with the “1PUX” format.');
      const r = fromOnePassword(JSON.parse(dec.decode(raw)));
      return Object.assign({ format: '1pux', label: '1Password' }, r);
    }
    const text = dec.decode(bytes).replace(/^﻿/, '');
    const trimmed = text.trimStart();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      let data;
      try { data = JSON.parse(text); } catch (e) { throw new Error('That file isn’t valid JSON.'); }
      if (data && data.format === 'vaultly-backup') throw new Error('That is a Vaultly backup. Restore it with “Restore from backup” instead.');
      if (data && (Array.isArray(data.items) && (data.encrypted !== undefined || data.folders))) return Object.assign({ format: 'bitwarden', label: 'Bitwarden' }, await fromBitwarden(data));
      throw new Error('Unrecognised JSON file. Supported: Bitwarden (.json), 1Password (.1pux) and CSV.');
    }
    const items = VL.csv.toLogins(VL.csv.parse(text));
    return { format: 'csv', label: 'CSV', items, skipped: [] };
  }

  /** Drop items that are already in the vault (same login, same passkey, same note). */
  function splitDuplicates(items, existing) {
    const key = (it) => it.type === 'passkey' ? 'p|' + (it.passkey && it.passkey.credentialId)
      : it.type === 'note' ? 'n|' + (it.title || '').toLowerCase() + '|' + (it.notes || '')
      : 'l|' + (it.title || '').toLowerCase() + '|' + (it.username || '').toLowerCase() + '|' + (it.password || '') + '|' + VL.util.hostFromUrl((it.urls || [])[0] || '');
    const have = new Set(existing.filter((e) => !e.trashed).map(key));
    const fresh = [], dupes = [];
    for (const it of items) { const k = key(it); if (have.has(k)) dupes.push(it); else { have.add(k); fresh.push(it); } }
    return { fresh, dupes };
  }

  VL.importers = { parseFile, splitDuplicates, unzip, fromBitwarden, fromOnePassword };
})(globalThis);

/* Vaultly — CSV import / export (1Password, Chrome, Bitwarden-style exports) */
(function (g) {
  'use strict';
  const VL = (g.VL = g.VL || {});

  function parse(text) {
    text = String(text || '').replace(/^﻿/, '');
    const rows = [];
    let row = [], field = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; } else field += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(field); field = '';
        if (row.some((x) => x !== '')) rows.push(row);
        row = [];
      } else field += c;
    }
    row.push(field);
    if (row.some((x) => x !== '')) rows.push(row);
    return rows;
  }

  function stringify(rows) {
    return rows.map((r) => r.map((v) => {
      let s = v == null ? '' : String(v);
      if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // neutralise spreadsheet formula injection
      return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }).join(',')).join('\r\n');
  }

  const COLS = {
    title: ['title', 'name', 'item', 'account', 'login_name'],
    url: ['url', 'website', 'login_uri', 'web site', 'uri', 'site', 'login_url'],
    username: ['username', 'login_username', 'user', 'login', 'email', 'user name', 'login_email'],
    password: ['password', 'login_password', 'pass'],
    notes: ['notes', 'note', 'extra', 'login_notes', 'comments'],
    totp: ['totp', 'otpauth', 'otpauth_uri', 'totp_secret', 'login_totp', 'one-time password', 'otp', 'authenticator'],
  };

  function toLogins(rows) {
    if (rows.length < 2) throw new Error('The file has no data rows.');
    const head = rows[0].map((h) => h.trim().toLowerCase());
    const idx = {};
    for (const [k, names] of Object.entries(COLS)) idx[k] = head.findIndex((h) => names.includes(h));
    if (idx.password < 0) throw new Error('Could not find a “password” column in the file header.');
    const out = [];
    for (const r of rows.slice(1)) {
      const get = (k) => (idx[k] >= 0 ? (r[idx[k]] || '').trim() : '');
      const item = { type: 'login', title: get('title') || VL.util.hostFromUrl(get('url')) || 'Imported login', username: get('username'), password: get('password'), urls: [get('url')], notes: get('notes') };
      const t = get('totp');
      if (t) {
        try {
          if (/^otpauth:/i.test(t)) item.totp = VL.totp.parseURI(t);
          else if (VL.totp.isValidSecret(t)) item.totp = { secret: VL.totp.normalizeSecret(t), algo: 'SHA1', digits: 6, period: 30, issuer: '', account: '' };
        } catch (e) { /* skip bad totp */ }
      }
      if (item.password || item.username) out.push(item);
    }
    return out;
  }

  function fromItems(items) {
    const rows = [['title', 'url', 'username', 'password', 'totp', 'notes', 'type']];
    for (const it of items) {
      if (it.trashed) continue;
      rows.push([it.title, (it.urls || []).filter(Boolean)[0] || '', it.username || '', it.password || '',
        it.totp ? VL.totp.buildURI(it.totp, it.title) : '', it.notes || '', it.type]);
    }
    return stringify(rows);
  }

  VL.csv = { parse, stringify, toLogins, fromItems };
})(globalThis);

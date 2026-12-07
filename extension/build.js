#!/usr/bin/env node
/* Copies the shared web-app code the extension needs into extension/lib so the folder is self-contained
 * ("Load unpacked" works straight from it). Run after changing anything in ../js.   node extension/build.js [--check] */
'use strict';
const fs = require('fs');
const path = require('path');
const FILES = ['config', 'util', 'crypto', 'totp', 'passkeys', 'cloud', 'vault'];
const src = path.join(__dirname, '..', 'js');
const dst = path.join(__dirname, 'lib');
const check = process.argv.includes('--check');
fs.mkdirSync(dst, { recursive: true });
let stale = 0;
for (const f of FILES) {
  const a = fs.readFileSync(path.join(src, f + '.js'));
  const p = path.join(dst, f + '.js');
  const same = fs.existsSync(p) && fs.readFileSync(p).equals(a);
  if (!same) { stale++; if (!check) fs.writeFileSync(p, a); }
}
if (check) { if (stale) { console.error(stale + ' file(s) in extension/lib are out of date. Run: node extension/build.js'); process.exit(1); } console.log('extension/lib is up to date'); }
else console.log('Copied ' + FILES.length + ' files to extension/lib');

#!/usr/bin/env node
/* Builds downloads/vaultly-extension.zip (what the install page offers). Needs the `zip` command.
 *   node extension/pack.js */
'use strict';
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const out = path.join(__dirname, '..', 'downloads', 'vaultly-extension.zip');
const SKIP = new Set(['build.js', 'pack.js', 'README.md']);
const walk = (d, base) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name), base) : [path.relative(base, path.join(d, e.name))]));

if (process.argv.includes('--check')) { // is the zip on the install page up to date?
  const os = require('os');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-zip-'));
  execFileSync('unzip', ['-q', out, '-d', tmp]);
  const want = walk(__dirname, __dirname).filter((f) => !SKIP.has(f)).sort();
  const have = walk(tmp, tmp).sort();
  const same = want.length === have.length && want.every((f, i) => f === have[i] && fs.readFileSync(path.join(__dirname, f)).equals(fs.readFileSync(path.join(tmp, f))));
  fs.rmSync(tmp, { recursive: true });
  if (!same) { console.error('downloads/vaultly-extension.zip is out of date. Run: node extension/pack.js'); process.exit(1); }
  console.log('downloads/vaultly-extension.zip is up to date');
  process.exit(0);
}
execFileSync(process.execPath, [path.join(__dirname, 'build.js')], { stdio: 'inherit' });
fs.mkdirSync(path.dirname(out), { recursive: true });
if (fs.existsSync(out)) fs.rmSync(out);
execFileSync('zip', ['-qr', '-X', out, '.', '-x', 'build.js', 'pack.js', 'README.md'], { cwd: __dirname, stdio: 'inherit' });
const v = JSON.parse(fs.readFileSync(path.join(__dirname, 'manifest.json'), 'utf8')).version;
console.log('Wrote downloads/vaultly-extension.zip (version ' + v + ', ' + Math.round(fs.statSync(out).size / 1024) + ' KB)');

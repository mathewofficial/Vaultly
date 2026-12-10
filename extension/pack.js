#!/usr/bin/env node
/* Builds downloads/vaultly-extension.zip (what the install page offers). Needs the `zip` command.
 *   node extension/pack.js */
'use strict';
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const dl = path.join(__dirname, '..', 'downloads');
const SKIP = new Set(['build.js', 'pack.js', 'README.md', 'manifest.firefox.json']);
// Each target is the extension folder minus the SKIP files; Firefox swaps in its own manifest.
const TARGETS = [
  { zip: 'vaultly-extension.zip', manifest: 'manifest.json' },
  { zip: 'vaultly-firefox.zip', manifest: 'manifest.firefox.json' },
];
const read = (t, f) => fs.readFileSync(path.join(__dirname, f === 'manifest.json' ? t.manifest : f));
const walk = (d, base) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name), base) : [path.relative(base, path.join(d, e.name))]));

if (process.argv.includes('--check')) { // are the zips on the install page up to date?
  const os = require('os');
  let bad = false;
  for (const t of TARGETS) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-zip-'));
    let same = false;
    try {
      execFileSync('unzip', ['-q', path.join(dl, t.zip), '-d', tmp]);
      const want = walk(__dirname, __dirname).filter((f) => !SKIP.has(f)).sort();
      const have = walk(tmp, tmp).sort();
      same = want.length === have.length && want.every((f, i) => f === have[i] && read(t, f).equals(fs.readFileSync(path.join(tmp, f))));
    } catch (e) { same = false; }
    fs.rmSync(tmp, { recursive: true, force: true });
    if (!same) { console.error('downloads/' + t.zip + ' is out of date. Run: node extension/pack.js'); bad = true; } else console.log('downloads/' + t.zip + ' is up to date');
  }
  process.exit(bad ? 1 : 0);
}
execFileSync(process.execPath, [path.join(__dirname, 'build.js')], { stdio: 'inherit' });
fs.mkdirSync(dl, { recursive: true });
const os = require('os');
for (const t of TARGETS) {
  const out = path.join(dl, t.zip);
  if (fs.existsSync(out)) fs.rmSync(out);
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-stage-'));
  for (const f of walk(__dirname, __dirname).filter((x) => !SKIP.has(x))) {
    const dest = path.join(stage, f);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, read(t, f));
  }
  execFileSync('zip', ['-qr', '-X', out, '.'], { cwd: stage, stdio: 'inherit' });
  fs.rmSync(stage, { recursive: true });
  const v = JSON.parse(fs.readFileSync(path.join(__dirname, t.manifest), 'utf8')).version;
  console.log('Wrote downloads/' + t.zip + ' (version ' + v + ', ' + Math.round(fs.statSync(out).size / 1024) + ' KB)');
}

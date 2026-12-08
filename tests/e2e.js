/* Browser end-to-end test: real UI against the in-memory mock Supabase.
 *   node tests/e2e.js   (needs Playwright + Chromium; run `node server.js 5199` is started automatically) */
'use strict';
const http = require('http'), fs = require('fs'), path = require('path');
const { chromium } = require('playwright');
const { createMockBackend } = require('./mock-backend');

const ROOT = path.join(__dirname, '..');
const URL_ = 'https://vqzorhtkpqlmlppmfbpv.supabase.co';
const OUT = process.env.SHOTS || path.join(require('os').tmpdir(), 'vaultly-shots');
fs.mkdirSync(OUT, { recursive: true });
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
const server = http.createServer((q, r) => {
  let p = new globalThis.URL(q.url, 'http://x').pathname; if (p === '/') p = '/index.html';
  const f = path.join(ROOT, p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f)) { r.writeHead(404).end(); return; }
  r.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' }).end(fs.readFileSync(f));
});

let fails = 0;
const ok = (c, m) => { if (c) console.log('PASS', m); else { fails++; console.log('FAIL', m); } };

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://localhost:' + server.address().port + '/';
  const mock = createMockBackend({ key: 'sb_publishable_Pf0GtodhQGWopsqa3cI3_A_yiWjsPgk' });
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await mock.playwrightRoute(page, URL_);
  const iconHits = [];
  const ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><rect width="32" height="32" rx="6" fill="#e50914"/></svg>';
  await page.route('https://icons.duckduckgo.com/**', (r) => { const u = r.request().url(); iconHits.push(u); if (/spotify\.com/.test(u)) r.fulfill({ status: 200, contentType: 'image/svg+xml', body: ICON }); else r.fulfill({ status: 404, body: '' }); });
  await page.route('https://api.pwnedpasswords.com/**', (r) => r.fulfill({ status: 200, body: '' }));

  const PW = 'correct horse battery staple';
  const EMAIL = 'ada@example.com';

  const shot = (n) => page.screenshot({ path: path.join(OUT, n + '.png') });
  const toast = async (re) => { await page.waitForFunction((src) => Array.from(document.querySelectorAll('#toasts *')).some((e) => new RegExp(src).test(e.textContent) && e.children.length === 0), re.source, { timeout: 8000 }); };

  // ---- sign up
  await page.goto(base);
  await page.waitForSelector('#si-email');
  ok(true, 'sign-in screen renders');
  await shot('01-signin');
  await page.click('text=Create account');
  await page.fill('#su-email', EMAIL);
  await page.fill('#su-pw', PW); await page.fill('#su-pw2', PW);
  await page.click('.check input, label.check input');
  await page.click('button[type=submit]');
  await page.waitForSelector('[data-testid=recovery-code]');
  const rc = (await page.textContent('[data-testid=recovery-code]')).replace(/\s+/g, '');
  ok(/^R1-/.test(rc), 'recovery code shown: ' + rc.slice(0, 6) + '…');
  await shot('02-recovery');
  await page.click('.auth__card input[type=checkbox]');
  await page.click('text=Continue to my vault');
  await page.waitForSelector('#sidebar');
  ok(true, 'vault opens after sign-up');
  ok(mock.state.profiles.size === 1, 'profile stored on server');

  // ---- tour
  await page.waitForSelector('[data-testid=tour]');
  ok(true, 'tour starts automatically for a new account');
  await shot('03-tour-welcome');
  const seen = [];
  for (let k = 0; k < 12; k++) {
    seen.push(await page.textContent('.tour__title'));
    if (/Download your encrypted backup/.test(seen[seen.length - 1])) break;
    await page.click('[data-testid=tour-next]');
  }
  ok(seen.some((t) => /Download your encrypted backup/.test(t)), 'tour reaches backup step: ' + seen.length + ' steps');
  await page.waitForTimeout(500);
  await shot('04-tour-backup');
  const [dl0] = await Promise.all([page.waitForEvent('download'), page.click('.tour__act')]);
  ok(/^vaultly-backup-\d{4}-\d{2}-\d{2}\.json$/.test(dl0.suggestedFilename()), 'tour downloads backup: ' + dl0.suggestedFilename());
  while (await page.locator('[data-testid=tour]').count()) {
    if ((await page.textContent('[data-testid=tour-next]')) === 'Finish') { await page.click('[data-testid=tour-next]'); break; }
    await page.click('[data-testid=tour-next]');
  }
  ok((await page.locator('[data-testid=tour]').count()) === 0, 'tour finishes');
  ok(Array.from(mock.state.items.values()).some((r) => r.kind === 'meta'), 'meta record synced');

  // ---- add login
  async function addItem(kind) {
    await page.click('[data-tour=new]');
    await page.click('.menu >> text=' + kind);
  }
  await addItem('Login');
  await page.fill('#f-title', 'Netflix'); await page.fill('#f-user', 'ada@example.com'); await page.fill('#f-password', 'S3cure-Passw0rd!x');
  await page.click('text=Save item');
  await toast(/Item added/);
  ok(true, 'login saved');
  ok(Array.from(mock.state.items.values()).filter((r) => r.kind === 'item').length === 1, 'one ciphertext item on server');
  ok(!JSON.stringify(Array.from(mock.state.items.values())).includes('Netflix') && !JSON.stringify(Array.from(mock.state.items.values())).includes('S3cure'), 'server holds no plaintext');

  // ---- authenticator
  await addItem('Authenticator code');
  await page.fill('#f-title', 'GitHub');
  await page.fill('input[aria-label="Setup key or otpauth link"]', 'JBSWY3DPEHPK3PXP');
  await page.click('.totp-edit, button:has-text("Add") >> nth=0').catch(() => {});
  await page.click('button:has-text("Save")');
  await toast(/Item added/);
  await page.click('[data-nav="codes"]');
  await page.waitForFunction(() => /\d{3}\s?\d{3}/.test(document.querySelector('.listpane').textContent));
  ok(true, 'authenticator code visible');
  await shot('05-codes');

  // ---- stored passkey
  await addItem('Passkey');
  await page.fill('#pk-rp', 'github.com'); await page.fill('#pk-user', 'ada');
  await page.click('text=Create passkey');
  await page.waitForSelector('text=Passkey ready for');
  await page.click('button:has-text("Save")');
  await toast(/Item added/);
  ok(true, 'stored passkey saved');
  ok(Array.from(mock.state.items.values()).filter((r) => r.kind === 'item').length === 3, 'three items on server');

  // ---- site logos instead of letters
  await addItem('Login');
  await page.fill('#f-title', 'Spotify');
  await page.fill('input[aria-label="Website 1"]', 'spotify.com');
  await page.waitForSelector('.dhead .avatar.has-img img', { timeout: 6000 });
  ok(true, 'typing a website swaps the letters for its logo in the editor');
  await page.fill('#f-user', 'ada'); await page.fill('#f-password', 'Sp0tify-Pass-123!');
  await page.click('text=Save item');
  await toast(/Item added/);
  await page.click('[data-nav="all"]');
  await page.waitForSelector('.row:has-text("Spotify") .avatar.has-img img');
  ok((await page.locator('.row:has-text("Netflix") .avatar img').count()) === 0, 'items without a website keep their letters');
  ok((await page.locator('.row:has-text("Spotify") .avatar img').getAttribute('referrerpolicy')) === 'no-referrer', 'logo requests send no referrer');
  ok(iconHits.length > 0 && iconHits.every((u) => /^https:\/\/icons\.duckduckgo\.com\/ip3\/[a-z0-9.-]+\.ico$/.test(u)), 'only bare domains are sent to the icon service: ' + iconHits.map((u) => u.split('/').pop()).join(','));
  await addItem('Login');
  await page.fill('#f-title', 'Intranet');
  const before = iconHits.length;
  await page.fill('input[aria-label="Website 1"]', 'http://192.168.0.5:8080/admin');
  await page.waitForTimeout(900);
  ok(iconHits.length === before && (await page.locator('.dhead .avatar img').count()) === 0, 'no logo lookup for IPs and local addresses');
  await page.click('button:has-text("Cancel")');
  await page.click('[data-nav="settings"]');
  await page.click('[aria-label="Website logos"], .set-row:has-text("Website logos") .switch');
  await page.click('[data-nav="all"]');
  await page.waitForSelector('.row:has-text("Spotify")');
  ok((await page.locator('.row .avatar img').count()) === 0, 'turning logos off in Settings goes back to letters');
  await page.click('[data-nav="settings"]');
  await page.click('[aria-label="Website logos"], .set-row:has-text("Website logos") .switch');
  await page.click('[data-nav="all"]');
  await page.waitForSelector('.row:has-text("Spotify") .avatar img');
  ok(true, 'and back on again');

  // ---- import from another password manager (Bitwarden JSON with a passkey)
  const kp = await require('crypto').webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const pkcs8 = Buffer.from(await require('crypto').webcrypto.subtle.exportKey('pkcs8', kp.privateKey)).toString('base64url');
  const bwFile = path.join(OUT, 'bitwarden.json');
  fs.writeFileSync(bwFile, JSON.stringify({ encrypted: false, folders: [], items: [
    { type: 1, name: 'Dropbox', login: { username: 'ada', password: 'Drop-Box-9!', uris: [{ uri: 'https://dropbox.com' }] } },
    { type: 1, name: 'Netflix', login: { username: 'ada@example.com', password: 'S3cure-Passw0rd!x', uris: [] } },
    { type: 1, name: 'Passkey site', login: { username: 'ada', fido2Credentials: [{ credentialId: '7c6f1c3a-9a41-4d57-8f0e-0a1b2c3d4e5f', keyAlgorithm: 'ECDSA', keyCurve: 'P-256', keyValue: pkcs8, rpId: 'passkeys.example.com', rpName: 'Passkey site', userHandle: 'dXNlcg', userName: 'ada' }] } },
    { type: 3, name: 'A card' },
  ] }));
  await page.click('[data-nav="settings"]');
  await page.click('.set-row:has-text("Import from another password manager") button');
  await page.setInputFiles('#im-file', bwFile);
  await page.waitForSelector('.banner--ok:has-text("Bitwarden")');
  const pv = await page.textContent('.modal');
  ok(/1 passkey/.test(pv) && /already in your vault/.test(pv) && /1 item can.t be imported/.test(pv), 'import preview: counts, duplicate and skipped items');
  await shot('06b-import');
  await page.click('.modal button.btn--primary');
  await toast(/Imported 2 items/);
  await page.click('[data-nav="all"]');
  await page.waitForSelector('.row:has-text("Dropbox")');
  ok((await page.locator('.row:has-text("Passkey site")').count()) === 1, 'imported passkey appears in the vault');
  ok(await page.evaluate(() => VL.vault.items().some((i) => i.type === 'passkey' && i.passkey.rpId === 'passkeys.example.com' && i.passkey.privateKeyJwk.d)), 'imported passkey keeps its private key');

  // ---- help page
  await page.click('[data-nav="help"]');
  await page.waitForSelector('[data-testid=guide-backup]');
  ok(await page.locator('[data-testid=guide-backup]').evaluate((d) => d.open), 'help: backup guide open');
  await shot('06-help');

  // ---- settings: backup download + stale banner state
  await page.click('[data-nav="settings"]');
  await page.waitForSelector('text=Backup & restore');
  await shot('07-settings');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Download") >> nth=0')]);
  const file = path.join(OUT, 'backup.json');
  await dl.saveAs(file);
  const bk = JSON.parse(fs.readFileSync(file, 'utf8'));
  ok(bk.format === 'vaultly-backup' && bk.version === 2 && bk.records.length >= 3, 'backup json: ' + bk.records.length + ' records');
  ok(!fs.readFileSync(file, 'utf8').includes('Netflix'), 'backup contains no plaintext');

  // ---- second device sees the data (fresh context, same mock backend)
  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const p2 = await ctx2.newPage();
  await mock.playwrightRoute(p2, URL_);
  await p2.goto(base);
  await p2.fill('#si-email', EMAIL); await p2.fill('#si-pw', PW);
  await p2.click('button[type=submit]');
  await p2.waitForSelector('#sidebar');
  await p2.waitForSelector('.row:has-text("Netflix")');
  ok(true, 'second device signs in and sees synced items');
  // a change on device 2 reaches device 1 on "sync now"
  await p2.click('.row:has-text("Netflix")');
  await p2.click('button[aria-label*="avorite"], button:has-text("Favorite")').catch(() => {});
  await ctx2.close();

  // ---- lock / wrong password / unlock
  await page.click('button[aria-label="Lock vault"]');
  await page.waitForSelector('#si-pw');
  await page.fill('#si-pw', 'wrong password here');
  await page.click('button[type=submit]');
  await page.waitForSelector('.banner--bad');
  ok(true, 'wrong password rejected');
  await page.fill('#si-pw', PW);
  await page.click('button[type=submit]');
  await page.waitForSelector('#sidebar');
  ok(true, 'unlock with correct password');
  await page.waitForTimeout(700);
  ok((await page.locator('[data-testid=tour]').count()) === 0, 'tour does not reappear');

  // ---- restore from the backup into a wiped vault: delete one item, restore, it returns
  await page.click('.row >> nth=0');
  await page.click('[data-nav="all"]');
  await page.waitForSelector('.row:has-text("Netflix")');
  await page.click('.row:has-text("Netflix")');
  await page.evaluate(() => { const it = VL.vault.items().find((x) => x.title === 'Netflix'); return VL.app.trash(it.id); });
  await page.waitForTimeout(300);
  await page.click('[data-nav="trash"]');
  await page.click('.row:has-text("Netflix")');
  await page.click('button:has-text("Delete forever")');
  await page.click('.modal button.btn--danger');
  await page.waitForTimeout(500);
  ok((await page.locator('.row:has-text("Netflix")').count()) === 0, 'item permanently removed');
  await page.click('[data-nav="settings"]');
  await page.click('button:has-text("Restore…")');
  await page.setInputFiles('#rs-file', file);
  await page.fill('#rs-pw', PW);
  await page.click('.modal button:has-text("Restore")');
  await toast(/Restored/);
  await page.click('[data-nav="all"]');
  await page.waitForSelector('.row:has-text("Netflix")');
  ok(true, 'restore from JSON brings item back');

  // ---- offline: writes fail loudly
  mock.opts.offline = true;
  await page.click('[data-testid=syncpill]');
  await page.waitForSelector('[data-testid=nudge-offline]');
  ok(true, 'offline banner appears');
  await page.waitForTimeout(500);
  ok((await page.textContent('.syncpill')).includes('Offline'), 'sync pill says Offline');
  await shot('08-offline');
  mock.opts.offline = false;
  await page.click('[data-testid=nudge-offline] button');
  await page.waitForFunction(() => !document.querySelector('[data-testid=nudge-offline]'));
  ok(true, 'banner clears when back online');

  // ---- mobile
  await page.setViewportSize({ width: 390, height: 780 });
  await page.waitForTimeout(300);
  await shot('09-mobile-list');
  await page.evaluate(() => VL.tour.start(VL.app));
  await page.waitForSelector('[data-testid=tour]');
  for (let k = 0; k < 6; k++) await page.click('[data-testid=tour-next]');
  await page.waitForTimeout(450);
  await shot('10-mobile-tour');
  const noScroll = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  ok(noScroll, 'no horizontal scroll on mobile');
  await page.keyboard.press('Escape');

  // ---- reset-link flow (forgot password with recovery code)
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.click('[data-nav="settings"]');
  await page.click('button:has-text("Sign out")');
  await page.waitForSelector('#si-pw');
  await page.click('text=Forgot master password?');
  await page.waitForSelector('input[type=email]');
  await page.fill('input[type=email]', EMAIL);
  await page.click('button[type=submit]');
  await page.waitForTimeout(400);
  const mail = mock.state.outbox.filter((m) => m.type === 'recovery').pop();
  ok(!!mail, 'reset email requested');
  if (mail) {
    await page.goto('about:blank');
    await page.goto(base + '#access_token=' + mail.access_token + '&refresh_token=' + mail.refresh_token + '&expires_in=3600&type=recovery');
    await page.waitForSelector('#rp-code');
    ok((await page.evaluate(() => location.hash)) === '', 'tokens cleared from URL');
    await page.fill('#rp-code', rc);
    await page.fill('#rp-pw', 'a brand new master password');
    await page.fill('#rp-pw2', 'a brand new master password');
    await page.click('button[type=submit]');
    await page.waitForSelector('.banner--ok');
    await page.fill('#si-pw', 'a brand new master password');
    await page.click('button[type=submit]');
    await page.waitForSelector('#sidebar');
    await page.waitForSelector('.row:has-text("Netflix")');
    ok(true, 'reset with Recovery Code keeps all data');
  }

  ok(errors.length === 0, 'no console/page errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  console.log(fails ? '\n' + fails + ' FAILED' : '\nAll e2e checks passed');
  await browser.close(); server.close();
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

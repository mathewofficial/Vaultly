/* Extension end-to-end: loads the real extension into Chromium, with a mock Supabase over HTTP and a
 * tiny relying-party site that verifies WebAuthn responses server-side.   node tests/extension.e2e.js */
'use strict';
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), vm = require('vm'), nodeCrypto = require('crypto');
const { chromium } = require('playwright');
const { createMockBackend } = require('./mock-backend');

const ROOT = path.join(__dirname, '..');
const KEY = 'sb_publishable_Pf0GtodhQGWopsqa3cI3_A_yiWjsPgk';
const EMAIL = 'ada@example.com', PW = 'correct horse battery staple';
let fails = 0;
const ok = (c, m) => { if (c) console.log('PASS', m); else { fails++; console.log('FAIL', m); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- tiny relying party (verifies registration + assertion like a real site) ---------- */
const b64u = (b) => Buffer.from(b).toString('base64url');
function cbor(buf) { // minimal decoder: ints, bytes, text, maps
  let p = 0;
  const val = () => { const ib = buf[p++]; const mt = ib >> 5; let n = ib & 31; if (n === 24) n = buf[p++]; else if (n === 25) { n = (buf[p] << 8) | buf[p + 1]; p += 2; }
    if (mt === 0) return n; if (mt === 1) return -1 - n; if (mt === 2) { const r = buf.subarray(p, p + n); p += n; return r; }
    if (mt === 3) { const r = buf.subarray(p, p + n).toString(); p += n; return r; }
    if (mt === 5) { const m = new Map(); for (let i = 0; i < n; i++) { const k = val(); m.set(k, val()); } return m; } throw new Error('cbor ' + mt); };
  return val();
}
const rpState = { challenges: new Set(), creds: new Map(), log: [] };
let RP_ORIGIN = '';
const PAGE = `<!doctype html><meta charset=utf-8><title>Test RP</title>
<button id=reg>Register</button> <button id=login>Sign in</button> <button id=loginBad>Sign in other</button>
<form id=f action="javascript:void(0)"><input name=username id=user autocomplete=username><input type=password name=password id=pass autocomplete=current-password></form>
<input id=otp autocomplete=one-time-code maxlength=6 placeholder="Code">
<pre id=out></pre>
<script>
const b64u = (buf) => { const u = new Uint8Array(buf); let s=''; for (const c of u) s += String.fromCharCode(c); return btoa(s).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,''); };
const un = (s) => Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')), (c) => c.charCodeAt(0));
const post = async (u, b) => (await fetch(u, { method: 'POST', body: JSON.stringify(b) })).json();
const show = (v) => { out.textContent = JSON.stringify(v); };
reg.onclick = async () => { try {
  const o = await (await fetch('/challenge')).json();
  const c = await navigator.credentials.create({ publicKey: { challenge: un(o.challenge), rp: { name: 'Test RP', id: location.hostname }, user: { id: un(o.userId), name: 'grace', displayName: 'Grace H' }, pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }], authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' }, attestation: 'none' } });
  show(await post('/register', { id: c.id, instance: c instanceof PublicKeyCredential, clientDataJSON: b64u(c.response.clientDataJSON), attestationObject: b64u(c.response.attestationObject), publicKey: b64u(c.response.getPublicKey()), json: c.toJSON().id === c.id }));
} catch (e) { show({ error: e.name }); } };
login.onclick = async () => { try {
  const o = await (await fetch('/challenge')).json();
  const c = await navigator.credentials.get({ publicKey: { challenge: un(o.challenge), rpId: location.hostname, userVerification: 'preferred' } });
  show(await post('/login', { id: c.id, instance: c instanceof PublicKeyCredential, clientDataJSON: b64u(c.response.clientDataJSON), authenticatorData: b64u(c.response.authenticatorData), signature: b64u(c.response.signature), userHandle: c.response.userHandle && b64u(c.response.userHandle) }));
} catch (e) { show({ error: e.name }); } };
loginBad.onclick = async () => { try {
  const o = await (await fetch('/challenge')).json();
  const ac = new AbortController(); setTimeout(() => ac.abort(), 1200);
  const c = await navigator.credentials.get({ signal: ac.signal, publicKey: { challenge: un(o.challenge), rpId: location.hostname, allowCredentials: [{ type: 'public-key', id: new Uint8Array(32) }] } });
  show({ native: true });
} catch (e) { show({ error: e.name }); } };
</script>`;
const rp = http.createServer((q, r) => {
  const json = (o) => { r.writeHead(200, { 'Content-Type': 'application/json' }); r.end(JSON.stringify(o)); };
  if (q.method === 'GET' && q.url === '/') { r.writeHead(200, { 'Content-Type': 'text/html' }); r.end(PAGE); return; }
  if (q.url === '/challenge') { const c = b64u(nodeCrypto.randomBytes(32)); rpState.challenges.add(c); json({ challenge: c, userId: b64u(Buffer.from('user-grace-1')) }); return; }
  let body = ''; q.on('data', (d) => { body += d; });
  q.on('end', () => {
    try {
      const d = JSON.parse(body);
      const host = new URL(RP_ORIGIN).hostname;
      const rpHash = nodeCrypto.createHash('sha256').update(host).digest();
      if (q.url === '/register') {
        const cd = JSON.parse(Buffer.from(d.clientDataJSON, 'base64url'));
        const att = cbor(Buffer.from(d.attestationObject, 'base64url')); const ad = att.get('authData');
        const credLen = (ad[53] << 8) | ad[54];
        const checks = { type: cd.type === 'webauthn.create', challenge: rpState.challenges.delete(cd.challenge), origin: cd.origin === RP_ORIGIN, rpIdHash: Buffer.compare(ad.subarray(0, 32), rpHash) === 0, flags: (ad[32] & 0x45) === 0x45, credId: Buffer.from(ad.subarray(55, 55 + credLen)).toString('base64url') === d.id, instance: d.instance };
        const ok_ = Object.values(checks).every(Boolean);
        if (ok_) rpState.creds.set(d.id, nodeCrypto.createPublicKey({ key: Buffer.from(d.publicKey, 'base64url'), format: 'der', type: 'spki' }));
        json({ ok: ok_, checks }); return;
      }
      if (q.url === '/login') {
        const cd = JSON.parse(Buffer.from(d.clientDataJSON, 'base64url'));
        const ad = Buffer.from(d.authenticatorData, 'base64url');
        const key = rpState.creds.get(d.id);
        const signed = Buffer.concat([ad, nodeCrypto.createHash('sha256').update(Buffer.from(d.clientDataJSON, 'base64url')).digest()]);
        const checks = { known: !!key, type: cd.type === 'webauthn.get', challenge: rpState.challenges.delete(cd.challenge), origin: cd.origin === RP_ORIGIN, rpIdHash: Buffer.compare(ad.subarray(0, 32), rpHash) === 0, up: (ad[32] & 1) === 1, sig: !!key && nodeCrypto.verify('sha256', signed, key, Buffer.from(d.signature, 'base64url')), handle: Buffer.from(d.userHandle || '', 'base64url').toString() === 'user-grace-1', instance: d.instance };
        json({ ok: Object.values(checks).every(Boolean), checks }); return;
      }
    } catch (e) { json({ ok: false, error: e.message }); return; }
    r.writeHead(404).end();
  });
});

(async () => {
  /* ---------- mock Supabase over HTTP + a seeded account ---------- */
  const mock = createMockBackend({ key: KEY });
  const sb = http.createServer((q, r) => {
    let body = ''; q.on('data', (d) => { body += d; });
    q.on('end', () => { const o = mock.handle({ method: q.method, url: 'http://x' + q.url, headers: q.headers, body }); r.writeHead(o.status, o.headers); r.end(o.body); });
  });
  await new Promise((r) => sb.listen(0, '127.0.0.1', r));
  await new Promise((r) => rp.listen(0, '127.0.0.1', r));
  const SB = 'http://127.0.0.1:' + sb.address().port;
  RP_ORIGIN = 'http://localhost:' + rp.address().port;

  { // seed with the real client code (same KDF settings as the extension)
    const code = path.join(ROOT, 'js') + '/';
    for (const f of ['config', 'util', 'crypto', 'totp', 'passkeys', 'cloud', 'vault']) vm.runInThisContext(fs.readFileSync(code + f + '.js', 'utf8'), { filename: f });
    const VL = globalThis.VL; const realFetch = globalThis.fetch;
    mock.installFetch(VL.config.supabase.url);
    await VL.vault.signUp(EMAIL, PW);
    await VL.vault.signIn(EMAIL, PW);
    const a = VL.vault.blankItem('login'); Object.assign(a, { title: 'Local RP', username: 'ada@example.com', password: 'hunter2-Correct!', urls: [RP_ORIGIN], totp: { secret: 'JBSWY3DPEHPK3PXP', algo: 'SHA1', digits: 6, period: 30, issuer: 'Local', account: 'ada' } });
    const b = VL.vault.blankItem('login'); Object.assign(b, { title: 'Elsewhere', username: 'zed', password: 'other-secret', urls: ['https://elsewhere.example'] });
    await VL.vault.saveItem(a); await VL.vault.saveItem(b);
    await VL.vault.lock();
    globalThis.fetch = realFetch;
  }

  /* ---------- test copy of the extension pointed at the mock ---------- */
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vaultly-ext-'));
  const extDir = path.join(tmp, 'ext');
  fs.cpSync(path.join(ROOT, 'extension'), extDir, { recursive: true });
  const rep = (f, a, b) => { const p = path.join(extDir, f); const s = fs.readFileSync(p, 'utf8'); if (!s.includes(a)) throw new Error('patch miss ' + f); fs.writeFileSync(p, s.replace(a, b)); };
  rep('lib/config.js', 'https://vqzorhtkpqlmlppmfbpv.supabase.co', SB);
  rep('manifest.json', '"https://vqzorhtkpqlmlppmfbpv.supabase.co/*"', '"http://127.0.0.1/*", "http://localhost/*"');
  rep('content/autofill.js', "mode: 'closed'", "mode: 'open'"); // so the test can see the menu

  const ctx = await chromium.launchPersistentContext(path.join(tmp, 'profile'), { channel: 'chromium', headless: true, viewport: { width: 1000, height: 700 }, args: ['--disable-extensions-except=' + extDir, '--load-extension=' + extDir] });
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
  const extId = new URL(sw.url()).host;
  const errors = [];
  ctx.on('page', (p) => p.on('pageerror', (e) => errors.push(p.url() + ' ' + e.message)));

  const popup = await ctx.newPage();
  await popup.goto(`chrome-extension://${extId}/popup/popup.html`);
  const unlockedList = async () => { await popup.waitForSelector('[data-testid=list]'); };

  /* ---------- popup sign-in ---------- */
  await popup.waitForSelector('#email');
  await popup.fill('#email', EMAIL); await popup.fill('#pw', 'wrong password!!');
  await popup.click('button[type=submit]');
  await popup.waitForSelector('.err:not([hidden])');
  ok(true, 'popup: wrong password rejected');
  await popup.fill('#pw', PW);
  await popup.click('button[type=submit]');
  await unlockedList();
  await popup.waitForSelector('[data-testid=item]');
  ok((await popup.locator('[data-testid=item]').count()) === 2, 'popup: vault items listed after unlock');
  if (process.env.SHOTS) await popup.screenshot({ path: path.join(process.env.SHOTS, 'ext-popup.png') });
  const stored = await popup.evaluate(() => chrome.storage.session.get('sess').then((r) => !!r.sess));
  ok(stored, 'session kept in memory-only extension storage');
  ok(!JSON.stringify(Array.from(mock.state.items.values())).includes('hunter2'), 'server still holds only ciphertext');

  /* ---------- passkey registration on a test site ---------- */
  const site = await ctx.newPage();
  site.on('pageerror', (e) => errors.push(e.message));
  await site.goto(RP_ORIGIN + '/');
  const promptPage = async () => { for (let i = 0; i < 60; i++) { const p = ctx.pages().find((x) => x.url().includes('prompt/prompt.html')); if (p) return p; await sleep(250); } throw new Error('no prompt window'); };
  await site.click('#reg');
  let pr = await promptPage();
  await pr.waitForSelector('[data-testid=approve]');
  if (process.env.SHOTS) await pr.screenshot({ path: path.join(process.env.SHOTS, 'ext-prompt.png') });
  ok(/Create a passkey/.test(await pr.textContent('h1')) && /grace/.test(await pr.textContent('body')), 'prompt: asks before creating a passkey');
  await pr.click('[data-testid=approve]');
  await site.waitForFunction(() => document.getElementById('out').textContent.length > 0);
  const reg = JSON.parse(await site.textContent('#out'));
  ok(reg.ok, 'site accepted the registration (attestation, flags, RP ID hash, origin): ' + JSON.stringify(reg.checks || reg));
  ok(rpState.creds.size === 1, 'site stored the public key');
  await sleep(300);
  ok(!ctx.pages().some((p) => p.url().includes('prompt.html')), 'prompt window closes after approval');
  await popup.fill('input[type=search]', 'Test RP');
  await popup.waitForFunction(() => document.querySelectorAll('[data-testid=item]').length === 1);
  ok(/Passkey/.test(await popup.textContent('[data-testid=item]')), 'passkey saved into the vault (visible in popup)');

  /* ---------- passkey sign-in ---------- */
  await site.click('#login');
  pr = await promptPage();
  await pr.waitForSelector('[data-testid=candidate]');
  await pr.click('[data-testid=candidate]');
  await site.waitForFunction(() => document.getElementById('out').textContent.includes('"checks"') && document.getElementById('out').textContent.includes('sig'));
  const log = JSON.parse(await site.textContent('#out'));
  ok(log.ok, 'site verified the passkey signature: ' + JSON.stringify(log.checks || log));

  /* ---------- a site with no matching passkey falls back to the browser ---------- */
  await site.evaluate(() => { document.getElementById('out').textContent = ''; });
  await site.click('#loginBad');
  await site.waitForFunction(() => document.getElementById('out').textContent.length > 0, null, { timeout: 8000 });
  ok(!ctx.pages().some((p) => p.url().includes('prompt.html')), 'no prompt when Vaultly has no matching passkey (browser handles it)');
  ok(JSON.parse(await site.textContent('#out')).error === 'AbortError', 'request was handed to the browser (its pending request was abortable)');

  /* ---------- re-register replaces instead of duplicating ---------- */
  await site.evaluate(() => { document.getElementById('out').textContent = ''; });
  await site.click('#reg');
  pr = await promptPage();
  await pr.waitForSelector('[data-testid=approve]');
  ok(/replaced/.test(await pr.textContent('body')), 'prompt warns that an existing passkey will be replaced');
  await pr.click('[data-testid=approve]');
  await site.waitForFunction(() => document.getElementById('out').textContent.length > 0);
  await popup.fill('input[type=search]', 'Test RP');
  await sleep(300);
  ok((await popup.locator('[data-testid=item]').count()) === 1, 'still one passkey item for the account (replaced, not duplicated)');

  /* ---------- cancelling gives the site NotAllowedError ---------- */
  await site.evaluate(() => { document.getElementById('out').textContent = ''; });
  await site.click('#reg');
  pr = await promptPage();
  await pr.waitForSelector('[data-testid=approve]');
  await pr.close();
  await site.waitForFunction(() => document.getElementById('out').textContent.length > 0);
  ok(JSON.parse(await site.textContent('#out')).error === 'NotAllowedError', 'closing the prompt rejects with NotAllowedError');

  /* ---------- autofill: menu on focus, fill on click, one-time code ---------- */
  await site.bringToFront();
  await site.click('#pass');
  const menu = site.locator('.m button:has-text("Local RP")');
  await menu.waitFor({ timeout: 8000 });
  ok(!(await site.locator('.m button:has-text("Elsewhere")').count()), 'autofill menu lists only items for this site');
  await menu.click();
  await site.waitForFunction(() => document.getElementById('pass').value.length > 0);
  ok((await site.inputValue('#pass')) === 'hunter2-Correct!' && (await site.inputValue('#user')) === 'ada@example.com', 'click fills username and password');
  await site.click('#otp');
  await site.locator('.m button:has-text("Fill one-time code")').click();
  await site.waitForFunction(() => /^\d{6}$/.test(document.getElementById('otp').value));
  ok(true, 'one-time code filled: ' + (await site.inputValue('#otp')));
  const synthetic = await site.evaluate(async () => { // a page script must not be able to trigger a fill
    document.getElementById('pass').value = ''; document.getElementById('pass').blur(); document.getElementById('pass').focus();
    await new Promise((r) => setTimeout(r, 800));
    const host = Array.from(document.documentElement.children).find((e) => e.shadowRoot);
    return host ? (() => { const b = host.shadowRoot.querySelector('.m button'); b && b.dispatchEvent(new MouseEvent('click', { bubbles: true })); return new Promise((r) => setTimeout(() => r(document.getElementById('pass').value), 500)); })() : 'no-menu';
  });
  ok(synthetic === '', 'synthetic (untrusted) click does not fill: ' + JSON.stringify(synthetic));

  /* ---------- fill from the popup button, against the real tab ---------- */
  await site.evaluate(() => { document.getElementById('pass').value = ''; document.getElementById('user').value = ''; document.activeElement.blur(); });
  const fillRes = await popup.evaluate(async (origin) => {
    const [t] = await chrome.tabs.query({ url: origin + '/*' });
    const list = await chrome.runtime.sendMessage({ cmd: 'list', q: 'Local RP', url: t.url });
    const it = list.items.find((i) => i.hasPassword);
    return chrome.runtime.sendMessage({ cmd: 'fillActive', id: it.id, tabId: t.id });
  }, RP_ORIGIN);
  ok(fillRes && fillRes.ok && (await site.inputValue('#pass')) === 'hunter2-Correct!', 'popup "Fill" fills the page');
  const wrong = await popup.evaluate(async (origin) => {
    const [t] = await chrome.tabs.query({ url: origin + '/*' });
    const list = await chrome.runtime.sendMessage({ cmd: 'list', q: 'Elsewhere', url: '' });
    return chrome.runtime.sendMessage({ cmd: 'fillActive', id: list.items[0].id, tabId: t.id });
  }, RP_ORIGIN);
  ok(wrong && wrong.error && wrong.error.code === 'NO_MATCH', 'refuses to fill an item saved for a different site');

  /* ---------- hostile page cannot read the vault via the extension ---------- */
  const probe = await site.evaluate(() => typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage);
  ok(probe, 'page JS has no handle to the extension');

  /* ---------- lock + session behaviour ---------- */
  await popup.reload();
  await popup.waitForSelector('[data-testid=list]');
  ok(true, 'popup reopens unlocked (session survives popup closing)');
  await sw.evaluate(() => 0).catch(() => {});
  await popup.evaluate(() => chrome.runtime.sendMessage({ cmd: 'lock' }));
  await popup.reload();
  await popup.waitForSelector('#email');
  ok(true, 'lock returns to sign-in');
  ok(!(await popup.evaluate(() => chrome.storage.session.get('sess').then((r) => !!r.sess))), 'locking wipes the stored session');
  await site.evaluate(() => { document.getElementById('out').textContent = ''; });
  await site.click('#login');
  pr = await promptPage();
  await pr.waitForSelector('input[type=password]');
  ok(true, 'passkey prompt asks to unlock when the vault is locked');
  await pr.fill('input[type=password]', PW);
  await pr.click('button[type=submit]');
  await pr.waitForSelector('[data-testid=candidate]');
  await pr.click('[data-testid=candidate]');
  await site.waitForFunction(() => document.getElementById('out').textContent.includes('sig'));
  ok(JSON.parse(await site.textContent('#out')).ok, 'unlock inside the prompt, then sign in with the passkey');

  /* ---------- restart resilience: kill the service worker, session restores ---------- */
  const cdp = await ctx.newCDPSession(popup);
  await cdp.send('ServiceWorker.enable').catch(() => {});
  await cdp.send('ServiceWorker.stopAllWorkers').catch(() => {});
  await sleep(800);
  await popup.reload();
  await popup.waitForSelector('[data-testid=list]', { timeout: 10000 });
  ok(true, 'session restored after the service worker was stopped');

  ok(errors.length === 0, 'no uncaught page errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await ctx.close(); sb.close(); rp.close();
  console.log(fails ? '\n' + fails + ' FAILED' : '\nAll extension e2e checks passed');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

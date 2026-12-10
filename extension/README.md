# Vaultly browser extension (Chrome, Edge, Brave)

Passkeys, passwords and authenticator codes from your Vaultly vault, on any website.

## Install (developer mode)

1. Open `chrome://extensions` (or `edge://extensions`, `brave://extensions`).
2. Turn on **Developer mode**, click **Load unpacked**, and choose this `extension` folder.
3. Pin Vaultly to the toolbar, click it, and sign in with your Vaultly email and master password.

**Create your account on the website first.** The extension can't create one, because the Recovery Code has to be shown and saved there. If the extension's links point to the wrong place, edit `appUrl` in `extension/js/ext-config.js`.

## What it does

- **Passkeys.** When a site asks to create or use a passkey, a small Vaultly window asks first. Saved passkeys live in your encrypted vault and sync to every device where you use Vaultly. If you have no matching passkey, or choose "Use another method", the request goes to the browser as normal.
- **Passwords.** Focus a login field and a menu offers the logins saved for that site. Nothing fills until you click an entry. The toolbar popup has the same "Fill" button, plus copy buttons.
- **Authenticator codes.** Focus a code field and choose "Fill one-time code", or copy a code from the popup.

## Security model

- The vault is unlocked in the extension's background service worker only. The session is kept in `chrome.storage.session`: memory only, never written to disk or synced, and not readable by web pages. It is wiped on lock, browser close, OS screen lock and auto-lock (default 15 min; change it in the popup's settings).
- Web pages never talk to the extension directly. A page can only start a passkey request for **its own** site: the extension takes the origin from the browser, not from the page, and refuses RP IDs that aren't the page's domain or a parent of it.
- Autofill only offers items saved for the same site (same registrable domain; an `https` item never fills an `http` page), only on `https` (or `localhost` for development), only in the top frame, and only after a real click. The background worker re-checks the match before it hands over a password.
- A passkey is saved to your vault **before** the site receives it, so a failed save (for example offline) never leaves you with a passkey you can't get back.

## Known limits

- **Passkey autofill suggestions** (the dropdown some sites show in the username field, "conditional mediation") are left to the browser.
- Cross-origin iframes (some embedded login widgets) aren't handled; those go to the browser.
- These are **synced software passkeys**, like those in other password managers. Sites that insist on hardware-bound keys or attestation won't accept them. Choose "Use another method" there.
- Passkeys created by the extension only exist in your vault, so use them where Vaultly's extension is installed. Browser-native passkeys you made earlier aren't imported.
- The "same site" rule uses a small built-in list of multi-part suffixes (`co.uk`, `com.au`, …), not the full Public Suffix List.
- Website logos are fetched from DuckDuckGo's icon service (only the domain is sent). Turn them off in the popup's settings.
- Copied passwords aren't cleared from the clipboard automatically.
- Not on the Chrome Web Store or Firefox Add-ons (addons.mozilla.org).
- **Firefox:** a separate build (`manifest.firefox.json`, packed as `downloads/vaultly-firefox.zip`; needs Firefox 128+). Loaded through `about:debugging` it is temporary and disappears when Firefox closes, because it isn't signed by Mozilla. Everything else is the same code, but it has **never been run in Firefox**: the sandbox it was built in has no Firefox, so it is only checked by static tests (manifest consistency and file lists).
- Tested in headless Chromium against a test site that verifies the WebAuthn responses, not against real-world sites.

## For developers

`extension/lib/` holds copies of the shared web-app code (`../js/{config,util,crypto,totp,passkeys,cloud,vault}.js`). After changing any of them run `node extension/build.js`. `npm test` checks that the copies are in sync. If you use a different Supabase project, change `lib/config.js` (via `js/config.js` and the build) **and** `host_permissions` in `manifest.json`.

Firefox uses an event page instead of a service worker, so `manifest.firefox.json` lists the same scripts as the `importScripts` line in `background.js`, in the same order (a test checks this). `node extension/pack.js` builds both zips, swapping in the Firefox manifest for `downloads/vaultly-firefox.zip`. To make a permanent Firefox install, submit the zip to addons.mozilla.org (a free developer account; "unlisted" gets you a signed file without a public listing).

`npm run test:extension` loads the extension into Chromium with a mock Supabase and a test relying party.

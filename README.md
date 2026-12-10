# Vaultly

A private, end-to-end encrypted password manager in plain HTML, CSS and JavaScript: logins, passkeys, authenticator (TOTP) codes, Watchtower and a generator. No build step. The frontend is static (so it runs on **GitHub Pages**) and your encrypted vault is stored in **Supabase**, so you can sign in from any device and a cleared browser can't lose your data.

> The earlier local-only version is preserved at the git tag `local-client`. Backups from it can be restored into this version (see *Migrating*).

## Set it up (about 10 minutes)

1. **Supabase project.** Create a free project at supabase.com (or use yours).
2. **Create the tables.** Supabase dashboard → *SQL Editor* → paste all of `supabase/schema.sql` → *Run*. This creates the tables, Row Level Security policies and the account-deletion function.
3. **Point the app at it.** `js/config.js` holds your project URL and *publishable* key. These are public by design. Never put a `service_role` / secret key in the repo.
4. **Allow your site URL.** Dashboard → *Authentication → URL Configuration*:
   - *Site URL*: your GitHub Pages address, e.g. `https://USERNAME.github.io/vaultly/`
   - *Redirect URLs*: add the same URL, plus `http://localhost:5173/` for local testing.
   
   Without this, confirmation and password-reset emails link to the wrong place.
5. **Email confirmation (your choice).** *Authentication → Providers → Email*. With "Confirm email" on, people confirm their address before the first sign-in (recommended if strangers will use it). Turn it off for a faster personal setup. Supabase's built-in mailer is rate-limited, so for real use configure custom SMTP.
6. **If you use a different Supabase project**, update `js/config.js` *and* the `connect-src` host in the Content-Security-Policy in `index.html`.
7. **Publish.** Repo → *Settings → Pages* → deploy from the `main` branch, root folder.

Run locally: `node server.js` → http://localhost:5173 (passkey unlock needs `https://` or `localhost`, not `file://`).

## How it protects you

- Everything is encrypted **in your browser** before upload. The server stores ciphertext only (AES-256-GCM, each item bound to its id).
- Your master password is stretched with PBKDF2-SHA-256 (650,000 iterations) and split with HKDF into two keys: an *auth key* (sent to the server as your "password", so the real one never leaves the device) and an *encryption key* (never sent).
- A random Vault Key encrypts your data. It is stored wrapped by your encryption key and, separately, by your **Recovery Code**. Changing your password re-wraps the key; it is crash-safe.
- Row Level Security means a signed-in user can only touch their own rows, even though the key in the page is public.
- **Backups** (Settings → Backup & restore) are JSON files containing only ciphertext. They need your master password (as it was then) or Recovery Code to open.

Honest limits:

- Forget the master password **and** lose the Recovery Code → the data cannot be recovered by anyone. That is the point of end-to-end encryption. Keep a backup file and the Recovery Code in different safe places.
- Website logos are fetched from DuckDuckGo's icon service, which sees the domains of your items. Turn this off in Settings → Appearance.
- The server (and Supabase) can see your email, sign-in times and roughly how many/how large your items are.
- Anyone who can change the files served from your site could change the code that handles your password. On GitHub Pages that is whoever controls the repo, so protect your GitHub account with 2FA. All Vaultly sites under `USERNAME.github.io` share one browser origin; don't host other untrusted apps there.
- Passkey *items* are records in your vault. Vaultly isn't a browser extension, so it can't autofill them into other sites. Passkey *unlock* is per device and uses the WebAuthn PRF extension (needs a recent browser and authenticator).
- I have not been able to run the app against a live Supabase from the development sandbox. The test suites run the real client code against a faithful in-memory mock of Supabase Auth and PostgREST. Do a manual smoke test (sign up, add an item, sign in elsewhere) after setup.

## Migrating from the local-only version

Open the old version (where the data lives) → download a backup. In this version: Settings → Backup & restore → *Restore…* → pick the file → enter the **old** master password and the **Secret Key** from your old Emergency Kit.

## Browser extension

`extension/` is a Chrome/Edge/Brave/Firefox extension (Manifest V3; Firefox uses `manifest.firefox.json`) that uses your Vaultly account to create and use **passkeys**, and to autofill **passwords** and **authenticator codes** on any website. Users can follow the step-by-step page at `install.html` (it links `downloads/vaultly-extension.zip` and `downloads/vaultly-firefox.zip`; rebuild both with `node extension/pack.js` after changing the extension, and bump `version` in both `extension/manifest.json` and `extension/manifest.firefox.json`). See [extension/README.md](extension/README.md) for the security model and its limits. The Firefox build has not been run in a real Firefox yet.

## Features

| Feature | Where |
|---|---|
| Accounts, sign-in from anywhere, Recovery Code, forgot-password flow | `js/vault.js`, `js/cloud.js`, `js/views/auth.js` |
| Logins, notes, custom fields, history, strength meter, generator | `js/views/editor.js`, `detail.js`, `generator.js` |
| Authenticator codes (RFC 6238, verified with the RFC vectors); setup key, `otpauth://`, QR image or camera | `js/totp.js`, `js/live.js` |
| Passkeys (stored ECDSA P-256 items; device unlock via WebAuthn PRF) | `js/passkeys.js` |
| Watchtower: weak, reused, insecure, optional breach check (k-anonymity) | `js/watchtower.js` |
| Vaults (folders), favorites, search, trash with 30-day purge | `js/app.js` |
| Interactive tour and Help guides (download/restore JSON, recovery, FAQ) | `js/views/tour.js`, `help.js` |
| Backup reminders, sync status, offline handling | `js/app.js`, `js/views/backup.js` |
| Import from 1Password (.1pux/.csv), Bitwarden (.json, incl. passkeys), Chrome/Firefox/LastPass (.csv) | `js/importers.js`, `js/csv.js` |
| CSV export, light/dark/auto theme, responsive layout | `js/csv.js`, `css/` |

## Tests

```bash
node tests/core.test.js   # crypto, TOTP vectors, full cloud flows vs the mock backend
node tests/e2e.js         # real browser (Playwright + Chromium) against the mock backend
node tests/extension.e2e.js  # loads the extension into Chromium: passkeys, autofill, lock/session
```

## License

MIT

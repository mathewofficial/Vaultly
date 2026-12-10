/* Vaultly — Help page: step-by-step guides (backup, restore, recovery, migration, FAQ) */
(function (g) {
  'use strict';
  const VL = (g.VL = g.VL || {});
  VL.views = VL.views || {};
  const { h, icon } = VL.ui;

  const ol = (...items) => h('ol', { class: 'guide__steps' }, items.map((t) => h('li', null, t)));
  const ul = (...items) => h('ul', { class: 'guide__list' }, items.map((t) => h('li', null, t)));
  const p = (...kids) => h('p', null, ...kids);
  const btn = (label, ico, fn, primary) => h('button', { class: 'btn btn--sm' + (primary ? ' btn--primary' : ''), type: 'button', onClick: fn }, icon(ico, 14), label);

  function guide(id, ico, title, summary, open, ...body) {
    const d = h('details', { class: 'guide card', id: 'guide-' + id, 'data-testid': 'guide-' + id },
      h('summary', { class: 'guide__sum' }, h('span', { class: 'guide__icon' }, icon(ico, 18)), h('span', { class: 'guide__t' }, h('b', null, title), h('span', null, summary)), icon('chevronDown', 16)),
      h('div', { class: 'guide__body' }, ...body));
    if (open) d.open = true;
    return d;
  }

  function page(app) {
    const B = VL.views.backup;
    const S = VL.views.settings;
    return h('div', { class: 'page__inner' },
      h('header', { class: 'page__head' }, h('div', null, h('h1', { class: 'page__title' }, 'Help & tour'), h('p', { class: 'page__sub' }, 'Short guides for the things that matter most.'))),

      h('section', { class: 'card card--pad helphero' },
        h('div', { class: 'helphero__text' }, h('b', null, 'New here?'), h('span', null, 'Take the 1-minute tour of the app, including how to download your backup.')),
        btn('Start the tour', 'info', () => VL.tour.start(app), true)),

      guide('backup', 'download', 'Download a backup (JSON file)', 'Keep your own copy of your data', true,
        p('A backup is a single .json file with everything in your vault. It stays encrypted, so it is safe to keep in email drafts, a USB stick or a cloud drive, but it cannot be opened without your master password or Recovery Code.'),
        ol('Open Settings → Backup & restore.', 'Click “Download”. A file called vaultly-backup-YYYY-MM-DD.json is saved to your Downloads folder.', 'Move it somewhere safe, ideally two places. Do this again after you add a lot of new items.'),
        p(B.describe() + '.'),
        h('div', { class: 'btn-row' }, btn('Download backup now', 'download', () => B.download(app), true), btn('Open Settings', 'sliders', () => app.go('settings')))),

      guide('restore', 'upload', 'Restore from a backup file', 'Bring your items back', false,
        ol('Sign in to your account (create a new one if needed).', 'Go to Settings → Backup & restore → “Restore…”.', 'Choose your .json file.', 'Enter the master password you had when you made the backup. If you have since forgotten it, switch to “Recovery Code” and enter the code from that time.', 'Click Restore. Items are merged into your vault. Nothing is deleted, and an item is only replaced if the backup has a newer version of it.'),
        h('div', { class: 'btn-row' }, btn('Restore from a file…', 'upload', () => B.restoreDialog(app), true))),

      guide('keys', 'key', 'Master password vs Recovery Code', 'What each one is for', false,
        ul('Master password: you type it to unlock your vault. It never leaves your device, and Vaultly can’t reset it for you.', 'Recovery Code: a long code shown once when you create your account. If you forget your master password, the “Forgot master password?” link on the sign-in screen uses an email link plus this code to let you choose a new one without losing data.', 'Store the Recovery Code on paper or in a place that is not only on this computer. You can generate a new one in Settings → Security at any time (the old one then stops working).'),
        h('div', { class: 'btn-row' }, btn('Generate a new Recovery Code…', 'key', () => S.newRecoveryCode(app)))),

      guide('forgot', 'lock', 'I forgot my master password', 'How to get back in', false,
        ol('On the sign-in screen click “Forgot master password?” and enter your email.', 'Open the email from Vaultly’s sign-in service and click the link. It brings you back here.', 'Enter your Recovery Code and choose a new master password.', 'Sign in with the new password. Your data is intact.'),
        p('No Recovery Code? Then nobody (including us) can decrypt the old data. You can erase the account from the same screen and start fresh, and then restore a JSON backup if you have one.')),

      guide('import', 'upload', 'Import from another password manager', 'Chrome, 1Password, Bitwarden and more', false,
        p('Export your data from the old app, then choose Settings → Import. Delete the exported file afterwards: it holds your passwords unencrypted.'),
        ul('Chrome: passwords.google.com → Settings → Export passwords (a .csv file).', '1Password: File → Export → choose 1PUX (best) or CSV.', 'Bitwarden: Tools → Export vault → File format “.json” (not encrypted). Passkeys are included.', 'Firefox, LastPass, Dashlane and others: export a .csv file.'),
        p('Passkeys: Chrome, Google Password Manager and iCloud Keychain don’t let you export passkeys, and I don’t know of a way around that. For those, sign in to the site and add a new passkey with the Vaultly extension.'),
        h('div', { class: 'btn-row' }, btn('Open Settings → Import', 'sliders', () => app.go('settings')))),

      guide('old', 'history', 'Moving from the old local-only version', 'Import your old backup', false,
        p('Earlier versions of Vaultly kept your data only in one browser. If you downloaded a backup file from that version, you can bring it over:'),
        ol('Create an account (or sign in) in this version.', 'Go to Settings → Backup & restore → “Restore…” and choose the old backup file.', 'Enter your old master password and the Secret Key from your old Emergency Kit. Your items are re-encrypted and added to your vault.'),
        p('If the old data is still in the browser it was created in, open the old version there and download a backup before clearing anything.')),

      guide('codes', 'clock', 'Authenticator codes', 'Two-factor codes for your accounts', false,
        ol('On the site you want to protect, start two-factor setup and choose “authenticator app”. It shows a QR code and a text key.', 'In Vaultly choose New item → Authenticator code, then scan the QR image or paste the key.', 'Save. The current 6-digit code appears and refreshes every 30 seconds. Click it to copy.'),
        p('Tip: you can also add a one-time password to any existing login so the code sits next to the password.')),

      guide('passkeys', 'fingerprint', 'Passkeys', 'Passkey records and passkey unlock', false,
        ul('Passkey items store a passkey’s details (site, user, key) in your encrypted vault so you have a record.', 'Passkey unlock (Settings → Passkey unlock) lets you open Vaultly on this device with Touch ID, Windows Hello or a security key instead of typing your master password. It is per device. Your master password always works as a fallback.')),

      guide('ext', 'laptop', 'Browser extension', 'Passkeys and autofill on any website', false,
        p('The Vaultly extension for Chrome, Edge, Brave and Firefox lets you create and use passkeys, fill passwords and fill authenticator codes right on the websites you use.'),
        h('div', { class: 'btn-row' }, h('a', { class: 'btn btn--primary btn--sm', href: 'install.html', target: '_blank', rel: 'noopener' }, icon('download', 14), 'Install the extension'))),

      guide('sync', 'refresh', 'Sync & offline', 'Using several devices', false,
        ul('Sign in with the same email and master password on any device. Changes appear on your other devices within about 30 seconds, or immediately with “Sync now”.', 'Your changes are saved to the cloud when you make them. If you’re offline, Vaultly tells you and won’t pretend a change was saved. Reconnect and try again.', 'The pill in the sidebar shows whether you’re synced, offline or have a problem.')),

      guide('privacy', 'shieldCheck', 'Privacy & security FAQ', 'What the server can and can’t see', false,
        ul('The server stores only encrypted data. Your master password and the key that decrypts your vault never leave your device.', 'The server does know your email address, when you sign in, and roughly how many items you have and how big they are.', 'Website logos are fetched from DuckDuckGo’s icon service, which sees the domains of your items (not your usernames, passwords or notes). Turn it off in Settings → Appearance.', 'If someone gets a copy of your backup file or the server’s data, they still need your master password to read it, so choose a long, unique one.', 'Anyone who gets your master password or unlocks your computer while you’re signed in can read your vault. Use auto-lock (Settings → Security).')));
  }

  VL.views.help = { page };
})(globalThis);

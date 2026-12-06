/* Vaultly — application shell: routing, three-pane layout, search, idle lock */
(function (g) {
  'use strict';
  const VL = (g.VL = g.VL || {});
  const { h, cx, icon } = VL.ui;
  const C = VL.comp;
  const V = VL.vault;
  const doc = g.document;
  const root = () => doc.getElementById('app');

  const state = {
    view: { kind: 'all', id: null },
    selectedId: null,
    editing: null,
    q: '',
    pane: 'list', // mobile: 'list' | 'detail'
    navOpen: false,
    breaches: null,
    breachTime: 0,
  };
  let ui = null; // elements of the main layout
  let idleTimer = null;

  const SORTS = [['updated', 'Recently modified'], ['title', 'Title (A–Z)'], ['created', 'Recently created']];
  const PAGE_KINDS = ['watchtower', 'generator', 'settings', 'help'];
  let pollTimer = null;
  let unsubSync = null;
  let hashHandled = false;
  const SYNC_POLL_MS = 30000;
  const fail = (e) => VL.ui.toast(e && e.message ? e.message : 'Something went wrong', { type: 'error', icon: 'alert', duration: 5000 });
  const safe = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { fail(e); } };

  /* ---------------- data helpers ---------------- */
  function hasTotp(it) { return !!it.totp; }

  function visibleItems() {
    const { kind, id } = state.view;
    let items = V.items();
    if (kind === 'trash') items = items.filter((i) => i.trashed);
    else {
      items = items.filter((i) => !i.trashed);
      if (kind === 'fav') items = items.filter((i) => i.favorite);
      else if (kind === 'type') items = items.filter((i) => i.type === id);
      else if (kind === 'codes') items = items.filter(hasTotp);
      else if (kind === 'vault') items = items.filter((i) => i.vaultId === id);
    }
    const q = state.q.trim().toLowerCase();
    if (q) {
      const terms = q.split(/\s+/);
      items = items.filter((i) => {
        const hay = [i.title, i.username, (i.urls || []).join(' '), i.notes, i.passkey && i.passkey.rpId, i.totp && (i.totp.issuer + ' ' + i.totp.account), (i.fields || []).filter((f) => !f.secret).map((f) => f.label + ' ' + f.value).join(' ')]
          .filter(Boolean).join(' ').toLowerCase();
        return terms.every((t) => hay.includes(t));
      });
    }
    const sort = VL.prefs.get('sort');
    const byTitle = (a, b) => (a.title || '').localeCompare(b.title || '', undefined, { sensitivity: 'base' });
    items.sort(sort === 'title' ? byTitle : sort === 'created' ? (a, b) => b.created - a.created : (a, b) => b.updated - a.updated);
    return items;
  }

  function viewTitle() {
    const { kind, id } = state.view;
    if (kind === 'all') return 'All items';
    if (kind === 'fav') return 'Favorites';
    if (kind === 'trash') return 'Trash';
    if (kind === 'codes') return 'Authenticator';
    if (kind === 'type') return { login: 'Logins', passkey: 'Passkeys', totp: 'Authenticator items', note: 'Secure notes' }[id];
    if (kind === 'vault') { const v = V.vaults().find((x) => x.id === id); return v ? v.name : 'Vault'; }
    return '';
  }

  /* ---------------- sidebar ---------------- */
  function navBtn(o) {
    const active = state.view.kind === o.kind && (state.view.id || null) === (o.id || null);
    return h('button', { class: cx('nav__item', active && 'is-active'), type: 'button', 'aria-current': active ? 'page' : null, 'data-nav': o.kind + (o.id ? ':' + o.id : ''), onClick: () => setView(o.kind, o.id) },
      icon(o.icon, 18), h('span', { class: 'nav__label' }, o.label),
      o.count != null && o.count > 0 ? h('span', { class: cx('nav__count', o.tone && 'is-' + o.tone) }, String(o.count)) : null);
  }

  function renderSidebar() {
    const items = V.items().filter((i) => !i.trashed);
    const acc = V.current();
    const wt = VL.watchtower.analyze(V.items());
    const issues = wt.weak.length + wt.reusedCount + wt.insecure.length;
    const vaults = V.vaults();

    const vaultNav = vaults.map((v) => h('div', { class: 'nav__row' },
      navBtn({ kind: 'vault', id: v.id, icon: 'folder', label: v.name, count: items.filter((i) => i.vaultId === v.id).length }),
      h('button', { class: 'icon-btn icon-btn--sm nav__more', type: 'button', 'aria-label': 'Vault options for ' + v.name, onClick: (e) => vaultMenu(e.currentTarget, v) }, icon('more', 16))));

    ui.sidebar.replaceChildren(
      h('div', { class: 'side__top' },
        h('div', { class: 'brand' }, VL.ui.brandMark(26), h('span', null, 'Vaultly')),
        h('button', { class: 'icon-btn only-mobile', type: 'button', 'aria-label': 'Close menu', onClick: () => { state.navOpen = false; applyLayout(); } }, icon('x'))),
      h('nav', { class: 'nav', 'aria-label': 'Main' },
        navBtn({ kind: 'all', icon: 'vault', label: 'All items', count: items.length }),
        navBtn({ kind: 'fav', icon: 'star', label: 'Favorites', count: items.filter((i) => i.favorite).length }),
        h('div', { class: 'nav__heading' }, 'Categories'),
        navBtn({ kind: 'type', id: 'login', icon: 'key', label: 'Logins', count: items.filter((i) => i.type === 'login').length }),
        navBtn({ kind: 'type', id: 'passkey', icon: 'fingerprint', label: 'Passkeys', count: items.filter((i) => i.type === 'passkey').length }),
        navBtn({ kind: 'codes', icon: 'clock', label: 'Authenticator', count: items.filter(hasTotp).length }),
        navBtn({ kind: 'type', id: 'note', icon: 'note', label: 'Secure notes', count: items.filter((i) => i.type === 'note').length }),
        h('div', { class: 'nav__heading nav__heading--row' }, 'Vaults', h('button', { class: 'icon-btn icon-btn--sm', type: 'button', 'aria-label': 'New vault', title: 'New vault', onClick: newVault }, icon('plus', 14))),
        vaultNav,
        h('div', { class: 'nav__heading' }, 'Tools'),
        navBtn({ kind: 'watchtower', icon: wt.total && issues ? 'shieldAlert' : 'shieldCheck', label: 'Watchtower', count: issues, tone: 'warn' }),
        navBtn({ kind: 'generator', icon: 'dice', label: 'Generator' }),
        navBtn({ kind: 'trash', icon: 'trash', label: 'Trash', count: V.items().filter((i) => i.trashed).length })),
      h('div', { class: 'side__foot' },
        syncPill(),
        navBtn({ kind: 'help', icon: 'info', label: 'Help & tour' }),
        navBtn({ kind: 'settings', icon: 'sliders', label: 'Settings' }),
        h('div', { class: 'me' },
          h('span', { class: 'acct-avatar', style: { background: acc.color } }, VL.util.initials(acc.name)),
          h('div', { class: 'me__text' }, h('b', null, acc.name), h('span', null, acc.email)),
          h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Lock vault', title: 'Lock (Ctrl+Shift+L)', onClick: lock }, icon('lock')))));
  }

  async function newVault() {
    const name = await VL.ui.promptDialog({ title: 'New vault', label: 'Name', placeholder: 'e.g. Family', confirmText: 'Create' });
    if (name == null || !name.trim()) return;
    try { const v = await V.addVault(name); setView('vault', v.id); } catch (e) { fail(e); }
  }
  function vaultMenu(anchor, v) {
    VL.ui.menu(anchor, [
      { label: 'Rename…', icon: 'pencilLine', onClick: async () => { const n = await VL.ui.promptDialog({ title: 'Rename vault', label: 'Name', value: v.name, confirmText: 'Rename' }); if (n != null && n.trim()) { try { await V.renameVault(v.id, n); refresh(); } catch (e) { fail(e); } } } },
      V.vaults().length > 1 ? { label: 'Delete vault', icon: 'trash', danger: true, onClick: async () => {
        if (await VL.ui.confirmDialog({ title: 'Delete “' + v.name + '”?', message: 'Items in this vault will be moved to another vault. Nothing is erased.', confirmText: 'Delete vault', danger: true })) {
          try { await V.deleteVault(v.id); } catch (e) { fail(e); return; }
          if (state.view.kind === 'vault' && state.view.id === v.id) setView('all');
          refresh();
        }
      } } : null,
    ].filter(Boolean));
  }

  /* ---------------- list pane ---------------- */
  function subtitle(it) {
    if (it.type === 'login') return it.username || VL.util.hostFromUrl((it.urls || [])[0]) || '';
    if (it.type === 'passkey') return (it.passkey && it.passkey.rpId) || '';
    if (it.type === 'totp') return (it.totp && (it.totp.account || it.totp.issuer)) || '';
    return (it.notes || '').split('\n')[0].slice(0, 60);
  }

  function renderRow(it) {
    const active = state.selectedId === it.id && !state.editing;
    const showCode = hasTotp(it) && (state.view.kind === 'codes' || it.type === 'totp');
    return h('button', {
      class: cx('row', active && 'is-active'), type: 'button', role: 'option', 'aria-selected': String(active), dataset: { id: it.id },
      onClick: () => openItem(it.id),
    }, C.avatar(it, 38),
    h('span', { class: 'row__main' }, h('span', { class: 'row__title' }, it.title || 'Untitled'), h('span', { class: 'row__sub' }, subtitle(it))),
    showCode ? C.totpWidget(it, 'row') : null,
    it.favorite && !showCode ? h('span', { class: 'row__fav', 'aria-label': 'Favorite' }, icon('starFill', 14)) : null);
  }

  function renderListBody() {
    const items = visibleItems();
    const body = ui.listBody;
    body.replaceChildren();
    const total = V.items().filter((i) => (state.view.kind === 'trash' ? i.trashed : !i.trashed)).length;
    ui.count.textContent = items.length + (items.length === 1 ? ' item' : ' items');
    if (!items.length) {
      if (state.q) body.append(C.emptyState({ icon: 'search', title: 'No matches', text: 'Nothing matches “' + state.q + '”.' }));
      else if (state.view.kind === 'trash') body.append(C.emptyState({ icon: 'trash', title: 'Trash is empty', text: 'Deleted items stay here for ' + V.TRASH_DAYS + ' days.' }));
      else if (state.view.kind === 'fav') body.append(C.emptyState({ icon: 'star', title: 'No favorites yet', text: 'Star an item to pin it here.' }));
      else if (state.view.kind === 'codes') body.append(C.emptyState({ icon: 'clock', title: 'No authenticator codes', text: 'Add an Authenticator item, or add a one-time password to a login.', actions: [h('button', { class: 'btn btn--primary btn--sm', type: 'button', onClick: () => newItem('totp') }, icon('plus', 14), 'Add authenticator')] }));
      else body.append(C.emptyState({ icon: 'vault', title: total ? 'Nothing here' : 'Your vault is empty', text: total ? null : 'Add your first login, passkey or authenticator code.', actions: total ? null : [h('button', { class: 'btn btn--primary btn--sm', type: 'button', onClick: () => newMenu(ui.newBtn) }, icon('plus', 14), 'New item')] }));
      return;
    }
    body.append(...items.map(renderRow));
    VL.live.refresh();
  }

  function newMenu(anchor) {
    VL.ui.menu(anchor, [
      { heading: 'Create new' },
      { label: 'Login', icon: 'key', onClick: () => newItem('login') },
      { label: 'Passkey', icon: 'fingerprint', onClick: () => newItem('passkey') },
      { label: 'Authenticator code', icon: 'clock', onClick: () => newItem('totp') },
      { label: 'Secure note', icon: 'note', onClick: () => newItem('note') },
    ], { align: 'left' });
  }

  function sortMenu(anchor) {
    const cur = VL.prefs.get('sort');
    VL.ui.menu(anchor, [{ heading: 'Sort by' }, ...SORTS.map(([k, label]) => ({ label, checked: cur === k, onClick: () => { VL.prefs.set('sort', k); renderListBody(); } }))]);
  }

  /* ---------------- detail pane ---------------- */
  function renderDetail() {
    const d = ui.detail;
    d.replaceChildren();
    if (state.editing) { d.append(VL.views.editor.render(app, state.editing.item, state.editing.isNew)); return; }
    const it = state.selectedId && V.getItem(state.selectedId);
    if (!it) {
      state.selectedId = null;
      const counts = V.items().filter((i) => !i.trashed).length;
      d.append(h('div', { class: 'detail detail--empty' }, C.emptyState({
        icon: counts ? 'shieldCheck' : 'vault', title: counts ? 'Select an item' : 'Welcome to your vault',
        text: counts ? 'Pick something from the list to see its details.' : 'Start by adding a login, a passkey, or an authenticator code.',
        actions: counts ? null : [
          h('button', { class: 'btn btn--primary', type: 'button', onClick: () => newItem('login') }, icon('key', 16), 'Add a login'),
          h('button', { class: 'btn', type: 'button', onClick: () => newItem('totp') }, icon('clock', 16), 'Add authenticator'),
          h('button', { class: 'btn', type: 'button', onClick: () => newItem('passkey') }, icon('fingerprint', 16), 'Add passkey')],
      })));
      return;
    }
    d.append(VL.views.detail.render(app, it));
    d.scrollTop = 0;
    VL.live.refresh();
  }

  /* ---------------- layout ---------------- */
  function buildLayout() {
    const search = h('input', { class: 'search__input', type: 'search', placeholder: 'Search your vault', 'aria-label': 'Search', autocomplete: 'off', spellcheck: false });
    search.addEventListener('input', () => { state.q = search.value; renderListBody(); });
    search.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { search.value = ''; state.q = ''; renderListBody(); search.blur(); }
      if (e.key === 'ArrowDown') { const r = ui.listBody.querySelector('.row'); if (r) { e.preventDefault(); r.focus(); } }
      if (e.key === 'Enter') { const r = ui.listBody.querySelector('.row'); if (r) r.click(); }
    });
    ui = {
      search,
      sidebar: h('aside', { class: 'side', id: 'sidebar' }),
      title: h('h1', { class: 'list__title' }),
      count: h('span', { class: 'list__count' }),
      listBody: h('div', { class: 'list__body', role: 'listbox', 'aria-label': 'Items' }),
      detail: h('section', { class: 'detailpane', 'aria-live': 'polite' }),
      page: h('section', { class: 'page' }),
      nudge: h('div', { class: 'nudge-host' }),
      newBtn: h('button', { class: 'btn btn--primary', type: 'button', 'data-tour': 'new', onClick: (e) => newMenu(e.currentTarget) }, icon('plus', 16), h('span', { class: 'btn__text' }, 'New item')),
      listActions: h('span', { class: 'list__actions' }),
    };
    ui.listBody.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const rows = Array.from(ui.listBody.querySelectorAll('.row'));
      const i = rows.indexOf(doc.activeElement);
      if (i < 0) return;
      e.preventDefault();
      const n = rows[e.key === 'ArrowDown' ? i + 1 : i - 1];
      if (n) n.focus(); else if (i === 0) search.focus();
    });
    const sortBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Sort', title: 'Sort', onClick: (e) => sortMenu(e.currentTarget) }, icon('sort', 18));
    const list = h('section', { class: 'listpane' },
      h('div', { class: 'list__head' },
        h('button', { class: 'icon-btn only-mobile', type: 'button', 'aria-label': 'Open menu', onClick: () => { state.navOpen = true; applyLayout(); } }, icon('menu')),
        h('div', { class: 'list__titles' }, ui.title, ui.count), ui.listActions, sortBtn, ui.newBtn),
      h('div', { class: 'search' }, icon('search', 16), search, h('kbd', { class: 'search__kbd' }, '/')),
      ui.listBody);
    ui.list = list;
    ui.shell = h('div', { class: 'app', id: 'shell' }, ui.sidebar, h('div', { class: 'scrim', onClick: () => { state.navOpen = false; applyLayout(); } }), list, ui.detail, ui.page, ui.nudge);
    root().replaceChildren(ui.shell);
  }

  function applyLayout() {
    if (!ui) return;
    const isPage = PAGE_KINDS.includes(state.view.kind);
    ui.shell.dataset.mode = isPage ? 'page' : 'items';
    ui.shell.dataset.pane = state.pane;
    ui.shell.classList.toggle('nav-open', state.navOpen);
  }

  function refresh() {
    if (!V.isUnlocked() || !ui) return;
    const isPage = PAGE_KINDS.includes(state.view.kind);
    renderSidebar();
    renderNudge();
    applyLayout();
    if (isPage) {
      ui.page.replaceChildren(
        h('div', { class: 'page__bar' }, h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Open menu', onClick: () => { state.navOpen = true; applyLayout(); } }, icon('menu')), h('div', { class: 'brand' }, VL.ui.brandMark(22), h('span', null, 'Vaultly'))),
        VL.views[state.view.kind].page(app));
    } else {
      ui.title.textContent = viewTitle();
      VL.ui.fill(ui.listActions, state.view.kind === 'trash' && V.items().some((i) => i.trashed)
        ? h('button', { class: 'btn btn--sm btn--danger-ghost', type: 'button', onClick: async () => { if (await VL.ui.confirmDialog({ title: 'Empty trash?', message: 'All items in the trash will be permanently deleted.', confirmText: 'Empty trash', danger: true })) { try { await V.emptyTrash(); state.selectedId = null; refresh(); } catch (e) { fail(e); } } } }, 'Empty')
        : null);
      ui.newBtn.hidden = state.view.kind === 'trash';
      renderListBody();
      renderDetail();
    }
  }

  function setView(kind, id) {
    state.view = { kind, id: id || null };
    state.navOpen = false;
    state.editing = null;
    state.pane = 'list';
    if (!PAGE_KINDS.includes(kind)) {
      const first = visibleItems()[0];
      state.selectedId = state.selectedId && visibleItems().some((i) => i.id === state.selectedId) ? state.selectedId : (first ? first.id : null);
      if (g.matchMedia && g.matchMedia('(max-width: 900px)').matches) state.selectedId = null;
    }
    refresh();
  }

  function openItem(id) {
    const it = V.getItem(id);
    if (!it) return;
    if (PAGE_KINDS.includes(state.view.kind)) { state.view = { kind: it.trashed ? 'trash' : 'all', id: null }; }
    state.editing = null;
    state.selectedId = id;
    state.pane = 'detail';
    refresh();
    const row = ui.listBody.querySelector('[data-id="' + id + '"]');
    if (row && row.scrollIntoView) row.scrollIntoView({ block: 'nearest' });
  }

  /* ---------------- item actions ---------------- */
  function newItem(type) {
    if (state.view.kind === 'trash' || PAGE_KINDS.includes(state.view.kind)) { state.view = { kind: 'all', id: null }; }
    const vaultId = state.view.kind === 'vault' ? state.view.id : undefined;
    const item = V.blankItem(type, vaultId);
    if (type === 'login' || type === 'passkey') item.urls = [''];
    state.editing = { item, isNew: true };
    state.pane = 'detail';
    refresh();
  }
  function edit(id) { const it = V.getItem(id); if (!it) return; state.editing = { item: it, isNew: false }; state.pane = 'detail'; refresh(); }
  function afterSave(saved, isNew) {
    state.editing = null;
    state.selectedId = saved.id;
    VL.ui.toast(isNew ? 'Item added' : 'Item saved', { icon: 'check' });
    refresh();
  }
  function cancelEdit(id, isNew) {
    state.editing = null;
    if (isNew) state.pane = 'list';
    refresh();
  }
  const toggleFav = safe(async function (id) { await V.toggleFavorite(id); refresh(); });
  const duplicate = safe(async function (id) { const c = await V.duplicateItem(id); state.selectedId = c.id; VL.ui.toast('Item duplicated', { icon: 'check' }); refresh(); });
  const move = safe(async function (id, vaultId) { const it = V.getItem(id); await V.saveItem(Object.assign({}, it, { vaultId })); VL.ui.toast('Moved to ' + V.vaults().find((v) => v.id === vaultId).name, { icon: 'folder' }); refresh(); });
  const trash = safe(async function (id) {
    await V.setTrashed(id, true);
    state.selectedId = null; state.pane = 'list';
    VL.ui.toast('Moved to Trash', { icon: 'trash' });
    const first = visibleItems()[0];
    if (first && !(g.matchMedia && g.matchMedia('(max-width: 900px)').matches)) state.selectedId = first.id;
    refresh();
  });
  const restore = safe(async function (id) { await V.setTrashed(id, false); state.selectedId = null; VL.ui.toast('Item restored', { icon: 'undo' }); refresh(); });
  const purge = safe(async function (id) {
    if (!(await VL.ui.confirmDialog({ title: 'Delete forever?', message: 'This item will be permanently deleted. This can’t be undone.', confirmText: 'Delete forever', danger: true }))) return;
    await V.removeItem(id); state.selectedId = null; state.pane = 'list'; refresh();
  });
  function back() { state.pane = 'list'; applyLayout(); }

  /* ---------------- sync, status and reminders ---------------- */
  const SYNC_LABEL = { ok: 'Synced', offline: 'Offline', expired: 'Signed out', error: 'Sync problem' };
  function syncPill() {
    const st = V.syncStatus();
    return h('button', { class: cx('syncpill', 'is-' + st.state), type: 'button', 'data-testid': 'syncpill', title: 'Click to sync now', onClick: safe(async () => {
      const r = await V.syncNow();
      if (r.changed) softRefresh();
    }) }, h('span', { class: 'syncpill__dot', 'aria-hidden': 'true' }), h('span', { class: 'syncpill__text' }, SYNC_LABEL[st.state] || 'Synced'));
  }
  function updatePill() {
    const el = doc.querySelector('.syncpill');
    if (!el) return;
    const st = V.syncStatus();
    el.className = cx('syncpill', 'is-' + st.state);
    el.querySelector('.syncpill__text').textContent = SYNC_LABEL[st.state] || 'Synced';
    renderNudge();
  }

  function nudge(kind, text, actions) {
    return h('div', { class: cx('nudge', 'nudge--' + kind), role: 'status', 'data-testid': 'nudge-' + kind },
      icon(kind === 'offline' ? 'alert' : 'shieldAlert', 18), h('span', { class: 'nudge__text' }, text), h('span', { class: 'nudge__actions' }, actions));
  }
  function renderNudge() {
    if (!ui || !ui.nudge) return;
    const rec = V.recoveryStatus();
    const sync = V.syncStatus();
    const B = VL.views.backup;
    let n = null;
    if (sync.state === 'offline') n = nudge('offline', 'You’re offline. Changes can’t be saved until you reconnect.', [h('button', { class: 'btn btn--sm', type: 'button', onClick: safe(async () => { const r = await V.syncNow(); if (r.changed) softRefresh(); }) }, 'Retry')]);
    else if (sync.state === 'error') n = nudge('offline', 'Sync problem: ' + (sync.message || 'unknown error'), [h('button', { class: 'btn btn--sm', type: 'button', onClick: safe(async () => { await V.syncNow(); }) }, 'Retry')]);
    else if (rec.hasCode && !rec.confirmed) n = nudge('recovery', 'You haven’t saved a Recovery Code. If you forget your master password, your data can’t be recovered.', [h('button', { class: 'btn btn--sm btn--primary', type: 'button', onClick: () => VL.views.settings.newRecoveryCode(app) }, 'Save one now')]);
    else if (B.isStale() && Date.now() > (VL.prefs.get('backupNudgeUntil') || 0) && V.items().length) {
      n = nudge('backup', B.lastBackup() ? 'Your last backup is over ' + B.STALE_DAYS + ' days old.' : 'You haven’t downloaded a backup yet. A copy of your data on your own device is the best safety net.', [
        h('button', { class: 'btn btn--sm btn--primary', type: 'button', onClick: () => B.download(app) }, icon('download', 14), 'Download backup'),
        h('button', { class: 'btn btn--sm', type: 'button', onClick: () => { VL.prefs.set('backupNudgeUntil', Date.now() + 7 * 86400000); renderNudge(); } }, 'Later')]);
    }
    VL.ui.fill(ui.nudge, n);
  }

  /** Re-render after a background sync, without clobbering an open editor or settings page. */
  function softRefresh() {
    if (!V.isUnlocked() || !ui) return;
    renderSidebar(); renderNudge();
    if (PAGE_KINDS.includes(state.view.kind)) return;
    if (state.selectedId && !V.getItem(state.selectedId) && !state.editing) state.selectedId = null;
    renderListBody();
    if (!state.editing) renderDetail();
  }

  async function poll() {
    if (!V.isUnlocked() || doc.hidden) return;
    const r = await V.syncNow();
    if (r.changed) softRefresh();
  }
  function startSync() {
    stopSync();
    unsubSync = V.onSync((st) => { if (st.state === 'expired') { lockWith('Your session expired. Sign in again.'); } else updatePill(); });
    pollTimer = setInterval(poll, SYNC_POLL_MS);
  }
  function stopSync() {
    clearInterval(pollTimer); pollTimer = null;
    if (unsubSync) { unsubSync(); unsubSync = null; }
  }

  /* ---------------- session ---------------- */
  function resetIdle() {
    clearTimeout(idleTimer);
    const min = VL.prefs.get('autolockMin');
    if (V.isUnlocked() && min > 0) idleTimer = setTimeout(() => { if (V.isUnlocked()) lockWith('Locked after inactivity.'); }, min * 60000);
  }
  function lock() { lockWith(null); }
  function lockWith(notice) {
    VL.ui.closeMenu();
    doc.querySelectorAll('.modal-backdrop, .tour').forEach((n) => n.remove());
    clearTimeout(idleTimer);
    stopSync();
    const email = V.current() && V.current().email;
    V.lock();
    VL.live.stop();
    ui = null;
    Object.assign(state, { editing: null, selectedId: null, q: '', breaches: null, view: { kind: 'all', id: null }, pane: 'list', navOpen: false });
    boot({ email, notice });
  }
  function onUnlocked(opts) {
    opts = opts || {};
    VL.live.start();
    buildLayout();
    state.view = { kind: 'all', id: null };
    const first = visibleItems()[0];
    state.selectedId = first && !(g.matchMedia && g.matchMedia('(max-width: 900px)').matches) ? first.id : null;
    state.pane = 'list';
    refresh();
    resetIdle();
    startSync();
    if (V.corrupt()) VL.ui.toast(V.corrupt() + ' item(s) could not be decrypted and were skipped.', { type: 'error', icon: 'alert', duration: 6000 });
    const m = V.meta();
    if (opts.tour || (m && !m.tourDone)) setTimeout(() => { if (V.isUnlocked() && VL.tour) VL.tour.start(app); }, 500);
  }
  function afterSignIn(result) {
    if (result && result.firstTime) root().replaceChildren(VL.views.auth.recovery(app, result.recoveryCode, V.current().email));
    else onUnlocked();
  }

  /** Read (and clear) the tokens/errors Supabase puts in the URL after email links. */
  function takeHash() {
    if (hashHandled) return null;
    hashHandled = true;
    const raw = (g.location.hash || '').replace(/^#/, '');
    if (!raw || raw.indexOf('=') < 0) return null;
    const p = new URLSearchParams(raw);
    if (!p.get('type') && !p.get('error') && !p.get('access_token')) return null;
    try { g.history.replaceState(null, '', g.location.pathname + g.location.search); } catch (e) { /* ignore */ }
    return { type: p.get('type'), access_token: p.get('access_token'), refresh_token: p.get('refresh_token'), expires_in: p.get('expires_in'), error: p.get('error_code') || p.get('error'), error_description: p.get('error_description') };
  }

  async function boot(opts) {
    opts = typeof opts === 'string' ? { email: opts } : opts || {};
    ui = null;
    const r = root();
    if (!VL.cloud.configured()) { r.replaceChildren(VL.views.auth.fatal('Vaultly isn’t connected to a backend yet. Put your Supabase project URL and publishable key in js/config.js (see the README).')); return; }
    const hash = takeHash();
    if (hash && hash.error) {
      VL.ui.toast(hash.error_description ? hash.error_description.replace(/\+/g, ' ') : 'That link is invalid or has expired.', { type: 'error', icon: 'alert', duration: 7000 });
      r.replaceChildren(VL.views.auth.forgot(app, opts.email));
      return;
    }
    if (hash && hash.type === 'recovery' && hash.access_token) { r.replaceChildren(VL.views.auth.reset(app, hash)); return; }
    if (hash && hash.type === 'signup') opts.notice = 'Email confirmed. Sign in to finish setting up.';
    if (hash && hash.type === 'email_change') opts.notice = 'Email updated.';
    r.replaceChildren(VL.views.auth.signIn(app, opts));
  }
  const showSignUp = (email) => root().replaceChildren(VL.views.auth.signUp(app, email));
  const showForgot = (email) => root().replaceChildren(VL.views.auth.forgot(app, email));
  const showConfirm = (email) => root().replaceChildren(VL.views.auth.confirmEmail(app, email));
  const noteExisting = () => VL.ui.toast('That email already has an account. Use “Back to sign in”.', { icon: 'info', duration: 5000 });
  const go = (kind, id) => setView(kind, id);
  const setNav = (open) => { state.navOpen = !!open; applyLayout(); };

  /* ---------------- global events ---------------- */
  doc.addEventListener('keydown', (e) => {
    if (!V.isUnlocked()) return;
    resetIdle();
    const t = e.target;
    const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'l') { e.preventDefault(); lock(); return; }
    if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey && e.key === '/' && ui && !PAGE_KINDS.includes(state.view.kind)) { e.preventDefault(); ui.search.focus(); ui.search.select(); }
  });
  ['pointerdown', 'touchstart', 'scroll'].forEach((ev) => doc.addEventListener(ev, () => { if (V.isUnlocked()) resetIdle(); }, { passive: true, capture: true }));
  doc.addEventListener('visibilitychange', () => {
    if (doc.hidden && V.isUnlocked() && VL.prefs.get('lockOnHide')) lock();
    else if (!doc.hidden && V.isUnlocked()) poll();
  });
  g.addEventListener('online', () => { if (V.isUnlocked()) poll(); });

  const app = { state, refresh, openItem, edit, newItem, afterSave, cancelEdit, toggleFav, duplicate, move, trash, restore, purge, back, lock, boot, onUnlocked, afterSignIn, showSignUp, showForgot, showConfirm, noteExisting, go, setNav, resetIdle };
  VL.app = app;

  function start() { boot().catch((e) => { root().textContent = 'Vaultly failed to start: ' + e.message; console.error(e); }); }
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', start); else start();
})(globalThis);

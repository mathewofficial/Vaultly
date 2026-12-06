-- Vaultly — Supabase schema
-- Run this once in: Supabase dashboard → SQL Editor → New query → paste → Run.
--
-- The server only ever stores ENCRYPTED data. Passwords, usernames, notes, one-time-code
-- secrets and passkeys are encrypted in the browser with a key the server never sees.
-- Row Level Security makes sure each signed-in user can only touch their own rows.

-- ───────────────────────── profiles: one row per user ─────────────────────────
create table if not exists public.profiles (
  user_id             uuid primary key references auth.users (id) on delete cascade,
  email               text,
  kdf                 text        not null default 'pbkdf2-sha256-v2',
  wrapped_vk          jsonb       not null,   -- vault key, encrypted with the master-password key  {iv, ct}
  recovery_wrapped_vk jsonb,                  -- vault key, encrypted with the Recovery Code (optional)
  prev_wrapped_vk     jsonb,                  -- only set mid-way through a password change (crash safety)
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint wrapped_vk_shape check (wrapped_vk ? 'iv' and wrapped_vk ? 'ct'),
  constraint recovery_shape   check (recovery_wrapped_vk is null or (recovery_wrapped_vk ? 'iv' and recovery_wrapped_vk ? 'ct'))
);

-- ───────────────────────── vault_items: encrypted records ─────────────────────────
create table if not exists public.vault_items (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id         text        not null check (char_length(id) between 1 and 64),
  kind       text        not null check (kind in ('item', 'meta')),
  iv         text        not null check (char_length(iv) <= 64),
  ct         text        not null check (char_length(ct) <= 262144),   -- ≈192 KB of ciphertext per item
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);
create index if not exists vault_items_user_updated on public.vault_items (user_id, updated_at);

-- ───────────────────────── triggers ─────────────────────────
create or replace function public.touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists profiles_touch on public.profiles;
create trigger profiles_touch before insert or update on public.profiles
  for each row execute function public.touch_updated_at();

drop trigger if exists vault_items_touch on public.vault_items;
create trigger vault_items_touch before insert or update on public.vault_items
  for each row execute function public.touch_updated_at();

-- Fair-use cap: 5,000 records per user (updates to existing rows are always allowed).
create or replace function public.limit_vault_items() returns trigger
language plpgsql as $$
begin
  if not exists (select 1 from public.vault_items where user_id = new.user_id and id = new.id)
     and (select count(*) from public.vault_items where user_id = new.user_id) >= 5000 then
    raise exception 'Vault item limit reached (5000)' using errcode = 'P0001';
  end if;
  return new;
end $$;

drop trigger if exists vault_items_limit on public.vault_items;
create trigger vault_items_limit before insert on public.vault_items
  for each row execute function public.limit_vault_items();

-- ───────────────────────── Row Level Security ─────────────────────────
alter table public.profiles    enable row level security;
alter table public.vault_items enable row level security;

drop policy if exists "profiles: read own"   on public.profiles;
drop policy if exists "profiles: insert own" on public.profiles;
drop policy if exists "profiles: update own" on public.profiles;
create policy "profiles: read own"   on public.profiles for select to authenticated using (auth.uid() = user_id);
create policy "profiles: insert own" on public.profiles for insert to authenticated with check (auth.uid() = user_id);
create policy "profiles: update own" on public.profiles for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "items: read own"   on public.vault_items;
drop policy if exists "items: insert own" on public.vault_items;
drop policy if exists "items: update own" on public.vault_items;
drop policy if exists "items: delete own" on public.vault_items;
create policy "items: read own"   on public.vault_items for select to authenticated using (auth.uid() = user_id);
create policy "items: insert own" on public.vault_items for insert to authenticated with check (auth.uid() = user_id);
create policy "items: update own" on public.vault_items for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "items: delete own" on public.vault_items for delete to authenticated using (auth.uid() = user_id);

-- Signed-out visitors (the public key alone) can't touch these tables at all.
revoke all on public.profiles    from anon;
revoke all on public.vault_items from anon;
grant select, insert, update          on public.profiles    to authenticated;
grant select, insert, update, delete  on public.vault_items to authenticated;

-- ───────────────────────── account deletion ─────────────────────────
-- Lets a signed-in user erase their own account and all their data (cascade).
create or replace function public.delete_my_account() returns void
language sql security definer set search_path = public, auth as $$
  delete from auth.users where id = auth.uid();
$$;
revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- carehub_20270428_auth_link_issuances
-- Records when each emailed recovery-type link (affiliate sign-up, password reset, owner / staff / support setup) was
-- issued, so CareHub can say why a link does not work and stop accidental repeat requests from killing a good one.
-- Docs:  docs/development/AFFILIATE_VERIFICATION_FLOW.md
-- Tests: scripts/db-tests/authLinkIssuances.pglite.mjs (PGlite)
--
-- Status: APPLIED 2026-12-25 with the owner's approval (version 20261225093250). Safe to apply before or after the app is deployed: the app works without it (no cooldown, and a
-- dead link gets the general explanation).
--
-- WHY
-- Supabase Auth keeps ONE recovery token per account. Every new link (a second click on "Send", a password reset, a
-- resend) replaces it, and Supabase then answers every older link with the same otp_expired error as a link that really
-- ran out of time. In production on 2026-12-24 one person was mailed four links in 133 seconds, opened older ones, and
-- was told each time that the link had "expired" while the newest was valid and unused.
--
-- WHAT
-- * auth_link_issuances: one row per link. Holds a SHA-256 of Supabase's own (already hashed) token, never a usable
--   token, plus issue / expiry / delivery / replaced / used times.
-- * Supabase Auth remains the ONLY authority on whether a link works. Nothing here can make a link valid or accept one.
-- * auth_link_begin: serialises requests per account and applies the resend cooldown.
-- * auth_link_attach: records the minted link and marks the older ones replaced.
-- * auth_link_delivered: whether the e-mail provider accepted the message (a failed send does not start a cooldown).
-- * auth_link_status: valid | expired | superseded | used | unknown for a link the caller holds. Never consumes it.
-- * auth_link_recipient: the account address behind an affiliate sign-up link, so its holder can ask for a new one.
--
-- SECURITY
-- * Table: RLS on, no policies, no grants to any API role. Functions: SECURITY DEFINER, pinned search_path, EXECUTE for
--   service_role only. The browser reaches them only through CareHub's rate-limited API.
--
-- ROLLBACK
--   DROP FUNCTION public.auth_link_begin(text, text, integer), public.auth_link_attach(uuid, text),
--     public.auth_link_delivered(uuid, boolean), public.auth_link_status(text), public.auth_link_recipient(text),
--     public._auth_link_sha(text);
--   DROP TABLE public.auth_link_issuances;
-- ─────────────────────────────────────────────────────────────────────────────

create table if not exists public.auth_link_issuances (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references auth.users(id) on delete cascade,
  purpose       text not null check (purpose in ('affiliate_setup', 'password_reset', 'owner_setup', 'staff_setup', 'support_setup')),
  token_sha256  text unique check (token_sha256 ~ '^[0-9a-f]{64}$'),
  issued_at     timestamptz not null default now(),
  expires_at    timestamptz not null default now() + interval '60 minutes',
  delivery      text not null default 'pending' check (delivery in ('pending', 'sent', 'failed')),
  superseded_at timestamptz,
  consumed_at   timestamptz
);
create index if not exists auth_link_issuances_user on public.auth_link_issuances (user_id, issued_at desc);
comment on table public.auth_link_issuances is
  'When each emailed recovery-type auth link was issued, replaced and used. Explains links; never validates them '
  '(Supabase Auth does). token_sha256 is a hash of Supabase''s hashed token. carehub_20270428.';

alter table public.auth_link_issuances enable row level security;
revoke all on public.auth_link_issuances from public, anon, authenticated, service_role;

create or replace function public._auth_link_sha(p_token_hash text) returns text
language sql immutable set search_path = pg_catalog, pg_temp as $$
  select encode(sha256(convert_to(p_token_hash, 'UTF8')), 'hex')
$$;

-- Before minting. {status: ok, id} | {status: cooldown, retry_after} | {status: no_account}
create or replace function public.auth_link_begin(p_email text, p_purpose text, p_cooldown_seconds integer default 0)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid;
  v_last public.auth_link_issuances;
  v_wait integer;
  v_id uuid;
begin
  select u.id into v_user from auth.users u where lower(u.email) = lower(btrim(p_email)) order by u.created_at limit 1;
  if v_user is null then return jsonb_build_object('status', 'no_account'); end if;

  -- Two clicks at once: the second waits here, then sees the first one's row.
  perform pg_advisory_xact_lock(hashtextextended('auth_link:' || v_user::text, 0));

  delete from public.auth_link_issuances where user_id = v_user and issued_at < now() - interval '30 days';

  -- The current link is no longer held by Supabase although nothing here replaced it: it was used.
  update public.auth_link_issuances i set consumed_at = now()
   where i.user_id = v_user and i.token_sha256 is not null and i.superseded_at is null and i.consumed_at is null
     and not exists (select 1 from auth.one_time_tokens t
                      where t.user_id = v_user and public._auth_link_sha(t.token_hash) = i.token_sha256);

  if coalesce(p_cooldown_seconds, 0) > 0 then
    select * into v_last from public.auth_link_issuances
     where user_id = v_user and delivery <> 'failed' and superseded_at is null and consumed_at is null
     order by issued_at desc limit 1;
    if found then
      v_wait := ceil(p_cooldown_seconds - extract(epoch from (now() - v_last.issued_at)));
      if v_wait > 0 then
        return jsonb_build_object('status', 'cooldown', 'retry_after', v_wait);
      end if;
    end if;
  end if;

  insert into public.auth_link_issuances (user_id, purpose) values (v_user, p_purpose) returning id into v_id;
  return jsonb_build_object('status', 'ok', 'id', v_id);
end $$;

-- After minting: this link is now the only one Supabase accepts, so the older ones are marked replaced.
create or replace function public.auth_link_attach(p_id uuid, p_token_hash text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v_user uuid;
begin
  if coalesce(p_token_hash, '') = '' then raise exception 'token hash required' using errcode = '22023'; end if;
  update public.auth_link_issuances
     set token_sha256 = public._auth_link_sha(p_token_hash), issued_at = now(), expires_at = now() + interval '60 minutes'
   where id = p_id returning user_id into v_user;
  if v_user is null then raise exception 'unknown issuance' using errcode = 'P0002'; end if;
  update public.auth_link_issuances set superseded_at = now()
   where user_id = v_user and id <> p_id and superseded_at is null and consumed_at is null;
end $$;

create or replace function public.auth_link_delivered(p_id uuid, p_sent boolean)
returns void language sql security definer set search_path = public, pg_temp as $$
  update public.auth_link_issuances set delivery = case when p_sent then 'sent' else 'failed' end where id = p_id
$$;

create or replace function public.auth_link_status(p_token_hash text)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_row public.auth_link_issuances;
  v_live timestamptz;
  v_newer timestamptz;
  v_expires timestamptz;
  v_status text;
begin
  if coalesce(p_token_hash, '') = '' then return jsonb_build_object('status', 'unknown'); end if;
  select * into v_row from public.auth_link_issuances where token_sha256 = public._auth_link_sha(p_token_hash);
  -- auth.one_time_tokens.created_at is a timestamp without time zone, in UTC.
  select t.created_at at time zone 'UTC' into v_live from auth.one_time_tokens t
   where t.token_hash = p_token_hash and t.token_type::text = 'recovery_token' limit 1;

  if v_live is not null then
    v_expires := coalesce(v_row.expires_at, v_live + interval '60 minutes');
    v_status := case when now() < v_expires then 'valid' else 'expired' end;
  elsif v_row.id is null then
    v_status := 'unknown';
  else
    v_expires := v_row.expires_at;
    v_status := case when v_row.consumed_at is not null then 'used'
                     when v_row.superseded_at is not null then 'superseded' else 'used' end;
    if v_status = 'superseded' then
      select max(issued_at) into v_newer from public.auth_link_issuances
       where user_id = v_row.user_id and issued_at > v_row.issued_at and token_sha256 is not null;
    end if;
  end if;
  return jsonb_build_object('status', v_status, 'expires_at', v_expires, 'newer_issued_at', v_newer);
end $$;

create or replace function public.auth_link_recipient(p_token_hash text)
returns text language sql stable security definer set search_path = public, pg_temp as $$
  select u.email from public.auth_link_issuances i join auth.users u on u.id = i.user_id
   where i.token_sha256 = public._auth_link_sha(p_token_hash) and i.purpose = 'affiliate_setup'
$$;

revoke all on function public._auth_link_sha(text) from public, anon, authenticated, service_role;
revoke all on function public.auth_link_begin(text, text, integer) from public, anon, authenticated;
revoke all on function public.auth_link_attach(uuid, text) from public, anon, authenticated;
revoke all on function public.auth_link_delivered(uuid, boolean) from public, anon, authenticated;
revoke all on function public.auth_link_status(text) from public, anon, authenticated;
revoke all on function public.auth_link_recipient(text) from public, anon, authenticated;
grant execute on function public.auth_link_begin(text, text, integer) to service_role;
grant execute on function public.auth_link_attach(uuid, text) to service_role;
grant execute on function public.auth_link_delivered(uuid, boolean) to service_role;
grant execute on function public.auth_link_status(text) to service_role;
grant execute on function public.auth_link_recipient(text) to service_role;

do $$
declare bad text;
begin
  select string_agg(p.oid::regprocedure::text, ', ') into bad from pg_proc p
   where p.pronamespace = 'public'::regnamespace and (p.proname like 'auth\_link\_%' or p.proname = '_auth_link_sha')
     and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'));
  if bad is not null then raise exception 'browser roles can execute: %', bad; end if;
  if has_table_privilege('anon', 'public.auth_link_issuances', 'select')
     or has_table_privilege('authenticated', 'public.auth_link_issuances', 'select') then
    raise exception 'browser roles can read auth_link_issuances';
  end if;
end $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- carefind_20270321_close_anon_business_columns — CODE_AUDIT A154
-- APPLIED to production 2026-12-19 (owner approved); live check passed, see CODE_AUDIT A154.
--
-- WHY
-- The public (`anon`) SELECT on public.businesses is column-level (carehub_20260808_close_businesses_password_disclosure
-- granted every column except password and is_platform_admin). RLS limits anon to active, listed facilities, but not
-- the columns, so anyone without an account could read, for every public facility:
--   owner                     the owner's personal name
--   email                     the account email (also the CareHub login)
--   plan, plan_expires_at     the subscription and when it lapses
--   referring_agent_id,
--   referral_code_used        the sales agent who referred the business
--   consultation_medium_link  the facility's video consultation link (patients get it with a confirmed booking)
-- Checked live 2026-12-19 with has_column_privilege: all seven readable by anon; email and owner set on all 25 public
-- facilities; no consultation link or referring agent set yet.
--
-- WHAT
-- Revokes SELECT on those seven columns from anon only. Every other column anon can read today stays readable.
--
-- WHO READS THEM WITHOUT A SIGN-IN (checked 2026-12-19, before writing this)
-- - CareFind browser (anon key when signed out): no select, embed or filter of these columns.
-- - CareFind and CareHub server handlers: service role, unaffected.
-- - CareHub browser: reads them only after sign-in (its column list also names owner_email, lga and area, which anon
--   has never been able to read, so those calls already require a session). The admin realtime feed is signed in.
-- - Database: no policy that applies to anon references them; no anon-callable SECURITY INVOKER view or function
--   reads them, except the guard_sale_batch_expiry trigger on sales, which anon cannot write.
--
-- NOT CHANGED (still open under A154)
-- The public row policy applies to every role, so any signed-in account can still read these columns on public
-- facilities. Revoking from `authenticated` would break CareHub, which looks up a user's business by email; that needs
-- CareHub to read its own business through a SECURITY DEFINER function first.
--
-- SECURITY
-- Only narrows access. No policy, function or data changes. If anon can still read any of the seven afterwards (for
-- example through a grant to PUBLIC), the migration raises and nothing is committed.
--
-- ROLLBACK
--   GRANT SELECT (owner, email, plan, plan_expires_at, referring_agent_id, referral_code_used,
--                 consultation_medium_link) ON public.businesses TO anon;
-- ─────────────────────────────────────────────────────────────────────────────

do $$
declare
  v_private constant text[] := array['owner', 'email', 'plan', 'plan_expires_at', 'referring_agent_id',
                                     'referral_code_used', 'consultation_medium_link'];
  v_missing text;
  v_still   text;
begin
  -- A renamed column would make the revoke a silent no-op: fail instead.
  select string_agg(c, ', ') into v_missing
    from unnest(v_private) c
   where not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'businesses' and column_name = c);
  if v_missing is not null then
    raise exception 'A154: expected column(s) not found on public.businesses: %', v_missing;
  end if;

  -- A table-level grant would keep every column readable whatever is revoked per column.
  if has_table_privilege('anon', 'public.businesses', 'SELECT') then
    raise exception 'A154: anon holds table-level SELECT on public.businesses; review grants before re-running';
  end if;

  execute 'revoke select (' || (select string_agg(quote_ident(c), ', ') from unnest(v_private) c)
       || ') on public.businesses from anon';

  select string_agg(c, ', ') into v_still
    from unnest(v_private) c
   where has_column_privilege('anon', 'public.businesses', c, 'SELECT');
  if v_still is not null then
    raise exception 'A154: anon can still read public.businesses column(s): % (granted to PUBLIC?)', v_still;
  end if;
end $$;

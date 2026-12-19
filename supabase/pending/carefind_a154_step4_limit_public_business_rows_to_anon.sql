-- ─────────────────────────────────────────────────────────────────────────────
-- CODE_AUDIT A154, ADR-Business-Private-Fields option B, step 4: limit the public business row policy to anon.
--
-- STATUS: PENDING. DO NOT APPLY until BOTH are true:
--   1. the CareFind release that reads carefind_businesses (A48) is live in production, and
--   2. no CareFind or CareHub error spike has followed it.
-- Applied before that, every facility, seller and review name disappears for signed-in CareFind patients (their app
-- would still read `businesses`, where this leaves them only their own rows).
--
-- WHY
-- "public can view active visible businesses" applies to every role, so any signed-in account (anyone can sign up)
-- reads the private fields of every listed business: owner, email, plan, plan_expires_at, referring_agent_id,
-- referral_code_used, consultation_medium_link. Anonymous visitors lost those columns in
-- carefind_20270321_close_anon_business_columns. Signed-in readers now get listings from carefind_businesses
-- (carefind_20270322_public_business_listing, applied), so the row policy no longer needs to cover them.
--
-- WHAT
-- The policy keeps its condition and applies to anon only. Signed-in accounts then read a businesses row only where
-- another policy relates them to it: owner (email), member (current_business_ids), owner of the parent business,
-- platform admin. Anonymous visitors are unchanged.
--
-- CHECKED BEFORE WRITING (2026-12-19)
-- - Policies on other tables that read businesses look up the caller's own business (by email): unaffected.
-- - discover_facilities_cursor, discover_directory_listings, carefind_products: owner rights, unaffected.
-- - search_carefind_businesses, search_carefind_products: read carefind_businesses since carefind_20270322.
-- - Real PostgREST 12.2.3 with this change: listings, every embed shape CareFind uses, both searches work for a
--   signed-in stranger and an owner; the stranger reads no private field; the owner reads only their own rows.
-- - Known degradation: CareHub's lib/places.js falls back to a direct businesses read only if
--   discover_facilities_cursor fails; that fallback then returns only the user's own businesses.
--
-- APPLY: as one statement batch; it raises, changing nothing, if the policy or the listing view is not as expected.
-- ROLLBACK:
--   ALTER POLICY "public can view active visible businesses" ON public.businesses TO public;
-- ─────────────────────────────────────────────────────────────────────────────

do $$
begin
  if not exists (select 1 from pg_policy
                  where polrelid = 'public.businesses'::regclass
                    and polname = 'public can view active visible businesses'
                    and polcmd = 'r') then
    raise exception 'A154 step 4: policy "public can view active visible businesses" not found on public.businesses';
  end if;
  if to_regclass('public.carefind_businesses') is null
     or not has_table_privilege('authenticated', 'public.carefind_businesses', 'SELECT') then
    raise exception 'A154 step 4: carefind_businesses is missing or not readable by authenticated; apply carefind_20270322 first';
  end if;
end $$;

alter policy "public can view active visible businesses" on public.businesses to anon;

do $$
begin
  if (select polroles from pg_policy
       where polrelid = 'public.businesses'::regclass and polname = 'public can view active visible businesses')
     <> array['anon'::regrole::oid] then
    raise exception 'A154 step 4: the policy does not apply to anon alone after the change';
  end if;
end $$;

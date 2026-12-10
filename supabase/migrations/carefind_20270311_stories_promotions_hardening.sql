-- ─────────────────────────────────────────────────────────────────────────────
-- CareFind stories and promotions: close the public UPDATE on stories, count story views through a narrow function,
-- add promotion scheduling, and take the legacy promotion write path away from the API.
-- CODE_AUDIT A100 (stories: anyone can rewrite any active story) and A101 (promotions: no scheduling; legacy writes).
-- Status: APPLIED to the live project 2026-12-09 with the owner's approval (migration version 20261209062039).
--   A Supabase branch was not available on the current plan; the live catalogue was checked read-only first, and the
--   result was probed after applying (see CODE_AUDIT A100). Prepared 2026-12-08 on branch fix/carefind-admin-security-ux.
--   Editing stories and promotions from the admin console works without this migration (service role); only
--   scheduling a promotion's start waits for it (the console says so, and the server refuses a start, never drops it).
-- Tested on PGlite: apps/carefind/src/test/feed/storiesPromotionsHardening.db.test.js
-- ─────────────────────────────────────────────────────────────────────────────
--
-- PROBLEM (live catalogue, read 2026-12-08)
--   1. stories has the policy "Anyone can update story views": UPDATE for role public (signed-out visitors included)
--      on every row whose expires_at is in the future, and anon/authenticated hold UPDATE on every column. Anyone with
--      the public key can rewrite the title, text and image of a platform story shown to every member, move its expiry
--      years ahead, flip is_platform, or reassign user_id. The policy exists only so increment_story_view, a SECURITY
--      INVOKER function, can add 1 to view_count.
--   2. promotions has no start time, so a promotion cannot be scheduled; the admin console can only show Running or
--      Ended.
--   3. promotions accepts INSERT and DELETE from any signed-in user for whom is_platform_admin() is true (a flag on a
--      CareHub business, matched by e-mail), outside CareFind admin roles. No code uses this path; the admin console
--      writes through api/admin-auth with the service role and the `promotions` permission. anon and authenticated also
--      hold UPDATE, TRUNCATE, REFERENCES and TRIGGER on both tables.
--
-- FIX
--   A. increment_story_view becomes SECURITY DEFINER and adds 1 to view_count of an active story only; nothing else can
--      be changed through it. Same name, argument and grants, so every caller (including the deployed build) keeps
--      working. The public UPDATE policy is dropped and UPDATE revoked from anon and authenticated.
--   B. promotions.starts_at (nullable: no start means "from now"). The public read policy shows a promotion only once
--      it has started and until it ends, so every reader honours scheduling without a code change.
--   C. The is_platform_admin() INSERT and DELETE policies on promotions are dropped and write grants revoked from anon
--      and authenticated. Reads are unchanged. is_platform_admin() itself is not changed (CareHub uses it).
--
-- SECURITY
--   - Tightens only. Members keep inserting and deleting their own stories (policies unchanged); story reads unchanged.
--   - Admin writes stay behind api/admin-auth (service role, `stories` / `promotions` permission, audit).
--
-- ROLLBACK
--   create or replace function public.increment_story_view(story_id uuid) returns void language sql
--     set search_path to 'public' as $f$ update stories set view_count = view_count + 1 where id = story_id; $f$;
--   create policy "Anyone can update story views" on public.stories for update to public
--     using (expires_at > now()) with check (expires_at > now());
--   grant update on public.stories to anon, authenticated;
--   drop policy "Public reads active promotions" on public.promotions;
--   create policy "Public reads active promotions" on public.promotions for select to public
--     using ((expires_at is null) or (expires_at > now()));
--   create policy promotions_platform_admin_insert on public.promotions for insert to authenticated with check (is_platform_admin());
--   create policy promotions_platform_admin_delete on public.promotions for delete to authenticated using (is_platform_admin());
--   grant insert, delete on public.promotions to authenticated;
--   alter table public.promotions drop column starts_at;   -- only if no promotion has been scheduled
-- ─────────────────────────────────────────────────────────────────────────────

begin;

-- ── A. Stories ─────────────────────────────────────────────────────────────

create or replace function public.increment_story_view(story_id uuid)
returns void
language sql
security definer
set search_path to 'public'
as $$
  update public.stories set view_count = coalesce(view_count, 0) + 1
   where id = story_id and expires_at > now();
$$;
revoke all on function public.increment_story_view(uuid) from public;
grant execute on function public.increment_story_view(uuid) to anon, authenticated, service_role;

drop policy if exists "Anyone can update story views" on public.stories;
revoke update, truncate, references, trigger on public.stories from anon, authenticated;

-- ── B. Promotion scheduling ────────────────────────────────────────────────

alter table public.promotions add column if not exists starts_at timestamptz;

drop policy if exists "Public reads active promotions" on public.promotions;
create policy "Public reads active promotions" on public.promotions for select to public
  using ((starts_at is null or starts_at <= now()) and (expires_at is null or expires_at > now()));

-- ── C. Legacy promotion writes ─────────────────────────────────────────────

drop policy if exists promotions_platform_admin_insert on public.promotions;
drop policy if exists promotions_platform_admin_delete on public.promotions;
revoke insert, update, delete, truncate, references, trigger on public.promotions from anon, authenticated;

commit;

-- ─────────────────────────────────────────────────────────────────────────────
-- carefind_20270323_my_carefind_businesses — CODE_AUDIT A155
--
-- WHY
-- CareFind's profile lists "My Businesses" (to post as one, and to add products under one) by filtering
-- `businesses.owner_id`, a column that does not exist, so the request always fails and nobody ever sees a business.
-- A plain read of `businesses` cannot replace it: today the public row policy returns every listed business to any
-- signed-in account, and after A154 step 4 a claimant's business is not readable at all.
--
-- WHAT
-- my_carefind_businesses(): the caller's businesses, by the rules the database already uses for acting on CareFind
-- products ("products of own business", "products insertable by owner or approved claimant"):
--   owner      the business's account email is the caller's
--   team       any other business current_business_ids gives the caller: branches below an owned business, or
--              the business where the caller is an active staff member
--   claim      an approved CareFind business claim by the caller (business_claims.user_id)
-- Soft-deleted businesses are left out; hidden and suspended ones are included (it is the owner's own view).
-- Returns public columns only (no email, plan or other private field) plus `relation`.
--
-- SECURITY
-- SECURITY DEFINER with a pinned search_path, so it works whatever the caller's row policies; it filters on the
-- caller's own identity (auth.email(), auth.uid()) only, and returns nothing without a signed-in user.
-- EXECUTE for authenticated only.
--
-- ROLLBACK
--   DROP FUNCTION public.my_carefind_businesses();
-- ─────────────────────────────────────────────────────────────────────────────

create or replace function public.my_carefind_businesses()
returns table (id uuid, name text, business_type text, cover_url text, visible_on_carefind boolean, status text, relation text)
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
  with mine as (
    select b.id,
           case when auth.email() is not null and lower(b.email) = lower(auth.email()) then 1 else 2 end as rank_
      from public.businesses b
     where auth.uid() is not null
       and b.id in (select public.current_business_ids())
    union all
    select c.business_id, 3
      from public.business_claims c
     where auth.uid() is not null
       and c.user_id = auth.uid()
       and c.status = 'approved'
  ),
  best as (
    select m.id, min(m.rank_) as rank_ from mine m group by m.id
  )
  select b.id, b.name, b.business_type, b.cover_url, b.visible_on_carefind, b.status,
         case best.rank_ when 1 then 'owner' when 2 then 'team' else 'claim' end as relation
    from best
    join public.businesses b on b.id = best.id
   where b.deleted_at is null
   order by best.rank_, lower(coalesce(b.name, '')), b.id
$$;

comment on function public.my_carefind_businesses() is
  'The signed-in caller''s businesses (owner, team, approved claim), public columns only. CODE_AUDIT A155.';

revoke all on function public.my_carefind_businesses() from public, anon;
grant execute on function public.my_carefind_businesses() to authenticated, service_role;

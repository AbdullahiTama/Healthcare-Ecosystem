-- ─────────────────────────────────────────────────────────────────────────────
-- carehub_20270303_product_stock_guard
-- Stock is set only by people allowed to: a database guard on products.stock (direct writes and opening stock), and
-- CareFind's own-listing policies no longer reach into a business's catalogue. CODE_AUDIT A93 follow-up (owner's
-- instruction 2026-12-06: "restrict the permissions").
-- Docs:  docs/architecture/Product-Stock-Guard.md
-- Tests: apps/carefind/src/test/inventory/productStockGuard.db.test.js (PGlite)
--
-- Status: APPLIED 2026-12-06 as version 20261206213725 on the owner's instruction (statements unchanged; live bodies
-- match this file by md5: can_edit_stock ab18f29d…, guard_product_stock 557d63de…). Trigger function not executable
-- by API roles; can_edit_stock authenticated only. Advisors: only authenticated_security_definer_function_executable
-- for can_edit_stock (as can_edit_prices). 15 PGlite tests; 6 mutations each caught.
-- Live probe on the QA test pharmacy (one DO block that raised at the end; afterwards 15,351 products, the probed
-- product's stock 119 as before): cashier setting stock and creating a product with opening stock refused
-- (STOCK_FORBIDDEN); cashier editing a Service and making another edit allowed; a signed-in outsider adding a product
-- to the pharmacy with owner_id = themself refused (42501); the owner set stock. (Creating a product at stock 0 there
-- was refused by the existing plan-expiry rule, the test pharmacy's plan having expired; covered by the PGlite tests.)
-- Before the app with the Upload gate is deployed, a Manager's CSV upload with stock is refused row by row.
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHY (verified against the live database and the apps, 2026-12-06)
-- 1. The policy "products of own business" is FOR ALL: every member of a business, in any role, may UPDATE any
--    column of its products and INSERT products. The app hides the stock field and Add product from staff without
--    "Edit stock" (canEditStock), but a direct API request could still set any product's stock to any number, or
--    create a product with any opening stock: outside the stock ledger's rules (no movement, no reason) and without
--    the permission. Inventory > Upload had no permission check at all, so a Manager or Pharmacist could upload stock.
--    Prices already have this guard (guard_product_prices, carehub_20270224); stock did not.
-- 2. The CareFind policies "products insertable by owner or approved claimant" and "products updatable by owner or
--    approved claimant" (role PUBLIC) accept owner_id = auth.uid() with ANY business_id. Any signed-in person could
--    therefore add a product, with stock, to any pharmacy's catalogue, or move their own listing into one. CareFind
--    sets owner_id only on a person's own listings, which never have a business_id (ProductUpload.jsx; live: 6 rows
--    with owner_id, all without business_id; 15,345 business products, none with owner_id).
--
-- WHAT
-- * can_edit_stock(business): the owner (or a staff member whose role is Owner), a staff member whose role grants
--   canEditStock, or a platform admin. Same shape as can_edit_prices.
-- * guard_product_stock: BEFORE INSERT OR UPDATE OF stock, category ON products. Checks requests made as an API role
--   (current_user authenticated or anon) only; functions that run as their owner (SECURITY DEFINER: sales, refunds,
--   Stock Validation, transfers, merges, restores) check their callers themselves, and writes made inside the stock
--   ledger (apply_stock_change sets carehub.stock_authority: + Stock, Purchases receiving) are journalled and pass.
--   A write that needs "Edit stock":
--     - an INSERT with stock other than 0 (opening stock), except a Service;
--     - an UPDATE that changes stock, except on a Service (its stock is a placeholder the ledger ignores: the app
--       writes 999);
--     - an UPDATE that turns a Service into a stocked product while it carries stock (999 would become real units).
--   Allowed for: can_edit_stock(business); a platform admin; a person's own CareFind listing (owner_id = them, no
--   business); an approved CareFind claimant of the business (they manage it as its owner, as guard_product_prices).
--   Refused with STOCK_FORBIDDEN (42501). Creating a product at stock 0 stays open to members: Record Purchase creates
--   a new product at 0 and receives the units through the ledger, and staff record purchases without "Edit stock".
-- * The two CareFind policies: owner_id = auth.uid() now also requires business_id IS NULL. The claimant branch is
--   unchanged.
--
-- SECURITY
-- * Narrows access only. No grant or business policy is widened. The trigger function runs as the caller (SECURITY
--   INVOKER) so it sees who is writing; EXECUTE on it is not granted to API roles. can_edit_stock is SECURITY DEFINER
--   with a pinned search_path and takes the caller from the login (EXECUTE: authenticated).
-- * Not covered here (by design or follow-ups): Stock Validation lets staff count stock through the ledger (recorded,
--   with a reason); the Stock page's batch adjustments; receiving a transfer. Each runs through a function with its
--   own rules. A "can add products" permission does not exist yet: creating products at stock 0 is open to members.
--
-- ROLLBACK
--   DROP TRIGGER guard_product_stock ON public.products; DROP FUNCTION public.guard_product_stock();
--   DROP FUNCTION public.can_edit_stock(uuid);
--   Re-create the two CareFind policies without "AND business_id IS NULL" (definitions below, minus that clause).
-- ─────────────────────────────────────────────────────────────────────────────

create or replace function public.can_edit_stock(p_business_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select auth.uid() is not null
     and (
       public.is_platform_admin()
       or (
         p_business_id in (select public.current_business_ids())
         and (
           public.is_business_owner(p_business_id)
           or exists (
             select 1
               from public.staff s
               left join public.roles r on r.business_id = s.business_id and r.name = s.role
              where s.business_id = p_business_id
                and s.status = 'active'
                and lower(s.email) = lower(btrim(auth.email()))
                and (
                  (r.id is not null and (r.permissions ->> 'canEditStock') = 'true')
                  or (r.id is null and s.role = 'Owner')
                ))
         )
       )
     )
$$;
revoke all on function public.can_edit_stock(uuid) from public, anon;
grant execute on function public.can_edit_stock(uuid) to authenticated, service_role;

create or replace function public.guard_product_stock() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare
  v_business uuid;
  v_owner    uuid;
begin
  -- Only requests made as an API role are checked; functions running as their owner check the caller themselves.
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  -- Inside the stock ledger (apply_stock_change): journalled, with its own rules.
  if public.in_stock_authority() then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if coalesce(new.stock, 0) = 0 or coalesce(new.category, '') = 'Services' then
      return new;
    end if;
    v_business := new.business_id;
    v_owner := new.owner_id;
  else
    if new.stock is not distinct from old.stock then
      -- Only a Service turned into a stocked product while it carries stock needs the permission.
      if not (coalesce(old.category, '') = 'Services' and coalesce(new.category, '') <> 'Services' and coalesce(new.stock, 0) <> 0) then
        return new;
      end if;
    elsif coalesce(new.category, '') = 'Services' then
      return new;
    end if;
    v_business := old.business_id;
    v_owner := old.owner_id;
  end if;

  if auth.uid() is not null then
    if coalesce(public.is_platform_admin(), false) then
      return new;
    end if;
    -- CareFind: a person's own listing (no business), or an approved claimant of the business.
    if v_business is null and v_owner = auth.uid() then
      return new;
    end if;
    if v_business is not null and exists (
         select 1 from public.business_claims c
          where c.business_id = v_business and c.user_id = auth.uid() and c.status = 'approved') then
      return new;
    end if;
    if v_business is not null and coalesce(public.can_edit_stock(v_business), false) then
      return new;
    end if;
  end if;

  raise exception 'STOCK_FORBIDDEN: You are not allowed to set the stock of %. Stock changes go through Purchases, Stock Validation or + Stock; ask the Owner for the "Edit stock" permission.', coalesce(nullif(btrim(new.name), ''), 'this product')
    using errcode = '42501';
end $$;
revoke all on function public.guard_product_stock() from public, anon, authenticated;

drop trigger if exists guard_product_stock on public.products;
create trigger guard_product_stock before insert or update of stock, category on public.products
  for each row execute function public.guard_product_stock();

-- CareFind's own-listing policies: a person's own listing has no business.
drop policy if exists "products insertable by owner or approved claimant" on public.products;
create policy "products insertable by owner or approved claimant" on public.products for insert
  with check (
    (owner_id = (select auth.uid()) and business_id is null)
    or business_id in (select business_claims.business_id from public.business_claims
                        where business_claims.user_id = (select auth.uid()) and business_claims.status = 'approved'));

drop policy if exists "products updatable by owner or approved claimant" on public.products;
create policy "products updatable by owner or approved claimant" on public.products for update
  using (
    owner_id = (select auth.uid())
    or business_id in (select business_claims.business_id from public.business_claims
                        where business_claims.user_id = (select auth.uid()) and business_claims.status = 'approved'))
  with check (
    (owner_id = (select auth.uid()) and business_id is null)
    or business_id in (select business_claims.business_id from public.business_claims
                        where business_claims.user_id = (select auth.uid()) and business_claims.status = 'approved'));

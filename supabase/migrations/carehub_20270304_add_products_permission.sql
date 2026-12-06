-- ─────────────────────────────────────────────────────────────────────────────
-- carehub_20270304_add_products_permission
-- "Add products": creating a product needs the owner or a role allowed to add products, in the database.
-- Owner's instruction 2026-12-06 ("add the can add products permission"), after carehub_20270303 left product
-- creation at stock 0 open to every member. CODE_AUDIT A93 follow-up.
-- Docs:  docs/architecture/Product-Stock-Guard.md ("Add products")
-- Tests: apps/carefind/src/test/inventory/addProductsPermission.db.test.js (PGlite)
--
-- Status: APPLIED 2026-12-06 as version 20261206230959 on the owner's instruction (statements unchanged; live md5:
-- can_add_products 5edef444…, guard_product_create 71a691a2…). edit_purchase was be2b5333… (the carehub_20270223
-- body); now 842c2d35…, and removing the inserted block gives be2b5333… again, so only the check changed; still
-- SECURITY DEFINER, same owner, search_path and grants. 22 custom roles got the key (20 true, 2 false). Before
-- applying: 9 active staff could no longer add products (preset Pharmacist, Cashier, Nurse, Doctor, Receptionist, Lab
-- Technician, Medical sales rep, Regional Manager, and one custom role with no permissions), none of whom had Add
-- product or Purchases in the app. Trigger function not executable by API roles; can_add_products authenticated only.
-- Advisors: only authenticated_security_definer_function_executable for can_add_products (as can_edit_stock).
-- 19 PGlite tests; 9 mutations, 8 caught, 1 equivalent (the membership clause, which the staff join and
-- is_business_owner already imply; kept to match can_edit_stock).
-- Live probe on the QA test pharmacy (one DO block that raised at the end; afterwards 15,351 products and no role rows
-- there, as before): the preset Cashier refused (PRODUCT_CREATE_FORBIDDEN, 42501) and can_add_products false; the
-- owner, and the Cashier once a Cashier role row granted canAddProducts, passed this guard and were then stopped by
-- the plan-expiry rule (the test pharmacy's plan has expired).
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHY
-- The policy "products of own business" (FOR ALL) lets every member of a business, in any role, create products
-- through the API. carehub_20270303 requires "Edit stock" for opening stock but left creation at stock 0 open,
-- because staff record purchases of new items (Record Purchase creates the product at 0, then receives it through
-- the ledger) without "Edit stock". There was no switch for "may add products".
--
-- WHAT
-- * can_add_products(business): the owner (or a staff member whose role is Owner), a platform admin, or a staff
--   member whose role grants it:
--     - a custom role (a `roles` row): permissions.canAddProducts when set; when not set (a role saved before this
--       switch existed, or by an older app), what it could do before: add products if it may set stock
--       (canEditStock) or opens Purchases ('purchases' in nav). Same rule as defaultCanAddProducts() in
--       apps/carehub/src/lib/permissions.js;
--     - a preset role (no `roles` row): Owner and Manager (the presets that add products: Manager records purchases).
-- * guard_product_create: BEFORE INSERT ON products, for requests made as an API role (authenticated, anon).
--   Allowed for can_add_products(business), a platform admin, a person's own CareFind listing (no business), an
--   approved CareFind claimant of the business. Refused with PRODUCT_CREATE_FORBIDDEN (42501). Opening stock still
--   also needs "Edit stock" (guard_product_stock). carry_master_items runs as the caller, so the trigger checks it.
-- * edit_purchase runs as its owner, so the trigger does not see it, and it adds a product for a line that matches
--   none in Inventory (as recording a purchase does). Its own check is added in place, before that insert: refused
--   with a sentence naming the line (42501), shown by Edit Purchase as written (refusalMessage). Only that step of the
--   live function changes; the patch refuses to run unless that step is found exactly once (the carehub_20270223
--   body), and skips a function that already has the check.
-- * Not checked here, by design: receiving a branch transfer (receive_stock_transfer adds the sent product at the
--   receiving branch; the sender chose it), the restores (Recently deleted / Recently merged bring back products that
--   existed), representative accounts (rep_account_product, not callable from the API). Each runs as its owner with
--   its own caller checks.
-- * Existing custom roles get the key written, with the value they had under the rule above, so the Staff page shows
--   it and the owner can change it.
--
-- SECURITY
-- * Narrows access only: a person who could add products before keeps that unless their role says otherwise
--   (custom roles keep their derived value, preset Owner and Manager keep it); preset Pharmacist, Cashier and the
--   other presets without Purchases lose it, as they could not open Add product or Purchases in the app.
-- * The trigger function runs as the caller (SECURITY INVOKER) and is not executable by API roles; can_add_products
--   is SECURITY DEFINER, pinned search_path, caller from the login (EXECUTE: authenticated).
--
-- ROLLBACK
--   DROP TRIGGER guard_product_create ON public.products; DROP FUNCTION public.guard_product_create();
--   Re-create edit_purchase from carehub_20270223 (removes its check), then DROP FUNCTION public.can_add_products(uuid).
--   (The canAddProducts key left in roles.permissions is harmless; the app treats it as a role switch.)
-- ─────────────────────────────────────────────────────────────────────────────

create or replace function public.can_add_products(p_business_id uuid)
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
                and case
                      when r.id is null then s.role in ('Owner', 'Manager')
                      when r.permissions ? 'canAddProducts' then (r.permissions ->> 'canAddProducts') = 'true'
                      else (r.permissions ->> 'canEditStock') = 'true'
                           or (jsonb_typeof(r.permissions -> 'nav') = 'array' and (r.permissions -> 'nav') ? 'purchases')
                    end)
         )
       )
     )
$$;
revoke all on function public.can_add_products(uuid) from public, anon;
grant execute on function public.can_add_products(uuid) to authenticated, service_role;

create or replace function public.guard_product_create() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  -- Only requests made as an API role are checked; functions running as their owner check the caller themselves.
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if auth.uid() is not null then
    if coalesce(public.is_platform_admin(), false) then
      return new;
    end if;
    -- CareFind: a person's own listing (no business), or an approved claimant of the business.
    if new.business_id is null and new.owner_id = auth.uid() then
      return new;
    end if;
    if new.business_id is not null and exists (
         select 1 from public.business_claims c
          where c.business_id = new.business_id and c.user_id = auth.uid() and c.status = 'approved') then
      return new;
    end if;
    if new.business_id is not null and coalesce(public.can_add_products(new.business_id), false) then
      return new;
    end if;
  end if;
  raise exception 'PRODUCT_CREATE_FORBIDDEN: You are not allowed to add products, so % was not added. Ask the Owner to add it, or for the "Add products" permission.', coalesce(nullif(btrim(new.name), ''), 'this product')
    using errcode = '42501';
end $$;
revoke all on function public.guard_product_create() from public, anon, authenticated;

drop trigger if exists guard_product_create on public.products;
create trigger guard_product_create before insert on public.products
  for each row execute function public.guard_product_create();

-- Existing custom roles: write the switch with the value they had.
update public.roles r
   set permissions = coalesce(r.permissions, '{}'::jsonb) || jsonb_build_object('canAddProducts',
         coalesce((r.permissions ->> 'canEditStock') = 'true', false)
         or coalesce(jsonb_typeof(r.permissions -> 'nav') = 'array' and (r.permissions -> 'nav') ? 'purchases', false))
 where not (coalesce(r.permissions, '{}'::jsonb) ? 'canAddProducts');

-- edit_purchase: "Add products" before a line adds a product.
do $patch$
declare
  v_def    text := pg_get_functiondef('public.edit_purchase(uuid, text, date, date, text, jsonb, numeric, text, text, integer, numeric, boolean)'::regprocedure);
  v_anchor text := E'    IF v_pid IS NULL THEN\n      -- Retail and wholesale as entered';
  v_check  text := E'    IF v_pid IS NULL THEN\n'
    || E'      -- carehub_20270304: a line that matches no product adds one, which needs "Add products".\n'
    || E'      IF NOT coalesce(public.can_add_products(v_biz), false) THEN\n'
    || E'        RAISE EXCEPTION ''Line % (%) is not in Inventory, and you are not allowed to add products. Pick a product you already stock, or ask the Owner for the "Add products" permission.'', i, v_name USING ERRCODE = ''42501'';\n'
    || E'      END IF;\n'
    || E'      -- Retail and wholesale as entered';
begin
  if position('public.can_add_products(v_biz)' in v_def) > 0 then
    return;
  end if;
  if length(v_def) - length(replace(v_def, v_anchor, '')) <> length(v_anchor) then
    raise exception 'edit_purchase is not the version this migration patches (carehub_20270223): its step that adds a product was not found exactly once. Nothing was changed.';
  end if;
  execute replace(v_def, v_anchor, v_check);
end $patch$;

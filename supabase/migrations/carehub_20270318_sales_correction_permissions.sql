-- ─────────────────────────────────────────────────────────────────────────────
-- carehub_20270318_sales_correction_permissions
-- Refunds, sale edits and sale deletions become three independent role permissions ("Process refunds", "Edit sales",
-- "Delete sales"), enforced in the database. Business feedback 2026-12 (Al-Jazeera Pharmacy and Cosmetics), item 4.
-- Docs:  docs/architecture/CAREHUB_SALES_PERMISSION_MODEL.md
-- Tests: scripts/db-tests/salesPermissions.pglite.mjs (PGlite)
--
-- Status: NOT APPLIED. Needs the owner's go-ahead. Apply BEFORE carehub_20270319 (refund_sale uses
-- can_correct_sales), then run the probe below in a rolled-back block.
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHY
-- * edit_sale, delete_sale and refund_sale (carehub_20261216, carehub_20270301) accept the Owner only
--   (is_business_owner). An owner who wants a cashier to process refunds had no way to allow it without handing over
--   the whole business.
-- * The `roles` table, where every custom role's switches live (canEditPurchases, canAddProducts, canViewCostPrice ...,
--   all read by the database), is writable by EVERY member of the business: its only policy is "roles of own business"
--   FOR ALL (carehub_20260802). A cashier could PATCH their own role's JSON through the API and grant themselves any
--   switch the database honours. Adding database-enforced refund / edit / delete permissions on top of that would be
--   security theatre, so this migration closes it.
--
-- WHAT
-- 1. can_correct_sales(business, action) for action 'refund' | 'edit' | 'delete':
--      the Owner (is_business_owner: owner of it or a parent business, or an active staff member whose role is Owner),
--      or an active staff member of that business whose custom role (a `roles` row) has the switch set to true:
--        refund -> permissions.canProcessRefunds, edit -> permissions.canEditSales, delete -> permissions.canDeleteSales.
--    Preset roles with no `roles` row (Manager, Cashier, Pharmacist ...) get none of the three: nobody gains a
--    permission from this migration. Platform admins are deliberately not included (as before: they are not owners of
--    tenant sales). Nothing here reads canViewReports, canViewFinance or canViewCostPrice, and nothing grants them.
-- 2. edit_sale and delete_sale: the Owner-only check becomes can_correct_sales(...,'edit'|'delete'). Everything else
--    is the carehub_20261216 body, plus:
--      * the audit row names who acted (actor_type 'owner' or 'staff', staff_id and staff_name from pos_actor);
--      * edit_sale, for a caller who is not the Owner and cannot edit prices (can_edit_prices), refuses a line whose
--        price is not the price that product had on the sale, or, for a product added by the edit, its current retail
--        or wholesale price. Without this, "Edit sales" would let a cashier reprice goods, which "Edit prices" governs.
--    refund_sale is replaced in carehub_20270319 with the same check (can_correct_sales(...,'refund')).
-- 3. guard_roles_write: BEFORE INSERT / UPDATE / DELETE on roles, for requests made as an API role. Allowed for a
--    platform admin, the Owner (is_business_owner, which includes staff whose role is Owner), or a person who may manage
--    staff at that business (can_manage_staff_as: the owner, an owner of a parent business, or an active staff member
--    whose role grants "Manage staff"). The Staff page already offers the
--    role editor only to them; creating a location copies the parent's roles as its owner, which passes.
--
-- SECURITY
-- * Narrows only, except the deliberate delegation: an Owner may now give a role any of the three switches. No
--   existing role carries them (they did not exist), so nobody's access changes when this is applied.
-- * can_correct_sales: SECURITY DEFINER, pinned search_path, caller from auth.uid()/auth.email() only, scoped to a
--   business the caller belongs to; EXECUTE for authenticated only (the app reads it to decide what to offer; the
--   functions below are the boundary).
-- * edit_sale / delete_sale keep SECURITY DEFINER, pinned search_path, membership check first ("Sale not found" for
--   anyone else, no existence leak), reasons, transactions, append-only payments and audit rows.
-- * audit_log stays append-only (audit_log_append_only); nothing here lets a member change it.
-- * guard_roles_write is SECURITY INVOKER (it must see the API role) and not executable by API roles; it asks
--   can_manage_roles(business), SECURITY DEFINER, which answers only for the caller. That depends on the live helper
--   can_manage_staff_as(text, uuid) (C21, used by guard_staff_writes; its definition is not in this repository).
--
-- ROLLBACK
--   DROP TRIGGER guard_roles_write ON public.roles; DROP FUNCTION public.guard_roles_write();
--   DROP FUNCTION public.can_manage_roles(uuid);
--   Re-run sections 6 and 7 of carehub_20261216_sales_owner_corrections.sql (Owner-only edit_sale / delete_sale).
--   DROP FUNCTION public.can_correct_sales(uuid, text) only after carehub_20270319 is rolled back too.
--   (The three keys left in roles.permissions are harmless.)
--
-- PROBE AFTER APPLYING (one DO block that raises at the end), as the Owner, a staff member whose custom role has
-- only canProcessRefunds, one with canEditSales, a preset Manager and another business's owner:
--   1 can_correct_sales answers true/false per the table in the docs for each of the three actions;
--   2 the cashier with refunds only: edit_sale and delete_sale refused (42501), a refund accepted (after 20270319);
--   3 the editor: an edit changing a quantity accepted, audit row actor_type 'staff' with their name; changing a price
--     refused without "Edit prices";
--   4 the Manager: PATCH roles set permissions = '{"canProcessRefunds": true}' refused (42501);
--   5 the Owner: the same PATCH accepted.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1. Who may refund, edit or delete a completed sale ──────────────────────────────────────────────────────────
create or replace function public.can_correct_sales(p_business_id uuid, p_action text)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select auth.uid() is not null
     and p_action in ('refund', 'edit', 'delete')
     and p_business_id in (select public.current_business_ids())
     and (
       public.is_business_owner(p_business_id)
       or exists (
         select 1
           from public.staff s
           join public.roles r on r.business_id = s.business_id and r.name = s.role
          where s.business_id = p_business_id
            and s.status = 'active'
            and lower(s.email) = lower(btrim(auth.email()))
            and (r.permissions ->> case p_action
                                     when 'refund' then 'canProcessRefunds'
                                     when 'edit'   then 'canEditSales'
                                     else               'canDeleteSales'
                                   end) = 'true')
     )
$$;
revoke all on function public.can_correct_sales(uuid, text) from public, anon;
grant execute on function public.can_correct_sales(uuid, text) to authenticated, service_role;
comment on function public.can_correct_sales(uuid, text) is
  'May the caller refund / edit / delete completed sales of this business? The Owner, or a custom role with '
  'canProcessRefunds / canEditSales / canDeleteSales. Independent of report and finance permissions. carehub_20270318.';

-- ── 2a. edit_sale ───────────────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.edit_sale(
  p_sale_id uuid, p_items jsonb, p_discount numeric, p_client_id uuid, p_client_name text, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_sale public.sales%ROWTYPE;
  v_reason text := NULLIF(trim(p_reason), '');
  v_client text := COALESCE(NULLIF(trim(p_client_name), ''), 'Walk-in');
  v_items jsonb;
  v_subtotal numeric;
  v_discount numeric := round(COALESCE(p_discount, 0), 2);
  v_total numeric;
  v_paid numeric;
  v_balance numeric;
  v_old_items jsonb;
  v_debt public.debts%ROWTYPE;
  v_owner boolean;
  v_actor record;
  v_bad text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  IF v_reason IS NULL OR length(v_reason) < 3 OR length(v_reason) > 300 THEN
    RAISE EXCEPTION 'An edit needs a reason (3 to 300 characters)' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_sale FROM public.sales WHERE id = p_sale_id FOR UPDATE;
  IF NOT FOUND OR v_sale.business_id NOT IN (SELECT public.current_business_ids()) THEN
    RAISE EXCEPTION 'Sale not found' USING ERRCODE = '42501';
  END IF;
  IF NOT public.can_correct_sales(v_sale.business_id, 'edit') THEN
    RAISE EXCEPTION 'Only the Owner, or staff whose role has the "Edit sales" permission, can edit a completed sale' USING ERRCODE = '42501';
  END IF;
  IF COALESCE(v_sale.is_on_hold, false) OR (v_sale.status IS NOT NULL AND v_sale.status <> 'completed') THEN
    RAISE EXCEPTION 'Only a completed sale can be edited' USING ERRCODE = '22023';
  END IF;
  v_owner := public.is_business_owner(v_sale.business_id);
  SELECT * INTO v_actor FROM public.pos_actor(v_sale.business_id);

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'A sale needs at least one product. To remove the sale, delete it instead' USING ERRCODE = '22023';
  END IF;
  BEGIN
    SELECT jsonb_agg(e || jsonb_build_object('qty', (e ->> 'qty')::numeric, 'price', (e ->> 'price')::numeric)),
           round(sum((e ->> 'qty')::numeric * (e ->> 'price')::numeric), 2)
      INTO v_items, v_subtotal
      FROM jsonb_array_elements(p_items) e;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_items) e
                WHERE jsonb_typeof(e) <> 'object' OR (e ->> 'qty')::numeric <= 0 OR (e ->> 'qty')::numeric <> trunc((e ->> 'qty')::numeric)
                   OR (e ->> 'price')::numeric < 0 OR coalesce(trim(e ->> 'name'), '') = '') THEN
      RAISE EXCEPTION 'invalid line';
    END IF;
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'Every line needs a name, a whole-number quantity above zero and a price of zero or more' USING ERRCODE = '22023';
  END;
  IF v_discount < 0 OR v_discount > v_subtotal THEN
    RAISE EXCEPTION 'Discount must be between zero and the subtotal (%)', v_subtotal USING ERRCODE = '22023';
  END IF;

  v_old_items := public.sale_items_array(v_sale.items);

  -- "Edit sales" is not "Edit prices": without the price permission a line keeps the price that product had on this
  -- sale; a product the edit adds is charged at its current retail or wholesale price.
  IF NOT v_owner AND NOT coalesce(public.can_edit_prices(v_sale.business_id), false) THEN
    SELECT coalesce(n ->> 'name', 'A line') INTO v_bad
      FROM jsonb_array_elements(v_items) n
     WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_old_items) o
                        WHERE CASE WHEN coalesce(n ->> 'id', '') <> ''
                                   THEN coalesce(o ->> 'id', '') = n ->> 'id'            -- same product
                                   ELSE coalesce(o ->> 'id', '') = '' AND o ->> 'name' = n ->> 'name' END  -- same free-text line
                          AND round((o ->> 'price')::numeric, 2) = round((n ->> 'price')::numeric, 2))
       AND NOT EXISTS (SELECT 1 FROM public.products p
                        WHERE p.business_id = v_sale.business_id AND p.id::text = coalesce(n ->> 'id', '')
                          AND (round(coalesce(p.price, 0), 2) = round((n ->> 'price')::numeric, 2)
                               OR round(p.wholesale_price, 2) = round((n ->> 'price')::numeric, 2)))
     LIMIT 1;
    IF v_bad IS NOT NULL THEN
      RAISE EXCEPTION 'The price of % cannot be changed without the "Edit prices" permission', v_bad USING ERRCODE = '42501';
    END IF;
  END IF;

  v_total := v_subtotal - v_discount;
  -- Money actually received is the paid amount up to the OLD total: the cash
  -- path stores cash tendered, so change handed back is not money received.
  v_paid := least(COALESCE(v_sale.amount_paid, 0), COALESCE(v_sale.total, 0));
  v_balance := greatest(v_total - v_paid, 0);

  UPDATE public.sales
     SET items = to_jsonb(v_items::text), subtotal = v_subtotal, discount = v_discount, total = v_total,
         amount_paid = v_paid, balance = v_balance, is_credit = v_balance > 0,
         client_id = p_client_id, client_name = v_client, edited_at = now()
   WHERE id = v_sale.id;

  PERFORM public.sale_apply_stock_delta(v_sale.business_id, v_sale.txn_no, v_old_items, v_items);

  -- The customer's debt follows the sale.
  SELECT * INTO v_debt FROM public.debts
   WHERE business_id = v_sale.business_id AND source = 'credit_sale' AND source_ref = v_sale.txn_no
   ORDER BY created_at DESC LIMIT 1;
  IF FOUND THEN
    UPDATE public.debts
       SET amount = v_total, amount_paid = v_paid, balance = v_balance,
           status = CASE WHEN v_balance <= 0 THEN 'paid' ELSE 'pending' END,
           party_name = CASE WHEN p_client_id IS NOT NULL OR v_client <> 'Walk-in' THEN v_client ELSE party_name END,
           client_id = p_client_id
     WHERE id = v_debt.id;
  ELSIF v_balance > 0 THEN
    INSERT INTO public.debts (business_id, client_id, direction, party_name, amount, amount_paid, balance, due_date, status, description, source, source_ref)
    VALUES (v_sale.business_id, p_client_id, 'owes_us',
            CASE WHEN v_client = 'Walk-in' THEN 'Walk-in · ' || v_sale.txn_no ELSE v_client END,
            v_total, v_paid, v_balance, '', 'pending', 'Balance after edit · TXN: ' || v_sale.txn_no, 'credit_sale', v_sale.txn_no);
  END IF;

  INSERT INTO public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  VALUES (auth.uid(), CASE WHEN v_owner THEN 'owner' ELSE 'staff' END, v_sale.business_id, 'sale.edited', 'sale', v_sale.id, jsonb_build_object(
    'txn_no', v_sale.txn_no, 'reason', v_reason, 'staff_id', v_actor.staff_id, 'staff_name', v_actor.staff_name,
    'before', jsonb_build_object('items', v_old_items, 'subtotal', v_sale.subtotal, 'discount', v_sale.discount, 'total', v_sale.total,
                                 'balance', v_sale.balance, 'amount_paid', v_sale.amount_paid, 'client_name', v_sale.client_name),
    'after', jsonb_build_object('items', v_items, 'subtotal', v_subtotal, 'discount', v_discount, 'total', v_total,
                                'balance', v_balance, 'amount_paid', v_paid, 'client_name', v_client)));

  RETURN jsonb_build_object('sale_id', v_sale.id, 'subtotal', v_subtotal, 'discount', v_discount, 'total', v_total,
    'amount_paid', v_paid, 'balance', v_balance, 'overpaid', greatest(v_paid - v_total, 0));
END $$;

-- ── 2b. delete_sale (a soft delete: the row stays, status 'deleted') ────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.delete_sale(p_sale_id uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_sale public.sales%ROWTYPE;
  v_actor record;
  v_reason text := NULLIF(trim(p_reason), '');
  v_old_items jsonb;
  v_debt jsonb;
  v_reversed numeric := 0;
  v_owner boolean;
  r record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  IF v_reason IS NULL OR length(v_reason) < 3 OR length(v_reason) > 300 THEN
    RAISE EXCEPTION 'A deletion needs a reason (3 to 300 characters)' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_sale FROM public.sales WHERE id = p_sale_id FOR UPDATE;
  IF NOT FOUND OR v_sale.business_id NOT IN (SELECT public.current_business_ids()) THEN
    RAISE EXCEPTION 'Sale not found' USING ERRCODE = '42501';
  END IF;
  IF NOT public.can_correct_sales(v_sale.business_id, 'delete') THEN
    RAISE EXCEPTION 'Only the Owner, or staff whose role has the "Delete sales" permission, can delete a completed sale' USING ERRCODE = '42501';
  END IF;
  IF COALESCE(v_sale.is_on_hold, false) OR (v_sale.status IS NOT NULL AND v_sale.status <> 'completed') THEN
    RAISE EXCEPTION 'Only a completed sale can be deleted' USING ERRCODE = '22023';
  END IF;
  v_owner := public.is_business_owner(v_sale.business_id);
  SELECT * INTO v_actor FROM public.pos_actor(v_sale.business_id);
  IF NOT FOUND THEN RAISE EXCEPTION 'You are not an active member of this business' USING ERRCODE = '42501'; END IF;

  -- Reverse what is still held per method: money in less earlier refunds.
  FOR r IN
    SELECT method, round(sum(CASE WHEN kind = 'refund' THEN -amount ELSE amount END), 2) AS net
      FROM public.sale_payments WHERE sale_id = v_sale.id GROUP BY method
  LOOP
    CONTINUE WHEN r.net <= 0;
    INSERT INTO public.sale_payments (business_id, sale_id, kind, method, amount, received_by, staff_id, staff_name, shift_id, note)
    VALUES (v_sale.business_id, v_sale.id, 'refund', r.method, r.net, auth.uid(), v_actor.staff_id, v_actor.staff_name,
            v_sale.shift_id, left('Sale deleted: ' || v_reason, 300));
    v_reversed := v_reversed + r.net;
  END LOOP;

  v_old_items := public.sale_items_array(v_sale.items);
  PERFORM public.sale_apply_stock_delta(v_sale.business_id, v_sale.txn_no, v_old_items, '[]'::jsonb);

  SELECT to_jsonb(d) INTO v_debt FROM public.debts d
   WHERE d.business_id = v_sale.business_id AND d.source = 'credit_sale' AND d.source_ref = v_sale.txn_no
   ORDER BY d.created_at DESC LIMIT 1;
  DELETE FROM public.debts WHERE business_id = v_sale.business_id AND source = 'credit_sale' AND source_ref = v_sale.txn_no;

  UPDATE public.sales
     SET status = 'deleted', balance = 0, is_credit = false, deleted_at = now()
   WHERE id = v_sale.id;

  INSERT INTO public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  VALUES (auth.uid(), CASE WHEN v_owner THEN 'owner' ELSE 'staff' END, v_sale.business_id, 'sale.deleted', 'sale', v_sale.id, jsonb_build_object(
    'txn_no', v_sale.txn_no, 'reason', v_reason, 'reversed_payments', v_reversed, 'debt_removed', v_debt,
    'staff_id', v_actor.staff_id, 'staff_name', v_actor.staff_name,
    'before', jsonb_build_object('items', v_old_items, 'subtotal', v_sale.subtotal, 'discount', v_sale.discount, 'total', v_sale.total,
                                 'balance', v_sale.balance, 'amount_paid', v_sale.amount_paid, 'client_name', v_sale.client_name,
                                 'payment_method', v_sale.payment_method, 'refunded_amount', v_sale.refunded_amount)));

  RETURN jsonb_build_object('sale_id', v_sale.id, 'reversed', v_reversed);
END $$;

REVOKE ALL ON FUNCTION public.edit_sale(uuid, jsonb, numeric, uuid, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.delete_sale(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.edit_sale(uuid, jsonb, numeric, uuid, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.delete_sale(uuid, text) TO authenticated;

-- ── 3. Only people who manage staff may change roles ────────────────────────────────────────────────────────────
-- The answer for the caller only (no email parameter), so it is safe to expose; the trigger below and the Staff page
-- use it.
create or replace function public.can_manage_roles(p_business_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select auth.uid() is not null and p_business_id is not null and (
       coalesce(public.is_platform_admin(), false)
    or (p_business_id in (select public.current_business_ids())
        and (public.is_business_owner(p_business_id)
             or coalesce(public.can_manage_staff_as(lower(btrim(coalesce(auth.email(), ''))), p_business_id), false))))
$$;
revoke all on function public.can_manage_roles(uuid) from public, anon;
grant execute on function public.can_manage_roles(uuid) to authenticated, service_role;

create or replace function public.guard_roles_write() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  -- Functions running as their owner (and the service role) check their callers themselves.
  if current_user not in ('authenticated', 'anon') then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'UPDATE' and new.business_id is distinct from old.business_id then
    raise exception 'ROLE_WRITE_FORBIDDEN: A role cannot be moved to another business.' using errcode = '42501';
  end if;
  if public.can_manage_roles(case when tg_op = 'DELETE' then old.business_id else new.business_id end) then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  raise exception 'ROLE_WRITE_FORBIDDEN: Only the Owner or a staff manager can change roles and permissions.'
    using errcode = '42501';
end $$;
revoke all on function public.guard_roles_write() from public, anon, authenticated;

drop trigger if exists guard_roles_write on public.roles;
create trigger guard_roles_write before insert or update or delete on public.roles
  for each row execute function public.guard_roles_write();

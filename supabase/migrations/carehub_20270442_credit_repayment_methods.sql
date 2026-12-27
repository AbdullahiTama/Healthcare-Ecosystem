-- =============================================================================================
-- carehub_20270442_credit_repayment_methods
--
-- WHY: a business can take USSD, mobile money or Moniepoint at the till (carehub_20270431), but when a customer later repays
-- credit the database still takes Cash, Transfer or POS only, so the repayment has to be recorded as something it was not.
--
-- WHAT
--   1. credit_payment_method()    the method a customer's repayment names: Cash, Transfer, POS, or one of the business's own
--                                 methods that is switched on. Anything else is refused.
--   2. debt_payments, account_payments
--                                 method_id points at the business's own method; method keeps its NAME on the day.
--   3. record_sale_payment, record_customer_payment, record_debt_payment, record_account_payment
--                                 accept such a method when the money comes FROM a customer.
--
-- UNCHANGED: every existing row; Cash, Transfer, POS, Cheque and Other; who may record a payment; amounts, balances and
-- request keys; the cash a shift expects (it reads method = 'Cash'). Money paid OUT (supplier payments, debts we owe, refunds,
-- expenses, salaries) still uses the fixed list.
--
-- SECURITY: the four functions keep their owner, grants and access checks; the method is looked up only after the caller is known
-- to belong to the business, and only among that business's methods. The two helpers are not callable by app users.
-- A payment sent again after a lost answer (same request key) still gets its first answer, even if its method was switched off since.
-- ROLLBACK: only while no repayment uses a method of a business's own (method_id is null everywhere in the two tables): drop the
-- triggers, the two functions and method_id, restore the two method checks (20270117, 20270320), and re-create the four functions
-- (20261210, 20270117, 20270320). It must run before a rollback of carehub_20270431.
-- STATUS: APPLIED to production 2026-12-27 (version 20261227144719). Where it is not, repayments offer Cash, Transfer and POS as before.
-- =============================================================================================
begin;

do $$ begin
  if to_regprocedure('public.pos_payment_method_id(uuid, text)') is null then
    raise exception 'The payment methods are missing: apply carehub_20270431 first';
  end if;
end $$;

-- 1. ------------------------------------------------------------------------------------------
-- The name to store: the method's name today, whatever name or letter case an open screen still shows.
create or replace function public.credit_payment_method(p_business_id uuid, p_name text)
returns text language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_method public.pos_payment_methods%rowtype;
begin
  if p_name in ('Cash', 'Transfer', 'POS') then return p_name; end if;
  select m.* into v_method from public.pos_payment_methods m where m.id = public.pos_payment_method_id(p_business_id, btrim(p_name));
  if not found then
    raise exception 'That is not a payment method of this business. Choose another one' using errcode = '22023';
  end if;
  if not v_method.is_active then
    raise exception 'That payment method has been switched off. Choose another one' using errcode = '22023';
  end if;
  return v_method.name;
end $$;

-- 2. ------------------------------------------------------------------------------------------
alter table public.debt_payments add column if not exists method_id uuid references public.pos_payment_methods(id);
alter table public.account_payments add column if not exists method_id uuid references public.pos_payment_methods(id);
create index if not exists debt_payments_method on public.debt_payments (method_id) where method_id is not null;
create index if not exists account_payments_method on public.account_payments (method_id) where method_id is not null;

-- Links the row to the method by name. A name the business never had stays unlinked, and the check below refuses the row.
create or replace function public.credit_payments_link_method()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  new.method_id := case when new.method in ('Cash', 'Transfer', 'POS', 'Cheque', 'Other') then null
                        else public.pos_payment_method_id(new.business_id, new.method) end;
  return new;
end $$;
drop trigger if exists debt_payments_link_method on public.debt_payments;
create trigger debt_payments_link_method before insert on public.debt_payments
  for each row execute function public.credit_payments_link_method();
drop trigger if exists account_payments_link_method on public.account_payments;
create trigger account_payments_link_method before insert on public.account_payments
  for each row execute function public.credit_payments_link_method();

alter table public.debt_payments drop constraint if exists debt_payments_method_check;
alter table public.debt_payments add constraint debt_payments_method_check
  check (method in ('Cash', 'Transfer', 'POS', 'Cheque', 'Other') or (method_id is not null and length(method) between 1 and 40));
alter table public.account_payments drop constraint if exists account_payments_method_check;
alter table public.account_payments add constraint account_payments_method_check
  check (method in ('Cash', 'Transfer', 'POS', 'Cheque', 'Other')
         or (direction = 'receivable' and method_id is not null and length(method) between 1 and 40));
comment on column public.debt_payments.method is
  'Cash, Transfer, POS, Cheque, Other, or the name the business''s own method had when the customer paid (method_id). carehub_20270442.';
comment on column public.account_payments.method is
  'Cash, Transfer, POS, Cheque, Other, or, for a customer''s payment, the name the business''s own method had that day (method_id). carehub_20270442.';

-- 3. ------------------------------------------------------------------------------------------
-- Each condition is replaced in the function as it stands, and the migration stops if one is not found exactly once.
do $$
declare
  v_edits text[][] := array[
    -- a payment on one credit sale: the method is checked once the sale is known to be the caller's
    array['record_sale_payment(uuid, numeric, text)',
          'IF p_method IS NULL OR p_method NOT IN (''Cash'', ''Transfer'', ''POS'') THEN',
          'IF p_method IS NULL THEN'],
    array['record_sale_payment(uuid, numeric, text)',
          'v_paid := least(COALESCE(v_sale.amount_paid, 0), COALESCE(v_sale.total, 0));',
          'p_method := public.credit_payment_method(v_sale.business_id, p_method);
  v_paid := least(COALESCE(v_sale.amount_paid, 0), COALESCE(v_sale.total, 0));'],
    -- a payment on a customer's credit sales, oldest first
    array['record_customer_payment(uuid, uuid[], numeric, text)',
          'if p_method is null or p_method not in (''Cash'', ''Transfer'', ''POS'') then',
          'if p_method is null then'],
    array['record_customer_payment(uuid, uuid[], numeric, text)',
          'if v_amount <= 0 then raise exception ''Amount must be more than zero'' using errcode = ''22023''; end if;',
          'p_method := public.credit_payment_method(p_business_id, p_method);
  if v_amount <= 0 then raise exception ''Amount must be more than zero'' using errcode = ''22023''; end if;'],
    -- a payment on a debt recorded by hand: only one owed to the business
    array['record_debt_payment(uuid, numeric, text, date, text, text)',
          'if v_method not in (''Cash'', ''Transfer'', ''POS'', ''Cheque'', ''Other'') then',
          'if d.direction = ''owes_us'' and v_method not in (''Cash'', ''Transfer'', ''POS'', ''Cheque'', ''Other'') then
    v_method := public.credit_payment_method(d.business_id, v_method);
  elsif v_method not in (''Cash'', ''Transfer'', ''POS'', ''Cheque'', ''Other'') then'],
    -- a payment shared over a customer's account
    array['record_account_payment(uuid, text, text, jsonb, text, date, text, text, text)',
          'IF v_method IS NULL OR v_method NOT IN (''Cash'', ''Transfer'', ''POS'', ''Cheque'', ''Other'') THEN',
          'IF v_method IS NULL OR (p_direction <> ''receivable'' AND v_method NOT IN (''Cash'', ''Transfer'', ''POS'', ''Cheque'', ''Other'')) THEN'],
    array['record_account_payment(uuid, text, text, jsonb, text, date, text, text, text)',
          'v_owner := public.is_business_owner(p_business_id);',
          'IF v_method NOT IN (''Cash'', ''Transfer'', ''POS'', ''Cheque'', ''Other'') THEN
    v_method := public.credit_payment_method(p_business_id, v_method);
  END IF;
  v_owner := public.is_business_owner(p_business_id);'],
    array['record_account_payment(uuid, text, text, jsonb, text, date, text, text, text)',
          'IF v_method NOT IN (''Cash'', ''Transfer'', ''POS'') THEN',
          'IF v_method IN (''Cheque'', ''Other'') AND public.pos_payment_method_id(p_business_id, v_method) IS NULL THEN'],
    array['record_account_payment(uuid, text, text, jsonb, text, date, text, text, text)',
          'Credit sales are paid by Cash, Transfer or POS.',
          'Credit sales are paid by Cash, Transfer, POS or a payment method of your own.']];
  v_fn regprocedure;
  v_def text;
  v_hits integer;
  i integer;
begin
  for i in 1 .. array_length(v_edits, 1) loop
    v_fn := to_regprocedure('public.' || v_edits[i][1]);
    if v_fn is null then raise exception '% is missing: apply the earlier migrations first', v_edits[i][1]; end if;
    v_def := replace(pg_get_functiondef(v_fn), E'\r\n', E'\n');
    continue when position(v_edits[i][3] in v_def) > 0;
    v_hits := (length(v_def) - length(replace(v_def, v_edits[i][2], ''))) / length(v_edits[i][2]);
    if v_hits <> 1 then
      raise exception '% was expected to contain "%" once, found %: review it before applying', v_edits[i][1], v_edits[i][2], v_hits;
    end if;
    execute replace(v_def, v_edits[i][2], v_edits[i][3]);
  end loop;
end $$;

revoke all on function public.credit_payment_method(uuid, text) from public, anon, authenticated;
revoke all on function public.credit_payments_link_method() from public, anon, authenticated;

commit;

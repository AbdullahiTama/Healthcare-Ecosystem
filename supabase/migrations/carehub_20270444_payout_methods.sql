-- =============================================================================================
-- carehub_20270444_payout_methods
--
-- WHY: sales, repayments and refunds can use a business's own payment methods (20270431, 20270442, 20270443), but money it pays
-- out is still Cash, Transfer, POS, Cheque or Other only: expenses, purchases, debts it owes and salaries.
--
-- WHAT
--   1. method_id on expenses, expense_payments, purchase_payments and hr_salary_payments, set by a trigger. The method column keeps
--      the name the method had that day.
--   2. An expense saved with an own method: it must be this business's and switched on.
--   3. record_expense_payment, record_purchase_payment, record_supplier_payment, record_debt_payment (what we owe),
--      record_account_payment (payable), hr_record_salary_payment and hr_mark_payroll_paid take one, checked by
--      credit_payment_method (20270442) after the caller's access and after a request sent again has had its first answer.
--
-- UNCHANGED: every existing row; who may record or see each payment; amounts, balances, dates and request keys; the five fixed
-- methods; the till (none of these payments touch a shift's cash); imported debts, which take the fixed methods.
--
-- SECURITY: every function keeps its owner, grants and checks. The expense trigger explains a refusal only to a member of that
-- business; for anyone else row level security refuses the row, so another business's methods cannot be guessed.
-- ROLLBACK: only while method_id is null in the four tables: drop the triggers, expenses_link_method and method_id, restore the
-- method checks (20270107, 20261212, 20270421, 20270442) and re-create the seven functions from their last migrations.
-- STATUS: APPLIED to production 2026-12-27 (version 20261227161639). Requires carehub_20270442, and 20270107, 20270320, 20270420 and 20270421 (all applied).
-- =============================================================================================
begin;

do $$ begin
  if to_regprocedure('public.credit_payment_method(uuid, text)') is null then
    raise exception 'credit_payment_method is missing: apply carehub_20270442 first';
  end if;
end $$;

-- 1. ------------------------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['expenses', 'expense_payments', 'purchase_payments', 'hr_salary_payments'] loop
    execute format('alter table public.%I add column if not exists method_id uuid references public.pos_payment_methods(id)', t);
    execute format('create index if not exists %I on public.%I (method_id) where method_id is not null', t || '_method', t);
    if t <> 'expenses' then
      execute format('drop trigger if exists %I on public.%I', t || '_link_method', t);
      execute format('create trigger %I before insert on public.%I for each row execute function public.credit_payments_link_method()', t || '_link_method', t);
      execute format('alter table public.%I drop constraint if exists %I', t, t || '_method_check');
      execute format('alter table public.%I add constraint %I check (method in (''Cash'', ''Transfer'', ''POS'', ''Cheque'', ''Other'')
        or (method_id is not null and length(method) between 1 and 40))', t, t || '_method_check');
    end if;
    execute format('comment on column public.%I.method_id is ''The business''''s own payment method, null for a fixed one. Set by a trigger. carehub_20270444.''', t);
  end loop;
end $$;

alter table public.account_payments drop constraint if exists account_payments_method_check;
alter table public.account_payments add constraint account_payments_method_check
  check (method in ('Cash', 'Transfer', 'POS', 'Cheque', 'Other') or (method_id is not null and length(method) between 1 and 40));
comment on column public.account_payments.method is
  'Cash, Transfer, POS, Cheque, Other, or the name the business''s own method had that day (method_id). carehub_20270444.';

-- 2. ------------------------------------------------------------------------------------------
create or replace function public.expenses_link_method()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'UPDATE' and new.payment_method is not distinct from old.payment_method and new.business_id is not distinct from old.business_id then
    new.method_id := old.method_id;
    return new;
  end if;
  new.method_id := null;
  if new.payment_method is null or new.payment_method in ('Cash', 'Transfer', 'POS', 'Cheque', 'Other') then return new; end if;
  -- A member is told what is wrong. A restored expense (no caller) keeps its method, switched off since or not.
  if new.business_id in (select public.current_business_ids()) then
    new.payment_method := public.credit_payment_method(new.business_id, new.payment_method);
  end if;
  new.method_id := public.pos_payment_method_id(new.business_id, new.payment_method);
  return new;
end $$;
revoke all on function public.expenses_link_method() from public, anon, authenticated;
drop trigger if exists expenses_link_method on public.expenses;
create trigger expenses_link_method before insert or update on public.expenses for each row execute function public.expenses_link_method();
alter table public.expenses drop constraint if exists expenses_payment_method_valid;
alter table public.expenses add constraint expenses_payment_method_valid
  check (payment_method is null or payment_method in ('Cash', 'Transfer', 'POS', 'Cheque', 'Other')
         or (method_id is not null and length(payment_method) between 1 and 40));

-- 3. ------------------------------------------------------------------------------------------
-- Each fragment is replaced in the function as it stands, and the migration stops if one is not found exactly once.
do $$
declare
  c_expense  constant text := 'record_expense_payment(uuid, numeric, text, date, text, text)';
  c_purchase constant text := 'record_purchase_payment(uuid, numeric, text, date, text, text, text, text)';
  c_supplier constant text := 'record_supplier_payment(uuid, text, numeric, text, date, text, text)';
  c_debt     constant text := 'record_debt_payment(uuid, numeric, text, date, text, text)';
  c_account  constant text := 'record_account_payment(uuid, text, text, jsonb, text, date, text, text, text)';
  c_salary   constant text := 'hr_record_salary_payment(uuid, uuid, bigint, date, text, text, text, text, text, text, uuid, text)';
  c_payroll  constant text := 'hr_mark_payroll_paid(uuid, text, text)';
  v_edits text[][] := array[
    array[c_expense,
          'if v_method not in (''Cash'', ''Transfer'', ''POS'', ''Cheque'', ''Other'') then
    raise exception ''Choose how it was paid: Cash, Transfer, POS, Cheque or Other.'' using errcode = ''22023'';',
          'if v_method not in (''Cash'', ''Transfer'', ''POS'', ''Cheque'', ''Other'') then
    v_method := public.credit_payment_method(e.business_id, v_method);'],
    array[c_purchase,
          'IF coalesce(p_method, '''') NOT IN (''Cash'', ''Transfer'', ''POS'', ''Cheque'', ''Other'') THEN
    RAISE EXCEPTION ''Choose how the supplier was paid.'' USING ERRCODE = ''22023'';
  END IF;',
          'IF coalesce(btrim(p_method), '''') = '''' THEN
    RAISE EXCEPTION ''Choose how the supplier was paid.'' USING ERRCODE = ''22023'';
  ELSIF p_method NOT IN (''Cash'', ''Transfer'', ''POS'', ''Cheque'', ''Other'') THEN
    p_method := public.credit_payment_method(p.business_id, p_method);
  END IF;'],
    array[c_supplier,
          'if v_method not in (''Cash'', ''Transfer'', ''POS'', ''Cheque'', ''Other'') then
    raise exception ''Choose how the supplier was paid.'' using errcode = ''22023'';',
          'if v_method not in (''Cash'', ''Transfer'', ''POS'', ''Cheque'', ''Other'') then
    v_method := public.credit_payment_method(p_business_id, v_method);'],
    array[c_debt,
          'if d.direction = ''owes_us'' and v_method not in (''Cash'', ''Transfer'', ''POS'', ''Cheque'', ''Other'') then
    v_method := public.credit_payment_method(d.business_id, v_method);
  elsif v_method not in (''Cash'', ''Transfer'', ''POS'', ''Cheque'', ''Other'') then
    raise exception ''Choose how it was paid: Cash, Transfer, POS, Cheque or Other.'' using errcode = ''22023'';
  end if;',
          'if v_method not in (''Cash'', ''Transfer'', ''POS'', ''Cheque'', ''Other'') then
    v_method := public.credit_payment_method(d.business_id, v_method);
  end if;'],
    array[c_account,
          'IF v_method IS NULL OR (p_direction <> ''receivable'' AND v_method NOT IN (''Cash'', ''Transfer'', ''POS'', ''Cheque'', ''Other'')) THEN',
          'IF v_method IS NULL THEN'],
    array[c_salary,
          'IF coalesce(p_method, '''') NOT IN (''Transfer'', ''Cash'', ''Cheque'', ''POS'', ''Other'') THEN
    RAISE EXCEPTION ''Choose how it was paid'' USING ERRCODE = ''22023'';
  END IF;',
          'IF coalesce(btrim(p_method), '''') = '''' THEN
    RAISE EXCEPTION ''Choose how it was paid'' USING ERRCODE = ''22023'';
  ELSIF p_method NOT IN (''Transfer'', ''Cash'', ''Cheque'', ''POS'', ''Other'') THEN
    p_method := public.credit_payment_method(p_business, p_method);
  END IF;'],
    array[c_payroll,
          'IF coalesce(p_method, '''') NOT IN (''Transfer'', ''Cash'', ''Cheque'', ''POS'', ''Other'') THEN
    RAISE EXCEPTION ''Choose how the payroll was paid'' USING ERRCODE = ''22023'';
  END IF;',
          'IF coalesce(btrim(p_method), '''') = '''' THEN
    RAISE EXCEPTION ''Choose how the payroll was paid'' USING ERRCODE = ''22023'';
  ELSIF p_method NOT IN (''Transfer'', ''Cash'', ''Cheque'', ''POS'', ''Other'') THEN
    p_method := public.credit_payment_method(p.business_id, p_method);
  END IF;']];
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

commit;

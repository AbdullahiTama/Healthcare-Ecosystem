// Shared by the sale payment tests (correctSalePayment, posPaymentMethods): the sales fixture taken on to
// carehub_20270431 in production order, with the live readers those migrations change in place.
import fs from 'node:fs'
import { expectError, db, applyMigrations, migrationPath } from './_harness.mjs'
import './_salesFixture.mjs'

// ---- live-shaped pieces the migrations rely on ----------------------------------------------------------------
await db.exec(`
  ALTER TABLE public.products ADD COLUMN IF NOT EXISTS cost_price numeric, ADD COLUMN IF NOT EXISTS price numeric,
    ADD COLUMN IF NOT EXISTS wholesale_price numeric;
  ALTER TABLE public.roles ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now();
  CREATE OR REPLACE FUNCTION public.can_view_cost_price(p_business_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$ SELECT public.is_business_owner(p_business_id) $$;
  GRANT EXECUTE ON FUNCTION public.can_view_cost_price(uuid) TO authenticated;
  -- Live can_edit_prices rule (carehub_20270221): owner level, or a custom role with canEditPrice.
  CREATE OR REPLACE FUNCTION public.can_edit_prices(p_business_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT public.is_platform_admin() OR public.is_business_owner(p_business_id) OR EXISTS (
      SELECT 1 FROM staff s JOIN roles r ON r.business_id = s.business_id AND r.name = s.role
       WHERE s.business_id = p_business_id AND s.status = 'active' AND lower(s.email) = lower(auth.email())
         AND (r.permissions ->> 'canEditPrice') = 'true') $$;
  GRANT EXECUTE ON FUNCTION public.can_edit_prices(uuid) TO authenticated;
  CREATE OR REPLACE FUNCTION public.can_manage_staff_as(p_email text, p_business_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT EXISTS (SELECT 1 FROM businesses b WHERE b.id = p_business_id AND lower(b.email) = lower(trim(p_email))) $$;
  -- Customers (live columns used here).
  CREATE TABLE public.clients (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid, full_name text, phone text);
  ALTER TABLE public.clients ENABLE ROW LEVEL SECURITY;
  CREATE POLICY "clients of own business" ON public.clients FOR ALL
    USING (business_id IN (SELECT current_business_ids())) WITH CHECK (business_id IN (SELECT current_business_ids()));
  GRANT ALL ON public.clients TO authenticated;
  -- What get_receivable_activity reads besides sales, debts and sale_payments (carehub_20270117 / 20270320 shapes).
  CREATE TABLE public.debt_payments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), debt_id uuid, kind text, method text,
    amount numeric, created_at timestamptz DEFAULT now(), paid_on date, staff_name text, note text, balance_after numeric,
    allocation_id uuid);
  CREATE TABLE public.account_payments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid, direction text,
    allocations jsonb NOT NULL DEFAULT '[]', reference text);
  -- get_debt_payment_dates also covers supplier debts.
  CREATE TABLE public.purchase_payments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid, purchase_id uuid, kind text, amount numeric,
    paid_on date, created_at timestamptz DEFAULT now());
  GRANT SELECT ON public.debt_payments, public.account_payments, public.purchase_payments TO authenticated;
`)
await applyMigrations(['carehub_20270226_sale_costs.sql', 'carehub_20270301_refund_returns_stock.sql',
  'carehub_20270318_sales_correction_permissions.sql', 'carehub_20270319_refund_return_conditions.sql'], { rerun: false })

// The live readers this migration changes in place, exactly as their migrations define them.
const grab = (file, start, end) => {
  const src = fs.readFileSync(migrationPath(file), 'utf8')
  const i = src.indexOf(start)
  const j = src.indexOf(end, i)
  if (i < 0 || j < 0) throw new Error(`could not find ${start} in ${file}`)
  return src.slice(i, j + end.length)
}
await db.exec(grab('carehub_20270108_staff_activity_expense_status.sql', 'CREATE OR REPLACE FUNCTION public.staff_activity(', '\nEND $$;'))
await db.exec(grab('carehub_20270320_account_payments.sql', 'CREATE OR REPLACE FUNCTION public.receivable_account_key(', '\n$$;'))
await db.exec(grab('carehub_20270320_account_payments.sql', 'CREATE OR REPLACE FUNCTION public.get_receivable_activity(', '\n$$;'))
await db.exec(grab('carehub_20270320_account_payments.sql', 'CREATE OR REPLACE FUNCTION public.get_receivable_accounts(', '\n$$;'))
await db.exec(grab('carehub_20270412_purchase_expiry_and_payment_filters.sql', 'CREATE OR REPLACE FUNCTION public.get_debt_payment_dates(', '\n$$;'))
await db.exec(`
  GRANT EXECUTE ON FUNCTION public.get_receivable_accounts(uuid) TO authenticated;
  REVOKE ALL ON FUNCTION public.staff_activity(uuid, timestamptz, timestamptz, integer) FROM PUBLIC, anon;
  GRANT EXECUTE ON FUNCTION public.staff_activity(uuid, timestamptz, timestamptz, integer) TO authenticated;
  REVOKE ALL ON FUNCTION public.get_receivable_activity(uuid, text) FROM PUBLIC, anon;
  GRANT EXECUTE ON FUNCTION public.get_receivable_activity(uuid, text) TO authenticated;
  GRANT EXECUTE ON FUNCTION public.receivable_account_key(uuid, text) TO authenticated;
`)
// Production order: carehub_20270408_sale_recipient_details (applied 2026-12-18) comes first. Its self-check needs the
// live grants on sales (no table-wide UPDATE for authenticated, nothing for anon; carehub_20270101).
await db.exec(`REVOKE UPDATE ON public.sales FROM authenticated; REVOKE ALL ON public.sales FROM anon`)
await applyMigrations(['carehub_20270408_sale_recipient_details.sql'], { rerun: false })
// Refused, with the reason, where the method-correction model is missing.
await expectError('the migration refuses to run before carehub_20270411',
  () => db.exec(fs.readFileSync(migrationPath('carehub_20270429_correct_sale_payment.sql'), 'utf8')), '20270411')
await applyMigrations(['carehub_20270411_sale_payment_method_corrections.sql'], { rerun: false })
await applyMigrations(['carehub_20270429_correct_sale_payment.sql'])
// The till's own payment methods change three conditions of the correction and the split: everything below still holds.
await applyMigrations(['carehub_20270431_pos_payment_methods.sql'])

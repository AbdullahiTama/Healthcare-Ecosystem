// @vitest-environment node
// carehub_20270412_purchase_expiry_and_payment_filters on PGlite, on top of the debts database as live after
// carehub_20270117 (debtsFixture), plus the live stock tables the triggers read (products, stock_batches,
// stock_movements with qty_before) and purchase_effective_date (carehub_20261229).
//
// What it proves:
//   1. a purchase receipt with a batch expiry sets the product's expiry (none before, or no stock before: the batch's
//      date; stock on hand: the earlier date); services, receipts without an expiry and other movements change
//      nothing; a batch expiry corrected later moves the product when it still shows the old date; the backfill
//      fills only products without an expiry;
//   2. get_purchases_page / get_purchase_totals filter by payment status (paid, partial, unpaid) and are unchanged
//      without it; an unknown status is refused; another business is refused;
//   3. get_debt_payment_dates gives each debt the latest and first dates it was paid, from the ledger it belongs to
//      (hand-recorded, purchase, credit sale); refunds and corrections are not payments; RLS hides other businesses.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { BIZ, OTHER, OWNER, STRANGER, UID, D, P, S, createDebtsDb, read } from '../debts/debtsFixture'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const MIGRATION = read('carehub_20270412_purchase_expiry_and_payment_filters.sql')
const PR = (n) => '90000000-0000-4000-8000-00000000000' + n
const B = (n) => '80000000-0000-4000-8000-00000000000' + n
let db

async function as(email, sql) {
  await db.exec('begin')
  try {
    if (email) await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ sub: UID[email], email, role: 'authenticated' })])
    await db.exec(`set local role ${email ? 'authenticated' : 'anon'}`)
    return { rows: (await db.query(sql)).rows }
  } catch (e) {
    return { error: e.message }
  } finally {
    await db.exec('rollback')
  }
}
// Runs as the table owner inside a rolled-back block, then reads the products.
async function inBlock(sql, read) {
  await db.exec('begin')
  try {
    await db.exec(sql)
    return (await db.query(read)).rows
  } finally {
    await db.exec('rollback')
  }
}
const expiryOf = (id) => `select to_char(expiry_date, 'YYYY-MM-DD') e from products where id = '${id}'`
// One movement of 5 units received into `product` from `batch`, with `qtyBefore` units in stock before it.
const receipt = (product, batch, qtyBefore, type = 'purchase_receipt') =>
  `insert into stock_movements (business_id, product_id, batch_id, movement_type, quantity, qty_before, qty_after)
   values ('${BIZ}', '${product}', ${batch ? `'${batch}'` : 'null'}, '${type}', 5, ${qtyBefore}, ${qtyBefore} + 5);`

beforeAll(async () => {
  db = await createDebtsDb()
  await db.exec(`
    -- The live stock tables, as far as the triggers read them.
    create table products (id uuid primary key, business_id uuid, name text, category text, stock integer default 0, expiry_date date);
    create table stock_batches (id uuid primary key default gen_random_uuid(), business_id uuid, product_id uuid, batch_number text,
      quantity integer default 0, expiry_date date);
    create table stock_movements (id uuid primary key default gen_random_uuid(), business_id uuid, product_id uuid, batch_id uuid,
      movement_type text, quantity integer, qty_before integer, qty_after integer, created_at timestamptz default now());
    insert into products (id, business_id, name, category, stock, expiry_date) values
      ('${PR(1)}', '${BIZ}', 'Paracetamol', 'Medicines', 10, null),
      ('${PR(2)}', '${BIZ}', 'Amoxicillin', 'Medicines', 10, '2027-03-01'),
      ('${PR(3)}', '${BIZ}', 'Consultation', 'Services', 0, null),
      ('${PR(4)}', '${BIZ}', 'ORS', 'Medicines', 0, '2026-01-01'),
      ('${PR(5)}', '${BIZ}', 'Vitamin C', 'Medicines', 5, '2028-01-01');
    insert into stock_batches (id, business_id, product_id, batch_number, expiry_date) values
      ('${B(1)}', '${BIZ}', '${PR(1)}', 'A1', '2027-06-30'),
      ('${B(2)}', '${BIZ}', '${PR(2)}', 'B1', '2028-05-31'),
      ('${B(3)}', '${BIZ}', '${PR(2)}', 'B2', '2027-01-31'),
      ('${B(4)}', '${BIZ}', '${PR(3)}', null, '2027-01-31'),
      ('${B(5)}', '${BIZ}', '${PR(4)}', 'O1', '2028-02-29'),
      ('${B(6)}', '${BIZ}', '${PR(1)}', 'A0', null),
      ('${B(7)}', '${BIZ}', '${PR(5)}', 'V1', '2027-09-30');
    -- Product 1 was received from batch A1 before the migration (the backfill fills it); product 5 already has an
    -- expiry, so the backfill leaves it.
    insert into stock_movements (business_id, product_id, batch_id, movement_type, quantity, qty_before, qty_after, created_at) values
      ('${BIZ}', '${PR(1)}', '${B(1)}', 'purchase_receipt', 10, 0, 10, '2026-12-01'),
      ('${BIZ}', '${PR(5)}', '${B(7)}', 'purchase_receipt', 5, 0, 5, '2026-12-01');

    -- purchase_payments as live since carehub_20261229: correction rows (a negative amount) are allowed.
    alter table purchase_payments drop constraint if exists purchase_payments_kind_check;
    alter table purchase_payments add constraint purchase_payments_kind_check check (kind in ('payment', 'at_purchase', 'before_history', 'correction'));
    alter table purchase_payments drop constraint if exists purchase_payments_amount_check;
    alter table purchase_payments add constraint purchase_payments_amount_check check (amount > 0 or (kind = 'correction' and amount <> 0));
    -- Supabase's auth.role(), which the purchase functions check.
    create function auth.role() returns text language sql stable as $$ select nullif(current_setting('request.jwt.claims', true),'')::jsonb ->> 'role' $$;
    grant execute on function auth.role() to anon, authenticated, service_role;
    -- carehub_20261229: the date a purchase belongs to, and the purchases columns get_purchases_page returns.
    create or replace function public.purchase_effective_date(p_supply_date text, p_created_at timestamp)
    returns date language sql stable set search_path to 'public', 'pg_temp' as $$
      select case when p_supply_date ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' then p_supply_date::date
                  else p_created_at::date end $$;
    alter table purchases add column if not exists cost_price numeric, add column if not exists expiry date,
      add column if not exists batch text, add column if not exists edited_at timestamptz, add column if not exists edit_count integer default 0;
    insert into purchases (business_id, supplier_name, product_name, total_cost, amount_paid, balance, status, created_at) values
      ('${OTHER}', 'Elsewhere', 'X', 100, 0, 100, 'pending', '2026-03-01');
  `)
  await db.exec(MIGRATION)
  await db.exec(MIGRATION) // re-runs cleanly
})

describe('1. expiry from purchases reaches the product', () => {
  it('backfill: a product without an expiry takes its latest purchase batch expiry; one with an expiry keeps it', async () => {
    expect((await db.query(expiryOf(PR(1)))).rows[0].e).toBe('2027-06-30')
    expect((await db.query(expiryOf(PR(5)))).rows[0].e).toBe('2028-01-01')
  })

  it('stock on hand: the earlier date stays; a sooner batch replaces a later one', async () => {
    expect((await inBlock(receipt(PR(2), B(2), 10), expiryOf(PR(2))))[0].e).toBe('2027-03-01')
    expect((await inBlock(receipt(PR(2), B(3), 10), expiryOf(PR(2))))[0].e).toBe('2027-01-31')
  })

  it('no stock before the receipt: the new batch replaces an old (even expired) date', async () => {
    expect((await inBlock(receipt(PR(4), B(5), 0), expiryOf(PR(4))))[0].e).toBe('2028-02-29')
  })

  it('no expiry on the product: the batch date', async () => {
    const rows = await inBlock(`update products set expiry_date = null where id = '${PR(1)}'; ${receipt(PR(1), B(1), 10)}`, expiryOf(PR(1)))
    expect(rows[0].e).toBe('2027-06-30')
  })

  it('services, batches without an expiry, other movement types and receipts without a batch change nothing', async () => {
    expect((await inBlock(receipt(PR(3), B(4), 0), expiryOf(PR(3))))[0].e).toBeNull()
    expect((await inBlock(receipt(PR(1), B(6), 0), expiryOf(PR(1))))[0].e).toBe('2027-06-30')
    expect((await inBlock(receipt(PR(4), B(5), 0, 'adjustment'), expiryOf(PR(4))))[0].e).toBe('2026-01-01')
    expect((await inBlock(receipt(PR(4), null, 0), expiryOf(PR(4))))[0].e).toBe('2026-01-01')
  })

  it('a batch expiry corrected later moves the product only when it shows the old date', async () => {
    expect((await inBlock(`update stock_batches set expiry_date = '2027-08-31' where id = '${B(1)}'`, expiryOf(PR(1))))[0].e).toBe('2027-08-31')
    // Product 2 shows 2027-03-01, not batch B2's date: a correction of B2 leaves it.
    expect((await inBlock(`update stock_batches set expiry_date = '2029-01-31' where id = '${B(3)}'`, expiryOf(PR(2))))[0].e).toBe('2027-03-01')
  })

  it('the trigger functions cannot be called by API roles', async () => {
    const { rows } = await as(OWNER, `select has_function_privilege('authenticated', 'public.sync_product_expiry_from_receipt()', 'execute') a,
      has_function_privilege('authenticated', 'public.sync_product_expiry_from_batch_edit()', 'execute') b`)
    expect(rows[0]).toEqual({ a: false, b: false })
  })
})

describe('2. purchases by payment status', () => {
  // Fixture purchases of BIZ: P1 unpaid (10,000 owed), P2 partial (1,000 paid, 3,000 owed), P3 paid (2,000).
  const page = (status) => `select id from get_purchases_page('${BIZ}', p_offset => 0, p_limit => 50${status === undefined ? '' : `, p_payment_status => '${status}'`}) order by id`
  const totals = (status) => `select purchase_count::int n, total_paid::float8 paid, total_owed::float8 owed, total_amount::float8 amount
    from get_purchase_totals('${BIZ}'${status === undefined ? '' : `, p_payment_status => '${status}'`})`

  it('each status lists its purchases, and the totals describe the same purchases', async () => {
    expect((await as(OWNER, page('unpaid'))).rows.map((r) => r.id)).toEqual([P(1)])
    expect((await as(OWNER, page('partial'))).rows.map((r) => r.id)).toEqual([P(2)])
    expect((await as(OWNER, page('paid'))).rows.map((r) => r.id)).toEqual([P(3)])
    expect((await as(OWNER, totals('partial'))).rows[0]).toEqual({ n: 1, paid: 1000, owed: 3000, amount: 4000 })
    expect((await as(OWNER, totals('unpaid'))).rows[0]).toEqual({ n: 1, paid: 0, owed: 10000, amount: 10000 })
  })

  it('without a status (or an empty one) every purchase, as before', async () => {
    expect((await as(OWNER, page())).rows).toHaveLength(3)
    expect((await as(OWNER, page(''))).rows).toHaveLength(3)
    expect((await as(OWNER, totals())).rows[0]).toEqual({ n: 3, paid: 3000, owed: 13000, amount: 16000 })
  })

  it('an unknown status is refused; another business and anon are refused', async () => {
    expect((await as(OWNER, page('settled'))).error).toMatch(/Unknown payment status/)
    expect((await as(STRANGER, page('paid'))).error).toMatch(/Not authorized/)
    expect((await as(null, page('paid'))).error).toMatch(/permission denied/)
  })

  it('only the new signatures exist (an old client is answered by the defaults)', async () => {
    const { rows } = await as(OWNER, `select count(*)::int n from pg_proc where proname in ('get_purchases_page', 'get_purchase_totals')`)
    expect(rows[0].n).toBe(2)
  })
})

describe('3. when each debt was paid', () => {
  const dates = `select debt_id, to_char(last_paid_on, 'YYYY-MM-DD') last, to_char(first_paid_on, 'YYYY-MM-DD') first, payment_count n
    from get_debt_payment_dates(array['${BIZ}', '${OTHER}']::uuid[])`
  const setup = `
    delete from debt_payments; delete from purchase_payments; delete from sale_payments;
    -- D1 (hand-recorded): paid when recorded and again later.
    insert into debt_payments (business_id, debt_id, amount, method, kind, paid_on, balance_after) values
      ('${BIZ}', '${D(1)}', 500, 'Cash', 'at_recording', '2026-03-01', 4500),
      ('${BIZ}', '${D(1)}', 500, 'Cash', 'payment', '2026-04-10', 4000);
    -- D4 (purchase P1): two payments and a correction, which is not a payment.
    insert into purchase_payments (business_id, purchase_id, supplier_name, amount, method, kind, paid_on, balance_after) values
      ('${BIZ}', '${P(1)}', 'Emzor Ltd', 2000, 'Transfer', 'payment', '2026-02-01', 8000),
      ('${BIZ}', '${P(1)}', 'Emzor Ltd', 1000, 'Transfer', 'payment', '2026-05-15', 7000),
      ('${BIZ}', '${P(1)}', 'Emzor Ltd', -500, 'Transfer', 'correction', '2026-06-01', 7500);
    -- D3 (credit sale TXN-1): a deposit at the till, a collection, and a refund (not a payment). 23:30 UTC on
    -- 2026-04-30 is 1 May in Lagos.
    insert into sale_payments (business_id, sale_id, kind, method, amount, received_at) values
      ('${BIZ}', '${S(1)}', 'sale', 'Cash', 1000, '2026-03-02 10:00+00'),
      ('${BIZ}', '${S(1)}', 'collection', 'Cash', 500, '2026-04-30 23:30+00'),
      ('${BIZ}', '${S(1)}', 'refund', 'Cash', 200, '2026-06-01 10:00+00');`

  it('each debt gets its latest and first payment dates from its own ledger', async () => {
    await db.exec('begin')
    try {
      await db.exec(setup)
      await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ sub: UID[OWNER], email: OWNER, role: 'authenticated' })])
      await db.exec('set local role authenticated')
      const rows = Object.fromEntries((await db.query(dates)).rows.map((r) => [r.debt_id, r]))
      expect(rows[D(1)]).toMatchObject({ last: '2026-04-10', first: '2026-03-01', n: 2 })
      expect(rows[D(4)]).toMatchObject({ last: '2026-05-15', first: '2026-02-01', n: 2 })
      expect(rows[D(3)]).toMatchObject({ last: '2026-05-01', first: '2026-03-02', n: 2 })
      // An unpaid debt has no row; another business's debt (D9) is hidden by RLS.
      expect(rows[D(2)]).toBeUndefined()
      expect(rows[D(9)]).toBeUndefined()
    } finally {
      await db.exec('rollback')
    }
  })

  it('anon cannot call it; another business sees nothing of this one', async () => {
    expect((await as(null, dates)).error).toMatch(/permission denied/)
    const { rows } = await as(STRANGER, `select count(*)::int n from get_debt_payment_dates(array['${BIZ}']::uuid[])`)
    expect(rows[0].n).toBe(0)
  })
})

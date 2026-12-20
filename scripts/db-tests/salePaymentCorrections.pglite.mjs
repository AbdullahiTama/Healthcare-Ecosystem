// Complete sale editing with payment-method corrections (carehub_20270411_sale_payment_method_corrections):
// each payment's method is corrected by an append-only correction row (sale_payments is never rewritten, amounts
// never change), sale_payment_lines resolves the effective method for every reader, edit_sale edits products,
// discount, customer, notes and methods in one audited transaction, shifts close on effective cash and a correction
// after the close is a post-close adjustment, and every permission and tenant boundary still holds.
// See _harness.mjs for scope and limits.
//   node scripts/db-tests/salePaymentCorrections.pglite.mjs
import fs from 'node:fs'
import { ok, expectError, finish, as, sup, db, applyMigrations, migrationPath } from './_harness.mjs'
import { S, prodA, prodB, stock, line, enc, mk, sale, net, audits } from './_salesFixture.mjs'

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
  GRANT SELECT ON public.debt_payments, public.account_payments TO authenticated;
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
await db.exec(`
  REVOKE ALL ON FUNCTION public.staff_activity(uuid, timestamptz, timestamptz, integer) FROM PUBLIC, anon;
  GRANT EXECUTE ON FUNCTION public.staff_activity(uuid, timestamptz, timestamptz, integer) TO authenticated;
  REVOKE ALL ON FUNCTION public.get_receivable_activity(uuid, text) FROM PUBLIC, anon;
  GRANT EXECUTE ON FUNCTION public.get_receivable_activity(uuid, text) TO authenticated;
  GRANT EXECUTE ON FUNCTION public.receivable_account_key(uuid, text) TO authenticated;
`)
const activityBefore = (await sup(`select pg_get_functiondef('public.staff_activity(uuid, timestamptz, timestamptz, integer)'::regprocedure) d`)).rows[0].d

// Production order: carehub_20270408_sale_recipient_details (applied 2026-12-18) comes first. Its self-check needs the
// live grants on sales (no table-wide UPDATE for authenticated, nothing for anon; carehub_20270101).
await db.exec(`REVOKE UPDATE ON public.sales FROM authenticated; REVOKE ALL ON public.sales FROM anon`)
await applyMigrations(['carehub_20270408_sale_recipient_details.sql'], { rerun: false })
await applyMigrations(['carehub_20270411_sale_payment_method_corrections.sql'])

// ---- fixture: prices, a cashier role, customers, an open shift --------------------------------------------------
await sup(`update products set price = 1000, wholesale_price = 900 where id = $1`, [prodA])
await sup(`update products set price = 500 where id = $1`, [prodB])
const repRole = (await sup(`insert into roles (business_id, name, permissions) values ($1, 'Sales Rep', $2) returning id`,
  [S.A, JSON.stringify({ nav: ['pos'], canEditSales: false, canEditPrice: false })])).rows[0].id
const setPerms = (perms) => sup(`update roles set permissions = permissions || $2::jsonb where id = $1`, [repRole, JSON.stringify(perms)])
const clientA1 = (await sup(`insert into clients (business_id, full_name, phone) values ($1, 'Bisi Ade', '08030000001') returning id`, [S.A])).rows[0].id
const clientA2 = (await sup(`insert into clients (business_id, full_name, phone) values ($1, 'Chidi Obi', '08030000002') returning id`, [S.A])).rows[0].id
const clientB1 = (await sup(`insert into clients (business_id, full_name) values ($1, 'Other Shop Customer') returning id`, [S.B])).rows[0].id

const shift1 = (await as('repA1', `select public.open_pos_shift($1, 1000) id`, [S.A])).rows[0].id

let seq = 0
const ring = (cols, who = 'repA1') => mk(who, { txn: 'PC-' + (++seq), ...cols })
const itemsOf = (id) => sup(`select public.sale_items_array(items) a from sales where id = $1`, [id]).then((r) => r.rows[0].a)
const pays = (id) => sup(`select * from sale_payments where sale_id = $1 order by received_at, method, id`, [id]).then((r) => r.rows)
const lines = (id) => sup(`select * from sale_payment_lines where sale_id = $1 order by received_at, id, allocation`, [id]).then((r) => r.rows)
const corrections = (id) => sup(`select * from sale_payment_method_corrections where sale_id = $1 order by created_at, payment_id, seq`, [id]).then((r) => r.rows)
const allCorrections = () => sup(`select count(*)::int n from sale_payment_method_corrections`).then((r) => r.rows[0].n)
const moves = (txn) => sup(`select count(*)::int n from stock_movements where reason like '%' || $1 || '%' or source_id = $1`, [txn]).then((r) => r.rows[0].n)
const edit = (who, id, o = {}) => as(who, `select public.edit_sale($1, $2::jsonb, $3, $4, $5, $6, $7::jsonb, $8) r`,
  [id, JSON.stringify(o.items), o.discount ?? 0, o.clientId ?? null, o.client ?? 'Walk-in', o.reason ?? 'Customer paid by transfer',
    o.methods === undefined ? null : JSON.stringify(o.methods), o.notes ?? null]).then((r) => r.rows[0].r)
const money = (x) => Number(x)
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b)
// An allocation as [[method, amount], ...] (jsonb orders object keys its own way).
const alloc = (a) => (a || []).map((x) => [x.method, money(x.amount)])

// =================================================================================================================
// D. Payment method corrections
// =================================================================================================================
// D1. Cash sale (cash tendered 2,000 on a 1,500 sale) corrected to Transfer: a method-only correction.
const s1 = await ring({ total: 1500, method: 'Cash', paid: 2000, items: enc([line(prodA, 'Paracetamol', 1000, 1), line(prodB, 'Amoxil', 500, 1)]) })
const s1Before = await sale(s1)
const [p1] = await pays(s1)
ok('D1 setup: the till recorded one Cash payment of the money received (1,500), in the open shift',
  p1 && p1.method === 'Cash' && money(p1.amount) === 1500 && p1.shift_id === shift1, JSON.stringify(p1))
const stockA0 = await stock(prodA), stockB0 = await stock(prodB), moves0 = await moves(s1Before.txn_no)
const audits0 = (await audits(s1)).length
let r = await edit('a', s1, { items: await itemsOf(s1), methods: [{ payment_id: p1.id, method: 'Transfer', expected: 'Cash' }] })
ok('D1 the edit succeeds and reports one correction', r.unchanged === false && r.corrections.length === 1
  && r.corrections[0].from === 'Cash' && r.corrections[0].to === 'Transfer', JSON.stringify(r))
let p = await pays(s1)
ok('D1 the payment row itself is untouched (still Cash 1,500, one row)', p.length === 1 && p[0].method === 'Cash' && money(p[0].amount) === 1500
  && p[0].id === p1.id, JSON.stringify(p))
let c = await corrections(s1)
ok('D1 one correction row: seq 1, Cash -> Transfer, amount kept, reason, owner, linked to the audit row and the shift',
  c.length === 1 && c[0].seq === 1 && c[0].from_method === 'Cash' && c[0].to_method === 'Transfer' && money(c[0].payment_amount) === 1500
  && c[0].original_method === 'Cash' && c[0].payment_kind === 'sale' && c[0].reason === 'Customer paid by transfer' && c[0].actor_type === 'owner'
  && c[0].audit_id === r.audit_id && c[0].shift_id === shift1 && c[0].after_shift_close === false && c[0].corrected_by
  && sameJson(alloc(c[0].to_allocations), [['Transfer', 1500]]) && sameJson(alloc(c[0].from_allocations), [['Cash', 1500]]), JSON.stringify(c))
ok('D1 the shift\'s expected cash drops by exactly the payment (cash_delta -1,500)', money(c[0].cash_delta) === -1500)
let l = await lines(s1)
ok('D1 sale_payment_lines shows the effective method, the original and that it was corrected',
  l.length === 1 && l[0].method === 'Transfer' && money(l[0].amount) === 1500 && l[0].original_method === 'Cash' && l[0].method_corrected === true
  && l[0].correction_id === c[0].id && money(l[0].payment_amount) === 1500 && l[0].allocations === 1, JSON.stringify(l))
let sa = await sale(s1)
ok('D1 the sale\'s summary follows: Transfer, no split, money received 1,500 (not the cash tendered)',
  sa.payment_method === 'Transfer' && sa.payment_split === null && money(sa.amount_paid) === 1500, JSON.stringify(sa))
ok('D1 a method-only correction changes no money, revenue or stock',
  money(sa.total) === 1500 && money(sa.subtotal) === 1500 && money(sa.balance) === 0 && sa.items === s1Before.items
  && (await stock(prodA)) === stockA0 && (await stock(prodB)) === stockB0 && (await moves(s1Before.txn_no)) === moves0
  && (await net(s1)) === 1500)
ok('D1 protected fields are unchanged (receipt number, time, cashier, shift)',
  sa.txn_no === s1Before.txn_no && String(sa.created_at) === String(s1Before.created_at) && sa.cashier_user_id === s1Before.cashier_user_id
  && sa.cashier_staff_id === s1Before.cashier_staff_id && sa.shift_id === s1Before.shift_id && sa.staff_name === s1Before.staff_name)
let au = await audits(s1)
let last = au[au.length - 1]
ok('D1 one audit row: method_only, before/after method, the correction, the reason, owner',
  au.length === audits0 + 1 && last.action === 'sale.edited' && last.actor_type === 'owner' && last.metadata.method_only === true
  && last.metadata.changed.payment_methods === true && last.metadata.changed.lines === false
  && last.metadata.before.payment_method === 'Cash' && last.metadata.after.payment_method === 'Transfer'
  && last.metadata.payment_corrections.length === 1 && last.metadata.reason === 'Customer paid by transfer', JSON.stringify(last))

// D2. The same request again (a lost answer, retried): nothing is recorded twice.
r = await edit('a', s1, { items: await itemsOf(s1), methods: [{ payment_id: p1.id, method: 'Transfer', expected: 'Cash' }] })
ok('D2 a retried correction is a no-op: unchanged, no second correction, no second audit row',
  r.unchanged === true && (await corrections(s1)).length === 1 && (await audits(s1)).length === audits0 + 1, JSON.stringify(r))

// D3. A screen opened before someone else's correction is refused.
await expectError('D3 a correction made on a stale screen (expected Cash, now Transfer) is refused',
  () => edit('a', s1, { items: [], methods: [{ payment_id: p1.id, method: 'POS', expected: 'Cash' }] }), 'A sale needs at least one product')
await expectError('D3 ...with products sent, the stale method is named',
  () => edit('a', s1, { items: [line(prodA, 'Paracetamol', 1000, 1), line(prodB, 'Amoxil', 500, 1)], methods: [{ payment_id: p1.id, method: 'POS', expected: 'Cash' }] }),
  'was changed by someone else since this sale was opened')
ok('D3 nothing was recorded', (await corrections(s1)).length === 1)

// D4. A second correction of the same payment: seq 2, from the effective method.
r = await edit('a', s1, { items: await itemsOf(s1), methods: [{ payment_id: p1.id, method: 'POS', expected: 'Transfer' }], reason: 'It was the card machine' })
c = await corrections(s1)
ok('D4 the second correction is seq 2, Transfer -> POS, no cash moved', c.length === 2 && c[1].seq === 2 && c[1].from_method === 'Transfer'
  && c[1].to_method === 'POS' && money(c[1].cash_delta) === 0, JSON.stringify(c))
ok('D4 the latest correction is the effective method', (await lines(s1))[0].method === 'POS' && (await sale(s1)).payment_method === 'POS')

// D5. One method -> a split, entered in any order, stored in Cash / Transfer / POS order.
r = await edit('a', s1, { items: await itemsOf(s1), reason: 'Part cash part transfer',
  methods: [{ payment_id: p1.id, allocations: [{ method: 'Transfer', amount: 600 }, { method: 'Cash', amount: 900 }] }] })
c = await corrections(s1)
l = await lines(s1)
sa = await sale(s1)
ok('D5 the split is stored in order and sums to the payment', sameJson(alloc(c[2].to_allocations), [['Cash', 900], ['Transfer', 600]])
  && c[2].to_method === 'Split' && money(c[2].cash_delta) === 900, JSON.stringify(c[2]))
ok('D5 the view has one row per method with its share, the same payment id on both',
  l.length === 2 && l[0].method === 'Cash' && money(l[0].amount) === 900 && l[1].method === 'Transfer' && money(l[1].amount) === 600
  && l[0].id === p1.id && l[1].id === p1.id && l[0].allocations === 2 && l[1].allocation === 2, JSON.stringify(l))
ok('D5 the sale reads Split with the split amounts', sa.payment_method === 'Split' && money(sa.payment_split.Cash) === 900
  && money(sa.payment_split.Transfer) === 600 && Object.keys(sa.payment_split).length === 2, JSON.stringify(sa))

// D6. Invalid corrections are refused and record nothing.
const before6 = await allCorrections()
const s1Items = await itemsOf(s1)
const bad = (name, methods, text) => expectError(name, () => edit('a', s1, { items: s1Items, methods }), text)
await bad('D6 a split that does not add up to the payment is refused', [{ payment_id: p1.id, allocations: [{ method: 'Cash', amount: 1000 }, { method: 'POS', amount: 400 }] }],
  'must add up to exactly 1,500.00')
await bad('D6 the same method twice in a split is refused', [{ payment_id: p1.id, allocations: [{ method: 'Cash', amount: 750 }, { method: 'Cash', amount: 750 }] }],
  'Each method can appear once')
await bad('D6 Credit is not a payment method', [{ payment_id: p1.id, method: 'Credit' }], 'Cash, Transfer, POS or a split')
await bad('D6 Unspecified cannot be chosen', [{ payment_id: p1.id, method: 'Unspecified' }], 'Cash, Transfer, POS or a split')
await bad('D6 no method at all is refused', [{ payment_id: p1.id }], 'Cash, Transfer, POS or a split')
await bad('D6 an amount of zero is refused', [{ payment_id: p1.id, allocations: [{ method: 'Cash', amount: 0 }, { method: 'POS', amount: 1500 }] }], 'above zero')
await bad('D6 a negative amount is refused', [{ payment_id: p1.id, allocations: [{ method: 'Cash', amount: -100 }, { method: 'POS', amount: 1600 }] }], 'above zero')
await bad('D6 an amount below a kobo is refused', [{ payment_id: p1.id, allocations: [{ method: 'Cash', amount: 1499.995 }, { method: 'POS', amount: 0.005 }] }], 'above zero')
await bad('D6 an amount that is not a number is refused', [{ payment_id: p1.id, allocations: [{ method: 'Cash', amount: 'lots' }, { method: 'POS', amount: 1500 }] }], 'above zero')
await bad('D6 an empty split is refused', [{ payment_id: p1.id, allocations: [] }], 'Choose how the payment of 1,500.00 was paid')
await bad('D6 a correction without a payment is refused', [{ method: 'Cash' }], 'must name the payment')
await bad('D6 a payment id that is not a uuid is refused', [{ payment_id: 'p1', method: 'Cash' }], 'must name the payment')
await bad('D6 the same payment twice in one edit is refused (ambiguous)', [{ payment_id: p1.id, method: 'Cash' }, { payment_id: p1.id, method: 'POS' }],
  'only once in one edit')
await expectError('D6 corrections that are not a list are refused',
  () => as('a', `select public.edit_sale($1, $2::jsonb, 0, null, 'Walk-in', 'x reason', $3::jsonb)`, [s1, JSON.stringify(s1Items), JSON.stringify({ payment_id: p1.id })]),
  'must be a list')
ok('D6 none of the refused corrections recorded anything', (await allCorrections()) === before6 && (await lines(s1)).length === 2)

// D7. A split at the till: each payment row is corrected on its own.
const s2 = await ring({ total: 1000, method: 'Split', paid: 1000, split: JSON.stringify({ Cash: 500, Transfer: 500 }), items: enc([line(prodA, 'Paracetamol', 1000, 1)]) })
p = await pays(s2)
const p2cash = p.find((x) => x.method === 'Cash'), p2tr = p.find((x) => x.method === 'Transfer')
ok('D7 setup: the till split is two payment rows', p.length === 2 && p2cash && p2tr)
await edit('a', s2, { items: await itemsOf(s2), methods: [{ payment_id: p2cash.id, method: 'POS' }], reason: 'Cash part was by card' })
sa = await sale(s2)
ok('D7 correcting only the Cash row leaves the Transfer row; the sale still reads Split, POS 500 / Transfer 500',
  sa.payment_method === 'Split' && money(sa.payment_split.POS) === 500 && money(sa.payment_split.Transfer) === 500 && !('Cash' in sa.payment_split)
  && (await corrections(s2)).length === 1, JSON.stringify(sa))
await edit('a', s2, { items: await itemsOf(s2), methods: [{ payment_id: p2tr.id, method: 'POS' }], reason: 'All by card' })
sa = await sale(s2)
ok('D7 correcting the other row too: all POS, the sale reads POS with no split', sa.payment_method === 'POS' && sa.payment_split === null, JSON.stringify(sa))
ok('D7 both payment rows are still the till\'s original rows', sameJson((await pays(s2)).map((x) => x.method).sort(), ['Cash', 'Transfer']))

// D8. A payment of another sale cannot be corrected through this one.
await expectError('D8 a payment of another sale is refused', () => edit('a', s1, { items: s1Items, methods: [{ payment_id: p2cash.id, method: 'Cash' }] }),
  'That payment is not on this sale')

// D9. Credit sale: the deposit, a repayment and a refund, each corrected on its own.
const s3 = await ring({ total: 2000, method: 'Credit', paid: 500, balance: 1500, credit: true, client: 'Chidi', split: JSON.stringify({ Cash: 500 }),
  items: enc([line(prodA, 'Paracetamol', 1000, 2)]) })
const s3txn = (await sale(s3)).txn_no
await sup(`insert into debts (business_id, direction, party_name, amount, amount_paid, balance, status, source, source_ref)
           values ($1, 'owes_us', 'Chidi', 2000, 1200, 800, 'pending', 'credit_sale', $2)`, [S.A, s3txn])
const [p3dep] = await pays(s3)
const p3col = (await sup(`insert into sale_payments (business_id, sale_id, kind, method, amount, received_at, staff_name, shift_id)
  values ($1, $2, 'collection', 'Cash', 700, now() + interval '1 minute', 'Rep One', $3) returning *`, [S.A, s3, shift1])).rows[0]
const p3ref = (await sup(`insert into sale_payments (business_id, sale_id, kind, method, amount, received_at, staff_name, shift_id)
  values ($1, $2, 'refund', 'Cash', 300, now() + interval '2 minutes', 'Rep One', $3) returning *`, [S.A, s3, shift1])).rows[0]
r = await edit('a', s3, { items: await itemsOf(s3), client: 'Chidi', reason: 'Deposit and repayment were transfers',
  methods: [{ payment_id: p3dep.id, method: 'Transfer' }, { payment_id: p3col.id, method: 'Transfer' }, { payment_id: p3ref.id, method: 'Transfer' }] })
c = await corrections(s3)
const byPay = (id) => c.find((x) => x.payment_id === id)
ok('D9 three corrections in one edit, one per payment', c.length === 3 && r.corrections.length === 3, JSON.stringify(r.corrections))
ok('D9 the deposit (sale kind) and the repayment take cash out of the shift; the refund puts it back',
  money(byPay(p3dep.id).cash_delta) === -500 && money(byPay(p3col.id).cash_delta) === -700 && money(byPay(p3ref.id).cash_delta) === 300
  && byPay(p3col.id).payment_kind === 'collection' && byPay(p3ref.id).payment_kind === 'refund', JSON.stringify(c))
sa = await sale(s3)
ok('D9 a Credit sale stays Credit; its deposit now reads Transfer', sa.payment_method === 'Credit' && money(sa.payment_split.Transfer) === 500
  && money(sa.amount_paid) === 500 && money(sa.balance) === 1500 && sa.is_credit === true, JSON.stringify(sa))
ok('D9 the customer\'s debt is not touched by a method correction', await sup(`select amount_paid, balance from debts where source_ref = $1`, [s3txn])
  .then((x) => money(x.rows[0].amount_paid) === 1200 && money(x.rows[0].balance) === 800))
await expectError('D9 a refund correction names the refund', () => edit('a', s3, { items: [line(prodA, 'Paracetamol', 1000, 2)], client: 'Chidi',
  methods: [{ payment_id: p3ref.id, allocations: [{ method: 'Cash', amount: 100 }] }] }), 'split of the refund of 300.00 must add up to exactly 300.00')
// A repayment alone does not change how the sale was paid at the till.
const s3b = await ring({ total: 1000, method: 'Credit', paid: 0, balance: 1000, credit: true, client: 'Chidi', items: enc([line(prodA, 'Paracetamol', 1000, 1)]) })
const p3bcol = (await sup(`insert into sale_payments (business_id, sale_id, kind, method, amount, staff_name, shift_id)
  values ($1, $2, 'collection', 'Cash', 400, 'Rep One', $3) returning *`, [S.A, s3b, shift1])).rows[0]
await edit('a', s3b, { items: await itemsOf(s3b), client: 'Chidi', methods: [{ payment_id: p3bcol.id, method: 'POS' }] })
sa = await sale(s3b)
ok('D9 correcting only a repayment leaves the sale\'s own method and split as they were', sa.payment_method === 'Credit' && sa.payment_split === null, JSON.stringify(sa))

// D10. A payment recorded without a method (Unspecified) can be given one.
const s4 = await ring({ total: 1000, method: 'Credit', paid: 300, balance: 700, credit: true, client: 'Chidi', items: enc([line(prodA, 'Paracetamol', 1000, 1)]) })
const [p4] = await pays(s4)
ok('D10 setup: an old-style credit deposit has no method', p4.method === 'Unspecified')
await edit('a', s4, { items: await itemsOf(s4), client: 'Chidi', methods: [{ payment_id: p4.id, method: 'POS', expected: 'Unspecified' }], reason: 'Deposit was by card' })
c = await corrections(s4)
sa = await sale(s4)
ok('D10 Unspecified -> POS is recorded, no cash moved; the sale stays Credit with its deposit as POS',
  c.length === 1 && c[0].from_method === 'Unspecified' && c[0].to_method === 'POS' && money(c[0].cash_delta) === 0
  && sa.payment_method === 'Credit' && money(sa.payment_split.POS) === 300, JSON.stringify({ c, sa }))

// D11. The corrections are a permanent record; the payments ledger stays append-only.
await expectError('D11 a correction cannot be updated, even by the table owner', () => sup(`update sale_payment_method_corrections set reason = 'changed' where sale_id = $1`, [s1]),
  'permanent record')
await expectError('D11 a correction cannot be deleted directly, even by the table owner', () => sup(`delete from sale_payment_method_corrections where sale_id = $1`, [s1]),
  'permanent record')
await expectError('D11 a signed-in user cannot insert a correction', () => as('a', `insert into sale_payment_method_corrections (business_id, sale_id, payment_id, seq,
  payment_kind, payment_amount, original_method, from_allocations, to_allocations, from_method, to_method, cash_delta, reason, corrected_by, actor_type)
  values ($1, $2, $3, 9, 'sale', 1500, 'Cash', '[]', '[{"method":"POS","amount":1500}]', 'Cash', 'POS', 0, 'sneaky', $4, 'owner')`, [S.A, s1, p1.id, S.A]), '42501')
await expectError('D11 a signed-in user cannot update a correction', () => as('a', `update sale_payment_method_corrections set reason = 'x' where sale_id = $1`, [s1]), '42501')
await expectError('D11 a signed-in user cannot delete a correction', () => as('a', `delete from sale_payment_method_corrections where sale_id = $1`, [s1]), '42501')
await expectError('D11 a signed-in user still cannot update a payment row', () => as('a', `update sale_payments set method = 'POS' where id = $1`, [p1.id]), '42501')
await expectError('D11 the payments ledger is still append-only for the table owner', () => sup(`update sale_payments set method = 'POS' where id = $1`, [p1.id]),
  'append-only')
const sGone = await ring({ total: 1000, method: 'Cash', paid: 1000, items: enc([line(prodA, 'Paracetamol', 1000, 1)]) })
const [pGone] = await pays(sGone)
await edit('a', sGone, { items: await itemsOf(sGone), methods: [{ payment_id: pGone.id, method: 'Transfer' }] })
await sup(`delete from sales where id = $1`, [sGone])
ok('D11 removing a sale itself (database owner) cascades to its payments and their corrections',
  (await corrections(sGone)).length === 0 && (await pays(sGone)).length === 0)

// =================================================================================================================
// E. Complete edits
// =================================================================================================================
// E1. Products, quantity, discount, customer, notes and method in one edit.
const e1 = await ring({ total: 1000, method: 'Cash', paid: 1000, client: 'Bisi Ade', clientId: clientA1, items: enc([line(prodA, 'Paracetamol', 1000, 1)]) })
const e1Before = await sale(e1)
const [pe1] = await pays(e1)
const stA = await stock(prodA), stB = await stock(prodB)
r = await edit('a', e1, {
  items: [line(prodA, 'Paracetamol', 1000, 2), line(prodB, 'Amoxil', 500, 1)], discount: 100, clientId: clientA1, client: 'Bisi Adeyemi',
  notes: 'Delivered to ward 3', reason: 'Wrong quantity, forgot Amoxil, paid by transfer', methods: [{ payment_id: pe1.id, method: 'Transfer', expected: 'Cash' }] })
sa = await sale(e1)
ok('E1 totals come from the database: subtotal 2,500, discount 100, total 2,400', money(r.subtotal) === 2500 && money(r.discount) === 100 && money(r.total) === 2400
  && money(sa.total) === 2400 && money(sa.subtotal) === 2500, JSON.stringify(r))
ok('E1 the money received stays 1,000; 1,400 is now owed', money(r.amount_paid) === 1000 && money(r.balance) === 1400 && money(sa.amount_paid) === 1000
  && money(sa.balance) === 1400 && sa.is_credit === true && money(r.overpaid) === 0)
ok('E1 a renamed customer keeps their linked profile', sa.client_id === clientA1 && sa.client_name === 'Bisi Adeyemi')
ok('E1 the note is saved', sa.notes === 'Delivered to ward 3')
ok('E1 the method is corrected (Transfer) and the summary follows', sa.payment_method === 'Transfer' && sa.payment_split === null
  && (await lines(e1))[0].method === 'Transfer' && money((await corrections(e1))[0].cash_delta) === -1000)
ok('E1 stock moves by the difference only (one more Paracetamol, one Amoxil)', (await stock(prodA)) === stA - 1 && (await stock(prodB)) === stB - 1)
const d1 = (await sup(`select * from debts where source_ref = $1`, [e1Before.txn_no])).rows
ok('E1 the balance becomes the customer\'s debt, linked to them', d1.length === 1 && money(d1[0].amount) === 2400 && money(d1[0].amount_paid) === 1000
  && money(d1[0].balance) === 1400 && d1[0].client_id === clientA1 && d1[0].party_name === 'Bisi Adeyemi', JSON.stringify(d1))
ok('E1 the before/after line differences are calculated in the database',
  r.line_changes.length === 2 && r.line_changes.some((x) => x.name === 'Amoxil' && x.change === 'added' && money(x.qty_after) === 1 && money(x.amount_after) === 500)
  && r.line_changes.some((x) => x.name === 'Paracetamol' && x.change === 'changed' && money(x.qty_before) === 1 && money(x.qty_after) === 2), JSON.stringify(r.line_changes))
ok('E1 the receipt number, time, cashier and shift are unchanged', sa.txn_no === e1Before.txn_no && String(sa.created_at) === String(e1Before.created_at)
  && sa.cashier_user_id === e1Before.cashier_user_id && sa.shift_id === e1Before.shift_id && sa.edited_at)
ok('E1 the payment row itself is untouched', sameJson((await pays(e1)).map((x) => [x.method, money(x.amount)]), [['Cash', 1000]]))
au = await audits(e1)
last = au[au.length - 1]
ok('E1 the audit row records every part of the edit', last.metadata.changed.lines === true && last.metadata.changed.customer === true
  && last.metadata.changed.notes === true && last.metadata.changed.payment_methods === true && last.metadata.method_only === false
  && last.metadata.before.client_name === 'Bisi Ade' && last.metadata.after.client_name === 'Bisi Adeyemi' && last.metadata.after.notes === 'Delivered to ward 3'
  && last.metadata.before.payment_method === 'Cash' && last.metadata.after.payment_method === 'Transfer' && last.metadata.line_changes.length === 2
  && last.metadata.before.items.length === 1 && last.metadata.after.items.length === 2, JSON.stringify(last.metadata))
// A second edit that changes nothing but the note keeps the debt and stock as they are.
const stA2 = await stock(prodA)
await edit('a', e1, { items: await itemsOf(e1), discount: 100, clientId: clientA1, client: 'Bisi Adeyemi', notes: 'Delivered to ward 4', reason: 'Ward number' })
ok('E1 a notes-only edit moves no money, stock or debt', (await stock(prodA)) === stA2 && money((await sale(e1)).balance) === 1400
  && (await sup(`select balance from debts where source_ref = $1`, [e1Before.txn_no])).rows.map((x) => money(x.balance)).join() === '1400'
  && (await sale(e1)).notes === 'Delivered to ward 4')

// E2. Customers.
const e2 = await ring({ total: 1000, method: 'Transfer', paid: 1000, items: enc([line(prodA, 'Paracetamol', 1000, 1)]) })
await expectError('E2 another business\'s customer cannot be linked', () => edit('a', e2, { items: [line(prodA, 'Paracetamol', 1000, 1)], clientId: clientB1, client: 'Other Shop Customer' }),
  'not one of this business\'s customers')
await edit('a', e2, { items: await itemsOf(e2), clientId: clientA2, client: 'Chidi Obi', reason: 'Was Chidi' })
sa = await sale(e2)
ok('E2 a walk-in sale can be linked to one of the business\'s customers', sa.client_id === clientA2 && sa.client_name === 'Chidi Obi')
await edit('a', e2, { items: await itemsOf(e2), clientId: null, client: '  ', reason: 'Not a known customer' })
sa = await sale(e2)
ok('E2 ...and made a walk-in again (blank name means Walk-in)', sa.client_id === null && sa.client_name === 'Walk-in')
await expectError('E2 a customer name over 200 characters is refused', () => edit('a', e2, { items: [line(prodA, 'Paracetamol', 1000, 1)], client: 'x'.repeat(201) }), 'too long')

// E3. Notes.
await edit('a', e2, { items: await itemsOf(e2), notes: 'Keep receipt', reason: 'Add a note' })
await edit('a', e2, { items: await itemsOf(e2), methods: [{ payment_id: (await pays(e2))[0].id, method: 'POS' }], reason: 'Card, not transfer' })
ok('E3 an edit that sends no note keeps the note', (await sale(e2)).notes === 'Keep receipt')
await edit('a', e2, { items: await itemsOf(e2), notes: '', reason: 'Remove the note' })
ok('E3 an empty note clears it', (await sale(e2)).notes === null)
await expectError('E3 a note over 500 characters is refused', () => edit('a', e2, { items: [line(prodA, 'Paracetamol', 1000, 1)], notes: 'x'.repeat(501) }), 'too long')

// E4. Nothing changed: nothing written.
const e2Audits = (await audits(e2)).length
const e2Edited = (await sale(e2)).edited_at
r = await edit('a', e2, { items: await itemsOf(e2), reason: 'Just looking' })
ok('E4 an edit that changes nothing writes nothing (no audit row, edited_at kept)', r.unchanged === true && (await audits(e2)).length === e2Audits
  && String((await sale(e2)).edited_at) === String(e2Edited), JSON.stringify(r))

// E5. Lowering the total below what was received: overpaid, no debt.
const e5 = await ring({ total: 2000, method: 'Transfer', paid: 2000, items: enc([line(prodA, 'Paracetamol', 1000, 2)]) })
r = await edit('a', e5, { items: [line(prodA, 'Paracetamol', 1000, 1)], reason: 'Only one was taken' })
ok('E5 the edit reports the overpayment and keeps the money received', money(r.total) === 1000 && money(r.overpaid) === 1000 && money(r.balance) === 0
  && money((await sale(e5)).amount_paid) === 2000 && (await net(e5)) === 2000, JSON.stringify(r))

// E6. An older app build: the six-argument call (positional and named, as PostgREST sends it).
const e6 = await ring({ total: 1000, method: 'Cash', paid: 1000, items: enc([line(prodA, 'Paracetamol', 1000, 1)]) })
r = (await as('a', `select public.edit_sale($1, $2::jsonb, 0, null, 'Walk-in', 'old build edit') r`, [e6, JSON.stringify([line(prodA, 'Paracetamol', 1000, 2)])])).rows[0].r
ok('E6 the six-argument call still works', money(r.total) === 2000 && money((await sale(e6)).total) === 2000)
r = (await as('a', `select public.edit_sale(p_sale_id => $1, p_items => $2::jsonb, p_discount => 0, p_client_id => null, p_client_name => 'Walk-in',
  p_reason => 'named arguments') r`, [e6, JSON.stringify([line(prodA, 'Paracetamol', 1000, 1)])])).rows[0].r
ok('E6 ...and with named arguments', money(r.total) === 1000 && (await sale(e6)).notes === null)

// E7. A combined edit that fails part-way records nothing (one transaction).
const e7 = await ring({ total: 1000, method: 'Cash', paid: 1000, items: enc([line(prodA, 'Paracetamol', 1000, 1)]) })
const [pe7] = await pays(e7)
await expectError('E7 a bad line refuses the whole edit', () => edit('a', e7, { items: [line(prodA, 'Paracetamol', 1000, 0)], methods: [{ payment_id: pe7.id, method: 'POS' }] }),
  'whole-number quantity above zero')
await expectError('E7 a bad correction after good lines refuses the whole edit', () => edit('a', e7, { items: [line(prodA, 'Paracetamol', 1000, 3)],
  notes: 'should not stay', methods: [{ payment_id: pe7.id, method: 'POS' }, { payment_id: pe7.id, method: 'Cash' }] }), 'only once in one edit')
sa = await sale(e7)
ok('E7 ...and nothing of it stayed (lines, note, method, corrections)', money(sa.total) === 1000 && sa.notes === null && sa.payment_method === 'Cash'
  && (await corrections(e7)).length === 0)

// =================================================================================================================
// F. Shifts, reports and the other readers
// =================================================================================================================
// F1. A correction before the close: the shift closes on the effective cash.
const shiftF = (await as('a', `select public.open_pos_shift($1, 500) id`, [S.A])).rows[0].id
const f1 = await ring({ total: 1000, method: 'Cash', paid: 1000, items: enc([line(prodA, 'Paracetamol', 1000, 1)]) }, 'a')
const f2 = await ring({ total: 400, method: 'Cash', paid: 500, items: enc([line(prodB, 'Amoxil', 400, 1)]) }, 'a')
const [pf1] = await pays(f1), [pf2] = await pays(f2)
ok('F1 setup: both payments are on the owner\'s shift', pf1.shift_id === shiftF && pf2.shift_id === shiftF && money(pf2.amount) === 400)
await edit('a', f1, { items: await itemsOf(f1), methods: [{ payment_id: pf1.id, method: 'Transfer' }] })
const rawCash = (await sup(`select coalesce(sum(amount),0)::float8 n from sale_payments where shift_id = $1 and method = 'Cash'`, [shiftF])).rows[0].n
const closed = (await as('a', `select public.close_pos_shift($1, 900) r`, [shiftF])).rows[0].r
ok('F1 expected cash is the float plus the effective cash only (500 + 400), not the uncorrected 1,900',
  money(closed.expected_cash) === 900 && money(closed.difference) === 0 && rawCash === 1400, JSON.stringify(closed))

// F2. A correction after the close: a post-close adjustment; the closed shift keeps its figures.
const shiftRow = (await sup(`select * from pos_shifts where id = $1`, [shiftF])).rows[0]
await edit('a', f2, { items: await itemsOf(f2), methods: [{ payment_id: pf2.id, method: 'POS' }], reason: 'Paid by card after all' })
const cf2 = (await corrections(f2))[0]
ok('F2 the correction is flagged as after the shift closed, with the cash it takes out of that shift', cf2.after_shift_close === true && cf2.shift_id === shiftF
  && money(cf2.cash_delta) === -400, JSON.stringify(cf2))
const shiftAfter = (await sup(`select * from pos_shifts where id = $1`, [shiftF])).rows[0]
ok('F2 the closed shift\'s expected and counted cash are not rewritten', money(shiftAfter.expected_cash) === 900 && money(shiftAfter.counted_cash) === 900
  && String(shiftAfter.closed_at) === String(shiftRow.closed_at))
const adj = (await sup(`select coalesce(sum(cash_delta),0)::float8 n from sale_payment_method_corrections where shift_id = $1 and after_shift_close`, [shiftF])).rows[0].n
const effCash = (await sup(`select coalesce(sum(case when kind='refund' then -amount else amount end),0)::float8 n from sale_payment_lines where shift_id = $1 and method = 'Cash'`, [shiftF])).rows[0].n
ok('F2 closed expected + post-close adjustments = float + effective cash now (money neither created nor destroyed)',
  money(shiftAfter.expected_cash) + adj === money(shiftAfter.opening_float) + effCash && adj === -400, JSON.stringify({ adj, effCash }))

// F3. delete_sale reverses by the effective method.
const before3 = await pays(s1)
const del = (await as('a', `select public.delete_sale($1, 'rung up twice') r`, [s1])).rows[0].r
const refunds = (await pays(s1)).filter((x) => x.kind === 'refund').map((x) => [x.method, money(x.amount)]).sort()
ok('F3 deleting a sale corrected to a Cash 900 / Transfer 600 split reverses 900 cash and 600 transfer',
  money(del.reversed) === 1500 && sameJson(refunds, [['Cash', 900], ['Transfer', 600]]) && before3.length === 1, JSON.stringify(refunds))
ok('F3 the net of the deleted sale is zero', (await net(s1)) === 0)

// F4. The customer account statement shows the effective method of each payment.
const act = (await as('a', `select public.get_receivable_activity($1, $2) r`, [S.A, 'name:chidi'])).rows[0].r
const s3pays = act.payments.filter((x) => x.sale_id === s3)
ok('F4 the account statement shows the deposit, repayment and refund as Transfer',
  s3pays.length === 3 && s3pays.every((x) => x.method === 'Transfer'), JSON.stringify(act.payments))
ok('F4 ...with the balance after each payment unchanged by the correction', s3pays.find((x) => x.kind === 'collection') && money(s3pays.find((x) => x.kind === 'collection').balance_after) === 800,
  JSON.stringify(s3pays))

// F5. staff_activity and get_receivable_activity were changed in exactly that one table reference.
const activityAfter = (await sup(`select pg_get_functiondef('public.staff_activity(uuid, timestamptz, timestamptz, integer)'::regprocedure) d`)).rows[0].d
ok('F5 staff_activity now reads the effective lines and is otherwise byte-for-byte the same',
  activityAfter === activityBefore.replace('FROM public.sale_payments sp', 'FROM public.sale_payment_lines sp') && activityAfter !== activityBefore)
const recvDef = (await sup(`select pg_get_functiondef('public.get_receivable_activity(uuid, text)'::regprocedure) d`)).rows[0].d
ok('F5 get_receivable_activity reads the effective lines', recvDef.includes('JOIN public.sale_payment_lines sp') && !recvDef.includes('JOIN public.sale_payments sp'))
const grantsOk = (await sup(`select has_function_privilege('authenticated', 'public.staff_activity(uuid, timestamptz, timestamptz, integer)', 'EXECUTE') a,
  has_function_privilege('anon', 'public.staff_activity(uuid, timestamptz, timestamptz, integer)', 'EXECUTE') b`)).rows[0]
ok('F5 their grants are unchanged', grantsOk.a === true && grantsOk.b === false)

// F6. Money is conserved: every payment's effective lines add up to the payment.
const cons = (await sup(`select p.id, p.amount::numeric a, (select sum(l.amount) from sale_payment_lines l where l.id = p.id) s from sale_payments p`)).rows
ok('F6 for every payment the effective lines add up to its amount', cons.length > 10 && cons.every((x) => money(x.a) === money(x.s)), JSON.stringify(cons.filter((x) => money(x.a) !== money(x.s))))
const tot = (await sup(`select (select sum(amount) from sale_payments)::numeric a, (select sum(amount) from sale_payment_lines)::numeric b`)).rows[0]
ok('F6 the business-wide totals are the same', money(tot.a) === money(tot.b))

// =================================================================================================================
// G. Permissions
// =================================================================================================================
const g1 = await ring({ total: 1000, method: 'Cash', paid: 1000, items: enc([line(prodA, 'Paracetamol', 1000, 1)]) })
const [pg1] = await pays(g1)
const g1Items = await itemsOf(g1)
const gCount = async () => (await corrections(g1)).length

await expectError('G staff without "Edit sales" cannot correct a method', () => edit('repA1', g1, { items: g1Items, methods: [{ payment_id: pg1.id, method: 'Transfer' }] }),
  'Edit sales')
await setPerms({ canEditSales: true })
r = await edit('repA1', g1, { items: g1Items, methods: [{ payment_id: pg1.id, method: 'Transfer' }], reason: 'Customer showed the transfer' })
c = await corrections(g1)
ok('G staff with "Edit sales" can correct a method; recorded as staff, with their staff record', c.length === 1 && c[0].actor_type === 'staff'
  && c[0].staff_id === S.repA1 && c[0].staff_name === 'Rep One' && c[0].corrected_by === '00000000-0000-0000-0000-0000000000c1', JSON.stringify(c))
au = await audits(g1)
ok('G ...and the audit row is the staff member\'s', au[au.length - 1].actor_type === 'staff' && au[au.length - 1].metadata.staff_name === 'Rep One')
await expectError('G "Edit sales" without "Edit prices" cannot change a price, and nothing of that edit is kept',
  () => edit('repA1', g1, { items: [line(prodA, 'Paracetamol', 800, 1)], methods: [{ payment_id: pg1.id, method: 'POS' }] }), 'Edit prices')
ok('G ...no correction from the refused edit', (await gCount()) === 1 && (await lines(g1))[0].method === 'Transfer')
r = await edit('repA1', g1, { items: [line(prodA, 'Paracetamol', 1000, 2)], reason: 'Two were taken' })
ok('G "Edit sales" without "Edit prices" can still change a quantity at the sale\'s price', money(r.total) === 2000)
await setPerms({ canEditPrice: true })
r = await edit('repA1', g1, { items: [line(prodA, 'Paracetamol', 800, 2)], reason: 'Agreed discount price' })
ok('G "Edit sales" with "Edit prices" can change a price', money(r.total) === 1600)
await setPerms({ canEditSales: false, canEditPrice: false })
await expectError('G turning "Edit sales" off takes the right away again', () => edit('repA1', g1, { items: [line(prodA, 'Paracetamol', 800, 2)], methods: [{ payment_id: pg1.id, method: 'POS' }] }),
  'Edit sales')
await expectError('G another business\'s owner sees no such sale', () => edit('b', g1, { items: g1Items, methods: [{ payment_id: pg1.id, method: 'POS' }] }), 'Sale not found')
await expectError('G another business\'s staff sees no such sale', () => edit('repB1', g1, { items: g1Items, methods: [{ payment_id: pg1.id, method: 'POS' }] }), 'Sale not found')
await expectError('G a signed-in stranger sees no such sale', () => edit('outsider', g1, { items: g1Items, methods: [{ payment_id: pg1.id, method: 'POS' }] }), 'Sale not found')
await expectError('G the platform admin is not a sales owner', () => edit('admin', g1, { items: g1Items, methods: [{ payment_id: pg1.id, method: 'POS' }] }), 'Sale not found')
await expectError('G a manager without "Edit sales" cannot correct', () => edit('mgrA', g1, { items: [line(prodA, 'Paracetamol', 800, 2)], methods: [{ payment_id: pg1.id, method: 'POS' }] }), 'Edit sales')
await expectError('G unauthenticated callers cannot run edit_sale', () => edit('anon', g1, { items: g1Items, methods: [{ payment_id: pg1.id, method: 'POS' }] }), '42501')
ok('G none of the refused attempts recorded a correction', (await gCount()) === 1)
r = await edit('repA2', g1, { items: [line(prodA, 'Paracetamol', 800, 2)], methods: [{ payment_id: pg1.id, method: 'POS' }], reason: 'Card after all' })
ok('G an Owner-role staff member can correct (owner authority, as before)', r.corrections.length === 1)

const seeA = (await as('a', `select count(*)::int n from sale_payment_method_corrections`)).rows[0].n
const seeRep = (await as('repA1', `select count(*)::int n from sale_payment_method_corrections`)).rows[0].n
const seeB = (await as('b', `select count(*)::int n from sale_payment_method_corrections`)).rows[0].n
const seeAdmin = (await as('admin', `select count(*)::int n from sale_payment_method_corrections`)).rows[0].n
ok('G members of the business read its corrections; another business, the admin and strangers read none',
  seeA === (await allCorrections()) && seeRep === seeA && seeB === 0 && seeAdmin === 0, JSON.stringify({ seeA, seeRep, seeB, seeAdmin }))
await expectError('G unauthenticated callers cannot read corrections', () => as('anon', `select * from sale_payment_method_corrections`), '42501')
const linesB = (await as('b', `select count(*)::int n from sale_payment_lines where business_id = $1`, [S.A])).rows[0].n
const linesA = (await as('a', `select count(*)::int n from sale_payment_lines where business_id = $1`, [S.A])).rows[0].n
ok('G sale_payment_lines follows the payments\' RLS (security_invoker): A sees its lines, B sees none', linesA > 10 && linesB === 0, JSON.stringify({ linesA, linesB }))
const repLine = (await as('repA1', `select method from sale_payment_lines where id = $1`, [pg1.id])).rows
ok('G a member reads the effective method through the view', repLine.length === 1 && repLine[0].method === 'POS', JSON.stringify(repLine))
await expectError('G unauthenticated callers cannot read sale_payment_lines', () => as('anon', `select * from sale_payment_lines`), '42501')
await expectError('G the allocation helper is not callable by signed-in users',
  () => as('a', `select public.sale_payment_normalize_allocations('[]'::jsonb, 1, 'x')`), '42501')
await expectError('G the current-allocation helper is not callable by signed-in users',
  () => as('a', `select public.sale_payment_current_allocations($1)`, [pg1.id]), '42501')
await expectError('G the line-totals helper is not callable by signed-in users',
  () => as('a', `select * from public.sale_line_totals('[]'::jsonb)`), '42501')

// ---- deployment: a database without staff_activity / get_receivable_activity ---------------------------------
// The migration patches those two readers only where they exist, and its VERIFY block must not fail where they do
// not (a '...'::regprocedure constant is resolved at plan time even behind "IS NOT NULL AND", so it uses
// to_regprocedure). Found by re-running salesPermissions / refundConditions with this migration on top.
await db.exec(`DROP FUNCTION public.staff_activity(uuid, timestamptz, timestamptz, integer); DROP FUNCTION public.get_receivable_activity(uuid, text)`)
await applyMigrations(['carehub_20270411_sale_payment_method_corrections.sql'], { rerun: false })

finish()

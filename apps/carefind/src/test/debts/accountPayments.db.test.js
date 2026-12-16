// @vitest-environment node
// carehub_20270320_account_payments on PGlite, on top of the debts database as live after carehub_20270117
// (debtsFixture: live record_sale_payment, record_purchase_payment, record_debt_payment, pos_actor, RLS).
//
// What it proves: receivables are consolidated one row per customer profile (never merging two profiles that share a
// name); a customer / supplier profile lists every transaction and payment; one payment is recorded across chosen
// transactions all or nothing, never above an item's balance, never on another party's item, once per request key,
// through the ledgers that already own each item; the supplier summary gains the last payment.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { BIZ, OTHER, OWNER, CASHIER, STRANGER, UID, D, C, P, S, createDebtsDb, read } from './debtsFixture'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const ACCOUNTS = read('carehub_20270320_account_payments.sql')
let db

async function scenario(email, sql, checks = []) {
  await db.exec('begin')
  try {
    if (email) await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ sub: UID[email], email, role: 'authenticated' })])
    await db.exec(`set local role ${email ? 'authenticated' : 'anon'}`)
    const out = []
    for (const s of [].concat(sql)) out.push((await db.query(s)).rows)
    await db.exec('reset role')
    const seen = []
    for (const c of checks) seen.push((await db.query(c)).rows)
    return { out, seen }
  } catch (e) {
    return { error: e.message }
  } finally {
    await db.exec('rollback')
  }
}

const pay = ({ direction = 'receivable', key, allocations, method = 'Cash', paidOn = null, ref = null, note = null, requestKey = 'req-0000001' }) =>
  `select record_account_payment('${BIZ}', '${direction}', '${key}', '${JSON.stringify(allocations)}'::jsonb, '${method}', ` +
  `${paidOn ? `'${paidOn}'` : 'null'}, ${ref ? `'${ref}'` : 'null'}, ${note ? `'${note}'` : 'null'}, '${requestKey}') r`
const BEN = `client:${C(2)}`
const TODAY = `(now() at time zone 'Africa/Lagos')::date`

beforeAll(async () => {
  db = await createDebtsDb()
  // Live columns the profile reads (sales.items etc.) and sale_lines (carehub_20270226).
  await db.exec(`
    alter table sales add column if not exists items jsonb, add column if not exists subtotal numeric,
      add column if not exists discount numeric, add column if not exists refunded_amount numeric;
    create or replace function public.sale_lines(p_items jsonb) returns jsonb language plpgsql immutable set search_path = pg_catalog, pg_temp as $$
    declare v jsonb := p_items;
    begin
      if v is null then return '[]'::jsonb; end if;
      if jsonb_typeof(v) = 'string' then begin v := (v #>> '{}')::jsonb; exception when others then return '[]'::jsonb; end; end if;
      return case when jsonb_typeof(v) = 'array' then v else '[]'::jsonb end;
    end $$;
    update sales set items = to_jsonb('[{"id":"p1","name":"Paracetamol","qty":3,"price":1000}]'::text), subtotal = 3000, discount = 0 where id = '${S(1)}';
    -- A second credit sale for Ben with its debt, a same-name customer who is a different profile, and an unlinked record.
    insert into debts (id, business_id, direction, party_name, amount, amount_paid, balance, status, description, source, source_ref, client_id, created_at) values
      ('${D(5)}', '${BIZ}', 'owes_us', 'Ben', 2000, 500, 1500, 'pending', 'Credit sale', 'credit_sale', 'TXN-2', '${C(2)}', '2026-03-04'),
      ('${D(6)}', '${BIZ}', 'owes_us', 'Chi', 800, 0, 800, 'pending', 'Loan', 'manual', '', '${C(3)}', '2026-03-05'),
      ('${D(7)}', '${BIZ}', 'owes_us', 'Chi', 600, 0, 600, 'pending', 'Loan', 'manual', '', '${C(4)}', '2026-03-06'),
      ('${D(8)}', '${BIZ}', 'owes_us', 'Dayo', 900, 0, 900, 'pending', 'Old tab', 'manual', '', null, '2026-03-07');
  `)
  await db.exec(ACCOUNTS)
  await db.exec(ACCOUNTS) // re-runs cleanly
})

describe('consolidated receivables', () => {
  it('one row per customer profile, with totals; two profiles sharing a name stay apart', async () => {
    const { out, error } = await scenario(OWNER, `select account_key, name, linked, txn_count::int n, open_count::int open,
      credit_total::float8 credit, paid_total::float8 paid, outstanding::float8 owed from get_receivable_accounts('${BIZ}') order by account_key`)
    expect(error).toBeUndefined()
    const rows = out[0]
    const ben = rows.find((r) => r.account_key === BEN)
    expect(ben).toMatchObject({ name: 'Ben', linked: true, n: 2, open: 2, credit: 5000, paid: 500, owed: 4500 })
    const chis = rows.filter((r) => r.name.trim().toLowerCase() === 'chi')
    expect(chis.map((r) => r.account_key).sort()).toEqual([`client:${C(3)}`, `client:${C(4)}`])
    expect(rows.find((r) => r.account_key === 'name:dayo')).toMatchObject({ linked: false, owed: 900 })
    expect(rows.reduce((t, r) => t + r.owed, 0)).toBe(4000 + 4500 + 800 + 600 + 900)
  })

  it('another business sees none of it; anon is refused', async () => {
    expect((await scenario(STRANGER, `select * from get_receivable_accounts('${BIZ}')`)).out[0]).toEqual([])
    expect((await scenario(null, `select * from get_receivable_accounts('${BIZ}')`)).error).toMatch(/permission denied/)
  })

  it('the profile lists transactions with their products and payments with the balance after each', async () => {
    const { out, error } = await scenario(CASHIER, [
      pay({ key: BEN, allocations: [{ id: D(3), amount: 1000 }], requestKey: 'req-profile-1' }),
      `select get_receivable_activity('${BIZ}', '${BEN}') a`])
    expect(error).toBeUndefined()
    const a = out[1][0].a
    expect(a.transactions.map((t) => t.txn_no)).toEqual(['TXN-1', 'TXN-2'])
    expect(a.transactions[0].items).toEqual([{ id: 'p1', name: 'Paracetamol', qty: 3, price: 1000 }])
    const p = a.payments.find((x) => x.txn_no === 'TXN-1')
    expect(p).toMatchObject({ kind: 'collection', method: 'Cash', amount: 1000, balance_after: 2000, staff_name: 'Bisi' })
    expect(p.account_payment_id).toBeTruthy()
  })
})

describe('record_account_payment — receivables', () => {
  it('one payment across two credit sales and a debt: each ledger moves, one traceable account payment', async () => {
    await db.exec(`update debts set client_id = '${C(2)}', party_name = 'Ben' where id = '${D(1)}'`)
    try {
      const { out, seen, error } = await scenario(CASHIER,
        pay({ key: BEN, allocations: [{ id: D(3), amount: 3000 }, { id: D(5), amount: 500 }, { id: D(1), amount: 1500 }], ref: 'TRF-889', method: 'Transfer' }),
        [`select id, balance::float8 b, amount_paid::float8 p, status from debts where id in ('${D(1)}','${D(3)}','${D(5)}') order by id`,
         `select id, balance::float8 b, amount_paid::float8 p from sales where id in ('${S(1)}','${S(2)}') order by id`,
         `select count(*)::int n, sum(amount)::float8 t from sale_payments where kind = 'collection'`,
         `select amount::float8 a, allocation_id, note, staff_name from debt_payments where kind = 'payment'`,
         `select amount::float8 a, method, reference, staff_name, jsonb_array_length(allocations) n, party_key from account_payments`,
         `select action, actor_type from audit_log where action = 'account.payment_recorded'`])
      expect(error).toBeUndefined()
      const r = out[0][0].r
      expect(r).toMatchObject({ amount: 5000, replayed: false })
      expect(seen[0]).toEqual([
        { id: D(1), b: 2500, p: 2500, status: 'pending' },
        { id: D(3), b: 0, p: 3000, status: 'paid' },
        { id: D(5), b: 1000, p: 1000, status: 'pending' }])
      expect(seen[1]).toEqual([{ id: S(1), b: 0, p: 3000 }, { id: S(2), b: 1000, p: 1000 }])
      expect(seen[2]).toEqual([{ n: 2, t: 3500 }])
      expect(seen[3]).toEqual([{ a: 1500, allocation_id: r.payment_id, note: 'TRF-889', staff_name: 'Bisi' }])
      expect(seen[4]).toEqual([{ a: 5000, method: 'Transfer', reference: 'TRF-889', staff_name: 'Bisi', n: 3, party_key: BEN }])
      expect(seen[5]).toEqual([{ action: 'account.payment_recorded', actor_type: 'staff' }])
      expect(r.allocations.filter((x) => x.kind === 'credit_sale').every((x) => x.payment_row_id)).toBe(true)
    } finally {
      await db.exec(`update debts set client_id = '${C(1)}', party_name = 'Ada Obi' where id = '${D(1)}'`)
    }
  })

  it('the same request twice records once and answers with the first payment', async () => {
    const { out, seen, error } = await scenario(OWNER, [
      pay({ key: BEN, allocations: [{ id: D(3), amount: 100 }], requestKey: 'req-twice-01' }),
      pay({ key: BEN, allocations: [{ id: D(3), amount: 100 }], requestKey: 'req-twice-01' })],
    [`select count(*)::int n from account_payments`, `select balance::float8 b from sales where id = '${S(1)}'`])
    expect(error).toBeUndefined()
    expect(out[1][0].r.replayed).toBe(true)
    expect(out[1][0].r.payment_id).toBe(out[0][0].r.payment_id)
    expect(seen).toEqual([[{ n: 1 }], [{ b: 2900 }]])
  })

  it('refuses, with nothing written: over a balance, another customer\'s item, a repeated item, a cheque on a sale, a past date on a sale', async () => {
    const cases = [
      [{ key: BEN, allocations: [{ id: D(3), amount: 3000.01 }] }, /more than its balance of 3,000.00/],
      [{ key: BEN, allocations: [{ id: D(3), amount: 10 }, { id: D(6), amount: 10 }] }, /does not belong to this customer/],
      [{ key: `client:${C(3)}`, allocations: [{ id: D(7), amount: 10 }] }, /does not belong to this customer/],
      [{ key: BEN, allocations: [{ id: D(3), amount: 10 }, { id: D(3), amount: 10 }] }, /listed twice/],
      [{ key: BEN, allocations: [{ id: D(3), amount: 0 }] }, /amount above zero/],
      [{ key: BEN, allocations: [{ id: D(3), amount: 1.005 }] }, /at most 2 decimals/],
      [{ key: BEN, allocations: [{ id: D(3), amount: 10 }], method: 'Cheque' }, /Cash, Transfer or POS/],
      [{ key: BEN, allocations: [{ id: D(3), amount: 10 }], paidOn: '2026-01-01' }, /today's date/],
      [{ key: 'name:dayo', allocations: [{ id: D(8), amount: 10 }], paidOn: '2999-01-01' }, /cannot be in the future/],
      [{ key: BEN, allocations: [] }, /at least one transaction/],
      [{ key: BEN, allocations: [{ id: D(3), amount: 10 }], requestKey: 'short' }, /request key/],
    ]
    for (const [args, msg] of cases) {
      const { error } = await scenario(OWNER, pay(args))
      expect(error, JSON.stringify(args)).toMatch(msg)
    }
    expect((await db.query(`select count(*)::int n from account_payments`)).rows[0].n).toBe(0)
    expect((await db.query(`select count(*)::int n from sale_payments`)).rows[0].n).toBe(0)
  })

  it('a hand-recorded debt can be paid with a past date, a cheque and a reference', async () => {
    const { seen, error } = await scenario(OWNER, pay({ key: 'name:dayo', allocations: [{ id: D(8), amount: 900 }], method: 'Cheque', paidOn: '2026-03-10', ref: 'CHQ 0042' }),
      [`select paid_on::text d, method, balance_after::float8 b from debt_payments where debt_id = '${D(8)}' and kind = 'payment'`])
    expect(error).toBeUndefined()
    expect(seen[0]).toEqual([{ d: '2026-03-10', method: 'Cheque', b: 0 }])
  })

  it('another business: not found; anon: refused', async () => {
    expect((await scenario(STRANGER, pay({ key: BEN, allocations: [{ id: D(3), amount: 10 }] }))).error).toMatch(/Account not found/)
    expect((await scenario(null, pay({ key: BEN, allocations: [{ id: D(3), amount: 10 }] }))).error).toMatch(/permission denied/)
    const own = await scenario(STRANGER, `select record_account_payment('${OTHER}', 'receivable', 'name:x', '[{"id":"${D(3)}","amount":10}]', 'Cash', null, null, null, 'req-cross-01') r`)
    expect(own.error).toMatch(/does not belong to this customer/)
  })

  it('nobody writes or changes account payments directly', async () => {
    expect((await scenario(OWNER, `insert into account_payments (business_id, direction, party_key, amount, method, paid_on, allocations, request_key)
      values ('${BIZ}', 'receivable', 'x', 1, 'Cash', current_date, '[]', 'req-direct-1')`)).error).toMatch(/permission denied/)
  })
})

describe('record_account_payment — payables', () => {
  it('pays chosen purchases and a supply record of one supplier; each moves, with the account payment id', async () => {
    const { out, seen, error } = await scenario(OWNER,
      pay({ direction: 'payable', key: 'emzor ltd', method: 'Transfer', ref: 'TRF-12', allocations: [{ id: P(2), amount: 3000 }, { id: D(2), amount: 2000 }] }),
      [`select id, balance::float8 b, status from purchases where id in ('${P(1)}','${P(2)}') order by id`,
       `select balance::float8 b from debts where id = '${D(2)}'`,
       `select count(*)::int n from purchase_payments where allocation_id is not null`,
       `select count(*)::int n from debt_payments where allocation_id is not null`])
    expect(error).toBeUndefined()
    expect(out[0][0].r.amount).toBe(5000)
    expect(seen[0]).toEqual([{ id: P(1), b: 10000, status: 'pending' }, { id: P(2), b: 0, status: 'paid' }])
    expect(seen[1]).toEqual([{ b: 5000 }])
    expect(seen[2]).toEqual([{ n: 1 }])
    expect(seen[3]).toEqual([{ n: 1 }])
  })

  it('refuses another supplier\'s purchase, a purchase-raised debt, and more than a balance', async () => {
    for (const [allocations, msg] of [
      [[{ id: P(3), amount: 1 }], /does not belong to this supplier/],
      [[{ id: D(4), amount: 1 }], /does not belong to this supplier/],
      [[{ id: P(2), amount: 3001 }], /more than its balance/]]) {
      expect((await scenario(OWNER, pay({ direction: 'payable', key: 'emzor ltd', allocations }))).error).toMatch(msg)
    }
  })

  it('the supplier summary shows the last payment, and the profile shows purchase lines and the reference', async () => {
    await db.exec(`update purchases set items = '[{"name":"Amoxicillin","qty":10,"cost":400}]' where id = '${P(2)}'`)
    const { out, error } = await scenario(OWNER, [
      pay({ direction: 'payable', key: 'emzor ltd', ref: 'TRF-77', method: 'Transfer', allocations: [{ id: P(2), amount: 100 }], requestKey: 'req-sup-0001' }),
      `select supplier_key, last_payment_at is not null as paid from get_supplier_accounts('${BIZ}') where supplier_key = 'emzor ltd'`,
      `select get_supplier_activity('${BIZ}', 'emzor ltd') a`])
    expect(error).toBeUndefined()
    expect(out[1]).toEqual([{ supplier_key: 'emzor ltd', paid: true }])
    const a = out[2][0].a
    expect(a.supplies.find((s) => s.id === P(2)).items).toEqual([{ name: 'Amoxicillin', qty: 10, cost: 400 }])
    expect(a.payments.find((p) => p.item_id === P(2) && p.kind === 'payment').reference).toBe('TRF-77')
    // Marked as a payment over chosen items (record_account_payment), not the oldest-first account payment.
    expect(a.payments.find((p) => p.item_id === P(2) && p.kind === 'payment').chosen_items).toBe(true)
  })

  it('an oldest-first supplier payment is not marked as chosen items', async () => {
    const { out, error } = await scenario(OWNER, [
      `select record_supplier_payment('${BIZ}', 'emzor ltd', 50, 'Transfer', null, null, null) r`,
      `select get_supplier_activity('${BIZ}', 'emzor ltd') a`])
    expect(error).toBeUndefined()
    const mine = out[1][0].a.payments.filter((p) => p.allocation_id === out[0][0].r.allocation_id)
    expect(mine.length).toBeGreaterThan(0)
    expect(mine.every((p) => p.chosen_items === false)).toBe(true)
  })
  // carehub_20270120 (applied live in place): a manual "we owe" debt linked to a customer is that customer's opening
  // balance, never a supplier's record, even when the customer's name matches a supplier's.
  it('a customer\'s opening balance named like a supplier is not a supplier record and cannot be paid as one', async () => {
    const id = '00000000-0000-4000-8000-0000000000f1'
    const summary = `select supply_count::int n, supplied_total::numeric t from get_supplier_accounts('${BIZ}') where supplier_key = 'emzor ltd'`
    await db.exec('begin')
    try {
      await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ sub: UID[OWNER], email: OWNER, role: 'authenticated' })])
      await db.exec('set local role authenticated')
      const before = (await db.query(summary)).rows
      await db.exec('reset role')
      await db.exec(`insert into debts (id, business_id, direction, party_name, amount, amount_paid, balance, status, description, source, source_ref, client_id, created_at)
        values ('${id}', '${BIZ}', 'we_owe', 'Emzor Ltd', 700, 0, 700, 'pending', 'Opening balance', 'manual', 'opening_balance', '${C(2)}', '2026-03-08')`)
      await db.exec('set local role authenticated')
      expect(before.length).toBe(1)
      expect((await db.query(summary)).rows).toEqual(before)
      const act = (await db.query(`select get_supplier_activity('${BIZ}', 'emzor ltd') a`)).rows[0].a
      expect(act.supplies.some((s) => s.id === id)).toBe(false)
      await expect(db.query(pay({ direction: 'payable', key: 'emzor ltd', allocations: [{ id, amount: 100 }], requestKey: 'req-open-0001' })))
        .rejects.toThrow(/does not belong to this supplier/)
    } finally {
      await db.exec('rollback')
    }
  })
})

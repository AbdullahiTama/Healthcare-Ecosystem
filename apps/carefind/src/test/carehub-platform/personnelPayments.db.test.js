// @vitest-environment node
// carehub_20270421_personnel_payments_reporting on PGlite, after the real HR migrations (carehub_20270328 → 20270331):
// salary payments kept per employee with their status (C3, C5, C10), only payroll holders reading or writing them (C4),
// duplicate and over-payment protection (C6, C7), marking a pay run paid recording what is still unpaid and never twice
// (C8), the one personnel cost figure for authorised management only (C1, C2, C9), and no new salary expenses.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { startDatabase, migration, BIZ, OTHER, OWNER, MANAGER, PUBLISHER, HR, PAYROLL, CASHIER, NURSE, STRANGER, STAFF_ID } from './platformHarness.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })

let h
const E = {}
let OCT, NOV
const ins = (first, title) =>
  `insert into employees (business_id, first_name, last_name, job_title, start_date, status) values ('${BIZ}', '${first}', 'Test', '${title}', '2026-01-05', 'active') returning id`
const record = (o = {}) => {
  const a = { employee: E.bisi, amount: 2000000, date: '2026-11-20', method: 'Transfer', status: 'paid', period: 'November 2026', kind: 'bonus', reference: null, note: null, entry: null, key: null, ...o }
  const s = (v) => (v == null ? 'null' : `'${v}'`)
  return `select hr_record_salary_payment('${BIZ}', '${a.employee}', ${a.amount}, ${s(a.date)}, ${s(a.method)}, ${s(a.status)}, ${s(a.period)}, ${s(a.kind)},
    ${s(a.reference)}, ${s(a.note)}, ${a.entry ? `'${a.entry}'` : 'null'}, ${s(a.key)}) as r`
}
const summary = (from, before) => `select get_personnel_expense_summary('${BIZ}', ${from ? `'${from}'` : 'null'}, ${before ? `'${before}'` : 'null'}) as s`
const asService = async (sql) => {
  await h.db.exec('set role service_role')
  try { return (await h.db.query(sql)).rows } finally { await h.db.exec('reset role') }
}

// Calculated and approved by the Owner (the owner level may approve their own calculation).
async function approvedPeriod(name, start, end, payDate) {
  const id = (await h.as(OWNER, `insert into hr_payroll_periods (business_id, name, start_date, end_date, pay_date)
    values ('${BIZ}', '${name}', '${start}', '${end}', '${payDate}') returning id`))[0].id
  await h.as(OWNER, `select hr_calculate_payroll('${id}')`)
  await h.as(OWNER, `select hr_approve_payroll('${id}')`)
  return id
}

beforeAll(async () => {
  h = await startDatabase(['carehub_20270328_hr_employees.sql', 'carehub_20270329_hr_attendance.sql', 'carehub_20270330_hr_core.sql',
    'carehub_20270331_hr_advanced.sql'].map(migration))
  E.bisi = (await h.as(HR, ins('Bisi', 'Cashier')))[0].id
  E.ngozi = (await h.as(HR, ins('Ngozi', 'Nurse')))[0].id
  await h.as(HR, `select hr_link_staff('${E.bisi}', '${STAFF_ID[CASHIER]}'), hr_link_staff('${E.ngozi}', '${STAFF_ID[NURSE]}')`)
  E.other = (await h.all(`insert into employees (business_id, first_name, last_name, job_title, start_date, status)
    values ('${OTHER}', 'Olu', 'Elsewhere', 'Clerk', '2026-01-05', 'active') returning id`))[0].id
  await h.as(PAYROLL, `select hr_set_compensation('${E.bisi}', '2026-01-05', 'monthly', 15000000, null, '[]', 'Offer letter')`)
  await h.as(PAYROLL, `select hr_set_compensation('${E.ngozi}', '2026-01-05', 'monthly', 12000000, null, '[]', 'Offer letter')`)
  // October was paid before payment records existed: the migration backfills it.
  OCT = await approvedPeriod('October 2026', '2026-10-01', '2026-10-31', '2026-10-28')
  await h.as(PAYROLL, `select hr_mark_payroll_paid('${OCT}', 'GTB-BULK-2026-10')`)

  // The live expenses table, reduced to what the guard reads; one salary expense recorded the old way.
  await h.db.exec(`
    create table if not exists expenses (id uuid primary key default gen_random_uuid(), business_id uuid, category text, description text,
      amount numeric, date text, created_at timestamp default now());
    alter table expenses enable row level security;
    create policy "expenses: members" on expenses for all to authenticated
      using (business_id in (select current_business_ids())) with check (business_id in (select current_business_ids()));
    grant all on expenses to authenticated, service_role;
    insert into expenses (id, business_id, category, description, amount, date) values
      ('f0000000-0000-4000-8000-000000000001', '${BIZ}', 'Salary', 'September salaries', 270000, '2026-09-30');
  `)
  await h.db.exec(migration('carehub_20270421_personnel_payments_reporting.sql'))
  // "Store Lead" (PUBLISHER) is management that may see the personnel total, and nothing of payroll.
  await h.all(`update roles set permissions = permissions || '{"canViewPersonnelCosts": true}' where name = 'Store Lead'`)
})

describe('pay runs already paid are backfilled', () => {
  it('one paid payment per payslip, dated on the pay date, with the run\'s reference', async () => {
    expect(await h.all(`select employee_name, amount_kobo::float8 as amount, payment_date::text, reference, status, source, request_key like 'payroll:%' as keyed
      from hr_salary_payments where period_id = '${OCT}' order by employee_name`)).toEqual([
      { employee_name: 'Bisi Test', amount: 15000000, payment_date: '2026-10-28', reference: 'GTB-BULK-2026-10', status: 'paid', source: 'backfill', keyed: true },
      { employee_name: 'Ngozi Test', amount: 12000000, payment_date: '2026-10-28', reference: 'GTB-BULK-2026-10', status: 'paid', source: 'backfill', keyed: true },
    ])
  })
})

describe('C4: salary payments are payroll holders\' alone', () => {
  it('nobody else reads, lists or writes them, at any layer', async () => {
    expect((await h.as(PAYROLL, `select count(*)::int as n from hr_salary_payments`))[0].n).toBe(2)
    expect((await h.as(OWNER, `select count(*)::int as n from hr_salary_payments`))[0].n).toBe(2)
    for (const who of [HR, MANAGER, PUBLISHER, CASHIER, STRANGER]) {
      expect(await h.as(who, `select * from hr_salary_payments`)).toEqual([])
      expect(await h.fails(who, record())).toMatch(/not allowed to record salary payments/)
      expect(await h.fails(who, `select hr_list_salary_payments('${BIZ}')`)).toMatch(/not allowed to see salary payments/)
    }
    // the employee does not see their own payment records here (payslips are their view of pay)
    expect(await h.as(CASHIER, `select * from hr_salary_payments where employee_id = '${E.bisi}'`)).toEqual([])
    expect(await h.fails(null, `select * from hr_salary_payments`)).toMatch(/permission denied/)
    expect(await h.fails(null, record())).toMatch(/permission denied/)
    expect(await h.fails(PAYROLL, `insert into hr_salary_payments (business_id, employee_id, employee_name, pay_period, amount_kobo, payment_date, method)
      values ('${BIZ}', '${E.bisi}', 'Bisi', 'Nov', 100, '2026-11-01', 'Cash')`)).toMatch(/permission denied/)
    expect(await h.fails(PAYROLL, `update hr_salary_payments set amount_kobo = 1`)).toMatch(/permission denied/)
    expect(await h.fails(PAYROLL, `delete from hr_salary_payments`)).toMatch(/permission denied/)
  })

  it('a payroll holder of one business cannot touch another\'s', async () => {
    expect(await h.fails(PAYROLL, `select hr_record_salary_payment('${OTHER}', '${E.other}', 100, '2026-11-01', 'Cash')`)).toMatch(/not allowed/)
    expect(await h.fails(PAYROLL, `select hr_record_salary_payment('${BIZ}', '${E.other}', 100, '2026-11-01', 'Cash', 'paid', 'November 2026')`)).toMatch(/Employee not found/)
  })
})

describe('C3, C5: recording a salary payment', () => {
  it('keeps staff, amount, period, date, method, reference, status and who recorded it', async () => {
    const r = (await h.as(PAYROLL, record({ key: 'sal-key-0001', reference: 'TRF-901', note: 'Q3 target' })))[0].r
    expect(r).toMatchObject({ employee_name: 'Bisi Test', amount_kobo: 2000000, pay_period: 'November 2026', kind: 'bonus', payment_date: '2026-11-20',
      method: 'Transfer', reference: 'TRF-901', status: 'paid', source: 'manual', replayed: false })
    expect(r.recorded_by).toBeTruthy()
    expect(r.paid_marked_by).toBe(r.recorded_by)
    const audit = await h.all(`select action, actor_email from hr_audit_events where scope = 'payroll' and entity = 'hr_salary_payments' and entity_id = '${r.id}'`)
    expect(audit).toEqual([{ action: 'insert', actor_email: PAYROLL }])
  })

  it('a retry with the same request key returns the payment already recorded; the key cannot be reused for another', async () => {
    const before = (await h.one(`select count(*)::int as n from hr_salary_payments`)).n
    const again = (await h.as(PAYROLL, record({ key: 'sal-key-0001', reference: 'TRF-901' })))[0].r
    expect(again.replayed).toBe(true)
    expect((await h.one(`select count(*)::int as n from hr_salary_payments`)).n).toBe(before)
    expect(await h.fails(PAYROLL, record({ key: 'sal-key-0001', amount: 999 }))).toMatch(/already used for another payment/)
  })

  it('an identical payment under a new key is refused as a duplicate; a different amount or date is not', async () => {
    expect(await h.fails(PAYROLL, record({ key: 'sal-key-0002' }))).toMatch(/already recorded/)
    expect((await h.as(PAYROLL, record({ key: 'sal-key-0003', amount: 2500000 })))[0].r.status).toBe('paid')
  })

  it('validates the amount, method, kind, period and date (a paid payment cannot be in the future; pending may be)', async () => {
    expect(await h.fails(PAYROLL, record({ amount: 0 }))).toMatch(/greater than zero/)
    expect(await h.fails(PAYROLL, record({ method: 'Crypto' }))).toMatch(/how it was paid/)
    expect(await h.fails(PAYROLL, record({ kind: 'gift' }))).toMatch(/salary, allowance, bonus or other/)
    expect(await h.fails(PAYROLL, record({ period: null }))).toMatch(/pay period/)
    expect(await h.fails(PAYROLL, record({ status: 'failed' }))).toMatch(/pending or paid/)
    const future = (await h.one(`select (hr_today('${BIZ}') + 5)::text as d`)).d
    expect(await h.fails(PAYROLL, record({ date: future }))).toMatch(/cannot be dated after today/)
    expect((await h.as(PAYROLL, record({ date: future, status: 'pending', kind: 'salary', amount: 300000, key: 'sal-key-0004' })))[0].r.status).toBe('pending')
  })
})

describe('C10: status changes are steps, never edits', () => {
  let pending, paid
  beforeAll(async () => {
    pending = (await h.as(PAYROLL, record({ status: 'pending', kind: 'allowance', amount: 400000, date: '2026-11-25', key: 'sal-key-0010' })))[0].r.id
    paid = (await h.as(PAYROLL, record({ kind: 'allowance', amount: 450000, date: '2026-11-26', key: 'sal-key-0011' })))[0].r.id
  })

  it('pending → paid sets the date and reference; a retry changes nothing', async () => {
    const r = (await h.as(PAYROLL, `select hr_set_salary_payment_status('${pending}', 'paid', null, '2026-11-27', 'TRF-777') as r`))[0].r
    expect(r).toMatchObject({ status: 'paid', payment_date: '2026-11-27', reference: 'TRF-777', unchanged: false })
    const again = (await h.as(PAYROLL, `select hr_set_salary_payment_status('${pending}', 'paid') as r`))[0].r
    expect(again).toMatchObject({ status: 'paid', payment_date: '2026-11-27', unchanged: true })
  })

  it('failed and reversed need a reason and are final', async () => {
    expect(await h.fails(PAYROLL, `select hr_set_salary_payment_status('${paid}', 'reversed', '')`)).toMatch(/Say why/)
    const r = (await h.as(PAYROLL, `select hr_set_salary_payment_status('${paid}', 'reversed', 'Paid to the wrong account') as r`))[0].r
    expect(r).toMatchObject({ status: 'reversed', status_reason: 'Paid to the wrong account' })
    expect(await h.fails(PAYROLL, `select hr_set_salary_payment_status('${paid}', 'paid')`)).toMatch(/reversed payment cannot be marked paid/)
    expect(await h.fails(PAYROLL, `select hr_set_salary_payment_status('${paid}', 'failed', 'Bounced')`)).toMatch(/cannot be marked failed/)
    expect(await h.fails(HR, `select hr_set_salary_payment_status('${pending}', 'failed', 'Bounced')`)).toMatch(/not found/)
  })

  it('every change is in the payroll audit trail with who made it', async () => {
    const rows = await h.all(`select action, actor_email, after ->> 'status' as status from hr_audit_events
      where entity = 'hr_salary_payments' and entity_id in ('${pending}', '${paid}') order by id`)
    expect(rows.filter((r) => r.action === 'update').map((r) => r.status).sort()).toEqual(['paid', 'reversed'])
    expect(rows.every((r) => r.actor_email === PAYROLL)).toBe(true)
  })
})

describe('C6–C8: payslips and pay runs', () => {
  let bisiEntry, ngoziEntry
  beforeAll(async () => {
    NOV = await approvedPeriod('November 2026', '2026-11-01', '2026-11-30', '2026-11-28')
    bisiEntry = (await h.one(`select id from hr_payroll_entries where period_id = '${NOV}' and employee_id = '${E.bisi}'`)).id
    ngoziEntry = (await h.one(`select id from hr_payroll_entries where period_id = '${NOV}' and employee_id = '${E.ngozi}'`)).id
  })

  it('a part payment against a payslip is limited to what is still to pay on it', async () => {
    const r = (await h.as(PAYROLL, record({ entry: bisiEntry, period: null, kind: 'salary', amount: 5000000, date: '2026-11-15', key: 'sal-key-0020' })))[0].r
    expect(r).toMatchObject({ pay_period: 'November 2026', period_id: NOV, entry_id: bisiEntry })
    expect(await h.fails(PAYROLL, record({ entry: bisiEntry, kind: 'salary', amount: 10000001, date: '2026-11-16', key: 'sal-key-0021' })))
      .toMatch(/more than is still to pay on this payslip \(\d[\d,]*\.\d\d\)/)
    expect(await h.fails(PAYROLL, record({ entry: ngoziEntry, employee: E.bisi, kind: 'salary', amount: 1, key: 'sal-key-0022' }))).toMatch(/Payslip not found/)
  })

  it('a draft payroll\'s payslip cannot be paid', async () => {
    const dec = (await h.as(OWNER, `insert into hr_payroll_periods (business_id, name, start_date, end_date) values ('${BIZ}', 'December 2026', '2026-12-01', '2026-12-31') returning id`))[0].id
    await h.as(OWNER, `select hr_calculate_payroll('${dec}')`)
    const draftEntry = (await h.one(`select id from hr_payroll_entries where period_id = '${dec}' and employee_id = '${E.bisi}'`)).id
    expect(await h.fails(PAYROLL, record({ entry: draftEntry, kind: 'salary', amount: 1, key: 'sal-key-0023' }))).toMatch(/Approve this payroll/)
  })

  it('marking the run paid records what is still unpaid on each payslip, once (no double counting)', async () => {
    await h.as(PAYROLL, `select hr_mark_payroll_paid('${NOV}', 'GTB-BULK-2026-11')`)
    const rows = await h.all(`select employee_name, source, amount_kobo::float8 as amount, payment_date::text, method from hr_salary_payments
      where period_id = '${NOV}' order by employee_name, source`)
    expect(rows).toEqual([
      { employee_name: 'Bisi Test', source: 'manual', amount: 5000000, payment_date: '2026-11-15', method: 'Transfer' },
      { employee_name: 'Bisi Test', source: 'payroll_run', amount: 10000000, payment_date: '2026-11-28', method: 'Transfer' },
      { employee_name: 'Ngozi Test', source: 'payroll_run', amount: 12000000, payment_date: '2026-11-28', method: 'Transfer' },
    ])
    const owed = await h.all(`select x.net_kobo::float8 as net, sum(s.amount_kobo)::float8 as paid from hr_payroll_entries x
      join hr_salary_payments s on s.entry_id = x.id and s.status in ('pending', 'paid') where x.period_id = '${NOV}' group by x.id, x.net_kobo`)
    expect(owed.every((o) => o.net === o.paid)).toBe(true)
    expect(await h.fails(PAYROLL, `select hr_mark_payroll_paid('${NOV}', 'AGAIN-001')`)).toMatch(/Only an approved payroll/)
    expect(await h.fails(HR, `select hr_mark_payroll_paid('${NOV}', 'X-001')`)).toMatch(/not allowed/)
  })

  it('the method can be given; the previous two-argument call still works', async () => {
    expect((await h.all(`select count(*)::int as n from pg_proc where proname = 'hr_mark_payroll_paid'`))[0].n).toBe(1)
    const sig = (await h.one(`select pg_get_function_identity_arguments('hr_mark_payroll_paid'::regproc) as a`)).a
    expect(sig).toBe('p_period uuid, p_reference text, p_method text')
  })
})

describe('C1, C2, C9: the personnel cost total', () => {
  it('authorised management sees one figure: paid payments by payment date, failed / reversed / pending left out', async () => {
    // November: 2,000,000 + 2,500,000 (bonuses) + 400,000 (pending → paid) + 5,000,000 + 10,000,000 + 12,000,000; the reversed
    // 450,000 is out, and the pending 300,000 dated in the future is not paid.
    const s = (await h.as(OWNER, summary('2026-11-01', '2026-12-01')))[0].s
    expect(s).toMatchObject({ allowed: true, paid_kobo: 31900000, payment_count: 6 })
    expect(Object.keys(s).sort()).toEqual(['allowed', 'before', 'from', 'paid_kobo', 'payment_count', 'pending_kobo'])
    expect((await h.as(PUBLISHER, summary('2026-11-01', '2026-12-01')))[0].s.paid_kobo).toBe(31900000)
    expect((await h.as(PAYROLL, summary('2026-10-01', '2026-11-01')))[0].s).toMatchObject({ allowed: true, paid_kobo: 27000000 })
  })

  it('the end of the period is exclusive and the business\'s own dates are used', async () => {
    expect((await h.as(OWNER, summary('2026-10-28', '2026-10-29')))[0].s.paid_kobo).toBe(27000000)
    // 28 November (the run's pay date) is the exclusive end: its 22,000,000 is out, and in the next day's window
    expect((await h.as(OWNER, summary('2026-10-29', '2026-11-28')))[0].s.paid_kobo).toBe(9900000)
    expect((await h.as(OWNER, summary('2026-11-28', '2026-11-29')))[0].s.paid_kobo).toBe(22000000)
    expect(await h.fails(OWNER, summary('2026-11-02', '2026-11-01'))).toMatch(/end after it starts/)
  })

  it('everyone else is told only that they may not see it: no number to work back from', async () => {
    for (const who of [HR, MANAGER, CASHIER, NURSE]) {
      expect((await h.as(who, summary('2026-11-01', '2026-12-01')))[0].s).toEqual({ allowed: false })
    }
    expect(await h.fails(STRANGER, summary(null, null))).toMatch(/business you belong to/)
    expect(await h.fails(null, summary(null, null))).toMatch(/permission denied/)
  })

  it('only the owner can give a role the switch (it is confidential like payroll)', async () => {
    expect(await h.fails(MANAGER, `insert into roles (business_id, name, permissions) values ('${BIZ}', 'Finance', '{"canViewPersonnelCosts": true}')`))
      .toMatch(/Only the business owner/)
    expect(await h.fails(MANAGER, `update roles set permissions = permissions || '{"canViewPersonnelCosts": true}' where name = 'HR Officer'`))
      .toMatch(/Only the business owner/)
    const r = await h.scenario(OWNER, `insert into roles (business_id, name, permissions) values ('${BIZ}', 'Finance', '{"canViewPersonnelCosts": true}') returning name`)
    expect(r.error).toBeUndefined()
  })
})

describe('Expenses: operational costs only', () => {
  it('ordinary expenses are recorded as before', async () => {
    const r = await h.scenario(CASHIER, `insert into expenses (business_id, category, amount, date) values ('${BIZ}', 'Rent', 100000, '2026-11-02') returning category`)
    expect(r.error).toBeUndefined()
  })

  it('a new salary, wage, bonus or allowance expense is refused, as is changing an expense to one', async () => {
    for (const cat of ['Salary', ' wages ', 'Bonus', 'Allowances', 'PAYROLL']) {
      expect(await h.fails(OWNER, `insert into expenses (business_id, category, amount, date) values ('${BIZ}', '${cat}', 1, '2026-11-02')`))
        .toMatch(/recorded in Human Resources, Payroll/)
    }
    const rent = (await h.all(`insert into expenses (business_id, category, amount, date) values ('${BIZ}', 'Rent', 5, '2026-11-02') returning id`))[0].id
    expect(await h.fails(OWNER, `update expenses set category = 'Salary' where id = '${rent}'`)).toMatch(/Payroll/)
  })

  it('a salary expense recorded before stays as it was and can still be corrected or re-categorised', async () => {
    const r = await h.scenario(OWNER, [
      `update expenses set description = 'September salaries (old way)' where id = 'f0000000-0000-4000-8000-000000000001' returning category`,
      `update expenses set category = 'Other' where id = 'f0000000-0000-4000-8000-000000000001' returning category`,
    ])
    expect(r.error).toBeUndefined()
    expect(r.out).toEqual([[{ category: 'Salary' }], [{ category: 'Other' }]])
    // the database's own server code is not refused
    expect(await asService(`insert into expenses (business_id, category, amount, date) values ('${BIZ}', 'Salary', 1, '2026-11-02') returning category`))
      .toEqual([{ category: 'Salary' }])
  })
})

describe('grants', () => {
  it('no function is executable by anon; the guard and trigger functions by nobody on the API', async () => {
    const rows = await h.all(`select p.proname, has_function_privilege('anon', p.oid, 'execute') as anon,
        has_function_privilege('authenticated', p.oid, 'execute') as auth
      from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('can_view_personnel_costs', 'hr_record_salary_payment',
        'hr_set_salary_payment_status', 'hr_list_salary_payments', 'hr_mark_payroll_paid', 'get_personnel_expense_summary',
        'hr_salary_payments_guard', 'expenses_refuse_personnel') order by 1`)
    expect(rows.every((r) => r.anon === false)).toBe(true)
    expect(rows.filter((r) => r.auth).map((r) => r.proname)).toEqual(['can_view_personnel_costs', 'get_personnel_expense_summary',
      'hr_list_salary_payments', 'hr_mark_payroll_paid', 'hr_record_salary_payment', 'hr_set_salary_payment_status'])
  })

  it('lists for payroll with totals by status and an exclusive end', async () => {
    const l = (await h.as(PAYROLL, `select hr_list_salary_payments('${BIZ}', '2026-11-01', '2026-12-01', '${E.bisi}', null, 2, 0) as l`))[0].l
    expect(l.rows).toHaveLength(2)
    expect(l.total).toBe(6)
    expect(l.summary).toMatchObject({ paid_kobo: 19900000, reversed_kobo: 450000, paid_count: 5 })
    expect(await h.fails(PAYROLL, `select hr_list_salary_payments('${BIZ}', null, null, null, 'lost')`)).toMatch(/Unknown payment status/)
  })
})

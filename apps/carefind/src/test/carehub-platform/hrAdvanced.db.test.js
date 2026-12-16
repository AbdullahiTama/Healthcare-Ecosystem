// @vitest-environment node
// carehub_20270331_hr_advanced on PGlite: pay kept to payroll holders, versioned pay, payroll figures from attendance,
// overtime and leave (no tax or statutory calculation: only the business's own components), a second person to approve,
// locked approved payrolls, payslips for the employee alone; performance reviews, training records, recognition and
// warnings, self-service changes, reminders that are sent once, and reports that check their own permission.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import {
  startDatabase, migration, BIZ, BRANCH, OWNER, MANAGER, PUBLISHER, HR, PAYROLL, CASHIER, NURSE, STRANGER, STAFF_ID, json,
} from './platformHarness.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })

let h
const E = {}
const C = {}
const T = {}
let NOV
const ins = (biz, first, title) =>
  `insert into employees (business_id, first_name, last_name, job_title, start_date, status) values ('${biz}', '${first}', 'Test', '${title}', '2026-01-05', 'active') returning id`
const at = (emp, type, local) =>
  `insert into attendance_events (business_id, employee_id, event_type, occurred_at, method, verification)
   values ((select business_id from employees where id = '${emp}'), '${emp}', '${type}', timestamp '${local}' at time zone 'Africa/Lagos', 'web', 'none')`
const entry = (emp) => `select lines, gross_kobo::float8 as gross, deductions_kobo::float8 as ded, net_kobo::float8 as net, warnings,
  scheduled_days, present_days, worked_minutes, overtime_minutes, absent_days, paid_leave_days, unpaid_leave_days
  from hr_payroll_entries where period_id = '${NOV}' and employee_id = '${emp}'`
const lines = (row) => row.lines.map((l) => [l.label, l.kind, l.amount_kobo])
const asService = async (sql) => {
  await h.db.exec('set role service_role')
  try { return (await h.db.query(sql)).rows } finally { await h.db.exec('reset role') }
}

beforeAll(async () => {
  h = await startDatabase(['carehub_20270328_hr_employees.sql', 'carehub_20270329_hr_attendance.sql', 'carehub_20270330_hr_core.sql',
    'carehub_20270331_hr_advanced.sql'].map(migration))
  // "Store Lead" is a second payroll holder (for separation of duties) and approves ordinary leave
  await h.all(`update roles set permissions = permissions || '{"canManagePayroll": true, "canApproveLeave": true}' where name = 'Store Lead'`)
  E.bisi = (await h.as(HR, ins(BIZ, 'Bisi', 'Cashier')))[0].id
  E.ngozi = (await h.as(HR, ins(BIZ, 'Ngozi', 'Nurse')))[0].id
  E.musa = (await h.as(HR, ins(BIZ, 'Musa', 'Store Manager')))[0].id
  await h.as(HR, `select hr_link_staff('${E.bisi}', '${STAFF_ID[CASHIER]}'), hr_link_staff('${E.ngozi}', '${STAFF_ID[NURSE]}'),
                         hr_link_staff('${E.musa}', '${STAFF_ID[MANAGER]}')`)
  await h.as(HR, `select hr_change_assignment('${E.bisi}', 'manager_change', current_date, '{"manager_id": "${E.musa}"}', 'Line manager')`)
  const day = (await h.as(HR, `insert into attendance_shifts (business_id, name, start_time, end_time, unpaid_break_minutes)
                               values ('${BIZ}', 'Day', '08:00', '17:00', 60) returning id`))[0].id
  await h.as(HR, `insert into attendance_schedules (employee_id, shift_id, effective_from) values ('${E.bisi}', '${day}', '2026-11-02'), ('${E.ngozi}', '${day}', '2026-11-02')`)
  // November: Bisi works a long Monday (2h overtime) and takes a day's unpaid leave; Ngozi works two days and one paid leave day
  await h.all(at(E.bisi, 'clock_in', '2026-11-02 08:00'))
  await h.all(at(E.bisi, 'clock_out', '2026-11-02 18:00'))
  for (const d of ['2026-11-03', '2026-11-04']) {
    await h.all(at(E.ngozi, 'clock_in', `${d} 08:00`))
    await h.all(at(E.ngozi, 'clock_out', `${d} 17:00`))
  }
  T.annual = (await h.as(HR, `insert into hr_leave_types (business_id, name) values ('${BIZ}', 'Annual leave') returning id`))[0].id
  T.unpaid = (await h.as(HR, `insert into hr_leave_types (business_id, name, paid, counts_against_balance) values ('${BIZ}', 'Unpaid leave', false, false) returning id`))[0].id
  T.sick = (await h.as(HR, `insert into hr_leave_types (business_id, name, is_sickness, counts_against_balance) values ('${BIZ}', 'Sick leave', true, false) returning id`))[0].id
  await h.as(HR, `insert into hr_leave_entitlements (employee_id, leave_type_id, year, days) values ('${E.ngozi}', '${T.annual}', 2026, 20)`)
  const u = (await h.as(CASHIER, `select id from hr_request_leave('${E.bisi}', '${T.unpaid}', '2026-11-06', '2026-11-06')`))[0].id
  await h.as(MANAGER, `select hr_decide_leave('${u}', true)`)
  const a = (await h.as(NURSE, `select id from hr_request_leave('${E.ngozi}', '${T.annual}', '2026-11-05', '2026-11-05')`))[0].id
  await h.as(HR, `select hr_decide_leave('${a}', true)`)
  await h.as(NURSE, `select hr_request_leave('${E.ngozi}', '${T.sick}', '2026-12-01', '2026-12-01', 'Migraine')`)
  // the business's own components: nothing is seeded, nothing statutory is calculated
  for (const [key, name, kind] of [['transport', 'Transport allowance', 'earning'], ['paye', 'PAYE (as advised by our accountant)', 'deduction'],
    ['bonus', 'Performance bonus', 'earning'], ['loan', 'Staff loan', 'deduction']]) {
    C[key] = (await h.as(PAYROLL, `insert into hr_pay_components (business_id, name, kind) values ('${BIZ}', '${name}', '${kind}') returning id`))[0].id
  }
  await h.as(PAYROLL, `select hr_set_compensation('${E.bisi}', '2026-01-05', 'monthly', 15000000, 100000,
    ${json([{ component_id: C.transport, amount_kobo: 2000000 }, { component_id: C.paye, amount_kobo: 500000 }])}, 'Offer letter')`)
  await h.as(PAYROLL, `select hr_set_compensation('${E.ngozi}', '2026-01-05', 'daily', 800000, null, '[]', 'Offer letter')`)
})

describe('pay is confidential', () => {
  it('is read by payroll holders only: not HR administration, managers, the employee or another business', async () => {
    expect((await h.as(PAYROLL, `select count(*)::int as n from hr_compensation`))[0].n).toBe(2)
    expect((await h.as(OWNER, `select count(*)::int as n from hr_compensation`))[0].n).toBe(2)
    for (const who of [HR, MANAGER, CASHIER, NURSE, STRANGER]) {
      expect(await h.as(who, `select * from hr_compensation`)).toEqual([])
      expect(await h.as(who, `select * from hr_pay_components`)).toEqual([])
    }
    expect(await h.fails(HR, `select hr_set_compensation('${E.musa}', '2026-01-05', 'monthly', 1, null, '[]', 'Raise')`)).toMatch(/not allowed to set pay/)
    expect(await h.fails(PAYROLL, `insert into hr_compensation (business_id, employee_id, effective_from, pay_basis, base_amount_kobo, reason)
      values ('${BIZ}', '${E.musa}', '2026-01-05', 'monthly', 1, 'x')`)).toMatch(/permission denied/)
    expect(await h.fails(CASHIER, `select * from attendance_day_rows('${BIZ}', '2026-11-01', '2026-11-30', null)`)).toMatch(/permission denied/)
    expect(await h.as(HR, `select * from hr_audit_events where scope = 'payroll'`)).toEqual([])
  })

  it('takes only the business\'s own active components', async () => {
    const other = (await h.as(STRANGER, `insert into hr_pay_components (business_id, name, kind) values ('b0000000-0000-4000-8000-000000000001', 'Other', 'earning') returning id`))[0].id
    expect(await h.fails(PAYROLL, `select hr_set_compensation('${E.musa}', '2026-01-05', 'monthly', 1, null, ${json([{ component_id: other, amount_kobo: 5 }])}, 'Raise')`))
      .toMatch(/component not found/)
    expect(await h.fails(PAYROLL, `select hr_set_compensation('${E.musa}', '2026-01-05', 'monthly', 1, null, ${json([{ component_id: C.bonus, amount_kobo: 'lots' }])}, 'Raise')`))
      .toMatch(/component and an amount/)
    expect(await h.fails(PAYROLL, `update hr_pay_components set kind = 'deduction' where id = '${C.bonus}'`)).toMatch(/keeps its business and kind/)
  })
})

describe('pay versions', () => {
  it('a change mid-period is paid pro rata, day by day', async () => {
    const r = await h.scenario(PAYROLL, [
      `select hr_set_compensation('${E.bisi}', '2026-11-16', 'monthly', 18000000, null, '[]', 'Promotion')`,
    ], [`select effective_to::text from hr_compensation where employee_id = '${E.bisi}' order by effective_from`])
    expect(r.seen[0]).toEqual([{ effective_to: '2026-11-15' }, { effective_to: null }])
    const p = await h.scenario(PAYROLL, [
      `select hr_set_compensation('${E.bisi}', '2026-11-16', 'monthly', 18000000, null, '[]', 'Promotion')`,
      `insert into hr_payroll_periods (business_id, name, start_date, end_date) values ('${BIZ}', 'Trial', '2026-11-01', '2026-11-30')`,
      `select hr_calculate_payroll((select id from hr_payroll_periods where name = 'Trial'))`,
      `select lines from hr_payroll_entries where employee_id = '${E.bisi}'`,
    ])
    expect(p.error).toBeUndefined()
    expect(lines(p.out[3][0]).filter(([l]) => l.startsWith('Basic pay'))).toEqual([
      ['Basic pay (15 of 30 days)', 'earning', 7500000], ['Basic pay (15 of 30 days)', 'earning', 9000000]])
    expect(lines(p.out[3][0]).filter(([l]) => l === 'Transport allowance')).toEqual([['Transport allowance', 'earning', 1000000]])
  })

  it('keeps every version: a new one cannot start before the latest', async () => {
    await h.as(PAYROLL, `select hr_set_compensation('${E.bisi}', '2026-12-01', 'monthly', 18000000, 120000,
      ${json([{ component_id: C.transport, amount_kobo: 2500000 }])}, 'Annual review')`)
    expect(await h.fails(PAYROLL, `select hr_set_compensation('${E.bisi}', '2026-06-01', 'monthly', 1, null, '[]', 'Backdated')`)).toMatch(/already starts/)
    expect(await h.fails(PAYROLL, `select hr_set_compensation('${E.bisi}', '2027-01-01', 'monthly', 1, null, '[]', '')`)).toMatch(/reason is required/)
    expect(await h.as(PAYROLL, `select effective_from::text, effective_to::text, base_amount_kobo::float8 as base from hr_compensation
      where employee_id = '${E.bisi}' order by effective_from`)).toEqual([
      { effective_from: '2026-01-05', effective_to: '2026-11-30', base: 15000000 }, { effective_from: '2026-12-01', effective_to: null, base: 18000000 }])
  })
})

describe('running payroll', () => {
  beforeAll(async () => {
    NOV = (await h.as(PAYROLL, `insert into hr_payroll_periods (business_id, name, start_date, end_date, pay_date)
                                values ('${BIZ}', 'November 2026', '2026-11-01', '2026-11-30', '2026-11-28') returning id`))[0].id
  })

  it('periods do not overlap, start as drafts and are payroll holders\' alone', async () => {
    expect(await h.fails(PAYROLL, `insert into hr_payroll_periods (business_id, name, start_date, end_date) values ('${BIZ}', 'Mid', '2026-11-15', '2026-12-14')`))
      .toMatch(/overlaps/)
    expect(await h.fails(PAYROLL, `insert into hr_payroll_periods (business_id, name, start_date, end_date, status) values ('${BIZ}', 'Dec', '2026-12-01', '2026-12-31', 'approved')`))
      .toMatch(/starts as a draft/)
    expect(await h.fails(PAYROLL, `insert into hr_payroll_periods (business_id, name, start_date, end_date) values ('${BIZ}', 'Quarter', '2027-01-01', '2027-03-31')`))
      .toMatch(/check constraint/)
    expect(await h.fails(HR, `insert into hr_payroll_periods (business_id, name, start_date, end_date) values ('${BIZ}', 'Dec', '2026-12-01', '2026-12-31')`))
      .toMatch(/row-level security/)
    expect(await h.fails(HR, `select hr_calculate_payroll('${NOV}')`)).toMatch(/not allowed/)
    expect(await h.fails(PAYROLL, `update hr_payroll_periods set status = 'approved' where id = '${NOV}'`)).toMatch(/calculate, approve and paid/)
  })

  it('calculates from the pay structure, attendance, overtime and leave, and lists who has no pay set', async () => {
    const r = (await h.as(PAYROLL, `select hr_calculate_payroll('${NOV}') as r`))[0].r
    expect(r.entries).toBe(2)
    expect(r.missing_compensation).toEqual([{ employee_id: E.musa, name: 'Musa Test' }])
    const bisi = (await h.as(PAYROLL, entry(E.bisi)))[0]
    expect(lines(bisi)).toEqual([
      ['Basic pay', 'earning', 15000000],
      ['Overtime (2.00 h)', 'earning', 200000],
      ['Transport allowance', 'earning', 2000000],
      ['PAYE (as advised by our accountant)', 'deduction', 500000],
    ])
    expect(bisi).toMatchObject({ gross: 17200000, ded: 500000, net: 16700000, scheduled_days: 21, present_days: 1, worked_minutes: 600,
      overtime_minutes: 120, absent_days: 19, unpaid_leave_days: 1, paid_leave_days: 0, warnings: [] })
    const ngozi = (await h.as(PAYROLL, entry(E.ngozi)))[0]
    expect(lines(ngozi)).toEqual([['Days worked (2)', 'earning', 1600000], ['Paid leave (1 day(s))', 'earning', 800000]])
    expect(ngozi).toMatchObject({ gross: 2400000, net: 2400000, overtime_minutes: 120, warnings: ['overtime_without_rate'] })
    // recalculating a draft replaces its figures; nothing is doubled
    await h.as(PAYROLL, `select hr_calculate_payroll('${NOV}')`)
    expect((await h.as(PAYROLL, `select count(*)::int as n from hr_payroll_entries where period_id = '${NOV}'`))[0].n).toBe(2)
  })

  it('deducts unpaid leave and absence only when the business turns them on', async () => {
    const r = await h.scenario(PAYROLL, [`insert into hr_payroll_settings (business_id, deduct_unpaid_leave) values ('${BIZ}', true)`,
      `select hr_calculate_payroll('${NOV}')`, entry(E.bisi)])
    expect(lines(r.out[2][0]).find(([l]) => l.startsWith('Unpaid leave'))).toEqual(['Unpaid leave (1 day(s))', 'deduction', 714286]) // 15,000,000 / 21 working days
    expect(lines(r.out[2][0]).find(([l]) => l.startsWith('Absence'))).toBeUndefined()
  })

  it('is invisible to the employee until it is approved', async () => {
    expect(await h.as(CASHIER, `select * from hr_my_payslips()`)).toEqual([])
    const id = (await h.one(`select id from hr_payroll_entries where employee_id = '${E.bisi}'`)).id
    expect(await h.fails(CASHIER, `select hr_payslip('${id}')`)).toMatch(/not found/)
    expect(await h.as(CASHIER, `select * from hr_payroll_entries`)).toEqual([])
  })
})

describe('adjustments and approval', () => {
  let bonus
  it('one-off adjustments need a second payroll holder and send the payroll back for recalculation', async () => {
    bonus = (await h.as(PAYROLL, `select id from hr_add_pay_adjustment('${NOV}', '${E.bisi}', '${C.bonus}', 1000000, 'Stocktake bonus')`))[0].id
    expect(await h.fails(PUBLISHER, `select hr_approve_payroll('${NOV}')`)).toMatch(/pending adjustments/)
    expect(await h.fails(PAYROLL, `select hr_decide_pay_adjustment('${bonus}', true)`)).toMatch(/Another payroll holder/)
    expect(await h.fails(PUBLISHER, `select hr_decide_pay_adjustment('${bonus}', false)`)).toMatch(/reason for rejecting/)
    await h.as(PUBLISHER, `select hr_decide_pay_adjustment('${bonus}', true)`)
    expect((await h.one(`select status from hr_payroll_periods where id = '${NOV}'`)).status).toBe('draft')
    expect(await h.fails(PUBLISHER, `select hr_approve_payroll('${NOV}')`)).toMatch(/Calculate this payroll before approving/)
    const loan = (await h.as(PAYROLL, `select id from hr_add_pay_adjustment('${NOV}', '${E.ngozi}', '${C.loan}', 50000, 'Loan repayment')`))[0].id
    await h.as(PUBLISHER, `select hr_decide_pay_adjustment('${loan}', false, 'Loan already settled')`)
    expect(await h.fails(PAYROLL, `insert into hr_pay_adjustments (period_id, business_id, employee_id, component_id, amount_kobo, note)
      values ('${NOV}', '${BIZ}', '${E.bisi}', '${C.bonus}', 5, 'Sneaky')`)).toMatch(/permission denied/)
  })

  it('is approved by someone other than the person who calculated it, then locked', async () => {
    await h.as(PAYROLL, `select hr_calculate_payroll('${NOV}')`)
    expect(lines((await h.as(PAYROLL, entry(E.bisi)))[0]).at(-1)).toEqual(['Performance bonus', 'earning', 1000000])
    expect(lines((await h.as(PAYROLL, entry(E.ngozi)))[0]).find(([l]) => l === 'Staff loan')).toBeUndefined() // rejected
    expect(await h.fails(PAYROLL, `select hr_approve_payroll('${NOV}')`)).toMatch(/Another payroll holder must approve a payroll you calculated/)
    expect(await h.fails(HR, `select hr_approve_payroll('${NOV}')`)).toMatch(/not allowed/)
    await h.as(PUBLISHER, `select hr_approve_payroll('${NOV}')`)
    expect(await h.all(`select staff_id from staff_notifications where kind = 'hr_payslip' order by staff_id`))
      .toEqual([STAFF_ID[CASHIER], STAFF_ID[NURSE]].sort().map((staff_id) => ({ staff_id })))
    expect(await h.fails(PAYROLL, `select hr_calculate_payroll('${NOV}')`)).toMatch(/approved and locked/)
    expect(await h.fails(PAYROLL, `select hr_add_pay_adjustment('${NOV}', '${E.bisi}', '${C.bonus}', 1, 'More')`)).toMatch(/approved and locked/)
    expect(await h.fails(PAYROLL, `update hr_payroll_periods set name = 'Renamed' where id = '${NOV}'`)).toMatch(/approved and locked/)
    expect(await h.fails(PAYROLL, `select hr_cancel_payroll('${NOV}', 'Oops')`)).toMatch(/cannot be cancelled/)
    expect(await h.fails(PAYROLL, `select hr_mark_payroll_paid('${NOV}', '')`)).toMatch(/payment reference/)
    await h.as(PAYROLL, `select hr_mark_payroll_paid('${NOV}', 'GTB-BULK-2026-11')`)
    expect(await h.one(`select status, payment_reference from hr_payroll_periods where id = '${NOV}'`)).toEqual({ status: 'paid', payment_reference: 'GTB-BULK-2026-11' })
    expect(await h.fails(PAYROLL, `update hr_payroll_periods set pay_date = '2026-11-29' where id = '${NOV}'`)).toMatch(/paid and locked/)
    expect((await h.as(PAYROLL, `select count(*)::int as n from hr_audit_events where scope = 'payroll' and entity = 'hr_payroll_periods'`))[0].n).toBeGreaterThan(3)
  })
})

describe('payslips', () => {
  it('each employee reads their own approved payslips, and nobody else\'s', async () => {
    const mine = await h.as(CASHIER, `select entry_id, period_name, net_kobo::float8 as net, currency from hr_my_payslips()`)
    expect(mine).toEqual([{ entry_id: expect.any(String), period_name: 'November 2026', net: 17700000, currency: 'NGN' }])
    const slip = (await h.as(CASHIER, `select hr_payslip('${mine[0].entry_id}') as s`))[0].s
    expect(slip).toMatchObject({ employee_name: 'Bisi Test', business_name: 'Kemi Pharmacy', net_kobo: 17700000, period: { name: 'November 2026', status: 'paid' } })
    expect(slip.compensation_ids).toBeUndefined()
    const hers = (await h.one(`select id from hr_payroll_entries where employee_id = '${E.ngozi}'`)).id
    for (const who of [CASHIER, MANAGER, HR, STRANGER]) expect(await h.fails(who, `select hr_payslip('${hers}')`)).toMatch(/not found/)
    expect(await h.as(MANAGER, `select * from hr_my_payslips()`)).toEqual([])
  })
})

describe('performance', () => {
  let cycle, appraisal, objective
  it('reviews run self review → manager review → completed → acknowledged', async () => {
    cycle = (await h.as(HR, `insert into hr_review_cycles (business_id, name, start_date, end_date, status) values ('${BIZ}', 'H2 2026', '2026-07-01', '2026-12-31', 'active') returning id`))[0].id
    expect(await h.fails(MANAGER, `select hr_start_appraisals('${cycle}')`)).toMatch(/not allowed/)
    expect((await h.as(HR, `select hr_start_appraisals('${cycle}') as n`))[0].n).toBe(3)
    expect((await h.as(HR, `select hr_start_appraisals('${cycle}') as n`))[0].n).toBe(0)
    appraisal = (await h.one(`select id, reviewer_employee_id from hr_appraisals where employee_id = '${E.bisi}'`))
    expect(appraisal.reviewer_employee_id).toBe(E.musa)
    expect(await h.fails(CASHIER, `update hr_appraisals set overall_rating = 5 where id = '${appraisal.id}'`)).toMatch(/permission denied/)
    expect(await h.fails(NURSE, `select hr_submit_self_review('${appraisal.id}', 'I did well')`)).toMatch(/not found/)
    await h.as(CASHIER, `select hr_submit_self_review('${appraisal.id}', 'Ran the till with no shortages')`)
    expect(await h.fails(NURSE, `select hr_complete_appraisal('${appraisal.id}', 'Fine', 4)`)).toMatch(/not allowed/)
    expect(await h.fails(CASHIER, `select hr_complete_appraisal('${appraisal.id}', 'Great', 5)`)).toMatch(/not allowed/)
    expect(await h.fails(MANAGER, `select hr_complete_appraisal('${appraisal.id}', 'Reliable', 7)`)).toMatch(/rating from 1 to 5/)
    await h.as(MANAGER, `select hr_complete_appraisal('${appraisal.id}', 'Reliable and accurate', 4, 'Cash handling', 'Stock counts')`)
    await h.as(CASHIER, `select hr_acknowledge_appraisal('${appraisal.id}', 'Thank you')`)
    expect(await h.as(CASHIER, `select status, overall_rating, self_assessment, employee_comment from hr_appraisals where id = '${appraisal.id}'`))
      .toEqual([{ status: 'acknowledged', overall_rating: 4, self_assessment: 'Ran the till with no shortages', employee_comment: 'Thank you' }])
    expect(await h.as(NURSE, `select * from hr_appraisals where employee_id = '${E.bisi}'`)).toEqual([])
    expect(await h.as(PAYROLL, `select * from hr_appraisals`)).toEqual([])
  })

  it('objectives: the line manager sets them, the employee reports progress', async () => {
    objective = (await h.as(MANAGER, `insert into hr_objectives (employee_id, cycle_id, title, due_date) values ('${E.bisi}', '${cycle}', 'Zero till shortages in Q4', '2026-12-31') returning id`))[0].id
    await h.as(CASHIER, `update hr_objectives set progress = 60 where id = '${objective}'`)
    expect(await h.fails(CASHIER, `update hr_objectives set title = 'Easy target' where id = '${objective}'`)).toMatch(/You update the progress/)
    expect(await h.fails(CASHIER, `update hr_objectives set status = 'achieved' where id = '${objective}'`)).toMatch(/You update the progress/)
    await h.as(MANAGER, `update hr_objectives set status = 'achieved', progress = 100 where id = '${objective}'`)
    expect(await h.one(`select status, progress, business_id from hr_objectives where id = '${objective}'`)).toEqual({ status: 'achieved', progress: 100, business_id: BIZ })
    expect(await h.as(NURSE, `select * from hr_objectives`)).toEqual([])
    expect(await h.fails(CASHIER, `insert into hr_objectives (employee_id, title) values ('${E.ngozi}', 'Someone else')`)).toMatch(/row-level security|Employee not found/)
    expect(await h.fails(CASHIER, `delete from hr_objectives where id = '${objective}'`)).toMatch(/permission denied/)
  })

  it('feedback is given by the line manager or performance, and private notes stay private', async () => {
    await h.as(MANAGER, `insert into hr_feedback (employee_id, kind, body, shared_with_employee) values ('${E.bisi}', 'concern', 'Late twice this month', false),
      ('${E.bisi}', 'praise', 'Excellent customer care', true)`)
    expect((await h.as(CASHIER, `select kind, author_email from hr_feedback`))).toEqual([{ kind: 'praise', author_email: MANAGER }])
    expect((await h.as(HR, `select count(*)::int as n from hr_feedback`))[0].n).toBe(2)
    expect(await h.fails(CASHIER, `insert into hr_feedback (employee_id, body) values ('${E.bisi}', 'I am great')`)).toMatch(/row-level security/)
    expect(await h.fails(NURSE, `insert into hr_feedback (employee_id, body) values ('${E.bisi}', 'Nice')`)).toMatch(/row-level security|Employee not found/)
    expect(await h.fails(MANAGER, `update hr_feedback set body = 'Changed' where employee_id = '${E.bisi}'`)).toMatch(/permission denied/)
  })
})

describe('training and certifications', () => {
  it('the employee adds their own records unverified; HR verifies them', async () => {
    const id = (await h.as(NURSE, `insert into hr_training_records (employee_id, kind, title, provider, completed_on, expires_on, verified)
      values ('${E.ngozi}', 'licence', 'Nursing licence', 'NMCN', '2024-12-01', current_date + 20, true) returning id, verified, business_id`))[0]
    expect(id).toMatchObject({ verified: false, business_id: BIZ })
    await h.as(NURSE, `update hr_training_records set verified = true where id = '${id.id}'`) // not allowed: no row to change
    expect((await h.one(`select verified from hr_training_records where id = '${id.id}'`)).verified).toBe(false)
    await h.as(HR, `update hr_training_records set verified = true where id = '${id.id}'`)
    expect(await h.one(`select verified, verified_by is not null as by from hr_training_records where id = '${id.id}'`)).toEqual({ verified: true, by: true })
    expect(await h.as(CASHIER, `select * from hr_training_records`)).toEqual([])
    expect(await h.fails(NURSE, `insert into hr_training_records (employee_id, title) values ('${E.bisi}', 'Not mine')`)).toMatch(/row-level security|Employee not found/)
    expect(await h.fails(HR, `delete from hr_training_records where id = '${id.id}'`)).toMatch(/permission denied/)
  })
})

describe('recognition and formal HR actions', () => {
  let warning
  it('line managers recognise; only HR administration records warnings', async () => {
    await h.as(MANAGER, `select hr_record_action('${E.bisi}', 'recognition', 'Customer compliment', 'Praised by a customer for patience', '2026-12-01')`)
    expect(await h.fails(MANAGER, `select hr_record_action('${E.bisi}', 'written_warning', 'Lateness', 'Late on five days', '2026-12-01')`)).toMatch(/not allowed/)
    expect(await h.fails(MANAGER, `select hr_record_action('${E.ngozi}', 'recognition', 'Nice', 'Not my report', '2026-12-01')`)).toMatch(/not allowed/)
    expect(await h.fails(HR, `insert into hr_actions (business_id, employee_id, kind, title, details, effective_date) values ('${BIZ}', '${E.bisi}', 'other', 'abc', 'abc', current_date)`))
      .toMatch(/permission denied/)
    warning = (await h.as(HR, `select id from hr_record_action('${E.bisi}', 'written_warning', 'Lateness', 'Late on five days in November', '2026-12-02', '2027-06-01')`))[0].id
  })

  it('warnings are seen by HR administration and the employee, not the line manager', async () => {
    expect((await h.as(MANAGER, `select kind from hr_actions`)).map((r) => r.kind)).toEqual(['recognition'])
    expect((await h.as(CASHIER, `select kind from hr_actions order by created_at`)).map((r) => r.kind)).toEqual(['recognition', 'written_warning'])
    expect((await h.as(HR, `select count(*)::int as n from hr_actions`))[0].n).toBe(2)
    expect(await h.as(NURSE, `select * from hr_actions`)).toEqual([])
    expect(await h.all(`select title from staff_notifications where staff_id = '${STAFF_ID[CASHIER]}' and kind = 'hr_action' and title = 'A formal HR record was added'`)).toHaveLength(1)
  })

  it('the employee responds; HR withdraws with a reason; nothing is deleted or rewritten', async () => {
    await h.as(CASHIER, `select hr_respond_to_action('${warning}', 'Bus strike that month')`)
    expect(await h.fails(CASHIER, `select hr_respond_to_action('${warning}', 'Again')`)).toMatch(/already responded/)
    expect(await h.fails(HR, `select hr_withdraw_action('${warning}', '')`)).toMatch(/reason is required/)
    await h.as(HR, `select hr_withdraw_action('${warning}', 'Lateness explained by the strike')`)
    expect(await h.one(`select status, employee_response from hr_actions where id = '${warning}'`)).toEqual({ status: 'withdrawn', employee_response: 'Bus strike that month' })
    expect(await h.fails(HR, `delete from hr_actions where id = '${warning}'`)).toMatch(/permission denied/)
  })
})

describe('self-service changes', () => {
  it('contact details apply at once; legal name and date of birth wait for an employee manager', async () => {
    const quick = (await h.as(CASHIER, `select status, sensitive from hr_request_change('${E.bisi}', ${json({ personal_phone: '08035550000', emergency_contact_name: 'Tola Ade' })})`))[0]
    expect(quick).toEqual({ status: 'applied', sensitive: false })
    expect(await h.one(`select personal_phone, emergency_contact_name from employee_private_details where employee_id = '${E.bisi}'`))
      .toEqual({ personal_phone: '08035550000', emergency_contact_name: 'Tola Ade' })
    const slow = (await h.as(CASHIER, `select id, status from hr_request_change('${E.bisi}', ${json({ first_name: 'Bisola', date_of_birth: '1995-04-12' })}, 'Name on my NIN')`))[0]
    expect(slow.status).toBe('pending')
    expect((await h.one(`select first_name from employees where id = '${E.bisi}'`)).first_name).toBe('Bisi')
    expect(await h.fails(CASHIER, `select hr_request_change('${E.bisi}', ${json({ last_name: 'Adeyemi' })})`)).toMatch(/already have a change waiting/)
    expect(await h.fails(CASHIER, `select hr_request_change('${E.bisi}', ${json({ job_title: 'Manager' })})`)).toMatch(/changed by HR/)
    expect(await h.fails(CASHIER, `select hr_request_change('${E.ngozi}', ${json({ personal_phone: '1' })})`)).toMatch(/not found/)
    expect(await h.fails(CASHIER, `select hr_request_change('${E.bisi}', ${json({ date_of_birth: '2999-01-01' })})`)).toMatch(/date of birth/)
    expect(await h.fails(MANAGER, `select hr_decide_change('${slow.id}', true)`)).toMatch(/not found/)
    expect(await h.fails(HR, `select hr_decide_change('${slow.id}', false)`)).toMatch(/reason for declining/)
    await h.as(HR, `select hr_decide_change('${slow.id}', true)`)
    expect(await h.one(`select e.first_name, p.date_of_birth::text from employees e join employee_private_details p on p.employee_id = e.id where e.id = '${E.bisi}'`))
      .toEqual({ first_name: 'Bisola', date_of_birth: '1995-04-12' })
    expect((await h.one(`select previous from hr_change_requests where id = '${slow.id}'`)).previous).toEqual({ first_name: 'Bisi', date_of_birth: null })
    expect(await h.fails(CASHIER, `update hr_change_requests set status = 'applied'`)).toMatch(/permission denied/)
  })
})

describe('reminders', () => {
  it('are sent once by the scheduled job, never by a signed-in user', async () => {
    await h.as(HR, `insert into employee_documents (employee_id, category, title, storage_path, mime_type, size_bytes, expires_on)
      values ('${E.bisi}', 'identity', 'International passport', '${BIZ}/${E.bisi}/passport.pdf', 'application/pdf', 1000, current_date + 10)`)
    expect(await h.fails(HR, `select hr_send_due_reminders()`)).toMatch(/permission denied/)
    const first = (await asService(`select hr_send_due_reminders() as n`))[0].n
    expect(first).toBe(2) // the passport and the nursing licence
    expect((await asService(`select hr_send_due_reminders() as n`))[0].n).toBe(0)
    expect(await h.all(`select title from staff_notifications where staff_id = '${STAFF_ID[HR]}' and kind = 'hr_reminder' order by title`))
      .toEqual([{ title: 'Document expiring' }, { title: 'Renewal due' }])
    expect(await h.all(`select * from staff_notifications where staff_id = '${STAFF_ID[PAYROLL]}' and kind = 'hr_reminder'`)).toEqual([])
  })
})

describe('reports', () => {
  it('headcount and turnover need employee and HR administration permissions; owners may include branches', async () => {
    await h.as(OWNER, ins(BRANCH, 'Tunde', 'Cashier'))
    expect(await h.as(HR, `select business_name, department, status, headcount from hr_report_headcount('${BIZ}')`))
      .toEqual([{ business_name: 'Kemi Pharmacy', department: 'No department', status: 'active', headcount: 3 }])
    expect((await h.as(OWNER, `select business_name from hr_report_headcount('${BIZ}', null, true)`)).map((r) => r.business_name))
      .toEqual(['Kemi Pharmacy', 'Kemi Pharmacy Lekki'])
    // staff of the head office do not reach the branch through "include branches"
    expect((await h.as(HR, `select business_name from hr_report_headcount('${BIZ}', null, true)`)).map((r) => r.business_name)).toEqual(['Kemi Pharmacy'])
    for (const who of [PAYROLL, MANAGER, CASHIER, STRANGER]) expect(await h.fails(who, `select * from hr_report_headcount('${BIZ}')`)).toMatch(/not allowed/)
    expect((await h.as(HR, `select hr_report_turnover('${BIZ}', '2026-01-01', '2026-12-31') as r`))[0].r)
      .toMatchObject({ opening_headcount: 0, closing_headcount: 3, starters: 3, leavers: 0, turnover_percent: 0 })
    expect(await h.fails(PUBLISHER, `select hr_report_turnover('${BIZ}', '2026-01-01', '2026-12-31')`)).toMatch(/not allowed/)
  })

  it('leave: sickness only for HR administration', async () => {
    const hr = await h.as(HR, `select leave_type, requests, approved_days, pending_requests from hr_report_leave('${BIZ}', '2026-01-01', '2026-12-31')`)
    expect(hr).toEqual([
      { leave_type: 'Annual leave', requests: 1, approved_days: '1.00', pending_requests: 0 },
      { leave_type: 'Sick leave', requests: 1, approved_days: '0', pending_requests: 1 },
      { leave_type: 'Unpaid leave', requests: 1, approved_days: '1.00', pending_requests: 0 },
    ])
    expect((await h.as(PUBLISHER, `select leave_type from hr_report_leave('${BIZ}', '2026-01-01', '2026-12-31')`)).map((r) => r.leave_type))
      .toEqual(['Annual leave', 'Unpaid leave'])
    expect(await h.fails(MANAGER, `select * from hr_report_leave('${BIZ}', '2026-01-01', '2026-12-31')`)).toMatch(/not allowed/)
  })

  it('attendance totals per employee, for attendance managers', async () => {
    const rows = await h.as(HR, `select employee_name, scheduled_days, present_days, absent_days, leave_days, overtime_minutes
      from hr_report_attendance('${BIZ}', '2026-11-01', '2026-11-30') where employee_id = '${E.bisi}'`)
    expect(rows).toEqual([{ employee_name: 'Bisola Test', scheduled_days: 21, present_days: 1, absent_days: 19, leave_days: 1, overtime_minutes: 120 }])
    expect(await h.fails(PAYROLL, `select * from hr_report_attendance('${BIZ}', '2026-11-01', '2026-11-30')`)).toMatch(/not allowed/)
  })
})

// Salary payments (carehub_20270421), CareHub side: the payroll repository's calls (injected request, no network), the
// screen rules, and the Salary payments tab with a fake payroll repository. The database rules (payroll holders only,
// no duplicates, the payslip cap, status steps, audit, personnel totals) are tested against PostgreSQL in
// apps/carefind/src/test/carehub-platform/personnelPayments.db.test.js.
import { describe, it, expect, vi } from 'vitest'
import { mount, byRole, queryByRole, byLabel, hasText, click, type, waitFor } from '../../../test/dom'
import { createPayrollRepository } from '../repositories/payrollRepository'
import SalaryPayments, { monthRange, monthName, salaryPaymentProblem } from '../components/SalaryPayments'
import { buildDirectory } from '../components/useDirectory'

const TODAY = '2026-12-19'
const dir = buildDirectory([
  { id: 'e1', first_name: 'Bisi', last_name: 'Ade', status: 'active' },
  { id: 'e2', first_name: 'Ngozi', last_name: 'Obi', status: 'active', job_title: 'Pharmacist' },
])
const rows = [
  { id: 'sp1', employee_id: 'e1', employee_name: 'Bisi Ade', pay_period: 'November 2026', kind: 'salary', amount_kobo: 22000000, payment_date: '2026-12-02', method: 'Transfer', reference: 'GTB-77', status: 'paid', source: 'payroll_run' },
  { id: 'sp2', employee_id: 'e2', employee_name: 'Ngozi Obi', pay_period: 'December 2026', kind: 'bonus', amount_kobo: 5000000, payment_date: '2026-12-20', method: 'Cash', reference: null, status: 'pending', source: 'manual' },
  { id: 'sp3', employee_id: 'e2', employee_name: 'Ngozi Obi', pay_period: 'November 2026', kind: 'allowance', amount_kobo: 1000000, payment_date: '2026-12-01', method: 'Transfer', status: 'failed', status_reason: 'Wrong account', source: 'manual' },
]
const fakePayroll = (over = {}) => ({
  salaryPayments: vi.fn(async () => ({ rows, total: 3, summary: { paid_kobo: 22000000, paid_count: 1, pending_kobo: 5000000, failed_kobo: 1000000, reversed_kobo: 0 } })),
  recordSalaryPayment: vi.fn(async (b, f) => ({ id: 'new', status: f.status, replayed: false })),
  setSalaryPaymentStatus: vi.fn(async () => ({ unchanged: false })),
  periods: vi.fn(async () => [{ id: 'per1', name: 'November 2026', status: 'approved' }, { id: 'per0', name: 'October 2026', status: 'draft' }]),
  employeeEntries: vi.fn(async () => [{ id: 'x1', period_id: 'per1', net_kobo: 22000000 }, { id: 'x0', period_id: 'per0', net_kobo: 100 }]),
  ...over,
})
const render = (payroll = fakePayroll(), showToast = vi.fn()) =>
  mount(<SalaryPayments businessId='b1' d={dir} currency='NGN' showToast={showToast} today={TODAY} payroll={payroll} />)
const dialog = (host) => host.querySelector('[role="dialog"]')
const submit = (host, label) => click([...dialog(host).querySelectorAll('button')].find((b) => b.textContent === label))

describe('salary payment rules', () => {
  it('turns a month into a [from, before) range, across the year end', () => {
    expect(monthRange('2026-12')).toEqual({ from: '2026-12-01', before: '2027-01-01' })
    expect(monthRange('2026-02')).toEqual({ from: '2026-02-01', before: '2026-03-01' })
    expect(monthRange('')).toEqual({})
    expect(monthName('2026-12')).toBe('December 2026')
  })

  it('checks a new payment before it is sent', () => {
    const ok = { employee_id: 'e1', amount: '150000', pay_period: 'December 2026', payment_date: TODAY, status: 'paid', method: 'Transfer', reference: '', note: '' }
    expect(salaryPaymentProblem(ok, TODAY)).toBe('')
    expect(salaryPaymentProblem({ ...ok, employee_id: '' }, TODAY)).toBe('Choose the employee')
    expect(salaryPaymentProblem({ ...ok, amount: '0' }, TODAY)).toMatch(/amount/)
    expect(salaryPaymentProblem({ ...ok, amount: '12.345' }, TODAY)).toMatch(/amount/)
    expect(salaryPaymentProblem({ ...ok, pay_period: '' }, TODAY)).toMatch(/pay period/)
    expect(salaryPaymentProblem({ ...ok, pay_period: '', entry_id: 'x1' }, TODAY)).toBe('')
    expect(salaryPaymentProblem({ ...ok, payment_date: '2026-12-20' }, TODAY)).toMatch(/record it as pending/)
    expect(salaryPaymentProblem({ ...ok, payment_date: '2026-12-20', status: 'pending' }, TODAY)).toBe('')
    expect(salaryPaymentProblem({ ...ok, method: 'Bitcoin' }, TODAY)).toBe('Choose how it was paid')
  })
})

describe('payroll repository: salary payments', () => {
  it('sends each salary payment call to its function with every argument named', async () => {
    const request = vi.fn(async () => ({ rows: [{ id: 'a' }], total: 4, summary: { paid_kobo: 1 } }))
    const payroll = createPayrollRepository({ request })
    expect(await payroll.salaryPayments('b1', { from: '2026-12-01', before: '2027-01-01', status: 'paid' })).toEqual({ rows: [{ id: 'a' }], total: 4, summary: { paid_kobo: 1 } })
    expect(request).toHaveBeenLastCalledWith('rpc/hr_list_salary_payments', expect.objectContaining({ method: 'POST' }))
    expect(JSON.parse(request.mock.calls.at(-1)[1].body)).toEqual({ p_business: 'b1', p_from: '2026-12-01', p_before: '2027-01-01', p_employee: null, p_status: 'paid', p_limit: 200, p_offset: 0 })

    await payroll.recordSalaryPayment('b1', { employee_id: 'e1', amount_kobo: 15000000, payment_date: TODAY, method: 'Cash', pay_period: 'December 2026', request_key: 'salary:abc12345' })
    expect(request.mock.calls.at(-1)[0]).toBe('rpc/hr_record_salary_payment')
    expect(JSON.parse(request.mock.calls.at(-1)[1].body)).toEqual({
      p_business: 'b1', p_employee: 'e1', p_amount_kobo: 15000000, p_payment_date: TODAY, p_method: 'Cash', p_status: 'paid', p_pay_period: 'December 2026',
      p_kind: 'salary', p_reference: null, p_note: null, p_entry: null, p_request_key: 'salary:abc12345',
    })

    await payroll.setSalaryPaymentStatus('sp1', 'reversed', { reason: 'Bank recalled it' })
    expect(JSON.parse(request.mock.calls.at(-1)[1].body)).toEqual({ p_payment: 'sp1', p_status: 'reversed', p_reason: 'Bank recalled it', p_payment_date: null, p_reference: null })
  })

  it('marks a pay run paid with how it was paid, and without it on a database before carehub_20270421', async () => {
    const request = vi.fn(async () => [{ id: 'per1', status: 'paid' }])
    const payroll = createPayrollRepository({ request })
    await payroll.markPaid('per1', 'BATCH-9', 'Cheque')
    expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({ p_period: 'per1', p_reference: 'BATCH-9', p_method: 'Cheque' })

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const old = vi.fn()
      .mockRejectedValueOnce(new Error('Supabase error (404): Could not find the function public.hr_mark_payroll_paid(p_method, p_period, p_reference)'))
      .mockResolvedValueOnce([{ id: 'per1', status: 'paid' }])
    expect(await createPayrollRepository({ request: old }).markPaid('per1', 'BATCH-9', 'Transfer')).toEqual({ id: 'per1', status: 'paid' })
    expect(JSON.parse(old.mock.calls[1][1].body)).toEqual({ p_period: 'per1', p_reference: 'BATCH-9' })
    warn.mockRestore()

    const refused = vi.fn().mockRejectedValue(new Error('Supabase error (400): Only an approved payroll can be marked paid'))
    await expect(createPayrollRepository({ request: refused }).markPaid('per1', 'BATCH-9', 'Transfer')).rejects.toThrow('Only an approved payroll')
    expect(refused).toHaveBeenCalledTimes(1)
  })

  it('reads the personnel total in naira, nothing for a member without it, and nothing before the update', async () => {
    const yes = createPayrollRepository({ request: vi.fn(async () => ({ allowed: true, paid_kobo: 31900050, payment_count: 6, pending_kobo: 100 })) })
    expect(await yes.personnelCosts('b1', { from: '2026-11-01', before: '2026-12-01' })).toEqual({ available: true, allowed: true, paid: 319000.5, count: 6, pending: 1 })
    const no = createPayrollRepository({ request: vi.fn(async () => ({ allowed: false })) })
    expect(await no.personnelCosts('b1', {})).toEqual({ available: true, allowed: false })
    const off = createPayrollRepository({ request: vi.fn().mockRejectedValue(new Error('Supabase error (404): Could not find the function public.get_personnel_expense_summary')) })
    expect(await off.personnelCosts('b1', {})).toEqual({ available: false, allowed: false })
    const down = createPayrollRepository({ request: vi.fn().mockRejectedValue(new Error('Failed to fetch')) })
    await expect(down.personnelCosts('b1', {})).rejects.toThrow('Failed to fetch')
  })
})

describe('Salary payments tab', () => {
  it('lists the month’s payments by date paid, with totals for the whole selection', async () => {
    const payroll = fakePayroll()
    const { host, unmount } = await render(payroll)
    await waitFor(() => expect(hasText(host, 'Bisi Ade')).toBe(true))
    expect(payroll.salaryPayments).toHaveBeenCalledWith('b1', { from: '2026-12-01', before: '2027-01-01', employeeId: '', status: '', limit: 200 })
    expect(hasText(host, 'Paid (paid in December 2026)')).toBe(true)
    expect(hasText(host, '₦220,000.00')).toBe(true)
    expect(hasText(host, 'Wrong account')).toBe(true)
    expect(hasText(host, 'Pay run marked paid')).toBe(true)
    expect(hasText(host, 'does not send money')).toBe(true)
    // What each status may still become.
    expect(byRole(host, 'button', "Mark Ngozi Obi's December 2026 payment paid")).toBeTruthy()
    expect(byRole(host, 'button', 'Reverse or mark failed: Bisi Ade, November 2026')).toBeTruthy()
    expect(queryByRole(host, 'button', /Ngozi Obi, November 2026/)).toBeNull()
    await unmount()
  })

  it('filters by status and employee, and clears the month for every date', async () => {
    const payroll = fakePayroll()
    const { host, unmount } = await render(payroll)
    await waitFor(() => expect(hasText(host, 'Bisi Ade')).toBe(true))
    await type(byLabel(host, 'Status'), 'pending')
    await type(byLabel(host, 'Employee'), 'e2')
    await type(byLabel(host, 'Month paid'), '')
    await waitFor(() => expect(payroll.salaryPayments).toHaveBeenLastCalledWith('b1', { employeeId: 'e2', status: 'pending', limit: 200 }))
    await unmount()
  })

  it('says when there is nothing to show, and when the database update is not applied', async () => {
    const empty = fakePayroll({ salaryPayments: vi.fn(async () => ({ rows: [], total: 0, summary: {} })) })
    let r = await render(empty)
    await waitFor(() => expect(hasText(r.host, 'No salary payments paid in December 2026.')).toBe(true))
    await r.unmount()
    const off = fakePayroll({ salaryPayments: vi.fn().mockRejectedValue(new Error('Supabase error (404): Could not find the function public.hr_list_salary_payments')) })
    r = await render(off)
    await waitFor(() => expect(hasText(r.host, 'Not switched on yet')).toBe(true))
    await r.unmount()
    const err = fakePayroll({ salaryPayments: vi.fn().mockRejectedValue(new Error('Supabase error (403): You are not allowed to see salary payments')) })
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    r = await render(err)
    await waitFor(() => expect(hasText(r.host, 'You are not allowed to see salary payments')).toBe(true))
    spy.mockRestore()
    await r.unmount()
  })

  it('records a payment once, with one request key, and refreshes the list', async () => {
    const payroll = fakePayroll()
    const showToast = vi.fn()
    const { host, unmount } = await render(payroll, showToast)
    await waitFor(() => expect(hasText(host, 'Bisi Ade')).toBe(true))
    await click(byRole(host, 'button', 'Record a payment'))
    const d = dialog(host)
    await type(byLabel(d, 'Employee'), 'e2')
    await type(byLabel(d, 'What for'), 'bonus')
    await type(byLabel(d, 'Amount (NGN)'), '50,000')
    await type(byLabel(d, 'Paid by'), 'Cash')
    await type(byLabel(d, 'Reference (optional)'), 'RCPT-4')
    await submit(host, 'Record payment')
    await waitFor(() => expect(payroll.recordSalaryPayment).toHaveBeenCalledTimes(1))
    expect(payroll.recordSalaryPayment).toHaveBeenCalledWith('b1', expect.objectContaining({
      employee_id: 'e2', entry_id: null, kind: 'bonus', pay_period: 'December 2026', amount_kobo: 5000000, payment_date: TODAY,
      method: 'Cash', status: 'paid', reference: 'RCPT-4', request_key: expect.stringMatching(/^salary:.{8,}/),
    }))
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Payment recorded'))
    expect(payroll.salaryPayments).toHaveBeenCalledTimes(2)
    expect(dialog(host)).toBeNull()
    await unmount()
  })

  it('refuses a paid payment dated after today before sending it, and keeps the key for a retry', async () => {
    const payroll = fakePayroll({ recordSalaryPayment: vi.fn().mockRejectedValueOnce(new Error('Failed to fetch')).mockResolvedValueOnce({ id: 'n', status: 'paid', replayed: true }) })
    const showToast = vi.fn()
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { host, unmount } = await render(payroll, showToast)
    await waitFor(() => expect(hasText(host, 'Bisi Ade')).toBe(true))
    await click(byRole(host, 'button', 'Record a payment'))
    const d = dialog(host)
    await type(byLabel(d, 'Employee'), 'e1')
    await type(byLabel(d, 'Amount (NGN)'), '1000')
    await type(byLabel(d, 'Date paid'), '2026-12-20')
    await submit(host, 'Record payment')
    await waitFor(() => expect(byRole(dialog(host), 'alert').textContent).toMatch(/record it as pending/))
    expect(payroll.recordSalaryPayment).not.toHaveBeenCalled()
    await type(byLabel(d, 'Date paid'), TODAY)
    await submit(host, 'Record payment')
    await waitFor(() => expect(byRole(dialog(host), 'alert').textContent).toMatch(/No connection/))
    await submit(host, 'Record payment')
    await waitFor(() => expect(payroll.recordSalaryPayment).toHaveBeenCalledTimes(2))
    const [first, second] = payroll.recordSalaryPayment.mock.calls.map((c) => c[1].request_key)
    expect(second).toBe(first)
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('This payment was already recorded. Nothing was added twice.'))
    spy.mockRestore()
    await unmount()
  })

  it('pays against an approved payslip only, taking its pay run as the period', async () => {
    const payroll = fakePayroll()
    const { host, unmount } = await render(payroll)
    await waitFor(() => expect(hasText(host, 'Bisi Ade')).toBe(true))
    await click(byRole(host, 'button', 'Record a payment'))
    const d = dialog(host)
    await type(byLabel(d, 'Employee'), 'e1')
    await waitFor(() => expect(payroll.employeeEntries).toHaveBeenCalledWith('b1', 'e1'))
    const slip = await waitFor(() => { const s = byLabel(d, 'Payslip (optional)'); if (s.disabled) throw new Error('not yet'); return s })
    expect([...slip.options].map((o) => o.textContent)).toEqual(['Not against a payslip', 'November 2026 · net ₦220,000.00'])
    await type(slip, 'x1')
    expect(queryByRole(d, 'combobox', 'What for')).toBeNull()
    await type(byLabel(d, 'Amount (NGN)'), '20000')
    await submit(host, 'Record payment')
    await waitFor(() => expect(payroll.recordSalaryPayment).toHaveBeenCalledWith('b1', expect.objectContaining({ entry_id: 'x1', kind: 'salary', pay_period: null, amount_kobo: 2000000 })))
    await unmount()
  })

  it('marks a pending payment paid on a date, and needs a reason to mark one failed or reversed', async () => {
    const payroll = fakePayroll()
    const showToast = vi.fn()
    const { host, unmount } = await render(payroll, showToast)
    await waitFor(() => expect(hasText(host, 'Bisi Ade')).toBe(true))

    await click(byRole(host, 'button', "Mark Ngozi Obi's December 2026 payment paid"))
    // Due on the 20th, paid today: the date offered is today, never a future day.
    expect(byLabel(dialog(host), 'Date paid').value).toBe(TODAY)
    await type(byLabel(dialog(host), 'Reference (optional)'), 'CASH-1')
    await submit(host, 'Mark paid')
    await waitFor(() => expect(payroll.setSalaryPaymentStatus).toHaveBeenCalledWith('sp2', 'paid', { paymentDate: TODAY, reference: 'CASH-1' }))
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Payment marked paid'))

    await click(byRole(host, 'button', 'Reverse or mark failed: Bisi Ade, November 2026'))
    await submit(host, 'Mark reversed')
    await waitFor(() => expect(byRole(dialog(host), 'alert').textContent).toBe('Say why the payment was reversed'))
    await type(byLabel(dialog(host), 'What happened'), 'failed')
    await type(byLabel(dialog(host), 'Reason'), 'Account closed')
    await submit(host, 'Mark failed')
    await waitFor(() => expect(payroll.setSalaryPaymentStatus).toHaveBeenLastCalledWith('sp1', 'failed', { reason: 'Account closed' }))
    await unmount()
  })
})

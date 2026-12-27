// Salary payments (carehub_20270421): each payment actually made to an employee (salary, allowance, bonus or other),
// for payroll holders only: row level security closes the table to everyone else and every function checks again.
// Marking a pay run paid records one payment per payslip for what is still unpaid on it; a payment made by hand is
// recorded here, against its payslip when it pays one, so the run is never paid twice. Paid payments, by the date paid,
// are the business's personnel cost: Financial Reports shows their total, and only that total, to the people allowed
// to see it. CareHub moves no money: this is the record of a payment made through the bank, in cash or by cheque.
import { useState } from 'react'
import { DataTable, GhostBtn, Inp, Sel, TealBtn, Textarea } from '../../../components/ui'
import { intentKey } from '../../../lib/intentKey'
import { repaymentMethods } from '../../pos/paymentMethods'
import { usePayoutMethods } from '../../pos/usePaymentMethods'
import { formatDate, formatNaira, labelOf, toKobo } from '../services/hrService'
import { Details, FormDialog, Grid, Muted, ResourceView, Section, StatusPill, useResource } from './common'

export const SALARY_PAYMENT_STATUS = { pending: ['Pending', 'amber'], paid: ['Paid', 'green'], failed: ['Failed', 'red'], reversed: ['Reversed', 'gray'] }
export const SALARY_PAYMENT_KINDS = [['salary', 'Salary'], ['allowance', 'Allowance'], ['bonus', 'Bonus'], ['other', 'Other']]
export const SALARY_PAYMENT_METHODS = ['Transfer', 'Cash', 'Cheque', 'POS', 'Other']
// Those and the business's own; a businessId only while a payment is being entered.
export const useSalaryPaymentMethods = (businessId) => repaymentMethods(SALARY_PAYMENT_METHODS, usePayoutMethods(businessId))
const SOURCES = { manual: 'Recorded here', payroll_run: 'Pay run marked paid', backfill: 'Earlier pay run' }
// The list shows the latest payments of the selection; the totals above it always cover the whole selection.
const LIMIT = 200

// A calendar month 'YYYY-MM' as [from, before): its first day included, the first day of the next month not.
export function monthRange(month) {
  if (!/^\d{4}-\d{2}$/.test(month || '')) return {}
  const [y, m] = month.split('-').map(Number)
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`
  return { from: `${month}-01`, before: `${next}-01` }
}
export const monthName = (month) => (/^\d{4}-\d{2}$/.test(month || '')
  ? new Date(`${month}-01T12:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
  : '')

// What a new payment needs before it is sent; the database checks all of it again.
export function salaryPaymentProblem(f, today, methods = SALARY_PAYMENT_METHODS) {
  if (!f.employee_id) return 'Choose the employee'
  if (toKobo(f.amount) == null || toKobo(f.amount) < 1) return 'Enter the amount in naira, for example 150000 or 150000.50'
  if (!f.entry_id && String(f.pay_period || '').trim().length < 2) return 'Enter the pay period, for example December 2026'
  if (!f.payment_date) return 'Enter the payment date'
  if (f.status === 'paid' && f.payment_date > today) return 'A paid payment cannot be dated after today: record it as pending instead'
  if (!methods.includes(f.method)) return 'Choose how it was paid'
  if (String(f.reference || '').trim().length > 120) return 'The reference can be up to 120 characters'
  if (String(f.note || '').trim().length > 500) return 'The note can be up to 500 characters'
  return ''
}

const newForm = (today) => ({
  employee_id: '', entry_id: '', kind: 'salary', pay_period: monthName(today.slice(0, 7)), amount: '', payment_date: today,
  method: 'Transfer', status: 'paid', reference: '', note: '', request_key: intentKey('salary'),
})

export default function SalaryPayments({ businessId, d, currency, showToast, today, payroll }) {
  const [month, setMonth] = useState(today.slice(0, 7))
  const [employeeId, setEmployeeId] = useState('')
  const [status, setStatus] = useState('')
  const range = monthRange(month)
  const list = useResource(() => payroll.salaryPayments(businessId, { ...range, employeeId, status, limit: LIMIT }),
    [businessId, payroll, range.from, employeeId, status])
  const [form, setForm] = useState(null)
  const [change, setChange] = useState(null)
  const when = range.from ? `paid in ${monthName(month)}` : 'paid on any date'

  return (
    <Section title='Salary payments'
      description='Every payment made to an employee, by the date it was paid. Marking a pay run paid records its payments here; record anything paid outside a pay run yourself. Financial Reports counts the paid ones as personnel expenses.'
      actions={<TealBtn onClick={() => setForm(newForm(today))} disabled={!d.current.length}>Record a payment</TealBtn>}>
      <p style={{ marginTop: 0 }}><Muted>CareHub records payments made through your bank, in cash or by cheque. It does not send money: paying salaries from CareHub needs a payout provider set up for payroll, which is not available yet.</Muted></p>
      <Grid>
        <Inp label='Month paid' type='month' value={month} onChange={setMonth} max={today.slice(0, 7)} helperText='Clear it to see every date.' />
        <Sel label='Employee' value={employeeId} onChange={setEmployeeId} options={d.options(d.employees)} placeholder='Everyone' />
        <Sel label='Status' value={status} onChange={setStatus} options={Object.entries(SALARY_PAYMENT_STATUS).map(([value, [label]]) => ({ value, label }))} placeholder='Any status' />
      </Grid>

      <ResourceView resource={list} loadingText='Loading salary payments…'>
        {(data) => {
          const rows = data?.rows || []
          const s = data?.summary || {}
          return (
            <div style={{ display: 'grid', gap: 12, marginTop: 12 }}>
              <Details items={[
                [`Paid (${when})`, formatNaira(s.paid_kobo, currency)],
                ['Payments counted', Number(s.paid_count) || 0],
                ['Pending', formatNaira(s.pending_kobo, currency)],
                ['Failed or reversed', formatNaira(Number(s.failed_kobo || 0) + Number(s.reversed_kobo || 0), currency)],
              ]} />
              {data.total > rows.length && <Muted>Showing the latest {rows.length} of {data.total} payments; the totals cover all of them. Choose a month or an employee to narrow the list.</Muted>}
              <DataTable rows={rows} pageSize={25}
                empty={<Muted>{range.from ? `No salary payments ${when}.` : 'No salary payments yet.'} Payments appear when a pay run is marked paid or when you record one.</Muted>}
                columns={[
                  { key: 'payment_date', label: 'Date paid', sortable: true, render: (p) => formatDate(p.payment_date) },
                  { key: 'employee_name', label: 'Employee', sortable: true },
                  { key: 'pay_period', label: 'For', render: (p) => `${labelOf(SALARY_PAYMENT_KINDS, p.kind)} · ${p.pay_period}` },
                  { key: 'amount_kobo', label: 'Amount', sortable: true, sortValue: (p) => Number(p.amount_kobo),
                    render: (p) => (p.status === 'failed' || p.status === 'reversed' ? <s>{formatNaira(p.amount_kobo, currency)}</s> : <strong>{formatNaira(p.amount_kobo, currency)}</strong>) },
                  { key: 'method', label: 'Paid by', render: (p) => [p.method, p.reference && `Ref ${p.reference}`].filter(Boolean).join(' · ') },
                  { key: 'status', label: 'Status', render: (p) => (
                    <span>
                      <StatusPill map={SALARY_PAYMENT_STATUS} value={p.status} />
                      {p.status_reason && <div><Muted>{p.status_reason}</Muted></div>}
                    </span>
                  ) },
                  { key: 'source', label: 'Recorded', render: (p) => SOURCES[p.source] || p.source },
                ]}
                actions={(p) => (
                  <>
                    {p.status === 'pending' && <TealBtn onClick={() => setChange({ payment: p, to: 'paid', payment_date: p.payment_date > today ? today : p.payment_date, reference: p.reference || '', reason: '' })}
                      aria-label={`Mark ${p.employee_name}'s ${p.pay_period} payment paid`}>Mark paid</TealBtn>}
                    {p.status === 'pending' && <GhostBtn onClick={() => setChange({ payment: p, to: 'failed', reason: '' })}
                      aria-label={`Mark ${p.employee_name}'s ${p.pay_period} payment failed`}>Mark failed</GhostBtn>}
                    {p.status === 'paid' && <GhostBtn onClick={() => setChange({ payment: p, to: 'reversed', reason: '' })}
                      aria-label={`Reverse or mark failed: ${p.employee_name}, ${p.pay_period}`}>Reverse or mark failed</GhostBtn>}
                  </>
                )} />
            </div>
          )
        }}
      </ResourceView>

      <RecordDialog form={form} setForm={setForm} d={d} businessId={businessId} currency={currency} today={today} payroll={payroll}
        onDone={(r) => { showToast(r?.replayed ? 'This payment was already recorded. Nothing was added twice.' : r?.status === 'pending' ? 'Payment recorded as pending' : 'Payment recorded'); list.reload() }} />
      <StatusDialog change={change} setChange={setChange} currency={currency} today={today} payroll={payroll}
        onDone={(r, to) => { showToast(r?.unchanged ? `It was already marked ${to}. Nothing changed.` : `Payment marked ${to}`); list.reload() }} />
    </Section>
  )
}

function RecordDialog({ form, setForm, d, businessId, currency, today, payroll, onDone }) {
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))
  const methods = useSalaryPaymentMethods(form ? businessId : null)
  return (
    <FormDialog show={!!form} title='Record a salary payment' wide submitLabel='Record payment' onClose={() => setForm(null)}
      onSubmit={async () => {
        const problem = salaryPaymentProblem(form, today, methods)
        if (problem) throw new Error(problem)
        const r = await payroll.recordSalaryPayment(businessId, {
          employee_id: form.employee_id, entry_id: form.entry_id || null, kind: form.entry_id ? 'salary' : form.kind,
          pay_period: form.entry_id ? null : form.pay_period.trim(), amount_kobo: toKobo(form.amount), payment_date: form.payment_date,
          method: form.method, status: form.status, reference: form.reference.trim() || null, note: form.note.trim() || null,
          request_key: form.request_key,
        })
        onDone(r)
      }}>
      {form && (
        <div style={{ display: 'grid', gap: 12 }}>
          <Grid>
            <Sel label='Employee' required value={form.employee_id} onChange={(v) => setForm((f) => ({ ...f, employee_id: v, entry_id: '' }))} options={d.options()} placeholder='Choose…' />
            <PayslipField key={form.employee_id} businessId={businessId} employeeId={form.employee_id} value={form.entry_id} currency={currency} payroll={payroll}
              onChange={(entryId, periodName) => setForm((f) => ({ ...f, entry_id: entryId, ...(periodName ? { pay_period: periodName, kind: 'salary' } : {}) }))} />
            {!form.entry_id && <Sel label='What for' value={form.kind} onChange={(v) => set('kind')(v || 'salary')} options={SALARY_PAYMENT_KINDS.map(([value, label]) => ({ value, label }))} placeholder='Salary' />}
            {!form.entry_id && <Inp label='Pay period' required value={form.pay_period} onChange={set('pay_period')} maxLength={80} helperText='For example December 2026.' />}
            <Inp label={`Amount (${currency})`} required value={form.amount} onChange={set('amount')} inputMode='decimal' />
            <Sel label='Status' value={form.status} onChange={(v) => set('status')(v || 'paid')} options={[{ value: 'paid', label: 'Paid' }, { value: 'pending', label: 'Pending (not paid yet)' }]} placeholder='Paid' />
            <Inp label={form.status === 'paid' ? 'Date paid' : 'Date it is due'} type='date' required value={form.payment_date} onChange={set('payment_date')} max={form.status === 'paid' ? today : undefined} />
            <Sel label='Paid by' value={form.method} onChange={(v) => set('method')(v || 'Transfer')} options={methods} placeholder='Transfer' />
            <Inp label='Reference (optional)' value={form.reference} onChange={set('reference')} maxLength={120} helperText='The bank transfer or cheque reference.' />
          </Grid>
          <Textarea label='Note (optional)' value={form.note} onChange={set('note')} maxLength={500} />
        </div>
      )}
    </FormDialog>
  )
}

// The employee's payslips from approved or paid pay runs. Paying one counts against it: the database refuses more than
// is still open on it, and marking the run paid later pays only the rest.
function PayslipField({ businessId, employeeId, value, currency, payroll, onChange }) {
  const slips = useResource(async () => {
    if (!employeeId) return []
    const [periods, entries] = await Promise.all([payroll.periods(businessId), payroll.employeeEntries(businessId, employeeId)])
    const byId = new Map((periods || []).filter((p) => p.status === 'approved' || p.status === 'paid').map((p) => [p.id, p]))
    return (entries || []).filter((x) => byId.has(x.period_id)).map((x) => ({ ...x, period: byId.get(x.period_id) }))
  }, [businessId, employeeId, payroll])
  const options = (slips.data || []).map((x) => ({ value: x.id, label: `${x.period.name} · net ${formatNaira(x.net_kobo, currency)}${x.period.status === 'paid' ? ' (run marked paid)' : ''}` }))
  const helper = slips.status === 'loading' ? 'Loading payslips…'
    : slips.status !== 'ready' ? 'Payslips could not be loaded; record it without one.'
      : !employeeId ? 'Choose the employee first.'
        : options.length ? 'Choose it when this pays an approved pay run, so the run is not paid twice.' : 'No approved payslips for this employee.'
  return (
    <Sel label='Payslip (optional)' value={value} disabled={!employeeId || !options.length}
      onChange={(v) => onChange(v, (slips.data || []).find((x) => x.id === v)?.period.name)}
      options={options} placeholder='Not against a payslip' helperText={helper} />
  )
}

function StatusDialog({ change, setChange, currency, today, payroll, onDone }) {
  const p = change?.payment
  const fromPaid = p?.status === 'paid'
  const title = !change ? '' : change.to === 'paid' ? 'Mark the payment paid' : fromPaid ? 'Reverse or mark failed' : 'Mark the payment failed'
  return (
    <FormDialog show={!!change} title={title} danger={change?.to !== 'paid'} submitLabel={change?.to === 'paid' ? 'Mark paid' : `Mark ${change?.to}`} onClose={() => setChange(null)}
      onSubmit={async () => {
        if (change.to === 'paid') {
          if (!change.payment_date) throw new Error('Enter the date it was paid')
          if (change.payment_date > today) throw new Error('A paid payment cannot be dated after today')
        } else if (change.reason.trim().length < 3) {
          throw new Error(change.to === 'failed' ? 'Say why the payment failed' : 'Say why the payment was reversed')
        }
        const r = await payroll.setSalaryPaymentStatus(p.id, change.to, change.to === 'paid'
          ? { paymentDate: change.payment_date, reference: change.reference.trim() || null }
          : { reason: change.reason.trim() })
        onDone(r, change.to)
      }}>
      {change && (
        <div style={{ display: 'grid', gap: 12 }}>
          <Details items={[['Employee', p.employee_name], ['For', `${labelOf(SALARY_PAYMENT_KINDS, p.kind)} · ${p.pay_period}`], ['Amount', formatNaira(p.amount_kobo, currency)], ['Dated', formatDate(p.payment_date)]]} />
          {change.to === 'paid' ? (
            <Grid>
              <Inp label='Date paid' type='date' required value={change.payment_date} max={today} onChange={(v) => setChange((c) => ({ ...c, payment_date: v }))} />
              <Inp label='Reference (optional)' value={change.reference} maxLength={120} onChange={(v) => setChange((c) => ({ ...c, reference: v }))} />
            </Grid>
          ) : (
            <>
              {fromPaid && (
                <Sel label='What happened' value={change.to} onChange={(v) => setChange((c) => ({ ...c, to: v || 'reversed' }))}
                  options={[{ value: 'reversed', label: 'Reversed (the money came back)' }, { value: 'failed', label: 'Failed (it never arrived)' }]} placeholder='Reversed' />
              )}
              <Textarea label='Reason' required value={change.reason} maxLength={500} onChange={(v) => setChange((c) => ({ ...c, reason: v }))}
                helperText='Kept with the payment and in the payroll audit trail. It stops counting as paid.' />
            </>
          )}
        </div>
      )}
    </FormDialog>
  )
}

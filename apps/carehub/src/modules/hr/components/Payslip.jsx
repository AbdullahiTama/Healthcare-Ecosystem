// A payslip, as returned by hr_payslip (payroll holders always; the employee only once the period is approved).
// Amounts are kobo. Deductions are the business's own components: CareHub calculates no tax or statutory deduction.
import { theme } from '../../../styles/theme'
import { GhostBtn } from '../../../components/ui'
import { formatDate, formatMinutes, formatNaira } from '../services/hrService'
import { Details, Muted } from './common'

const row = { display: 'flex', justifyContent: 'space-between', gap: 12, padding: '6px 0', borderBottom: `1px solid ${theme.border}`, fontSize: 13.5 }

export default function Payslip({ slip, printable = true }) {
  if (!slip) return null
  const cur = slip.currency || 'NGN'
  const lines = Array.isArray(slip.lines) ? slip.lines : []
  const earnings = lines.filter((l) => l.kind !== 'deduction')
  const deductions = lines.filter((l) => l.kind === 'deduction')
  return (
    <article aria-label={`Payslip ${slip.period?.name || ''}`} style={{ display: 'grid', gap: 14 }}>
      <header style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontWeight: 800, fontSize: 16, color: theme.navy }}>{slip.business_name}</div>
          <div><Muted>Payslip · {slip.period?.name} · {formatDate(slip.period?.start_date)} – {formatDate(slip.period?.end_date)}</Muted></div>
        </div>
        {printable && <GhostBtn onClick={() => window.print()}>Print</GhostBtn>}
      </header>
      <Details items={[
        ['Employee', slip.employee_name], ['Staff number', slip.employee_number], ['Job title', slip.job_title], ['Pay date', formatDate(slip.period?.pay_date) || '—'],
        ['Days worked', slip.present_days], ['Time worked', formatMinutes(slip.worked_minutes)], ['Overtime', formatMinutes(slip.overtime_minutes)],
        ['Paid leave days', slip.paid_leave_days], ['Unpaid leave days', slip.unpaid_leave_days],
      ]} />
      <section aria-label='Earnings'>
        <h3 style={{ fontSize: 14, margin: '0 0 4px' }}>Earnings</h3>
        {earnings.length ? earnings.map((l, i) => <div key={i} style={row}><span>{l.label}</span><span>{formatNaira(l.amount_kobo, cur)}</span></div>) : <Muted>None</Muted>}
        <div style={{ ...row, fontWeight: 700 }}><span>Gross pay</span><span>{formatNaira(slip.gross_kobo, cur)}</span></div>
      </section>
      <section aria-label='Deductions'>
        <h3 style={{ fontSize: 14, margin: '0 0 4px' }}>Deductions</h3>
        {deductions.length ? deductions.map((l, i) => <div key={i} style={row}><span>{l.label}</span><span>− {formatNaira(l.amount_kobo, cur)}</span></div>) : <Muted>None</Muted>}
        <div style={{ ...row, fontWeight: 700 }}><span>Total deductions</span><span>− {formatNaira(slip.deductions_kobo, cur)}</span></div>
      </section>
      <div style={{ ...row, fontWeight: 800, fontSize: 16, borderBottom: 0 }}><span>Net pay</span><span>{formatNaira(slip.net_kobo, cur)}</span></div>
      <Muted>Deductions are those set by your employer. Questions about your pay? Ask your payroll or HR team.</Muted>
    </article>
  )
}

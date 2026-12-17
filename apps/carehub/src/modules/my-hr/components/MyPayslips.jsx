// The employee's own payslips. hr_my_payslips returns only their entries, and only once a pay run is approved; a
// payslip (hr_payslip) is refused for anyone else's entry unless the caller holds payroll permission.
import { useState } from 'react'
import { DataTable, GhostBtn, Modal } from '../../../components/ui'
import { formatDate, formatNaira, hrErrorMessage } from '../../hr/services/hrService'
import { FormError, Muted, ResourceView, Section, StatusPill, useResource } from '../../hr/components/common'
import Payslip from '../../hr/components/Payslip'
import { payrollRepository } from '../../hr/repositories/payrollRepository'

const STATUS = { approved: ['Approved', 'green'], paid: ['Paid', 'teal'] }

export default function MyPayslips({ payroll = payrollRepository }) {
  const list = useResource(() => payroll.myPayslips(), [payroll])
  const [slip, setSlip] = useState(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  async function open(row) {
    setBusy(row.entry_id); setError('')
    try { setSlip(await payroll.payslip(row.entry_id)) } catch (e) { console.error('[my-hr] payslip', e); setError(hrErrorMessage(e)) } finally { setBusy('') }
  }
  return (
    <Section title='Payslips' description='Payslips appear once a pay run is approved. Deductions are those your employer set up; ask HR or payroll about any figure.'>
      <FormError message={error} />
      <ResourceView resource={list} loadingText='Loading payslips…'>
        {(rows) => (
          <DataTable rows={(rows || []).map((r) => ({ ...r, id: r.entry_id }))} pageSize={12} empty={<Muted>No payslips yet.</Muted>} onRowClick={open} columns={[
            { key: 'period_name', label: 'Period' },
            { key: 'start_date', label: 'Dates', render: (r) => `${formatDate(r.start_date)} – ${formatDate(r.end_date)}` },
            { key: 'pay_date', label: 'Pay date', render: (r) => formatDate(r.pay_date) || '—' },
            { key: 'net_kobo', label: 'Net pay', render: (r) => <strong>{formatNaira(r.net_kobo, r.currency)}</strong> },
            { key: 'status', label: 'Status', render: (r) => <StatusPill map={STATUS} value={r.status} /> },
          ]} actions={(r) => (
            <GhostBtn onClick={(e) => { e?.stopPropagation?.(); open(r) }} disabled={busy === r.entry_id} aria-label={`Open payslip for ${r.period_name}`}>
              {busy === r.entry_id ? 'Opening…' : 'View'}
            </GhostBtn>
          )} />
        )}
      </ResourceView>
      <Modal show={!!slip} onClose={() => setSlip(null)} title='Payslip' wide>
        <Payslip slip={slip} />
      </Modal>
    </Section>
  )
}

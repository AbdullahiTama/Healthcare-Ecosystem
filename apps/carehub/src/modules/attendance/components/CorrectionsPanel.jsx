// Attendance corrections waiting for a decision, and their history. Approving adds the corrected entry and marks the
// original as replaced (it is never edited or deleted); declining needs a reason. Nobody decides their own request
// unless they own the business (attendance_decide_correction). The employee is told either way.
import { useState } from 'react'
import { DataTable, GhostBtn, Sel } from '../../../components/ui'
import { formatDate, formatTime } from '../../hr/services/hrService'
import { DecisionDialog, Details, Muted, ResourceView, Section, StatusPill, useResource } from '../../hr/components/common'
import { attendanceRepository } from '../repositories/attendanceRepository'
import { CORRECTION_STATUS, METHOD_LABELS, describeCorrection } from '../services/attendanceService'

const STATUS_OPTIONS = Object.entries(CORRECTION_STATUS).map(([value, [label]]) => ({ value, label }))

export default function CorrectionsPanel({ businessId, tz, directory, canApprove, showToast = () => {}, repo = attendanceRepository, onChanged }) {
  const [status, setStatus] = useState('pending')
  const [deciding, setDeciding] = useState(null)
  const list = useResource(() => repo.corrections(businessId, status || null), [businessId, status, repo])
  const name = (id) => directory?.name(id) || 'Employee'

  return (
    <Section title='Corrections' description={canApprove ? 'Approve or decline requests to add, move or remove a clocking.' : 'Requests to add, move or remove a clocking. Someone with attendance approval decides them.'}>
      <div style={{ marginBottom: 12, maxWidth: 240 }}>
        <Sel label='Show' value={status} onChange={setStatus} options={STATUS_OPTIONS} placeholder='All requests' />
      </div>
      <ResourceView resource={list} loadingText='Loading corrections…'>
        {(rows) => (
          <DataTable rows={rows || []} pageSize={25}
            empty={<Muted>{status === 'pending' ? 'No corrections are waiting.' : 'No corrections to show.'}</Muted>}
            columns={[
              { key: 'employee_id', label: 'Employee', render: (c) => name(c.employee_id) },
              { key: 'work_date', label: 'Day', sortable: true, render: (c) => formatDate(c.work_date) },
              { key: 'kind', label: 'Change', render: (c) => describeCorrection(c, tz, formatTime) },
              { key: 'reason', label: 'Reason' },
              { key: 'requested_at', label: 'Asked', render: (c) => formatDate(c.requested_at) },
              { key: 'status', label: 'Status', render: (c) => <StatusPill map={CORRECTION_STATUS} value={c.status} /> },
            ]}
            actions={canApprove ? (c) => (c.status === 'pending' ? <GhostBtn type='button' onClick={() => setDeciding(c)}>Review</GhostBtn> : null) : undefined} />
        )}
      </ResourceView>
      <DecisionDialog show={!!deciding} title='Attendance correction' onClose={() => setDeciding(null)}
        onDecide={async (approve, note) => {
          await repo.decideCorrection(deciding.id, approve, note)
          showToast(approve ? 'Correction approved. The timesheet now uses the corrected entry.' : 'Correction declined.')
          list.reload(); onChanged?.()
        }}>
        {deciding && (
          <Details items={[
            ['Employee', name(deciding.employee_id)], ['Day', formatDate(deciding.work_date)],
            ['Change', describeCorrection(deciding, tz, formatTime)], ['Reason', deciding.reason],
            deciding.original && ['Recorded entry', `${formatDate(deciding.original.occurred_at)} ${formatTime(deciding.original.occurred_at, tz)} (${METHOD_LABELS[deciding.original.method] || deciding.original.method})`],
          ]} />
        )}
      </DecisionDialog>
    </Section>
  )
}

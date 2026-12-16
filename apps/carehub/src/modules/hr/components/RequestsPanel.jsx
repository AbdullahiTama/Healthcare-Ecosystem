// Personal-details changes asked for by employees. Contact details apply at once (recorded here for the audit trail);
// a change of legal name or date of birth waits for an employee manager (hr_decide_change), who cannot approve their
// own. Each request keeps the previous values.
import { useState } from 'react'
import { DataTable, Pill, Sel, TealBtn } from '../../../components/ui'
import { hrRepository } from '../repositories/hrRepository'
import { CHANGE_REQUEST_FIELDS, formatDate } from '../services/hrService'
import { DecisionDialog, Muted, ResourceView, Section, useResource } from './common'
import { useDirectory } from './useDirectory'

export const CHANGE_STATUS = { pending: ['Waiting', 'amber'], applied: ['Applied', 'green'], rejected: ['Declined', 'red'], cancelled: ['Withdrawn', 'gray'] }

export function ChangeList({ changes, previous }) {
  return (
    <ul style={{ margin: 0, paddingLeft: 18 }}>
      {Object.entries(changes || {}).map(([k, v]) => (
        <li key={k}>{CHANGE_REQUEST_FIELDS[k] || k}: {previous && k in previous ? <><s>{String(previous[k] ?? '—')}</s> → </> : null}<strong>{v || '(cleared)'}</strong></li>
      ))}
    </ul>
  )
}

export default function RequestsPanel({ businessId, showToast, repo = hrRepository }) {
  const dir = useDirectory(businessId, repo)
  const [status, setStatus] = useState('pending')
  const requests = useResource(() => repo.changes.list(`business_id=eq.${businessId}${status ? `&status=eq.${status}` : ''}`), [businessId, status, repo])
  const [open, setOpen] = useState(null)
  return (
    <ResourceView resource={dir} loadingText='Loading…'>
      {(d) => (
        <Section title='Personal details changes' description='Name and date of birth changes need your approval. Contact details apply as soon as the employee saves them.'>
          <div style={{ maxWidth: 220, marginBottom: 12 }}>
            <Sel label='Show' value={status} onChange={setStatus} options={Object.entries(CHANGE_STATUS).map(([value, [label]]) => ({ value, label }))} placeholder='All' />
          </div>
          <ResourceView resource={requests} loadingText='Loading requests…'>
            {(rows) => (
              <DataTable rows={rows || []} empty={<Muted>{status === 'pending' ? 'Nothing waiting for approval.' : 'No requests.'}</Muted>} columns={[
                { key: 'employee_id', label: 'Employee', render: (r) => d.name(r.employee_id) },
                { key: 'changes', label: 'Change', render: (r) => <ChangeList changes={r.changes} previous={r.previous} /> },
                { key: 'reason', label: 'Reason', render: (r) => r.reason || '—' },
                { key: 'requested_at', label: 'Asked', render: (r) => formatDate(r.requested_at) },
                { key: 'status', label: 'Status', render: (r) => <Pill label={CHANGE_STATUS[r.status]?.[0]} type={CHANGE_STATUS[r.status]?.[1]} /> },
              ]} actions={(r) => (r.status === 'pending' ? <TealBtn onClick={() => setOpen(r)}>Review</TealBtn> : null)} />
            )}
          </ResourceView>
          <DecisionDialog show={!!open} title='Personal details change' onClose={() => setOpen(null)} noteLabel='Note to the employee'
            onDecide={async (approve, note) => { await repo.changes.decide(open.id, approve, note); showToast(approve ? 'Change applied' : 'Change declined'); requests.reload(); dir.reload() }}>
            {open && (
              <>
                <p style={{ marginTop: 0 }}><strong>{d.name(open.employee_id)}</strong> asks to change:</p>
                <ChangeList changes={open.changes} previous={open.previous} />
                {open.reason && <p><Muted>Reason: {open.reason}</Muted></p>}
                <p><Muted>Check the change against a document before approving, for example a marriage certificate or ID.</Muted></p>
              </>
            )}
          </DecisionDialog>
        </Section>
      )}
    </ResourceView>
  )
}

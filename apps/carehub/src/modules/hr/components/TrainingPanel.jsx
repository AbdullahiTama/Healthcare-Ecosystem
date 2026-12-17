// Training and certifications across the business, soonest expiry first, so renewals are not missed. Records are added
// and verified from each employee's record; expiry reminders are sent daily by hr_send_due_reminders.
import { useMemo, useState } from 'react'
import { DataTable, Pill, Sel } from '../../../components/ui'
import { hrRepository } from '../repositories/hrRepository'
import { addDays, formatDate } from '../services/hrService'
import { Muted, ResourceView, Section, useResource } from './common'
import { useDirectory } from './useDirectory'
import { expiryPill } from './records'

const SHOW = [{ value: 'expiring', label: 'Expired or expiring in 60 days' }, { value: 'unverified', label: 'Not verified' }, { value: 'all', label: 'All records' }]

export default function TrainingPanel({ businessId, today, repo = hrRepository }) {
  const dir = useDirectory(businessId, repo)
  const records = useResource(() => repo.training.list(`business_id=eq.${businessId}`), [businessId, repo])
  const [show, setShow] = useState('expiring')
  const horizon = addDays(today, 60)
  const rows = useMemo(() => (records.data || []).filter((r) => (show === 'all' ? true : show === 'unverified' ? !r.verified : r.expires_on && r.expires_on <= horizon)), [records.data, show, horizon])
  return (
    <ResourceView resource={dir} loadingText='Loading…'>
      {(d) => (
        <Section title='Training and certifications' description='Licences and certificates that have expired or are due for renewal. Open an employee’s record to add or verify training.'>
          <div style={{ maxWidth: 300, marginBottom: 12 }}><Sel label='Show' value={show} onChange={(v) => setShow(v || 'expiring')} options={SHOW} placeholder='Expired or expiring in 60 days' /></div>
          <ResourceView resource={records} loadingText='Loading training…'>
            {() => (
              <DataTable rows={rows} pageSize={25} empty={<Muted>{show === 'expiring' ? 'Nothing expires in the next 60 days.' : 'No records.'}</Muted>} columns={[
                { key: 'employee_id', label: 'Employee', sortable: true, sortValue: (r) => d.name(r.employee_id), render: (r) => d.name(r.employee_id) },
                { key: 'title', label: 'Training', render: (r) => <span>{r.title}{r.reference ? <Muted> · {r.reference}</Muted> : null}</span> },
                { key: 'expires_on', label: 'Expires', sortable: true, render: (r) => (r.expires_on ? <span>{formatDate(r.expires_on)} {expiryPill(r.expires_on, today)}</span> : '—') },
                { key: 'verified', label: 'Verified', render: (r) => <Pill label={r.verified ? 'Verified' : 'Not verified'} type={r.verified ? 'green' : 'amber'} /> },
              ]} />
            )}
          </ResourceView>
        </Section>
      )}
    </ResourceView>
  )
}

// People who have a CareHub login but no employee record, shown where it matters: HR → Employees (with "Add to HR")
// and Attendance → Today (they cannot clock in, so they never appear in a timesheet). Presentational only: the caller
// loads the logins and employees, and nothing is shown while either is unknown, so an empty or refused read never
// reads as "everyone is set up".
import { Link } from 'react-router-dom'
import { theme } from '../../../styles/theme'
import { GhostBtn, Pill } from '../../../components/ui'
import { staffWithoutRecord } from '../services/staffLink'
import { Muted, Section } from './common'

export default function StaffWithoutRecord({ staff, employees, onAdd, hrLink = false }) {
  if (!staff || !employees) return null
  const missing = staffWithoutRecord(staff, employees)
  if (missing.length === 0) return null
  const n = missing.length
  return (
    <Section title={`${n} ${n === 1 ? 'person has' : 'people have'} a login but no employee record`}
      description='They can sign in to CareHub but cannot clock in, request leave or see payslips until they have an employee record linked to their login.'
      actions={hrLink && <Link to='/dashboard/hr?tab=employees' style={{ fontSize: theme.type.bodySm.size, fontWeight: 700, color: theme.tealDeep }}>Add them in HR</Link>}>
      <ul aria-label='Logins without an employee record' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: theme.space[4] }}>
        {missing.map((s) => (
          <li key={s.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: theme.space[6], flexWrap: 'wrap' }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: theme.space[4], flexWrap: 'wrap', minWidth: 0 }}>
              <strong style={{ fontSize: theme.type.body.size }}>{s.full_name || s.email}</strong>
              <Muted>{s.role || 'Staff'}</Muted>
              {s.status === 'invited' && <Pill label='Invited' type='amber' />}
            </span>
            {onAdd && <GhostBtn type='button' onClick={() => onAdd(s)} aria-label={`Add ${s.full_name || s.email} to HR`}>Add to HR</GhostBtn>}
          </li>
        ))}
      </ul>
    </Section>
  )
}

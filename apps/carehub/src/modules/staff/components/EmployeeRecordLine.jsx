// One line on a staff member's card: their employee record in Human Resources, and whether the login and the record
// disagree (staffLink.linkStatus). Shown only to roles that may read employee records; the database decides that too.
import { Link } from 'react-router-dom'
import { IdCard } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Pill } from '../../../components/ui'
import { linkStatus, needsRecord } from '../../hr/services/staffLink'

const linkStyle = { fontWeight: 700, color: theme.tealDeep, fontSize: theme.type.bodySm.size }

export default function EmployeeRecordLine({ staff, employee, canAdd, canOpen, onAdd }) {
  // No record and none needed (a deactivated login, or the owner level): nothing to sort out.
  if (!employee && !needsRecord(staff)) return null
  const st = linkStatus(staff, employee)
  const name = staff.full_name || staff.email
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: theme.space[3], flexWrap: 'wrap', marginTop: theme.space[3], fontSize: theme.type.bodySm.size, color: theme.gray600 }}>
      <IdCard size={13} aria-hidden='true' />
      <span>Employee record:</span>
      <Pill label={st.label} type={st.tone} />
      {st.detail && <span style={{ color: st.kind === 'left' ? theme.warning : theme.gray500 }}>{st.detail}</span>}
      {employee && canOpen && (
        <Link to={`/dashboard/hr?tab=employees&employee=${employee.id}`} style={linkStyle} aria-label={`Open ${name}'s employee record in HR`}>Open in HR</Link>
      )}
      {!employee && canAdd && (
        <button type='button' onClick={onAdd} aria-label={`Add ${name} to HR`}
          style={{ ...linkStyle, padding: `${theme.space[1]}px ${theme.space[4]}px`, borderRadius: theme.radius.sm, border: `1px solid ${theme.border}`, background: theme.cardBg, cursor: 'pointer' }}>
          Add to HR
        </button>
      )}
    </div>
  )
}

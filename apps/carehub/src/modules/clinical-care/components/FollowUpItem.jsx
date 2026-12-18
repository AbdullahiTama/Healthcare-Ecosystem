import { AlertTriangle, CalendarClock, CheckCircle2, Phone, UserX, XCircle } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { TealBtn, GhostBtn } from '../../../components/ui'
import { PROGRESS_LABEL, TERM_LABEL, viewOf, termOf, dueLabel, formatDueDate, telHref } from '../services/followUps'
import { ScheduleFollowUpModal, OutcomeModal, RescheduleModal, CancelFollowUpModal } from './FollowUpForms'
import { embeddedPatientNo as patientNo } from '../repositories'

const { navy, gray500, gray600, border } = theme
const when = (v) => (v ? new Date(v).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '')

// Each view in words with an icon (never colour alone).
const VIEW_STYLE = {
  upcoming: { Icon: CalendarClock, bg: theme.tealMist, color: theme.tealDeep, label: 'Upcoming' },
  overdue: { Icon: AlertTriangle, bg: theme.dangerBg, color: theme.danger, label: 'Overdue' },
  missed: { Icon: UserX, bg: theme.warningBg, color: theme.warning, label: 'Missed' },
  completed: { Icon: CheckCircle2, bg: theme.successBg, color: theme.success, label: 'Completed' },
  cancelled: { Icon: XCircle, bg: theme.gray100, color: gray600, label: 'Cancelled' },
}
export function ViewBadge({ view }) {
  const s = VIEW_STYLE[view]
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 8px', borderRadius: theme.radius.full, fontSize: 11, fontWeight: 700, background: s.bg, color: s.color, whiteSpace: 'nowrap' }}>
      <s.Icon size={12} aria-hidden='true' />{s.label}
    </span>
  )
}

// The four forms, as one piece the Follow-ups tab, the patient record and the programme page open. patient: fixes the
// patient of a new follow-up (from a record). modal.preset: the fields a new follow-up starts with (a programme's link).
export function FollowUpModals({ modal, brand, today, followUps, patients, consultations, treatments = null, patient = null, onClose, onDone }) {
  const fu = modal?.followUp || null
  return (
    <>
      <ScheduleFollowUpModal show={modal?.kind === 'schedule'} businessId={brand?.id} patient={patient || (fu ? fu.client : null)} previous={fu} preset={modal?.preset || null}
        today={today} followUps={followUps} patients={patients} consultations={consultations} treatments={treatments} onClose={onClose}
        onSaved={(row) => onDone(row?.replayed ? 'That follow-up was already scheduled.' : 'Follow-up scheduled for ' + formatDueDate(row) + '.')} />
      <OutcomeModal followUp={modal?.kind === 'outcome' ? fu : null} today={today} followUps={followUps} onClose={onClose}
        onSaved={(row, kind) => onDone((kind === 'attended' ? 'Attendance and outcome recorded.' : 'Recorded as missed.') + (row?.next_follow_up_id ? ' Next follow-up scheduled.' : ''))} />
      <RescheduleModal followUp={modal?.kind === 'reschedule' ? fu : null} today={today} followUps={followUps} onClose={onClose}
        onSaved={(row) => onDone('Follow-up moved to ' + formatDueDate(row) + '.')} />
      <CancelFollowUpModal followUp={modal?.kind === 'cancel' ? fu : null} followUps={followUps} onClose={onClose}
        onSaved={() => onDone('Follow-up cancelled.')} />
    </>
  )
}

const action = { display: 'inline-flex', alignItems: 'center', gap: 6 }

// One follow-up: when it is due, why, what it is linked to, and once closed what happened; with the next steps.
export function FollowUpItem({ followUp: fu, today, showPatient = false, onAction, onOpenRecord }) {
  const view = viewOf(fu, today)
  const name = fu.client?.full_name || 'Patient'
  const tel = showPatient ? telHref(fu.client?.phone) : null
  const of = showPatient ? ' for ' + name : ''
  return (
    <div style={{ border: `1px solid ${view === 'overdue' ? theme.danger : border}`, borderRadius: theme.radius.md, padding: '12px 14px', background: theme.cardBg }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        {showPatient && <strong style={{ fontSize: 14, color: navy }}>{name}{patientNo(fu.client) ? ' · ' + patientNo(fu.client) : ''}</strong>}
        <ViewBadge view={view} />
        <span style={{ fontSize: 11, fontWeight: 700, color: gray600, padding: '2px 8px', borderRadius: theme.radius.full, background: theme.gray100 }}>{TERM_LABEL[termOf(fu)]}</span>
        <span style={{ marginLeft: 'auto', fontSize: 12.5, fontWeight: 700, color: view === 'overdue' ? theme.danger : navy }}>{dueLabel(fu, today)}</span>
      </div>
      <div style={{ fontSize: 13, color: navy, marginTop: 6 }}>{fu.reason}{fu.condition ? <span style={{ color: gray600 }}> · {fu.condition}</span> : null}</div>
      <div style={{ fontSize: 12, color: gray600, marginTop: 4 }}>
        {[
          'Due ' + formatDueDate(fu),
          fu.consultation?.consultation_date && 'from the consultation of ' + formatDueDate({ due_date: fu.consultation.consultation_date }),
          fu.programme?.title && 'part of the programme ' + fu.programme.title,
          fu.previous_follow_up_id && 'continues an earlier follow-up',
          fu.reschedule_count > 0 && `rescheduled ${fu.reschedule_count} time${fu.reschedule_count === 1 ? '' : 's'}`,
          fu.created_by_name && 'scheduled by ' + fu.created_by_name,
        ].filter(Boolean).join(' · ')}
      </div>
      {fu.status === 'attended' && (
        <dl style={{ margin: '8px 0 0', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '6px 14px', fontSize: 12.5 }}>
          {[['Attended', when(fu.attended_at) + (fu.closed_by_name ? ' · ' + fu.closed_by_name : '')], ['Progress', PROGRESS_LABEL[fu.progress]], ['Findings', fu.findings], ['Outcome', fu.outcome]]
            .filter(([, v]) => v).map(([k, v]) => (
              <div key={k}><dt style={{ fontSize: 11, fontWeight: 700, color: gray500 }}>{k}</dt><dd style={{ margin: 0, color: navy, whiteSpace: 'pre-wrap' }}>{v}</dd></div>
            ))}
        </dl>
      )}
      {(fu.status === 'missed' || fu.status === 'cancelled') && (
        <div style={{ fontSize: 12.5, color: navy, marginTop: 6 }}>
          {fu.status === 'missed' ? 'Recorded as missed' : 'Cancelled'} {when(fu.status === 'missed' ? fu.missed_at : fu.cancelled_at)}{fu.closed_by_name ? ' by ' + fu.closed_by_name : ''}{fu.note ? ': ' + fu.note : '.'}
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
        {fu.status === 'scheduled' && (
          <>
            <TealBtn onClick={() => onAction('outcome', fu)} aria-label={'Record the outcome' + of}>Record outcome</TealBtn>
            <GhostBtn onClick={() => onAction('reschedule', fu)} aria-label={'Reschedule the follow-up' + of}>Reschedule</GhostBtn>
            <GhostBtn onClick={() => onAction('cancel', fu)} aria-label={'Cancel the follow-up' + of}>Cancel</GhostBtn>
          </>
        )}
        {fu.status === 'missed' && <TealBtn onClick={() => onAction('outcome', fu)} aria-label={'Record as attended' + of}>Record as attended</TealBtn>}
        {(fu.status === 'missed' || fu.status === 'attended') && (
          <GhostBtn onClick={() => onAction('schedule', fu)} aria-label={'Schedule the next follow-up' + of}>Schedule the next</GhostBtn>
        )}
        {tel && (
          <a href={tel} aria-label={'Call ' + name} style={{ ...action, minHeight: 36, padding: '6px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, color: theme.tealDeep, fontSize: 12.5, fontWeight: 700, textDecoration: 'none' }}>
            <Phone size={13} aria-hidden='true' /> Call
          </a>
        )}
        {onOpenRecord && <GhostBtn onClick={onOpenRecord} aria-label={'Open the patient record of ' + name}>Patient record</GhostBtn>}
      </div>
    </div>
  )
}

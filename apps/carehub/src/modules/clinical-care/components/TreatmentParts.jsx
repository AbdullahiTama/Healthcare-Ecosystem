import { AlertTriangle, Ban, CalendarClock, CheckCircle2, Clock, PauseCircle, UserX, XCircle } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { TealBtn, GhostBtn, RedBtn } from '../../../components/ui'
import { embeddedPatientNo as patientNo } from '../repositories'
import {
  CHANGE_LABEL, KIND_LABEL, ORIGIN_LABEL, PROGRAMME_STATUS_LABEL, SESSION_STATUS_LABEL, canMarkNotDone, durationLabel, formatDay,
  formatSlot, programmeSummary, scheduleLabel, sessionDueLabel,
} from '../services/treatments'
import { daysBetween } from '../services/followUps'

const { navy, gray500, gray600, border } = theme
const when = (v) => (v ? new Date(v).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '')
const small = { fontSize: 12, color: gray600 }
const dt = { fontSize: 11, fontWeight: 700, color: gray500 }
const dd = { margin: 0, color: navy, whiteSpace: 'pre-wrap', fontSize: 12.5 }

// Each status in words with an icon (never colour alone).
const SESSION_STYLE = {
  scheduled: { Icon: CalendarClock, bg: theme.tealMist, color: theme.tealDeep },
  overdue: { Icon: AlertTriangle, bg: theme.dangerBg, color: theme.danger },
  completed: { Icon: CheckCircle2, bg: theme.successBg, color: theme.success },
  missed: { Icon: UserX, bg: theme.warningBg, color: theme.warning },
  delayed: { Icon: Clock, bg: theme.warningBg, color: theme.warning },
  withheld: { Icon: PauseCircle, bg: theme.warningBg, color: theme.warning },
  cancelled: { Icon: XCircle, bg: theme.gray100, color: gray600 },
}
const PROGRAMME_STYLE = {
  active: { Icon: CalendarClock, bg: theme.tealMist, color: theme.tealDeep },
  completed: { Icon: CheckCircle2, bg: theme.successBg, color: theme.success },
  discontinued: { Icon: Ban, bg: theme.gray100, color: gray600 },
}
const badge = (s, text) => (
  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 8px', borderRadius: theme.radius.full, fontSize: 11, fontWeight: 700, background: s.bg, color: s.color, whiteSpace: 'nowrap' }}>
    <s.Icon size={12} aria-hidden='true' />{text}
  </span>
)
export function SessionBadge({ session, today }) {
  const overdue = session.status === 'scheduled' && today && daysBetween(today, session.planned_date) < 0
  return badge(SESSION_STYLE[overdue ? 'overdue' : session.status], overdue ? 'Overdue' : SESSION_STATUS_LABEL[session.status])
}
export const ProgrammeBadge = ({ status }) => badge(PROGRAMME_STYLE[status], PROGRAMME_STATUS_LABEL[status])

// The counts of a programme, as a row of figures.
export function ProgrammeStats({ summary: s }) {
  const items = [
    ['Prescribed', s.total === null ? 'Ongoing' : s.total],
    ['Completed', s.completed],
    ['Remaining', s.remaining === null ? '—' : s.remaining],
    ['Missed', s.missed], ['Delayed', s.delayed], ['Withheld', s.withheld],
  ]
  return (
    <dl style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(92px, 1fr))', gap: 8, margin: 0 }}>
      {items.map(([k, v]) => (
        <div key={k} style={{ background: theme.gray50 || theme.gray100, borderRadius: theme.radius.md, padding: '8px 10px' }}>
          <dt style={dt}>{k}</dt><dd style={{ margin: 0, fontSize: 18, fontWeight: 800, color: navy }}>{v}</dd>
        </div>
      ))}
    </dl>
  )
}

function Progress({ summary: s }) {
  if (s.progress === null) return null
  const pct = Math.round(s.progress * 100)
  return (
    <div role='progressbar' aria-label='Sessions completed' aria-valuemin={0} aria-valuemax={s.total} aria-valuenow={s.completed} aria-valuetext={`${s.completed} of ${s.total} sessions completed`}
      style={{ height: 6, borderRadius: 3, background: theme.gray100, overflow: 'hidden' }}>
      <div style={{ width: pct + '%', height: '100%', background: theme.tealDeep }} />
    </div>
  )
}

// One programme in a list: what it is, its status, progress and next session.
export function ProgrammeItem({ programme: p, today, showPatient = false, onOpen }) {
  const s = programmeSummary(p, today)
  return (
    <div style={{ border: `1px solid ${s.overdue ? theme.danger : border}`, borderRadius: theme.radius.md, padding: '12px 14px', background: theme.cardBg, display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        {showPatient && <strong style={{ fontSize: 14, color: navy }}>{p.client?.full_name || 'Patient'}{patientNo(p.client) ? ' · ' + patientNo(p.client) : ''}</strong>}
        <ProgrammeBadge status={p.status} />
        <span style={{ fontSize: 11, fontWeight: 700, color: gray600, padding: '2px 8px', borderRadius: theme.radius.full, background: theme.gray100 }}>{KIND_LABEL[p.kind]}</span>
        {s.adverse > 0 && badge({ Icon: AlertTriangle, bg: theme.dangerBg, color: theme.danger }, `Adverse reaction${s.adverse === 1 ? '' : 's'}`)}
      </div>
      <div style={{ fontSize: 13.5, color: navy, fontWeight: 700 }}>{p.title}{p.dose ? <span style={{ fontWeight: 400, color: gray600 }}> · {[p.dose, p.route].filter(Boolean).join(' ')}</span> : null}</div>
      <div style={small}>{scheduleLabel(p)} · {durationLabel(p)} · from {formatDay(p.start_date)}{p.expected_end_date ? ' to ' + formatDay(p.expected_end_date) : ''}</div>
      <Progress summary={s} />
      <div style={{ ...small, color: navy }}>
        <strong>{s.completed}</strong> completed{s.total !== null ? <> of {s.total} · <strong>{s.remaining}</strong> remaining</> : null}
        {s.overdue > 0 && <span style={{ color: theme.danger }}> · {s.overdue} overdue</span>}
        {p.status === 'active' && (s.next ? ' · next: ' + sessionDueLabel(s.next, today) : s.notPlanned ? ` · ${s.notPlanned} not yet planned` : '')}
      </div>
      {onOpen && <div><GhostBtn onClick={onOpen} aria-label={`Open the programme ${p.title}${showPatient ? ' for ' + (p.client?.full_name || 'the patient') : ''}`}>Open programme</GhostBtn></div>}
    </div>
  )
}

// One session in the programme: when, status, who attended and what was done, notes beside it, and its actions.
function SessionRow({ session: s, programme: p, notes, today, onAction }) {
  const active = p.status === 'active'
  const details = s.status === 'completed' ? [
    ['Performed', when(s.performed_at)],
    ['Attended by', [s.attending_name, s.attending_designation].filter(Boolean).join(', ')],
    ['Treatment', s.treatment_performed],
    ['Medication', s.medication],
    ['Dose', [s.prescribed_dose && 'prescribed ' + s.prescribed_dose, s.dose_administered && 'given ' + s.dose_administered].filter(Boolean).join(' · ')],
    ['Route and site', [s.route, s.site].filter(Boolean).join(' · ')],
    ['Adverse reaction', s.adverse_reaction ? s.adverse_reaction_details : ''],
    ['Instructions given', s.instructions_given], ['Observations', s.observations], ['Response and progress', s.patient_response], ['Notes', s.notes],
  ] : [
    ['Reason', s.reason], ['Decided by', s.attending_name], ['Notes', s.notes],
  ]
  return (
    <div style={{ borderTop: `1px solid ${border}`, padding: '10px 0', display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <strong style={{ fontSize: 13, color: navy }}>Session {s.sequence}</strong>
        <SessionBadge session={s} today={today} />
        <span style={small}>{s.status === 'scheduled' ? sessionDueLabel(s, today) + ' · ' + formatSlot(s) : 'Planned ' + formatSlot(s)}</span>
        {s.origin !== 'plan' && <span style={{ ...small, color: gray500 }}>{ORIGIN_LABEL[s.origin]}</span>}
      </div>
      {s.status !== 'scheduled' && (
        <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '6px 14px' }}>
          {details.filter(([, v]) => v).map(([k, v]) => <div key={k}><dt style={dt}>{k}</dt><dd style={dd}>{v}</dd></div>)}
        </dl>
      )}
      {s.signature && <img src={s.signature} alt={`Signature of ${s.attending_name || 'the staff member'}`} style={{ maxWidth: 180, maxHeight: 60, border: `1px solid ${border}`, borderRadius: 4, background: 'white' }} />}
      {s.status !== 'scheduled' && <div style={{ fontSize: 11.5, color: gray500 }}>Recorded {when(s.recorded_at)}{s.recorded_by_name ? ' by ' + s.recorded_by_name : ''}</div>}
      {notes.length > 0 && (
        <ul aria-label={`Notes on session ${s.sequence}`} style={{ listStyle: 'none', margin: 0, padding: '0 0 0 10px', borderLeft: `3px solid ${theme.tealMist}`, display: 'flex', flexDirection: 'column', gap: 4 }}>
          {notes.map((n) => (
            <li key={n.id} style={{ fontSize: 12.5, color: navy }}>
              <strong>{n.kind === 'correction' ? 'Correction' : 'Addendum'}</strong>{n.reason ? ` (${n.reason})` : ''}: <span style={{ whiteSpace: 'pre-wrap' }}>{n.body}</span>
              <span style={{ color: gray500, fontSize: 11.5 }}> · {n.author_name}, {when(n.created_at)}</span>
            </li>
          ))}
        </ul>
      )}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {active && s.status === 'scheduled' && (
          <>
            <TealBtn onClick={() => onAction({ kind: 'record', session: s, programme: p, status: 'completed' })} aria-label={`Record session ${s.sequence}`}>Record session</TealBtn>
            {canMarkNotDone(s, today) && <GhostBtn onClick={() => onAction({ kind: 'record', session: s, programme: p, status: 'missed' })} aria-label={`Record session ${s.sequence} as missed`}>Missed</GhostBtn>}
            <GhostBtn onClick={() => onAction({ kind: 'record', session: s, programme: p, status: 'delayed' })} aria-label={`Delay session ${s.sequence}`}>Delay</GhostBtn>
          </>
        )}
        {s.status !== 'scheduled' && <GhostBtn onClick={() => onAction({ kind: 'note', session: s, programme: p })} aria-label={`Add a note to session ${s.sequence}`}>Add note</GhostBtn>}
      </div>
    </div>
  )
}

// The programme page: what was prescribed, the dashboard, every session, its follow-ups (children: the caller's
// ProgrammeFollowUps, which loads them), and every change.
export function ProgrammeView({ programme: p, today, onAction, onBack, onOpenRecord, showPatient = true, children = null }) {
  const s = programmeSummary(p, today)
  const sessions = [...(p.sessions || [])].sort((a, b) => a.sequence - b.sequence)
  const notesOf = (id) => (p.notes || []).filter((n) => n.session_id === id).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
  const changes = [...(p.changes || [])].sort((a, b) => b.revision - a.revision)
  const active = p.status === 'active'
  const info = [
    ['Medication', p.medication], ['Prescribed dose', p.dose], ['Route', p.route], ['Schedule', scheduleLabel(p)], ['Duration', durationLabel(p)],
    ['Start', formatDay(p.start_date)], ['Expected end', p.total_sessions === null ? 'Ongoing' : formatDay(p.expected_end_date)],
    ['Next session', active && s.next ? formatSlot(s.next) : ''], ['Prescribed by', p.prescriber], ['Condition', p.condition],
    ['Started by', p.created_by_name ? `${p.created_by_name}, ${when(p.created_at)}` : ''],
    [p.status === 'completed' ? 'Outcome' : 'Reason discontinued', p.status === 'active' ? '' : `${p.outcome} (${p.closed_by_name}, ${when(p.closed_at)})`],
  ]
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        {onBack && <GhostBtn onClick={onBack}>Back to programmes</GhostBtn>}
        {showPatient && p.client && <strong style={{ fontSize: 14, color: navy }}>{p.client.full_name}{patientNo(p.client) ? ' · ' + patientNo(p.client) : ''}</strong>}
        {onOpenRecord && <GhostBtn onClick={onOpenRecord}>Patient record</GhostBtn>}
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <h2 style={{ fontSize: 16, fontWeight: 800, color: navy, margin: 0 }}>{p.title}</h2>
        <ProgrammeBadge status={p.status} />
        <span style={{ fontSize: 11, fontWeight: 700, color: gray600 }}>{KIND_LABEL[p.kind]}</span>
      </div>
      <ProgrammeStats summary={s} />
      <Progress summary={s} />
      {(s.overdue > 0 || s.notPlanned > 0) && active && (
        <div role='status' style={{ fontSize: 12.5, color: s.overdue ? theme.danger : navy }}>
          {[s.overdue > 0 && `${s.overdue} planned session${s.overdue === 1 ? ' is' : 's are'} overdue: record what happened`, s.notPlanned > 0 && `${s.notPlanned} remaining session${s.notPlanned === 1 ? ' is' : 's are'} not yet planned`].filter(Boolean).join(' · ')}.
        </div>
      )}
      <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '8px 14px' }}>
        {info.filter(([, v]) => v).map(([k, v]) => <div key={k}><dt style={dt}>{k}</dt><dd style={dd}>{v}</dd></div>)}
      </dl>
      {p.instructions && <div><div style={dt}>Treatment instructions</div><div style={{ ...dd, marginTop: 2 }}>{p.instructions}</div></div>}
      {active && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {(p.schedule === 'manual' || s.notPlanned > 0) && <TealBtn onClick={() => onAction({ kind: 'schedule', programme: p })}>Plan a session</TealBtn>}
          <GhostBtn onClick={() => onAction({ kind: 'change', action: 'modify', programme: p })}>Modify</GhostBtn>
          {p.total_sessions !== null && <GhostBtn onClick={() => onAction({ kind: 'change', action: 'extend', programme: p })}>Extend</GhostBtn>}
          <GhostBtn onClick={() => onAction({ kind: 'change', action: 'complete', programme: p })}>Record completion</GhostBtn>
          <RedBtn onClick={() => onAction({ kind: 'change', action: 'discontinue', programme: p })}>Discontinue</RedBtn>
        </div>
      )}
      <section aria-labelledby={'tx-sessions-' + p.id}>
        <h3 id={'tx-sessions-' + p.id} style={{ fontSize: 14, fontWeight: 800, color: navy, margin: '4px 0 0' }}>Sessions ({sessions.length})</h3>
        {sessions.length === 0
          ? <div style={{ ...small, marginTop: 6 }}>No session is planned. Plan one to start recording.</div>
          : sessions.map((x) => <SessionRow key={x.id} session={x} programme={p} notes={notesOf(x.id)} today={today} onAction={onAction} />)}
      </section>
      {children}
      <section aria-labelledby={'tx-changes-' + p.id}>
        <h3 id={'tx-changes-' + p.id} style={{ fontSize: 14, fontWeight: 800, color: navy, margin: '4px 0 6px' }}>Programme history</h3>
        <ol style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 6 }}>
          {changes.map((c) => (
            <li key={c.id} style={{ fontSize: 12.5, color: navy }}>
              <strong>{CHANGE_LABEL[c.action]}</strong> · {when(c.created_at)}{c.author_name ? ' · ' + c.author_name : ''}
              {c.reason && <span style={{ color: gray600 }}> · {c.reason}</span>}
              {c.action !== 'created' && Object.keys(c.after || {}).length > 0 && (
                <div style={{ fontSize: 12, color: gray600 }}>
                  {Object.keys(c.after).map((k) => `${k.replace(/_/g, ' ')}: ${show(c.before?.[k])} → ${show(c.after[k])}`).join('; ')}
                </div>
              )}
            </li>
          ))}
        </ol>
      </section>
    </div>
  )
}

const show = (v) => (v === null || v === undefined || v === '' ? '—' : Array.isArray(v) ? (v.length ? v.join(', ') : '—') : String(v))

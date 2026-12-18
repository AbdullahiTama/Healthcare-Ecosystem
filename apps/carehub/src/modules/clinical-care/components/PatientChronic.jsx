import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AlertTriangle, CalendarClock, CheckCircle2, ChevronDown, ChevronUp, HeartPulse, Plus } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Loading, Empty, ErrorState, TealBtn, GhostBtn } from '../../../components/ui'
import { ageInYears, flattenSessions, formatReading } from '../services/vitals'
import { formatDay, formatSlot, programmeSummary } from '../services/treatments'
import { ENTRY_LABEL, medicationLine } from '../services/medications'
import { dueLabel, viewOf } from '../services/followUps'
import {
  CONTROL_LABEL, STATUS_LABEL, changeText, conditionName, conditionTrends, intervalLabel, linkedRecords, reviewState, sortReviews, splitConditions, targetsText,
} from '../services/chronic'
import TrendChart from './TrendChart'
import { ViewBadge } from './FollowUpItem'
import { ProgrammeBadge } from './TreatmentParts'
import { ConditionModal, PlanModal, ReviewModal, ReviewNoteModal, StatusModal } from './ChronicForms'

const { navy, gray500, gray600, border } = theme
const h3 = { fontSize: 14, fontWeight: 800, color: navy, margin: '0 0 8px' }
const h4 = { fontSize: 13, fontWeight: 800, color: navy, margin: '12px 0 6px' }
const small = { fontSize: 12, color: gray600 }
const when = (v) => (v ? new Date(v).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '')
const row = { border: `1px solid ${border}`, borderRadius: theme.radius.md, padding: '12px 14px' }
const list = { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 10 }
const tag = (Icon, text, bg, color) => (
  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 8px', borderRadius: theme.radius.full, fontSize: 11, fontWeight: 700, background: bg, color, whiteSpace: 'nowrap' }}>
    <Icon size={12} aria-hidden='true' />{text}
  </span>
)
const CONTROL_STYLE = { well: [theme.successBg, theme.success], partly: [theme.warningBg, theme.warning], poorly: [theme.dangerBg, theme.danger], not_assessed: [theme.gray100, gray600] }
const text = (label, value) => (value ? <div style={{ fontSize: 12.5, color: navy, marginTop: 2, whiteSpace: 'pre-wrap' }}><strong>{label}:</strong> {value}</div> : null)

// A patient's chronic conditions (item 8): each with its baseline, plan, trends against its targets, reviews and the
// history of its plan. Used by the Chronic Disease Management tab and, in place, by the patient record.
// focus: a condition id to open (from the reviews-due list). onChanged: after a condition is added (it is added to
// the profile's medical conditions, which the patient record shows). followUps and treatments: the repositories whose
// records each condition lists as linked (optional). linksKey: changed by the record when a follow-up is saved
// elsewhere on it, to reload those links. Docs: Pharmacy-Clinical-Care.md §11.
export default function PatientChronic({ brand, client, today, chronic, vitals, medications, followUps = null, treatments = null, linksKey = 0, focus = '', showToast = () => {}, onChanged = () => {} }) {
  const navigate = useNavigate()
  const [state, setState] = useState('loading')
  const [conditions, setConditions] = useState([])
  const [readings, setReadings] = useState({ state: 'loading', list: [], sessions: {} })
  // The patient's medicines, medication records, follow-ups and programmes: the review form's links, and what each
  // condition lists as linked. A failure leaves the conditions usable and says what is missing.
  const [links, setLinks] = useState({ state: 'loading', medications: [], entries: [], followUps: [], programmes: [] })
  const [open, setOpen] = useState(focus || null)
  const [modal, setModal] = useState(null)
  const toast = useRef(showToast)
  useEffect(() => { toast.current = showToast })

  const load = useCallback(async ({ quiet = false } = {}) => {
    if (!quiet) setState('loading')
    try {
      setConditions((await chronic.listForPatient(client.id, brand.id)) || [])
      setState('ready')
    } catch (e) {
      console.error('Clinical Care: chronic conditions failed to load:', e?.message)
      if (!quiet) setState('error')
      else toast.current('The chronic conditions could not be refreshed. Check your connection.', { type: 'warning' })
    }
  }, [client.id, brand?.id, chronic])
  useEffect(() => { load() }, [load])

  // The readings (for the trends and the baseline) and the medication records (offered as review links). A failure
  // here leaves the conditions usable and says what is missing.
  const loadReadings = useCallback(async () => {
    try {
      const sessions = (await vitals.listForPatient(client.id, brand.id)) || []
      setReadings({ state: 'ready', list: flattenSessions(sessions), sessions: Object.fromEntries(sessions.map((s) => [s.id, s])) })
    } catch (e) {
      console.warn('Clinical Care: readings failed to load:', e?.message)
      setReadings({ state: 'error', list: [], sessions: {} })
    }
  }, [client.id, brand?.id, vitals])
  useEffect(() => { loadReadings() }, [loadReadings])
  const loadLinks = useCallback(async ({ quiet = false } = {}) => {
    if (!quiet) setLinks((l) => ({ ...l, state: 'loading' }))
    try {
      const [meds, fus, progs] = await Promise.all([
        medications ? medications.listForPatient(client.id, brand.id) : null,
        followUps ? followUps.listForPatient(client.id, brand.id) : null,
        treatments ? treatments.listForPatient(client.id, brand.id) : null,
      ])
      setLinks({
        state: 'ready',
        medications: meds?.medications || [],
        entries: (meds?.entries || []).slice().sort((a, b) => String(b.entry_date).localeCompare(String(a.entry_date))),
        followUps: fus || [],
        programmes: progs || [],
      })
    } catch (e) {
      console.warn('Clinical Care: records linked to the chronic conditions failed to load:', e?.message)
      setLinks((l) => (quiet ? l : { ...l, state: 'error' }))
    }
  }, [client.id, brand?.id, medications, followUps, treatments])
  useEffect(() => { loadLinks() }, [loadLinks])
  useEffect(() => { if (linksKey) loadLinks({ quiet: true }) }, [linksKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const entries = links.entries

  function done(message, withReadings = false) {
    setModal(null)
    toast.current(message, { type: 'success' })
    load({ quiet: true })
    if (withReadings) loadReadings()
  }

  const { open: current, resolved } = useMemo(() => splitConditions(conditions), [conditions])
  const entryById = useMemo(() => Object.fromEntries(entries.map((e) => [e.id, e])), [entries])
  const patient = { id: client.id, full_name: client.full_name }
  const age = ageInYears(client.date_of_birth)

  if (state === 'loading') return <Loading text='Loading chronic conditions...' />
  if (state === 'error') return <ErrorState message='The chronic conditions could not be loaded. Check your connection and try again.' onRetry={() => load()} />

  const reviewTag = (c) => {
    const s = reviewState(c, today)
    if (s === 'overdue') return tag(AlertTriangle, 'Review overdue since ' + formatDay(c.next_review_date), theme.dangerBg, theme.danger)
    if (s === 'due') return tag(CalendarClock, 'Review due ' + formatDay(c.next_review_date), theme.warningBg, theme.warning)
    if (s === 'later') return <span style={small}>Next review {formatDay(c.next_review_date)}</span>
    return null
  }

  // What the condition's page lists as linked to it (services/chronic linkedRecords says how they are found).
  const linked = (c, name) => {
    if (links.state === 'loading') return <Loading text='Loading linked records...' />
    if (links.state === 'error') return <ErrorState message='The medicines, follow-ups and programmes could not be loaded.' onRetry={() => loadLinks()} />
    const r = linkedRecords(c, links, today)
    const none = (what) => <div style={small}>None {what}.</div>
    const go = (path) => navigate(`/dashboard/consultation/${path}`)
    return (
      <>
        <div style={{ ...small, marginBottom: 2 }}>Found by the condition written on them (a medicine&apos;s indication, a follow-up&apos;s condition or reason, a programme&apos;s condition or name) and by the medication records linked in its reviews.</div>
        <h4 style={h4}>Medicines ({r.medications.length})</h4>
        {r.medications.length === 0 ? none(`has ${name} as its indication`) : (
          <ul aria-label={`Medicines for ${name}`} style={{ ...list, gap: 4 }}>
            {r.medications.map((m) => (
              <li key={m.id} style={{ fontSize: 12.5, color: navy }}>
                <strong>{medicationLine(m)}</strong>
                <span style={{ color: gray600 }}>{[m.status === 'active' ? ' · current' : ' · stopped' + (m.stop_date ? ' ' + formatDay(m.stop_date) : ''), m.indication && 'for ' + m.indication].filter(Boolean).join(' · ')}</span>
              </li>
            ))}
          </ul>
        )}
        {medications && <div style={{ marginTop: 6 }}><GhostBtn onClick={() => go(`medications?patient=${client.id}`)} aria-label={`Open the medications of ${client.full_name}`}>Medications</GhostBtn></div>}

        {followUps && (
          <>
            <h4 style={h4}>Follow-ups ({r.followUps.length})</h4>
            {r.followUps.length === 0 ? none(`is for ${name}`) : (
              <ul aria-label={`Follow-ups for ${name}, open first`} style={{ ...list, gap: 6 }}>
                {r.followUps.map((f) => (
                  <li key={f.id} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 12.5, color: navy }}>
                    <ViewBadge view={viewOf(f, today)} />
                    <strong>{dueLabel(f, today)}</strong>
                    <span>{f.reason}{f.condition ? <span style={{ color: gray600 }}> · {f.condition}</span> : null}</span>
                    {f.outcome && <span style={{ color: gray600 }}>· {f.outcome}</span>}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}

        {treatments && (
          <>
            <h4 style={h4}>Treatment programmes ({r.programmes.length})</h4>
            {r.programmes.length === 0 ? none(`is for ${name}`) : (
              <ul aria-label={`Treatment programmes for ${name}`} style={{ ...list, gap: 6 }}>
                {r.programmes.map((p) => {
                  const sum = programmeSummary(p, today)
                  return (
                    <li key={p.id} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 12.5, color: navy }}>
                      <strong>{p.title}</strong>
                      <ProgrammeBadge status={p.status} />
                      <span style={{ color: gray600 }}>{sum.total === null ? `${sum.completed} session${sum.completed === 1 ? '' : 's'} done, ongoing` : `${sum.completed} of ${sum.total} sessions done`}{p.status === 'active' && sum.next ? ' · next ' + formatSlot(sum.next) : ''}</span>
                      <GhostBtn onClick={() => go(`treatments?programme=${p.id}`)} aria-label={`Open the programme ${p.title}`}>Open</GhostBtn>
                    </li>
                  )
                })}
              </ul>
            )}
          </>
        )}
      </>
    )
  }

  const item = (c) => {
    const expanded = open === c.id
    const name = conditionName(c)
    const trends = conditionTrends(c, readings.list)
    const reviews = sortReviews(c.reviews)
    const baseline = c.baseline_session_id ? readings.sessions[c.baseline_session_id] : null
    const [bg, fg] = CONTROL_STYLE[c.last_control] || []
    return (
      <li key={c.id} style={row}>
        <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start', flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 280px', minWidth: 0 }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <strong style={{ fontSize: 14.5, color: navy }}>{name}</strong>
              {c.status !== 'active' && tag(CheckCircle2, STATUS_LABEL[c.status], theme.gray100, gray600)}
              {c.last_control && tag(HeartPulse, CONTROL_LABEL[c.last_control], bg, fg)}
              {reviewTag(c)}
            </div>
            <div style={small}>
              {[c.diagnosed_date ? 'Diagnosed ' + formatDay(c.diagnosed_date) : '', c.diagnosed_by, intervalLabel(c.review_interval_days).toLowerCase() + ' reviews',
                c.last_review_date ? 'last reviewed ' + formatDay(c.last_review_date) : 'not reviewed yet'].filter(Boolean).join(' · ')}
            </div>
            {text('Targets', targetsText(c.targets))}
            {trends.length > 0 && (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }} aria-label={`Latest readings for ${name}`}>
                {trends.map((tr) => (
                  <span key={tr.key} style={{ fontSize: 12, color: navy, border: `1px solid ${border}`, borderRadius: theme.radius.full, padding: '2px 8px' }}>
                    {tr.label} {formatReading(tr.latest)}{tr.check ? ' · ' + tr.check.text : ''}
                  </span>
                ))}
              </div>
            )}
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {c.status !== 'resolved' && <TealBtn onClick={() => setModal({ kind: 'review', condition: c })} aria-label={`Record a review of ${name}`}>Record review</TealBtn>}
            <GhostBtn onClick={() => setOpen(expanded ? null : c.id)} aria-expanded={expanded} aria-label={`${expanded ? 'Hide' : 'Show'} the details of ${name}`}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>{expanded ? <ChevronUp size={13} aria-hidden='true' /> : <ChevronDown size={13} aria-hidden='true' />} Details</span>
            </GhostBtn>
          </div>
        </div>

        {expanded && (
          <div style={{ marginTop: 10, borderTop: `1px solid ${border}`, paddingTop: 10 }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {c.status !== 'resolved' && <GhostBtn onClick={() => setModal({ kind: 'plan', condition: c })} aria-label={`Change the plan of ${name}`}>Change plan</GhostBtn>}
              <GhostBtn onClick={() => setModal({ kind: 'status', condition: c })} aria-label={`Change the status of ${name}`}>Change status</GhostBtn>
              <GhostBtn onClick={() => navigate(`/dashboard/consultation/vitals?patient=${client.id}`)}>All readings</GhostBtn>
            </div>

            <h4 style={h4}>Care plan</h4>
            {text('Monitoring', c.monitoring)}
            {text('Goals', c.goals)}
            {!c.monitoring && !c.goals && !targetsText(c.targets) && <div style={small}>No targets, monitoring or goals recorded. Use Change plan to add them.</div>}

            <h4 style={h4}>Baseline</h4>
            {text('At diagnosis', c.baseline_notes)}
            {baseline && <div style={small}>Readings when recorded ({when(baseline.measured_at)}): {(baseline.readings || []).filter((r) => !r.voided_at).map(formatReading).join(' · ')}</div>}
            {!c.baseline_notes && !c.baseline_session_id && <div style={small}>No baseline recorded.</div>}
            <div style={{ fontSize: 11.5, color: gray500, marginTop: 2 }}>Recorded by {c.created_by_name || 'Unknown'}, {when(c.created_at)}</div>

            <h4 style={h4}>Trends</h4>
            {readings.state === 'loading' && <Loading text='Loading readings...' />}
            {readings.state === 'error' && <ErrorState message='The readings could not be loaded.' onRetry={loadReadings} />}
            {readings.state === 'ready' && trends.length === 0 && <div style={small}>No readings yet. Readings taken at reviews, consultations and visits appear here.</div>}
            {readings.state === 'ready' && trends.map((tr) => (
              <section key={tr.key} aria-label={`${tr.label} trend`} style={{ marginBottom: 12 }}>
                <div style={{ fontSize: 12.5, fontWeight: 700, color: navy, marginBottom: 4 }}>{tr.label}</div>
                <TrendChart measure={tr.measure === 'other' ? 'other' : tr.key} label={tr.label} series={tr.series} unit={tr.unit} ageYears={age} sex={client.gender} targets={tr.targets} />
              </section>
            ))}

            <h4 style={h4}>Reviews ({reviews.length})</h4>
            {reviews.length === 0 && <div style={small}>No reviews yet.</div>}
            <ul style={{ ...list, gap: 8 }}>
              {reviews.map((r) => (
                <li key={r.id} style={{ ...row, padding: '10px 12px' }}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 13, color: navy }}>{formatDay(r.review_date)}</strong>
                    <span style={{ fontSize: 12.5, color: navy }}>{CONTROL_LABEL[r.control]}</span>
                    {r.adherence && <span style={small}>· adherence: {r.adherence}</span>}
                    <span style={small}>· next {formatDay(r.next_review_date)}</span>
                  </div>
                  {r.vital_session_id && readings.sessions[r.vital_session_id] && (
                    <div style={small}>Readings: {(readings.sessions[r.vital_session_id].readings || []).filter((x) => !x.voided_at).map(formatReading).join(' · ')}</div>
                  )}
                  {text('Symptoms', r.symptoms)}
                  {text('Lifestyle', r.lifestyle)}
                  {text('Education and counselling', r.education)}
                  {text('Interventions', r.interventions)}
                  {(r.medication_entry_ids || []).length > 0 && (
                    <div style={small}>Linked: {r.medication_entry_ids.map((id) => (entryById[id] ? `${ENTRY_LABEL[entryById[id].kind]} of ${formatDay(entryById[id].entry_date)}` : 'a medication record')).join(', ')}</div>
                  )}
                  {r.referral_to && text('Referred to', `${r.referral_to}: ${r.referral_reason}`)}
                  {text('Outcome', r.outcome)}
                  <div style={{ fontSize: 11.5, color: gray500, marginTop: 4 }}>{r.author_name || 'Unknown'}, {when(r.created_at)}</div>
                  {(r.notes || []).slice().sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))).map((n) => (
                    <div key={n.id} style={{ marginTop: 6, paddingLeft: 10, borderLeft: `3px solid ${border}`, fontSize: 12.5, color: navy }}>
                      <strong>{n.kind === 'correction' ? 'Correction' : 'Addendum'}:</strong> {n.body}{n.reason ? ` (reason: ${n.reason})` : ''}
                      <div style={{ fontSize: 11.5, color: gray500 }}>{n.author_name || 'Unknown'}, {when(n.created_at)}</div>
                    </div>
                  ))}
                  <div style={{ marginTop: 6 }}>
                    <GhostBtn onClick={() => setModal({ kind: 'note', review: r })} aria-label={`Add a note to the review of ${formatDay(r.review_date)}`}>Add note</GhostBtn>
                  </div>
                </li>
              ))}
            </ul>

            <section aria-label={`Records linked to ${name}`}>{linked(c, name)}</section>

            <h4 style={h4}>History of the plan</h4>
            <ol aria-label={`History of ${name}`} style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, color: navy }}>
              {(c.changes || []).slice().sort((a, b) => a.revision - b.revision).map((ch) => (
                <li key={ch.id || ch.revision} style={{ marginBottom: 4 }}>
                  {changeText(ch)}{ch.reason ? ` (${ch.reason})` : ''}
                  <span style={{ color: gray500 }}> · {ch.author_name || 'Unknown'}, {when(ch.created_at)}</span>
                </li>
              ))}
            </ol>
          </div>
        )}
      </li>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <TealBtn onClick={() => setModal({ kind: 'condition' })}><span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><Plus size={14} aria-hidden='true' /> Add a chronic condition</span></TealBtn>
      </div>
      <section aria-label='Chronic conditions'>
        <h3 style={h3}>Chronic conditions ({current.length})</h3>
        {current.length === 0
          ? <Empty icon={<HeartPulse size={32} color={theme.gray300} strokeWidth={1.5} />} title='No chronic conditions'
              description='Add a long-term condition to set its care plan, targets and review schedule, and follow it over time.' />
          : <ul style={list}>{current.map(item)}</ul>}
      </section>
      {resolved.length > 0 && (
        <section aria-label='Resolved conditions'>
          <h3 style={h3}>Resolved ({resolved.length})</h3>
          <ul style={list}>{resolved.map(item)}</ul>
        </section>
      )}

      <ConditionModal show={modal?.kind === 'condition'} patient={patient} conditions={conditions} today={today} chronic={chronic}
        onClose={() => setModal(null)} onSaved={() => { done('Condition added.', true); onChanged() }} />
      <PlanModal show={modal?.kind === 'plan'} condition={modal?.condition} today={today} chronic={chronic}
        onClose={() => setModal(null)} onSaved={() => done('Plan changed.')} />
      <StatusModal show={modal?.kind === 'status'} condition={modal?.condition} chronic={chronic}
        onClose={() => setModal(null)} onSaved={() => done('Status changed.')} />
      <ReviewModal show={modal?.kind === 'review'} condition={modal?.condition} patient={patient} entries={entries} today={today} chronic={chronic}
        onClose={() => setModal(null)} onSaved={() => done('Review saved.', true)} />
      <ReviewNoteModal show={modal?.kind === 'note'} review={modal?.review} chronic={chronic}
        onClose={() => setModal(null)} onSaved={() => done('Note added.')} />
    </div>
  )
}

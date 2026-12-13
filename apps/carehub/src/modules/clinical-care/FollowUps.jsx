import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { CalendarCheck, Plus } from 'lucide-react'
import { theme } from '../../styles/theme'
import { Card, Loading, Empty, ErrorState, TealBtn, GhostBtn, Sel } from '../../components/ui'
import { todayDate } from '../../lib/utils'
import { followUpRepository as defaultFollowUps, patientRepository as defaultPatients, treatmentRepository as defaultTreatments } from './repositories'
import { consultationRepository as defaultConsultations } from '../consultation/repositories'
import { FOLLOW_UP_VIEWS, addInterval, viewOf, termOf, groupFollowUps, dueToday } from './services/followUps'
import { FollowUpItem, FollowUpModals } from './components/FollowUpItem'

const { navy, gray500, gray600, border } = theme
const h2 = { fontSize: 15, fontWeight: 800, color: navy, margin: 0 }
const BASE = '/dashboard/consultation'
const CLOSED_DAYS = 90

const EMPTY = {
  upcoming: ['No upcoming follow-ups', 'Schedule one here, or set a follow-up date when completing a consultation.'],
  overdue: ['Nothing overdue', 'Follow-ups whose date has passed without an outcome appear here.'],
  missed: ['No missed follow-ups', `Follow-ups recorded as missed in the last ${CLOSED_DAYS} days appear here.`],
  completed: ['No completed follow-ups', `Follow-ups attended in the last ${CLOSED_DAYS} days appear here.`],
  cancelled: ['No cancelled follow-ups', `Follow-ups cancelled in the last ${CLOSED_DAYS} days appear here.`],
}

// Follow-ups and Appointments: what is due, overdue, missed and completed, with the outcome recorded in one step and
// the next follow-up scheduled in the same step. Paid bookings stay in Appointments. Docs: Pharmacy-Clinical-Care.md §9.
// repository: the consultations, to link one to a new follow-up (the same prop as Patient Records).
export default function FollowUps({ brand, showToast = () => {}, followUps = defaultFollowUps, patients = defaultPatients, repository = defaultConsultations, treatments = defaultTreatments }) {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const today = todayDate()
  const view = FOLLOW_UP_VIEWS.some((v) => v.key === params.get('view')) ? params.get('view') : 'upcoming'
  const [state, setState] = useState('loading')
  const [list, setList] = useState([])
  const [term, setTerm] = useState('')
  const [modal, setModal] = useState(null) // { kind: 'outcome' | 'reschedule' | 'cancel' | 'schedule', followUp }
  const toast = useRef(showToast)
  useEffect(() => { toast.current = showToast })

  const load = useCallback(async ({ quiet = false } = {}) => {
    if (!quiet) setState('loading')
    try {
      setList((await followUps.listForBusiness(brand.id, { closedSince: addInterval(today, { days: -CLOSED_DAYS }) })) || [])
      setState('ready')
    } catch (e) {
      console.error('Clinical Care: follow-ups failed to load:', e?.message)
      if (!quiet) setState('error')
      else toast.current('The list could not be refreshed. Check your connection.', { type: 'warning' })
    }
  }, [brand?.id, followUps, today])
  useEffect(() => { load() }, [load])

  const filtered = useMemo(() => (term ? list.filter((fu) => termOf(fu) === term) : list), [list, term])
  const groups = useMemo(() => groupFollowUps(filtered, today), [filtered, today])
  const todayCount = dueToday(list, today).length
  const overdueCount = list.filter((fu) => viewOf(fu, today) === 'overdue').length

  function done(message) {
    setModal(null)
    toast.current(message, { type: 'success' })
    load({ quiet: true })
  }
  const act = (kind, followUp) => setModal({ kind, followUp })

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <Card style={{ padding: 18 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 260px' }}>
            <h2 style={{ ...h2, marginBottom: 4 }}>Follow-ups and appointments</h2>
            <p style={{ fontSize: 12.5, color: gray500, margin: 0 }}>Clinical follow-ups of consultations, conditions and monitoring. Paid bookings stay in Appointments.</p>
          </div>
          <TealBtn onClick={() => act('schedule', null)}><span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><Plus size={14} aria-hidden='true' /> Schedule a follow-up</span></TealBtn>
        </div>
        {state === 'ready' && (
          <div role='status' style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginTop: 12, fontSize: 13, color: navy }}>
            <span><strong>{todayCount}</strong> due today</span>
            <span aria-hidden='true' style={{ color: gray500 }}>·</span>
            <span style={{ color: overdueCount ? theme.danger : navy }}><strong>{overdueCount}</strong> overdue</span>
            {overdueCount > 0 && view !== 'overdue' && <GhostBtn onClick={() => setParams({ view: 'overdue' })}>Show overdue</GhostBtn>}
          </div>
        )}
      </Card>

      {state === 'loading' && <Loading text='Loading follow-ups...' />}
      {state === 'error' && <ErrorState message='Follow-ups could not be loaded. Check your connection and try again.' onRetry={() => load()} />}
      {state === 'ready' && (
        <Card style={{ padding: 18 }}>
          <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 12 }}>
            <div role='group' aria-label='Show' style={{ display: 'flex', gap: 4, flexWrap: 'wrap', flex: '1 1 320px' }}>
              {FOLLOW_UP_VIEWS.map((v) => {
                const on = v.key === view
                return (
                  <button key={v.key} type='button' aria-pressed={on} onClick={() => setParams(v.key === 'upcoming' ? {} : { view: v.key })}
                    style={{ minHeight: 40, padding: '6px 12px', borderRadius: theme.radius.md, fontSize: 12.5, fontWeight: 700, cursor: 'pointer', border: `1px solid ${on ? theme.tealDeep : border}`, background: on ? theme.tealMist : 'white', color: on ? theme.tealDeep : gray600 }}>
                    {v.label} ({groups[v.key].length})
                  </button>
                )
              })}
            </div>
            <Sel id='follow-up-term' label='Term' value={term} onChange={setTerm} placeholder='Short- and long-term'
              options={[{ value: 'short', label: 'Short-term (up to 30 days)' }, { value: 'long', label: 'Long-term (over 30 days)' }]} style={{ minWidth: 200 }} />
          </div>
          {groups[view].length === 0 ? (
            <Empty icon={<CalendarCheck size={36} color={theme.gray300} strokeWidth={1.5} />} title={EMPTY[view][0]} description={EMPTY[view][1]} />
          ) : (
            <ul aria-label={FOLLOW_UP_VIEWS.find((v) => v.key === view).label + ' follow-ups'} style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
              {groups[view].map((fu) => (
                <li key={fu.id}>
                  <FollowUpItem followUp={fu} today={today} showPatient onAction={act}
                    onOpenRecord={() => navigate(`${BASE}/patients?patient=${fu.client_id}`)} />
                </li>
              ))}
            </ul>
          )}
          {view !== 'upcoming' && view !== 'overdue' && <div style={{ fontSize: 11.5, color: gray500, marginTop: 10 }}>The last {CLOSED_DAYS} days. Each patient's record holds all their follow-ups.</div>}
        </Card>
      )}

      <FollowUpModals modal={modal} brand={brand} today={today} followUps={followUps} patients={patients} consultations={repository} treatments={treatments}
        onClose={() => setModal(null)} onDone={done} />
    </div>
  )
}

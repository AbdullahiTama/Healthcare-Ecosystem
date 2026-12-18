import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Activity, CalendarCheck, Plus, Syringe } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Card, Loading, Empty, ErrorState, GhostBtn } from '../../../components/ui'
import { todayDate } from '../../../lib/utils'
import { flattenSessions, latestBySeries, formatReading, flagFor, ageInYears } from '../services/vitals'
import { groupFollowUps } from '../services/followUps'
import { FollowUpItem, FollowUpModals } from './FollowUpItem'
import { FlagBadge } from './VitalsEntry'
import { sortProgrammes } from '../services/treatments'
import { ProgrammeItem, ProgrammeView } from './TreatmentParts'
import { TreatmentModals } from './TreatmentForms'
import ProgrammeFollowUps from './ProgrammeFollowUps'

const { navy, gray500, gray600, border } = theme
const h2 = { fontSize: 15, fontWeight: 800, color: navy, margin: 0 }
const BASE = '/dashboard/consultation'
const day = (v) => (v ? new Date(v).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' }) : '')
const iconLabel = { display: 'inline-flex', alignItems: 'center', gap: 6 }

// The patient record's vital signs: the latest value of each measure, with links to record more and see the trends.
export function VitalsCard({ brand, client, vitals }) {
  const navigate = useNavigate()
  const [state, setState] = useState('loading')
  const [sessions, setSessions] = useState([])
  const load = useCallback(async () => {
    setState('loading')
    try {
      setSessions((await vitals.listForPatient(client.id, brand.id)) || [])
      setState('ready')
    } catch (e) {
      console.error('Clinical Care: vital signs failed to load on the patient record:', e?.message)
      setState('error')
    }
  }, [client.id, brand?.id, vitals])
  useEffect(() => { load() }, [load])

  const tiles = useMemo(() => latestBySeries(flattenSessions(sessions)), [sessions])
  const who = { ageYears: ageInYears(client.date_of_birth), sex: client.gender || '' }
  const open = (record) => navigate(`${BASE}/vitals?patient=${client.id}${record ? '&record=1' : ''}`)

  return (
    <Card style={{ padding: 18 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
        <h2 style={h2}>Vital signs</h2>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {tiles.length > 0 && <GhostBtn onClick={() => open(false)}>Trends and history</GhostBtn>}
          <GhostBtn onClick={() => open(true)}><span style={iconLabel}><Plus size={13} aria-hidden='true' /> Record readings</span></GhostBtn>
        </div>
      </div>
      {state === 'loading' && <Loading text='Loading vital signs...' />}
      {state === 'error' && <ErrorState message='Vital signs could not be loaded. Check your connection and try again.' onRetry={load} />}
      {state === 'ready' && tiles.length === 0 && (
        <Empty icon={<Activity size={32} color={theme.gray300} strokeWidth={1.5} />} title='No readings yet'
          description='Readings from monitoring visits, consultations and follow-ups appear here.' />
      )}
      {state === 'ready' && tiles.length > 0 && (
        <dl style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '10px 16px', margin: 0 }}>
          {tiles.map((t) => (
            <div key={t.key}>
              <dt style={{ fontSize: 11, fontWeight: 700, color: gray500, textTransform: 'uppercase', letterSpacing: '0.4px' }}>{t.label}</dt>
              <dd style={{ margin: '2px 0 0', fontSize: 13, color: navy, display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                <strong>{formatReading(t.latest)}</strong><FlagBadge flag={flagFor(t.latest, who)} />
                <span style={{ fontSize: 11.5, color: gray500, width: '100%' }}>{day(t.latest.measured_at)}</span>
              </dd>
            </div>
          ))}
        </dl>
      )}
    </Card>
  )
}

// The patient record's follow-ups: open ones first with their actions, earlier ones on request. refreshKey: changed by
// the record when a follow-up is saved from another card, to reload.
export function FollowUpsCard({ brand, client, followUps, patients, consultations, treatments = null, showToast, refreshKey = 0 }) {
  const [state, setState] = useState('loading')
  const [list, setList] = useState([])
  const [modal, setModal] = useState(null)
  const [showClosed, setShowClosed] = useState(false)
  const toast = useRef(showToast)
  useEffect(() => { toast.current = showToast })
  const today = todayDate()

  const load = useCallback(async ({ quiet = false } = {}) => {
    if (!quiet) setState('loading')
    try {
      setList((await followUps.listForPatient(client.id, brand.id)) || [])
      setState('ready')
    } catch (e) {
      console.error('Clinical Care: follow-ups failed to load on the patient record:', e?.message)
      if (!quiet) setState('error')
      else toast.current('The follow-ups could not be refreshed. Check your connection.', { type: 'warning' })
    }
  }, [client.id, brand?.id, followUps])
  useEffect(() => { load() }, [load])
  // A follow-up saved elsewhere on the record (a programme's page): reload quietly.
  useEffect(() => { if (refreshKey) load({ quiet: true }) }, [refreshKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const g = groupFollowUps(list, today)
  const open = [...g.overdue, ...g.upcoming]
  const closed = [...g.missed, ...g.completed, ...g.cancelled].sort((a, b) => String(b.due_date).localeCompare(String(a.due_date)))
  const patient = { id: client.id, full_name: client.full_name, phone: client.phone }

  return (
    <Card style={{ padding: 18 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
        <h2 style={h2}>Follow-ups</h2>
        <GhostBtn onClick={() => setModal({ kind: 'schedule', followUp: null })} style={{ marginLeft: 'auto' }}>
          <span style={iconLabel}><Plus size={13} aria-hidden='true' /> Schedule a follow-up</span>
        </GhostBtn>
      </div>
      {state === 'loading' && <Loading text='Loading follow-ups...' />}
      {state === 'error' && <ErrorState message='Follow-ups could not be loaded. Check your connection and try again.' onRetry={() => load()} />}
      {state === 'ready' && list.length === 0 && (
        <Empty icon={<CalendarCheck size={32} color={theme.gray300} strokeWidth={1.5} />} title='No follow-ups yet'
          description='Follow-ups set in consultations or scheduled here appear with their outcomes.' />
      )}
      {state === 'ready' && list.length > 0 && (
        <>
          {open.length === 0
            ? <div style={{ fontSize: 13, color: gray600 }}>No follow-up is scheduled.</div>
            : (
              <ul aria-label='Scheduled follow-ups' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
                {open.map((fu) => <li key={fu.id}><FollowUpItem followUp={{ ...fu, client: fu.client || patient }} today={today} onAction={(kind, f) => setModal({ kind, followUp: f })} /></li>)}
              </ul>
            )}
          {closed.length > 0 && (
            <div style={{ marginTop: 10 }}>
              <GhostBtn onClick={() => setShowClosed((v) => !v)} aria-expanded={showClosed}>{showClosed ? 'Hide earlier follow-ups' : `Earlier follow-ups (${closed.length})`}</GhostBtn>
              {showClosed && (
                <ul aria-label='Earlier follow-ups, newest first' style={{ listStyle: 'none', margin: '8px 0 0', padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {closed.map((fu) => <li key={fu.id}><FollowUpItem followUp={{ ...fu, client: fu.client || patient }} today={today} onAction={(kind, f) => setModal({ kind, followUp: f })} /></li>)}
                </ul>
              )}
            </div>
          )}
        </>
      )}
      <div style={{ fontSize: 11.5, color: gray500, marginTop: 10, borderTop: `1px solid ${border}`, paddingTop: 8 }}>All follow-ups of the pharmacy are in Clinical Care → Follow-ups and Appointments.</div>
      <FollowUpModals modal={modal} brand={brand} today={today} followUps={followUps} patients={patients} consultations={consultations} treatments={treatments} patient={patient}
        onClose={() => setModal(null)}
        onDone={(message) => { setModal(null); toast.current(message, { type: 'success' }); load({ quiet: true }) }} />
    </Card>
  )
}

// The patient record's treatment programmes: active ones first, each opened in place with its sessions, follow-ups and
// history, and every earlier one (the record holds them all, however old). followUps: the follow-up repository (the
// programme's follow-ups are shown when given). onFollowUpsChanged: after one is saved there (the Follow-ups card reloads).
export function TreatmentsCard({ brand, client, treatments, patients, consultations, followUps = null, staffId = null, showToast, onFollowUpsChanged = () => {} }) {
  const [state, setState] = useState('loading')
  const [list, setList] = useState([])
  const [staff, setStaff] = useState([])
  const [openId, setOpenId] = useState(null)
  const [modal, setModal] = useState(null)
  const toast = useRef(showToast)
  useEffect(() => { toast.current = showToast })
  const today = todayDate()

  const load = useCallback(async ({ quiet = false } = {}) => {
    if (!quiet) setState('loading')
    try {
      setList((await treatments.listForPatient(client.id, brand.id)) || [])
      setState('ready')
    } catch (e) {
      console.error('Clinical Care: treatment programmes failed to load on the patient record:', e?.message)
      if (!quiet) setState('error')
      else toast.current('The programmes could not be refreshed. Check your connection.', { type: 'warning' })
    }
  }, [client.id, brand?.id, treatments])
  useEffect(() => { load() }, [load])
  useEffect(() => {
    let live = true
    treatments.listStaff(brand.id)
      .then((rows) => { if (live) setStaff(rows || []) })
      .catch((e) => console.warn('Clinical Care: staff list failed to load:', e?.message))
    return () => { live = false }
  }, [brand?.id, treatments])

  const sorted = useMemo(() => sortProgrammes(list, today), [list, today])
  const open = openId ? list.find((p) => p.id === openId) : null
  const patient = { id: client.id, full_name: client.full_name, phone: client.phone }

  function done(message, programme) {
    setModal(null)
    toast.current(message, { type: 'success' })
    if (programme?.id) {
      setList((l) => (l.some((p) => p.id === programme.id) ? l.map((p) => (p.id === programme.id ? { ...p, ...programme } : p)) : [programme, ...l]))
      if (modal?.kind === 'start') setOpenId(programme.id)
    }
    load({ quiet: true })
  }

  return (
    <Card style={{ padding: 18 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
        <h2 style={h2}>Treatments and procedures</h2>
        <GhostBtn onClick={() => setModal({ kind: 'start' })} style={{ marginLeft: 'auto' }}>
          <span style={iconLabel}><Plus size={13} aria-hidden='true' /> Start a programme</span>
        </GhostBtn>
      </div>
      {state === 'loading' && <Loading text='Loading treatment programmes...' />}
      {state === 'error' && <ErrorState message='Treatment programmes could not be loaded. Check your connection and try again.' onRetry={() => load()} />}
      {state === 'ready' && list.length === 0 && (
        <Empty icon={<Syringe size={32} color={theme.gray300} strokeWidth={1.5} />} title='No treatment programmes'
          description='Programmes of repeated treatment or procedures appear here with every session recorded.' />
      )}
      {state === 'ready' && open && (
        <ProgrammeView programme={{ ...open, client: patient }} today={today} onAction={setModal} onBack={() => setOpenId(null)} showPatient={false}>
          {followUps && (
            <ProgrammeFollowUps brand={brand} programme={{ ...open, client: patient }} today={today} followUps={followUps} patients={patients}
              consultations={consultations} treatments={treatments} showToast={showToast} onChanged={onFollowUpsChanged} />
          )}
        </ProgrammeView>
      )}
      {state === 'ready' && !open && list.length > 0 && (
        <ul aria-label='Treatment programmes, active first' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {sorted.map((p) => <li key={p.id}><ProgrammeItem programme={p} today={today} onOpen={() => setOpenId(p.id)} /></li>)}
        </ul>
      )}
      <div style={{ fontSize: 11.5, color: gray500, marginTop: 10, borderTop: `1px solid ${border}`, paddingTop: 8 }}>Sessions due across the pharmacy are in Clinical Care → Treatment and Procedures.</div>
      <TreatmentModals modal={modal} brand={brand} today={today} treatments={treatments} patients={patients} consultations={consultations}
        staff={staff} me={staffId || 'owner'} patient={patient} onClose={() => setModal(null)} onDone={done} />
    </Card>
  )
}

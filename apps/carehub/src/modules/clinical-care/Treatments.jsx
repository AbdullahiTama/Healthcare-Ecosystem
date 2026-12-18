import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { ClipboardList, Plus, Syringe } from 'lucide-react'
import { theme } from '../../styles/theme'
import { Card, Loading, Empty, ErrorState, TealBtn, GhostBtn } from '../../components/ui'
import { todayDate } from '../../lib/utils'
import { treatmentRepository as defaultTreatments, patientRepository as defaultPatients, followUpRepository as defaultFollowUps, embeddedPatientNo as patientNo } from './repositories'
import { consultationRepository as defaultConsultations } from '../consultation/repositories'
import { addDays, dueSessions, formatSlot, sortProgrammes } from './services/treatments'
import { ProgrammeItem, ProgrammeView, SessionBadge } from './components/TreatmentParts'
import { TreatmentModals } from './components/TreatmentForms'
import ProgrammeFollowUps from './components/ProgrammeFollowUps'

const { navy, gray500, gray600, border } = theme
const h2 = { fontSize: 15, fontWeight: 800, color: navy, margin: 0 }
const BASE = '/dashboard/consultation'
const CLOSED_DAYS = 180
const VIEWS = [
  { key: 'due', label: 'Due today' },
  { key: 'active', label: 'Active' },
  { key: 'closed', label: 'Completed and discontinued' },
]

// Treatment and Procedures (item 7): programmes of repeated sessions (injections, dressings, nebulisation, any
// treatment over days or weeks), every attendance a session record with the staff member who attended. The queue of
// sessions due today comes first. Docs: docs/architecture/Pharmacy-Clinical-Care.md §10.
// staffId: the signed-in staff member (null for the owner), the default "attended by" choice.
export default function Treatments({ brand, staffId = null, showToast = () => {}, treatments = defaultTreatments, patients = defaultPatients, repository = defaultConsultations, followUps = defaultFollowUps }) {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const today = todayDate()
  const view = VIEWS.some((v) => v.key === params.get('view')) ? params.get('view') : 'due'
  const openId = params.get('programme')
  const [state, setState] = useState('loading')
  const [list, setList] = useState([])
  const [staff, setStaff] = useState([])
  const [modal, setModal] = useState(null)
  const toast = useRef(showToast)
  useEffect(() => { toast.current = showToast })

  const load = useCallback(async ({ quiet = false } = {}) => {
    if (!quiet) setState('loading')
    try {
      setList((await treatments.listForBusiness(brand.id, { closedSince: addDays(today, -CLOSED_DAYS) })) || [])
      setState('ready')
    } catch (e) {
      console.error('Clinical Care: treatment programmes failed to load:', e?.message)
      if (!quiet) setState('error')
      else toast.current('The list could not be refreshed. Check your connection.', { type: 'warning' })
    }
  }, [brand?.id, treatments, today])
  useEffect(() => { load() }, [load])

  // Who can be recorded as attending. If the list fails, recording still works for the owner (named in Settings).
  useEffect(() => {
    let live = true
    treatments.listStaff(brand.id)
      .then((rows) => { if (live) setStaff(rows || []) })
      .catch((e) => console.warn('Clinical Care: staff list failed to load:', e?.message))
    return () => { live = false }
  }, [brand?.id, treatments])

  const due = useMemo(() => dueSessions(list, today), [list, today])
  const active = useMemo(() => sortProgrammes(list.filter((p) => p.status === 'active'), today), [list, today])
  const closed = useMemo(() => sortProgrammes(list.filter((p) => p.status !== 'active'), today), [list, today])
  const open = openId ? list.find((p) => p.id === openId) : null

  // After a save: the toast, and the list refreshed (the programme page shows the saved state at once).
  function done(message, programme) {
    setModal(null)
    toast.current(message, { type: 'success' })
    if (programme?.id) {
      setList((l) => (l.some((p) => p.id === programme.id)
        ? l.map((p) => (p.id === programme.id ? { ...p, ...programme, client: p.client } : p))
        : [programme, ...l]))
    }
    if (modal?.kind === 'start' && programme?.id) setParams({ programme: programme.id })
    load({ quiet: true })
  }

  const header = (
    <Card style={{ padding: 18 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 260px' }}>
          <h2 style={{ ...h2, marginBottom: 4 }}>Treatment and procedures</h2>
          <p style={{ fontSize: 12.5, color: gray500, margin: 0 }}>Programmes of repeated sessions, with a record of every session and the staff member who attended.</p>
        </div>
        <TealBtn onClick={() => setModal({ kind: 'start' })}><span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><Plus size={14} aria-hidden='true' /> Start a programme</span></TealBtn>
      </div>
      {state === 'ready' && (
        <div role='status' style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 12, fontSize: 13, color: navy }}>
          <span><strong>{due.length}</strong> session{due.length === 1 ? '' : 's'} due</span>
          <span aria-hidden='true' style={{ color: gray500 }}>·</span>
          <span><strong>{active.length}</strong> active programme{active.length === 1 ? '' : 's'}</span>
        </div>
      )}
    </Card>
  )

  const modals = (
    <TreatmentModals modal={modal} brand={brand} today={today} treatments={treatments} patients={patients} consultations={repository}
      staff={staff} me={staffId || 'owner'} onClose={() => setModal(null)} onDone={done} />
  )

  if (openId) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {state === 'loading' && <Loading text='Loading the programme...' />}
        {state === 'error' && <ErrorState message='The programme could not be loaded. Check your connection and try again.' onRetry={() => load()} />}
        {state === 'ready' && !open && (
          <Card style={{ padding: 18 }}>
            <Empty icon={<ClipboardList size={36} color={theme.gray300} strokeWidth={1.5} />} title='Programme not found'
              description={`It may belong to another business, or have closed more than ${CLOSED_DAYS} days ago (the patient's record holds all their programmes).`} />
            <GhostBtn onClick={() => setParams({})}>Back to programmes</GhostBtn>
          </Card>
        )}
        {state === 'ready' && open && (
          <Card style={{ padding: 18 }}>
            <ProgrammeView programme={open} today={today} onAction={setModal} onBack={() => setParams(view === 'due' ? {} : { view })}
              onOpenRecord={() => navigate(`${BASE}/patients?patient=${open.client_id}`)}>
              <ProgrammeFollowUps brand={brand} programme={open} today={today} followUps={followUps} patients={patients} consultations={repository}
                treatments={treatments} showToast={showToast} />
            </ProgrammeView>
          </Card>
        )}
        {modals}
      </div>
    )
  }

  const shown = view === 'active' ? active : closed
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {header}
      {state === 'loading' && <Loading text='Loading treatment programmes...' />}
      {state === 'error' && <ErrorState message='Treatment programmes could not be loaded. Check your connection and try again.' onRetry={() => load()} />}
      {state === 'ready' && (
        <Card style={{ padding: 18 }}>
          <div role='group' aria-label='Show' style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 12 }}>
            {VIEWS.map((v) => {
              const on = v.key === view
              const n = v.key === 'due' ? due.length : v.key === 'active' ? active.length : closed.length
              return (
                <button key={v.key} type='button' aria-pressed={on} onClick={() => setParams(v.key === 'due' ? {} : { view: v.key })}
                  style={{ minHeight: 40, padding: '6px 12px', borderRadius: theme.radius.md, fontSize: 12.5, fontWeight: 700, cursor: 'pointer', border: `1px solid ${on ? theme.tealDeep : border}`, background: on ? theme.tealMist : 'white', color: on ? theme.tealDeep : gray600 }}>
                  {v.label} ({n})
                </button>
              )
            })}
          </div>
          {view === 'due' && (due.length === 0 ? (
            <Empty icon={<Syringe size={36} color={theme.gray300} strokeWidth={1.5} />} title='No sessions due'
              description={active.length ? 'Planned sessions appear here from their date until they are recorded.' : 'Start a programme to plan its sessions.'} />
          ) : (
            <ul aria-label='Sessions due, longest waiting first' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
              {due.map(({ session: s, programme: p }) => (
                <li key={s.id} style={{ border: `1px solid ${border}`, borderRadius: theme.radius.md, padding: '10px 14px', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                  <div style={{ flex: '1 1 240px', minWidth: 0 }}>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: 14, color: navy }}>{p.client?.full_name || 'Patient'}{patientNo(p.client) ? ' · ' + patientNo(p.client) : ''}</strong>
                      <SessionBadge session={s} today={today} />
                    </div>
                    <div style={{ fontSize: 12.5, color: navy, marginTop: 2 }}>{p.title}{p.dose ? ' · ' + [p.dose, p.route].filter(Boolean).join(' ') : ''}</div>
                    <div style={{ fontSize: 12, color: gray600 }}>Session {s.sequence}{p.total_sessions ? ` of ${p.total_sessions}` : ''} · {formatSlot(s)}</div>
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <TealBtn onClick={() => setModal({ kind: 'record', session: s, programme: p, status: 'completed' })}
                      aria-label={`Record session ${s.sequence} for ${p.client?.full_name || 'the patient'}`}>Record session</TealBtn>
                    <GhostBtn onClick={() => setParams({ programme: p.id })} aria-label={`Open the programme ${p.title} for ${p.client?.full_name || 'the patient'}`}>Programme</GhostBtn>
                  </div>
                </li>
              ))}
            </ul>
          ))}
          {view !== 'due' && (shown.length === 0 ? (
            <Empty icon={<ClipboardList size={36} color={theme.gray300} strokeWidth={1.5} />}
              title={view === 'active' ? 'No active programmes' : 'No closed programmes'}
              description={view === 'active' ? 'Start one for a patient who needs repeated treatment or procedures.' : `Programmes completed or discontinued in the last ${CLOSED_DAYS} days appear here.`} />
          ) : (
            <ul aria-label={view === 'active' ? 'Active programmes' : 'Completed and discontinued programmes'} style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
              {shown.map((p) => <li key={p.id}><ProgrammeItem programme={p} today={today} showPatient onOpen={() => setParams({ programme: p.id, ...(view === 'due' ? {} : { view }) })} /></li>)}
            </ul>
          ))}
        </Card>
      )}
      {modals}
    </div>
  )
}

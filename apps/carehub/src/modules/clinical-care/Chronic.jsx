import { useCallback, useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { CalendarCheck } from 'lucide-react'
import { theme } from '../../styles/theme'
import { Card, Loading, Empty, ErrorState, TealBtn, GhostBtn } from '../../components/ui'
import { todayDate } from '../../lib/utils'
import {
  chronicRepository as defaultChronic, vitalsRepository as defaultVitals, medicationRepository as defaultMedications,
  patientRepository as defaultPatients, followUpRepository as defaultFollowUps, treatmentRepository as defaultTreatments,
  embeddedPatientNo as patientNo,
} from './repositories'
import { CONTROL_LABEL, addDays, conditionName, dueList, reviewState } from './services/chronic'
import { formatDay } from './services/treatments'
import PatientSearch from './components/PatientSearch'
import PatientChronic from './components/PatientChronic'

const { navy, gray500, gray600, border } = theme
const h2 = { fontSize: 15, fontWeight: 800, color: navy, margin: 0 }
const BASE = '/dashboard/consultation'
const SOON = 14 // days ahead the reviews-due list looks

// Chronic Disease Management (item 8): each patient's long-term conditions with their care plan, targets, reviews
// and trends. The tab opens on the reviews overdue or due in the next two weeks, across patients.
// `?patient=<id>` opens a patient's chronic care page (`&condition=<id>` opens that condition).
// Docs: docs/architecture/Pharmacy-Clinical-Care.md §11.
export default function Chronic({ brand, showToast = () => {}, chronic = defaultChronic, vitals = defaultVitals, medications = defaultMedications, patients = defaultPatients, followUps = defaultFollowUps, treatments = defaultTreatments }) {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const today = todayDate()
  const patientId = params.get('patient')

  // The reviews due across the business.
  const [state, setState] = useState('loading')
  const [due, setDue] = useState([])
  const load = useCallback(async () => {
    setState('loading')
    try {
      setDue(dueList((await chronic.listDue(brand.id, addDays(today, SOON))) || []))
      setState('ready')
    } catch (e) {
      console.error('Clinical Care: chronic reviews due failed to load:', e?.message)
      setState('error')
    }
  }, [brand?.id, chronic, today])
  useEffect(() => { if (!patientId) load() }, [load, patientId])

  // The patient whose page is open.
  const [patient, setPatient] = useState({ state: 'idle', client: null })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!patientId) { setPatient({ state: 'idle', client: null }); return undefined }
    let live = true
    setPatient({ state: 'loading', client: null })
    patients.getPatient(patientId, brand.id)
      .then((c) => { if (live) setPatient(c && !c.merged_into_client_id ? { state: 'ready', client: c } : { state: 'missing', client: null }) })
      .catch((e) => { console.error('Clinical Care: patient failed to load:', e?.message); if (live) setPatient({ state: 'error', client: null }) })
    return () => { live = false }
  }, [patientId, brand?.id, patients, attempt])

  if (patientId) {
    const c = patient.client
    return (
      <Card style={{ padding: 18 }}>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 14 }}>
          <div style={{ flex: '1 1 240px' }}>
            <h2 style={h2}>Chronic care{c ? ': ' + c.full_name : ''}</h2>
            {c && <div style={{ fontSize: 12.5, color: gray500 }}>{[patientNo(c), c.phone].filter(Boolean).join(' · ')}</div>}
          </div>
          <GhostBtn onClick={() => setParams({})}>Reviews due</GhostBtn>
          {c && <GhostBtn onClick={() => navigate(`${BASE}/patients?patient=${c.id}`)}>Patient record</GhostBtn>}
        </div>
        {patient.state === 'loading' && <Loading text='Loading the patient...' />}
        {patient.state === 'error' && <ErrorState message='The patient could not be loaded. Check your connection and try again.' onRetry={() => setAttempt((n) => n + 1)} />}
        {patient.state === 'missing' && <Empty title='Patient not found' description='They may belong to another business, or have been merged into another record.' />}
        {patient.state === 'ready' && (
          <PatientChronic brand={brand} client={c} today={today} chronic={chronic} vitals={vitals} medications={medications} followUps={followUps} treatments={treatments}
            focus={params.get('condition') || ''} showToast={showToast} />
        )}
      </Card>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <Card style={{ padding: 18 }}>
        <h2 style={{ ...h2, marginBottom: 4 }}>Chronic disease management</h2>
        <p style={{ fontSize: 12.5, color: gray500, margin: '0 0 12px' }}>Hypertension, diabetes, asthma, heart disease and other long-term conditions: the baseline, care plan and targets, reviews with readings, adherence, counselling, interventions and referrals, and progress over time.</p>
        <PatientSearch businessId={brand.id} patients={patients} actionLabel='Open chronic care of' onSelect={(c) => setParams({ patient: c.id })} />
      </Card>
      <Card style={{ padding: 18 }}>
        <h2 style={{ ...h2, marginBottom: 10 }}>Reviews due</h2>
        {state === 'loading' && <Loading text='Loading reviews due...' />}
        {state === 'error' && <ErrorState message='The reviews due could not be loaded. Check your connection and try again.' onRetry={load} />}
        {state === 'ready' && due.length === 0 && (
          <Empty icon={<CalendarCheck size={36} color={theme.gray300} strokeWidth={1.5} />} title='No reviews due'
            description='Conditions whose review is overdue or due in the next two weeks appear here.' />
        )}
        {state === 'ready' && due.length > 0 && (
          <ul aria-label='Chronic care reviews due, overdue first' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {due.map((c) => {
              const overdue = reviewState(c, today, SOON) === 'overdue'
              const who = c.client?.full_name || 'the patient'
              return (
                <li key={c.id} style={{ border: `1px solid ${overdue ? theme.danger : border}`, borderRadius: theme.radius.md, padding: '10px 14px', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                  <div style={{ flex: '1 1 260px', minWidth: 0 }}>
                    <strong style={{ fontSize: 14, color: navy }}>{c.client?.full_name || 'Patient'}{patientNo(c.client) ? ' · ' + patientNo(c.client) : ''}</strong>
                    <div style={{ fontSize: 12.5, color: navy }}>{conditionName(c)}</div>
                    <div style={{ fontSize: 12.5, color: overdue ? theme.danger : gray600, fontWeight: overdue ? 700 : 400 }}>
                      {overdue ? 'Overdue since ' : 'Due '}{formatDay(c.next_review_date)}
                      {c.last_review_date ? ` · last reviewed ${formatDay(c.last_review_date)}${c.last_control ? ', ' + CONTROL_LABEL[c.last_control].toLowerCase() : ''}` : ' · not reviewed yet'}
                    </div>
                  </div>
                  <TealBtn onClick={() => setParams({ patient: c.client_id, condition: c.id })} aria-label={`Open ${conditionName(c)} of ${who}`}>Open</TealBtn>
                </li>
              )
            })}
          </ul>
        )}
      </Card>
    </div>
  )
}

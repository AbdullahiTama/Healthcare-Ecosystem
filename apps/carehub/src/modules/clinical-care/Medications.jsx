import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { CircleDot } from 'lucide-react'
import { theme } from '../../styles/theme'
import { Card, Loading, Empty, ErrorState, TealBtn, GhostBtn } from '../../components/ui'
import { todayDate } from '../../lib/utils'
import {
  medicationRepository as defaultMedications, treatmentRepository as defaultTreatments, patientRepository as defaultPatients,
  embeddedPatientNo as patientNo,
} from './repositories'
import { consultationRepository as defaultConsultations } from '../consultation/repositories'
import { ENTRY_LABEL, openEntries } from './services/medications'
import { formatDay } from './services/treatments'
import PatientSearch from './components/PatientSearch'
import PatientMedications from './components/PatientMedications'
import { OutcomeModal } from './components/MedicationForms'

const { navy, gray500, gray600, border } = theme
const h2 = { fontSize: 15, fontWeight: 800, color: navy, margin: 0 }
const BASE = '/dashboard/consultation'

// Medication Management (item 9): a patient's medicines, current and previous, with every change, and the clinical
// medication records. The tab opens on the problems and interventions still waiting for their outcome, across patients.
// `?patient=<id>` opens a patient's medication page. Docs: docs/architecture/Pharmacy-Clinical-Care.md §11.
export default function Medications({ brand, showToast = () => {}, medications = defaultMedications, treatments = defaultTreatments, patients = defaultPatients, repository = defaultConsultations }) {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const today = todayDate()
  const patientId = params.get('patient')
  const toast = useRef(showToast)
  useEffect(() => { toast.current = showToast })

  // The open problems and interventions of the business.
  const [state, setState] = useState('loading')
  const [open, setOpen] = useState([])
  const [closing, setClosing] = useState(null)
  const load = useCallback(async () => {
    setState('loading')
    try {
      setOpen(openEntries((await medications.listOpenEntries(brand.id)) || []))
      setState('ready')
    } catch (e) {
      console.error('Clinical Care: open medication records failed to load:', e?.message)
      setState('error')
    }
  }, [brand?.id, medications])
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
            <h2 style={h2}>Medications{c ? ': ' + c.full_name : ''}</h2>
            {c && <div style={{ fontSize: 12.5, color: gray500 }}>{[patientNo(c), c.phone].filter(Boolean).join(' · ')}</div>}
          </div>
          <GhostBtn onClick={() => setParams({})}>All medication work</GhostBtn>
          {c && <GhostBtn onClick={() => navigate(`${BASE}/patients?patient=${c.id}`)}>Patient record</GhostBtn>}
        </div>
        {patient.state === 'loading' && <Loading text='Loading the patient...' />}
        {patient.state === 'error' && <ErrorState message='The patient could not be loaded. Check your connection and try again.' onRetry={() => setAttempt((n) => n + 1)} />}
        {patient.state === 'missing' && <Empty title='Patient not found' description='They may belong to another business, or have been merged into another record.' />}
        {patient.state === 'ready' && (
          <PatientMedications brand={brand} client={c} today={today} medications={medications} consultations={repository} treatments={treatments} showToast={showToast} />
        )}
      </Card>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <Card style={{ padding: 18 }}>
        <h2 style={{ ...h2, marginBottom: 4 }}>Medication management</h2>
        <p style={{ fontSize: 12.5, color: gray500, margin: '0 0 12px' }}>Each patient’s medicines, current and previous, with every change and its reason; reconciliation, adherence, adverse reactions, drug-related problems, interactions, interventions and reviews.</p>
        <PatientSearch businessId={brand.id} patients={patients} actionLabel='Open medicines of' onSelect={(c) => setParams({ patient: c.id })} />
      </Card>
      <Card style={{ padding: 18 }}>
        <h2 style={{ ...h2, marginBottom: 10 }}>Waiting for an outcome</h2>
        {state === 'loading' && <Loading text='Loading open problems and interventions...' />}
        {state === 'error' && <ErrorState message='The open problems and interventions could not be loaded. Check your connection and try again.' onRetry={load} />}
        {state === 'ready' && open.length === 0 && (
          <Empty icon={<CircleDot size={36} color={theme.gray300} strokeWidth={1.5} />} title='Nothing waiting'
            description='Drug-related problems and pharmacist interventions appear here until their outcome is recorded.' />
        )}
        {state === 'ready' && open.length > 0 && (
          <ul aria-label='Problems and interventions waiting for an outcome, oldest first' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {open.map((e) => (
              <li key={e.id} style={{ border: `1px solid ${border}`, borderRadius: theme.radius.md, padding: '10px 14px', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <div style={{ flex: '1 1 260px', minWidth: 0 }}>
                  <strong style={{ fontSize: 14, color: navy }}>{e.client?.full_name || 'Patient'}{patientNo(e.client) ? ' · ' + patientNo(e.client) : ''}</strong>
                  <div style={{ fontSize: 12.5, color: navy }}>{ENTRY_LABEL[e.kind]} · {formatDay(e.entry_date)}</div>
                  <div style={{ fontSize: 12.5, color: gray600, whiteSpace: 'pre-wrap' }}>{e.summary}</div>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <TealBtn onClick={() => setClosing(e)} aria-label={`Record the outcome for ${e.client?.full_name || 'the patient'}`}>Record outcome</TealBtn>
                  <GhostBtn onClick={() => setParams({ patient: e.client_id })} aria-label={`Open the medicines of ${e.client?.full_name || 'the patient'}`}>Medicines</GhostBtn>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <OutcomeModal show={!!closing} entry={closing} medications={medications} onClose={() => setClosing(null)}
        onSaved={() => { setClosing(null); toast.current('Outcome recorded.', { type: 'success' }); load() }} />
    </div>
  )
}

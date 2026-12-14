import { useRef, useState } from 'react'
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { theme } from '../../styles/theme'
import ConsultationRegister from '../consultation/ConsultationRegister'
import { patientRepository } from './repositories'
import { CLINICAL_SECTIONS, DEFAULT_SECTION, sectionBySlug } from './sections'
import PatientRecords from './PatientRecords'
import NewConsultation from './NewConsultation'
import VitalSigns from './VitalSigns'
import FollowUps from './FollowUps'
import Treatments from './Treatments'
import Medications from './Medications'
import Chronic from './Chronic'
import ConsultationDetailModal from './components/ConsultationDetailModal'

const { gray600, border, tealDeep } = theme
const BASE = '/dashboard/consultation'

// Clinical Care: the pharmacy's clinical workspace, one module in the main menu with its sections as tabs
// (/dashboard/consultation/<section>). Docs: docs/architecture/Pharmacy-Clinical-Care.md.
export default function ClinicalCare(props) {
  const { section } = useParams()
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const tabRefs = useRef({})

  // /dashboard/consultation?client=<id> (Clients → "New Consultation") starts a consultation for that client.
  if (!section) {
    const client = params.get('client')
    return <Navigate to={client ? `${BASE}/new?client=${encodeURIComponent(client)}` : `${BASE}/${DEFAULT_SECTION}`} replace />
  }
  const current = sectionBySlug(section)
  if (!current) return <Navigate to={`${BASE}/${DEFAULT_SECTION}`} replace />

  const go = (slug) => navigate(`${BASE}/${slug}`)
  // Arrow keys move between tabs (WAI-ARIA tabs pattern, automatic activation); Home and End jump to the ends.
  function onKeyDown(e) {
    const i = CLINICAL_SECTIONS.findIndex((s) => s.slug === current.slug)
    const last = CLINICAL_SECTIONS.length - 1
    const next = e.key === 'ArrowRight' ? (i === last ? 0 : i + 1) : e.key === 'ArrowLeft' ? (i === 0 ? last : i - 1) : e.key === 'Home' ? 0 : e.key === 'End' ? last : -1
    if (next < 0) return
    e.preventDefault()
    const slug = CLINICAL_SECTIONS[next].slug
    go(slug)
    tabRefs.current[slug]?.focus()
  }

  return (
    <div>
      <div role='tablist' aria-label='Clinical Care sections' onKeyDown={onKeyDown}
        style={{ display: 'flex', gap: 4, overflowX: 'auto', borderBottom: `1px solid ${border}`, marginBottom: 16, scrollbarWidth: 'thin' }}>
        {CLINICAL_SECTIONS.map((s) => {
          const on = s.slug === current.slug
          return (
            <button key={s.slug} ref={(el) => { tabRefs.current[s.slug] = el }} type='button' role='tab' id={'clinical-tab-' + s.slug}
              aria-selected={on} aria-controls='clinical-panel' tabIndex={on ? 0 : -1} onClick={() => go(s.slug)}
              style={{
                flexShrink: 0, padding: '10px 12px', minHeight: 44, border: 'none', background: 'none', cursor: 'pointer', whiteSpace: 'nowrap',
                fontSize: 13, fontWeight: on ? 800 : 600, color: on ? tealDeep : gray600, borderBottom: `2px solid ${on ? tealDeep : 'transparent'}`, marginBottom: -1,
              }}>
              {s.label}
            </button>
          )
        })}
      </div>
      <div role='tabpanel' id='clinical-panel' aria-labelledby={'clinical-tab-' + current.slug}>
        {current.slug === 'patients' && <PatientRecords {...props} />}
        {current.slug === 'new' && <NewConsultation {...props} />}
        {current.slug === 'vitals' && <VitalSigns {...props} />}
        {current.slug === 'follow-ups' && <FollowUps {...props} />}
        {current.slug === 'treatments' && <Treatments {...props} />}
        {current.slug === 'medications' && <Medications {...props} />}
        {current.slug === 'chronic' && <Chronic {...props} />}
        {current.slug === 'reports' && <ClinicalReports {...props} />}
      </div>
    </div>
  )
}

// Clinical Reports: every completed consultation, searchable and printable. Clinical summaries and exports by period
// and condition follow (Pharmacy-Clinical-Care.md, phase A5).
function ClinicalReports({ brand }) {
  const navigate = useNavigate()
  const [open, setOpen] = useState(null)
  const [patientNo, setPatientNo] = useState('')

  function select(row) {
    setOpen(row)
    setPatientNo('')
    patientRepository.getProfile(row.client_id)
      .then((p) => setPatientNo(p?.patient_no || ''))
      .catch((e) => console.warn('Clinical Care: Patient ID lookup failed:', e?.message))
  }

  return (
    <div>
      <ConsultationRegister brand={brand} filter='service' onSelect={select} onNew={() => navigate(`${BASE}/new`)}
        emptyText='No completed consultations yet.' newLabel='Start a consultation' />
      {open && <ConsultationDetailModal consultation={open} brand={brand} patientNo={patientNo} onClose={() => setOpen(null)} />}
    </div>
  )
}

import { useRef, useState } from 'react'
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { theme } from '../../styles/theme'
import { Card } from '../../components/ui'
import { todayDate } from '../../lib/utils'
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
import ClinicalReportModal from './components/ClinicalReportModal'
import PatientSearch from './components/PatientSearch'

const { gray600, border, tealDeep, navy } = theme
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

  // Who a report says prepared it: the member's own name, or the owner's (an owner has no staff record). The audit row
  // takes the actor from the account, whatever is printed.
  const reporter = props.staffId ? (props.staffName || '') : (props.brand?.owner_name || props.staffName || '')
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
        {current.slug === 'patients' && <PatientRecords {...props} staffName={reporter} />}
        {current.slug === 'new' && <NewConsultation {...props} />}
        {current.slug === 'vitals' && <VitalSigns {...props} />}
        {current.slug === 'follow-ups' && <FollowUps {...props} />}
        {current.slug === 'treatments' && <Treatments {...props} />}
        {current.slug === 'medications' && <Medications {...props} />}
        {current.slug === 'chronic' && <Chronic {...props} />}
        {current.slug === 'reports' && <ClinicalReports {...props} staffName={reporter} />}
      </div>
    </div>
  )
}

// Clinical Reports: a patient's clinical report (the whole history, chosen parts or a period; shown first, then
// printed, saved as a PDF or shared), and every completed consultation, searchable. Practice reports by period,
// condition and service follow (Pharmacy-Clinical-Care.md §12, phase A5.2).
function ClinicalReports({ brand, staffName = '', patients = patientRepository, repository, vitals, followUps, treatments, medications, chronic, reports, previewActions }) {
  const navigate = useNavigate()
  const [open, setOpen] = useState(null)
  const [patientNo, setPatientNo] = useState('')
  const [reportFor, setReportFor] = useState(null)
  const repos = Object.fromEntries(Object.entries({ patients, consultations: repository, vitals, followUps, treatments, medications, chronic, reports }).filter(([, v]) => v))

  function select(row) {
    setOpen(row)
    setPatientNo('')
    patients.getProfile(row.client_id)
      .then((p) => setPatientNo(p?.patient_no || ''))
      .catch((e) => console.warn('Clinical Care: Patient ID lookup failed:', e?.message))
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <Card style={{ padding: 18 }}>
        <h2 style={{ fontSize: 15, fontWeight: 800, color: navy, margin: '0 0 4px' }}>Patient clinical report</h2>
        <p style={{ fontSize: 12.5, color: gray600, margin: '0 0 12px' }}>
          The patient’s complete history, chosen parts of it or a period, for handover, referral or the patient’s own records. Shown in full first, then printed, saved as a PDF or shared.
        </p>
        <PatientSearch businessId={brand?.id} patients={patients} actionLabel='Prepare the clinical report of' onSelect={(p) => setReportFor(p)} />
      </Card>
      <ConsultationRegister brand={brand} filter='service' onSelect={select} onNew={() => navigate(`${BASE}/new`)}
        emptyText='No completed consultations yet.' newLabel='Start a consultation' />
      {open && <ConsultationDetailModal consultation={open} brand={brand} patientNo={patientNo} reports={reports} previewActions={previewActions}
        {...(repository ? { repository } : {})} onClose={() => setOpen(null)} />}
      {reportFor && (
        <ClinicalReportModal show brand={brand} patient={reportFor} staffName={staffName} today={todayDate()} repos={repos} previewActions={previewActions}
          onClose={() => setReportFor(null)} />
      )}
    </div>
  )
}

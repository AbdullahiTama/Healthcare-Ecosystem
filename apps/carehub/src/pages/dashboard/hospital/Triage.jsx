// Triage (Hospital Model): the nursing workspace. The route and the 'triage' module are unchanged; the screen is
// modules/hospital/nursing/NursingWorkspace.jsx (carehub_20270213). docs/architecture/Hospital-Nursing-and-Consultation.md
import NursingWorkspace from '../../../modules/hospital/nursing/NursingWorkspace'

export default function Triage({ brand }) {
  return <NursingWorkspace brand={brand} />
}

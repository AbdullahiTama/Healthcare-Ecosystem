// Laboratory. A hospital uses the laboratory workspace of the Hospital Model (carehub_20270216: the catalogue, one
// line per test, structured results, release); a stand-alone laboratory business keeps its earlier bench unchanged
// (owner decision 2026-11-30). The route and the 'lab' module are unchanged. docs/architecture/Hospital-Orders-and-Results.md
import { useAuth } from '../../../providers/AuthProvider'
import LabWorkspace from '../../../modules/hospital/results/LabWorkspace'
import LaboratoryBench from '../../../modules/hospital/results/LaboratoryBench'

export default function Lab({ brand }) {
  const { auth } = useAuth()
  if (brand?.business_type !== 'hospital') return <LaboratoryBench brand={brand} />
  const staffName = auth?.staff ? auth.staff.full_name : (auth?.brand?.owner || 'Laboratory')
  return <LabWorkspace businessId={brand.id} staffName={staffName} />
}

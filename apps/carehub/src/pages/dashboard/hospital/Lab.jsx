// Laboratory. A hospital uses the laboratory workspace of the Hospital Model (carehub_20270216: the catalogue, one
// line per test, structured results, release) inside its operations sections (carehub_20270436: price list, requests
// without a doctor, billing, quality control, equipment, consumables). A stand-alone laboratory gets the same once the
// database has carehub_20270436, and keeps its earlier bench until then.
// docs/carehub/LABORATORY_OPERATIONS.md
import { useAuth } from '../../../providers/AuthProvider'
import LabWorkspace from '../../../modules/hospital/results/LabWorkspace'
import LaboratoryBench from '../../../modules/hospital/results/LaboratoryBench'
import DiagnosticsWorkspace from '../../../modules/diagnostics/DiagnosticsWorkspace'

export default function Lab({ brand, products, perms }) {
  const { auth } = useAuth()
  const staffName = auth?.staff ? auth.staff.full_name : (auth?.brand?.owner || 'Laboratory')
  return (
    <DiagnosticsWorkspace kind='lab' businessId={brand?.id} products={products} perms={perms} fallback={brand?.business_type === 'hospital' ? null : <LaboratoryBench brand={brand} />}>
      <LabWorkspace businessId={brand?.id} staffName={staffName} />
    </DiagnosticsWorkspace>
  )
}

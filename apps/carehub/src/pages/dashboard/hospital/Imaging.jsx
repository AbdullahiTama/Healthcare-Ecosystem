// Imaging / Radiology (Hospital Model): the worklist and reports are modules/hospital/results/ImagingWorkspace.jsx
// (carehub_20270217), inside imaging's operations sections (carehub_20270436 and 20270437: price list, requests without a
// doctor, billing, equipment, consumables). Without those migrations only the worklist is shown, as before.
// docs/carehub/IMAGING_OPERATIONS.md
import { useAuth } from '../../../providers/AuthProvider'
import ImagingWorkspace from '../../../modules/hospital/results/ImagingWorkspace'
import DiagnosticsWorkspace from '../../../modules/diagnostics/DiagnosticsWorkspace'

export default function Imaging({ brand, products, perms }) {
  const { auth } = useAuth()
  const staffName = auth?.staff ? auth.staff.full_name : (auth?.brand?.owner || 'Radiographer')
  return (
    <DiagnosticsWorkspace kind='imaging' businessId={brand?.id} products={products} perms={perms}>
      <ImagingWorkspace businessId={brand?.id} staffName={staffName} />
    </DiagnosticsWorkspace>
  )
}

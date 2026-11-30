// Imaging / Radiology (Hospital Model): the route and the 'imaging' module are unchanged; the screen is
// modules/hospital/results/ImagingWorkspace.jsx (carehub_20270216: report, release, amend, cannot be done).
// docs/architecture/Hospital-Orders-and-Results.md
import { useAuth } from '../../../providers/AuthProvider'
import ImagingWorkspace from '../../../modules/hospital/results/ImagingWorkspace'

export default function Imaging({ brand }) {
  const { auth } = useAuth()
  const staffName = auth?.staff ? auth.staff.full_name : (auth?.brand?.owner || 'Radiographer')
  return <ImagingWorkspace businessId={brand?.id} staffName={staffName} />
}

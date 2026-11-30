// Rx Inbox (Hospital Model): the hospital pharmacy. The route and the 'rx_inbox' module are unchanged; the screen is
// modules/hospital/pharmacy/PharmacyWorkspace.jsx (carehub_20270214). docs/architecture/Hospital-Pharmacy.md
import PharmacyWorkspace from '../../../modules/hospital/pharmacy/PharmacyWorkspace'

export default function RxInbox({ brand }) {
  return <PharmacyWorkspace brand={brand} />
}

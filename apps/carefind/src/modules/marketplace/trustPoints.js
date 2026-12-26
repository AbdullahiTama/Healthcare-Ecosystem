import { ShieldCheck, Tag, Truck } from 'lucide-react'

// The three promises CareFind repeats on its acquisition surfaces (login, shop hero). One list so the wording and
// icons never drift between screens; each surface decides how to lay it out. `id` names the point's messages in the
// i18n catalogue (ui.trust.<id>.title / .text); title and text are their English.
export const TRUST_POINTS = [
  { id: 'verified', Icon: ShieldCheck, title: 'Verified sellers', text: 'Trusted pharmacies & suppliers' },
  { id: 'fast', Icon: Truck, title: 'Fast & reliable', text: 'Get products near you' },
  { id: 'compare', Icon: Tag, title: 'Compare prices', text: 'Find the best deals' },
]

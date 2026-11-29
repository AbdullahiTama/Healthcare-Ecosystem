import { useEffect, useState } from 'react'
import { hospitalRepository } from './repositories'
import { hospitalAccessFrom } from './services'

// The database's answer to "which hospital screens may this person use here?" (hospital_my_access,
// carehub_20270208): the clinical modules after service activation and role, and whether they may configure the
// facility. BusinessDashboard passes it to getNavItems as context.hospitalAccess, so the menu and the route guards
// never offer a screen the database would refuse.
//
// Only hospitals and laboratories ask. If the call fails (offline, or the migration not yet applied) the answer is
// undefined and the role registry decides, as before; the database enforces access either way.
const ASKS = new Set(['hospital', 'laboratory'])

export function useHospitalAccess(brand, request = hospitalRepository) {
  const businessId = brand?.id
  const asks = !!businessId && ASKS.has(brand?.business_type || brand?.type)
  const [state, setState] = useState({ loaded: !asks, access: undefined, key: asks ? null : 'none' })

  useEffect(() => {
    if (!asks) { setState({ loaded: true, access: undefined, key: 'none' }); return undefined }
    let live = true
    setState({ loaded: false, access: undefined, key: businessId })
    request.myAccess(businessId)
      .then((raw) => { if (live) setState({ loaded: true, access: hospitalAccessFrom(raw), key: businessId }) })
      .catch((e) => {
        console.warn('[useHospitalAccess] could not read hospital access; using the role registry', e?.message || e)
        if (live) setState({ loaded: true, access: undefined, key: businessId })
      })
    return () => { live = false }
  }, [businessId, asks, request])

  return { loaded: state.loaded, access: state.access }
}

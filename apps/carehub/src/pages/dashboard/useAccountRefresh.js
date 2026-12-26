import { getBusinessById, getStaffByEmail } from '../../services/supabase'
import { useRefreshOnResume } from '../../providers/RefreshProvider'

// The signed-in account is kept on the device (carehub_auth) and re-read from the database when the app loads. This
// re-reads it when the person comes back to an open tab too, so a changed business type, plan, status or role takes
// effect without signing out. Nothing is written unless one of those facts changed.
export const ACCOUNT_FACTS = ['business_type', 'plan', 'plan_expires_at', 'status', 'name', 'visible_on_carefind']

export function changedAccount(brand, staff, freshBrand, freshStaff) {
  const brandChanged = !!freshBrand && ACCOUNT_FACTS.some((k) => (freshBrand[k] ?? null) !== (brand?.[k] ?? null))
  const roleChanged = !!staff && !!freshStaff && freshStaff.id === staff.id && freshStaff.role !== staff.role
  if (!brandChanged && !roleChanged) return null
  return { brand: brandChanged ? { ...brand, ...freshBrand } : brand, staff: roleChanged ? { ...staff, ...freshStaff } : staff }
}

export function useAccountRefresh(auth, login, reloadRoles) {
  useRefreshOnResume(async () => {
    const { brand, staff } = auth || {}
    if (!brand?.id || typeof login !== 'function') return
    const [freshBrand, freshStaff] = await Promise.all([
      getBusinessById(brand.id),
      staff?.email ? getStaffByEmail(staff.email) : null,
      reloadRoles?.(),
    ])
    const next = changedAccount(brand, staff, freshBrand, freshStaff)
    if (next) login(next.brand, next.staff || null)
  })
}

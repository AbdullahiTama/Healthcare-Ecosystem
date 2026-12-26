// @vitest-environment node
// The one module resolver (docs/carehub/MODULE_ENTITLEMENT_AND_PROVISIONING.md): business type ∩ account status ∩ plan ∩
// role ∩ the database's answer for clinical screens. A regression suite for the Healthdictive report: an "Other
// Healthcare" business had neither Appointments nor Clinical Care.
import { describe, it, expect } from 'vitest'
import { resolveModules, getNavGroups, getNavItems, businessTypeOf, BUSINESS_TYPE_ALIASES, MODULES, modulePath, rolesForType, ROLES } from '../permissions'
import { BUSINESS_TYPES } from '../../config/constants'

const ids = (o) => resolveModules({ role: 'Owner', ...o }).map(([id]) => id)
const biz = (business_type, extra = {}) => ({ id: 'b1', business_type, status: 'active', plan: 'basic', ...extra })

describe('Healthdictive: an active Other Healthcare business on the basic plan', () => {
  it('has Appointments and Clinical Care, under one name each', () => {
    const items = resolveModules({ brand: biz('other'), role: 'Owner' })
    const label = (id) => items.filter(([i]) => i === id).map(([, , l]) => l)
    expect(label('appointments')).toEqual(['Appointments'])
    expect(label('consultation')).toEqual(['Clinical Care'])
  })
  it('depends on the type and not on the business: any other business of that type is the same', () => {
    expect(ids({ brand: biz('other', { id: 'x', name: 'Someone Else' }) })).toEqual(ids({ brand: biz('other', { name: 'Healthdictive' }) }))
  })
  it('a cashier gets neither; a therapist and a doctor get Clinical Care', () => {
    expect(ids({ brand: biz('other'), role: 'Cashier' })).not.toContain('consultation')
    for (const role of ['Therapist', 'Doctor']) {
      expect(rolesForType('other')).toContain(role)
      expect(ids({ brand: biz('other'), role })).toContain('consultation')
    }
  })
  it('a custom role gets exactly what its menu says, inside the business type', () => {
    const customRoles = { Desk: { nav: ['dashboard', 'appointments', 'lab', 'warehouses'] } }
    expect(ids({ brand: biz('other'), role: 'Desk', customRoles }).filter((id) => id !== 'my-hr')).toEqual(['dashboard', 'appointments']) // My HR is everyone's
  })
})

describe('provisioning is by type: new and existing businesses resolve the same way', () => {
  it('every type offered at sign-up resolves, and only to registered modules', () => {
    for (const { id } of BUSINESS_TYPES) {
      const got = ids({ brand: biz(id) })
      expect(got, id).toEqual(expect.arrayContaining(['dashboard', 'pos', 'clients', 'settings']))
      expect(new Set(got).size, id).toBe(got.length)
      got.forEach((m) => expect(MODULES[m], m).toBeTruthy())
    }
  })
  it('every plan includes the modules of the business type (plans differ by limits)', () => {
    for (const plan of ['basic', 'standard', 'premium', 'professional', undefined]) expect(ids({ brand: biz('other', { plan }) })).toEqual(ids({ brand: biz('other') }))
  })
})

describe('account status', () => {
  it('a pending or suspended account opens nothing, the owner included', () => {
    for (const status of ['pending', 'suspended']) expect(ids({ brand: biz('other', { status }) })).toEqual([])
  })
})

describe('business type normalisation', () => {
  it('a missing type is never skincare, or any other vertical', () => {
    for (const brand of [undefined, {}, { business_type: null }, { business_type: 'mystery' }]) {
      const got = getNavItems('Owner', businessTypeOf(brand)).map(([id]) => id)
      for (const id of ['consultation', 'appointments', 'lab', 'imaging', 'stock']) expect(got, String(brand?.business_type)).not.toContain(id)
      expect(got).toContain('dashboard')
    }
  })
  it('spellings in use map to their type, and every alias points at a real one', () => {
    expect(businessTypeOf({ business_type: 'Pharmacy' })).toBe('pharmacy')
    expect(businessTypeOf({ business_type: 'manufacturer' })).toBe('manufacturer_importer')
    Object.values(BUSINESS_TYPE_ALIASES).forEach((t) => expect(businessTypeOf({ business_type: t }), t).toBe(t))
  })
})

describe('hospital appointments', () => {
  const access = (modules) => ({ context: { hospitalAccess: { modules, canConfigure: false } } })
  it('follow the database: reception, triage or doctor work the appointment book', () => {
    for (const m of ['reception', 'triage', 'doctor']) expect(ids({ brand: biz('hospital'), ...access([m]) })).toContain('appointments')
    expect(ids({ brand: biz('hospital'), ...access(['lab']) })).not.toContain('appointments')
  })
  it('a laboratory keeps its own appointments whatever the hospital answer', () => {
    expect(ids({ brand: biz('laboratory'), ...access(['lab']) })).toContain('appointments')
  })
})

describe('the sidebar lists exactly what the routes allow', () => {
  it('for every sign-up type and preset role', () => {
    for (const { id } of BUSINESS_TYPES) {
      for (const role of Object.keys(ROLES)) {
        const listed = getNavGroups(role, id).flatMap((g) => g.items.map(([m]) => m)).sort()
        expect(listed, `${id} ${role}`).toEqual(ids({ brand: biz(id), role }).sort())
        listed.forEach((m) => expect(modulePath(m)).toMatch(/^\/dashboard\//))
      }
    }
  })
})

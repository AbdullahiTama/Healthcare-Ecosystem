// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
vi.mock('../../../services/supabase', () => ({ getBusinessById: vi.fn(), getStaffByEmail: vi.fn() }))
import { changedAccount } from '../useAccountRefresh'

const brand = { id: 'b1', name: 'A', business_type: 'other', plan: 'basic', status: 'active', local: 1 }
const staff = { id: 's1', role: 'Cashier' }
describe('an account changed while the tab was open', () => {
  it('nothing changed: nothing is written', () => {
    expect(changedAccount(brand, staff, { ...brand }, { ...staff })).toBeNull()
    expect(changedAccount(brand, null, null, null)).toBeNull()
  })
  it('a new type, plan or status, and a new role, are taken', () => {
    expect(changedAccount(brand, null, { ...brand, business_type: 'clinic' }, null).brand).toMatchObject({ business_type: 'clinic', local: 1 })
    expect(changedAccount(brand, null, { ...brand, status: 'suspended' }, null).brand.status).toBe('suspended')
    expect(changedAccount(brand, staff, brand, { id: 's1', role: 'Manager' }).staff.role).toBe('Manager')
  })
  it('never takes another staff member\'s row', () => {
    expect(changedAccount(brand, staff, brand, { id: 's2', role: 'Owner' })).toBeNull()
  })
})

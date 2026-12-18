// A fake HR repository for screens that show employee records beside something else (the Staff page, Attendance), so
// their tests never reach the network. Only the calls those screens make; each is a vi.fn to assert on.
import { vi } from 'vitest'

export function fakeHrRepository({ employees = [], departments = [], teams = [] } = {}) {
  return {
    employees: {
      list: vi.fn(async () => employees),
      create: vi.fn(async (businessId, f) => ({ id: 'e-new', business_id: businessId, ...f })),
      linkLogin: vi.fn(async () => null),
    },
    structure: { departments: vi.fn(async () => departments), teams: vi.fn(async () => teams) },
  }
}

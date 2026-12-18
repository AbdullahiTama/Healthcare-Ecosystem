// Creating an employee record, optionally linked to a CareHub login, for every screen that offers it (HR → Employees,
// the Staff page, the invitation from Staff). Two existing database calls, in order: the insert (row level security:
// canManageEmployees) and hr_link_staff (the same switch; it refuses a login of another business or one already
// linked). If the link is refused the record still exists, so the caller says so instead of reporting a failure.
import { hrErrorMessage } from './hrService'
import { hrRepository } from '../repositories/hrRepository'

// → { employee, linkError } where linkError is a readable message or ''.
export async function createEmployeeRecord(businessId, form, repo = hrRepository) {
  const employee = await repo.employees.create(businessId, form)
  if (!form.staff_id || !employee?.id) {
    console.info('[hr] employee created', { employee: employee?.id, linked: false })
    return { employee, linkError: '' }
  }
  return { employee, linkError: await linkEmployeeLogin(employee.id, form.staff_id, repo) }
}

// Links a login to an existing employee. → '' on success, or a readable message (logged).
export async function linkEmployeeLogin(employeeId, staffId, repo = hrRepository) {
  try {
    await repo.employees.linkLogin(employeeId, staffId)
    console.info('[hr] login linked', { employee: employeeId, staff: staffId })
    return ''
  } catch (e) {
    console.error('[hr] login link failed', { employee: employeeId, staff: staffId, error: e?.message || e })
    return hrErrorMessage(e)
  }
}

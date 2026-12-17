// @vitest-environment node
// carehub_20270328_hr_employees on PGlite: who may see and change employee records (an explicit role switch, never a
// preset Manager or a platform admin), branch isolation, the job history with effective dates, transfers, the login link,
// personal details and confidential documents, the append-only audit, and that nothing is ever deleted.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import {
  startDatabase, migration, json, q, BIZ, BRANCH, OTHER, OWNER, MANAGER, PUBLISHER, HR, PAYROLL, CASHIER, NURSE,
  BRANCH_STAFF, STRANGER, ADMIN, STAFF_ID,
} from './platformHarness.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })

export const HR_MIGRATIONS = ['carehub_20270328_hr_employees.sql']

let h
const E = {} // employee ids by name
const ins = (biz, first, title, extra = '') =>
  `insert into employees (business_id, first_name, last_name, job_title, start_date${extra ? ', ' + extra.split('=')[0] : ''})
   values ('${biz}', '${first}', 'Test', '${title}', '2026-01-05'${extra ? ', ' + extra.split('=')[1] : ''}) returning id`

beforeAll(async () => {
  h = await startDatabase(HR_MIGRATIONS.map(migration))
  // PUBLISHER doubles as a records clerk here: employee records, nothing confidential
  await h.db.exec(`update roles set permissions = permissions || '{"canManageEmployees": true}' where name = 'Store Lead'`)
  E.bisi = (await h.as(HR, ins(BIZ, 'Bisi', 'Cashier')))[0].id
  E.ngozi = (await h.as(HR, ins(BIZ, 'Ngozi', 'Nurse')))[0].id
  E.musa = (await h.as(OWNER, ins(BIZ, 'Musa', 'Store Manager')))[0].id
  E.tunde = (await h.as(OWNER, ins(BRANCH, 'Tunde', 'Cashier')))[0].id
  await h.as(HR, `select hr_link_staff('${E.bisi}', '${STAFF_ID[CASHIER]}'), hr_link_staff('${E.ngozi}', '${STAFF_ID[NURSE]}'),
                         hr_link_staff('${E.musa}', '${STAFF_ID[MANAGER]}')`)
  await h.as(OWNER, `select hr_link_staff('${E.tunde}', '${STAFF_ID[BRANCH_STAFF]}')`)
  await h.as(HR, `select hr_change_assignment('${E.bisi}', 'manager_change', current_date, '{"manager_id": "${E.musa}"}', 'Reports to the store manager')`)
})

describe('who may create and see employee records', () => {
  it('HR and the owner create them; a preset Manager, a cashier, a platform admin, another business and anon cannot', async () => {
    for (const who of [MANAGER, CASHIER, ADMIN, STRANGER]) {
      expect(await h.fails(who, ins(BIZ, 'X', 'Y'))).toMatch(/row-level security/)
    }
    expect(await h.fails(null, ins(BIZ, 'X', 'Y'))).toMatch(/permission denied|row-level security/)
  })

  it('HR sees the business\'s employees, not the branch\'s or another business\'s; the owner sees the whole tree', async () => {
    const hrSees = (await h.as(HR, `select first_name from employees order by first_name`)).map((r) => r.first_name)
    expect(hrSees).toEqual(['Bisi', 'Musa', 'Ngozi'])
    const ownerSees = (await h.as(OWNER, `select first_name from employees order by first_name`)).map((r) => r.first_name)
    expect(ownerSees).toEqual(['Bisi', 'Musa', 'Ngozi', 'Tunde'])
    expect(await h.as(STRANGER, `select id from employees`)).toEqual([])
    expect(await h.as(ADMIN, `select id from employees`)).toEqual([])
    expect((await h.as(BRANCH_STAFF, `select first_name from employees`)).map((r) => r.first_name)).toEqual(['Tunde'])
  })

  it('a staff member sees their own record; a manager sees only their direct reports; payroll sees the list', async () => {
    expect((await h.as(NURSE, `select first_name from employees`)).map((r) => r.first_name)).toEqual(['Ngozi'])
    expect((await h.as(MANAGER, `select first_name from employees order by 1`)).map((r) => r.first_name)).toEqual(['Bisi', 'Musa'])
    expect((await h.as(PAYROLL, `select count(*)::int n from employees`))[0].n).toBe(3)
  })

  it('an employee can exist without a login, and a login links to one employee of its own business only', async () => {
    expect((await h.as(HR, `select staff_id from employees where id = '${E.ngozi}'`))[0].staff_id).toBe(STAFF_ID[NURSE])
    expect(await h.fails(HR, `select hr_link_staff('${E.musa}', '${STAFF_ID[NURSE]}')`)).toMatch(/already linked/)
    expect(await h.fails(HR, `select hr_link_staff('${E.musa}', '${STAFF_ID[BRANCH_STAFF]}')`)).toMatch(/another business/)
    expect(await h.fails(MANAGER, `select hr_link_staff('${E.ngozi}', null)`)).toMatch(/not allowed/)
  })
})

describe('job history', () => {
  it('records the hire, and refuses job, status or login changes made directly through the API', async () => {
    const [hire] = await h.as(HR, `select kind, applied_at is not null as applied, changes ->> 'job_title' as title from employee_assignments where employee_id = '${E.ngozi}'`)
    expect(hire).toEqual({ kind: 'hire', applied: true, title: 'Nurse' })
    for (const set of [`job_title = 'Matron'`, `status = 'suspended'`, `business_id = '${BRANCH}'`, `staff_id = null`, `manager_id = '${E.musa}'`]) {
      expect(await h.fails(HR, `update employees set ${set} where id = '${E.ngozi}'`)).toMatch(/recorded through HR actions/)
    }
    // contact details are ordinary edits
    await h.as(HR, `update employees set work_phone = '0803 111 2222' where id = '${E.ngozi}'`)
  })

  it('a role change takes effect with its reason and keeps what it replaced', async () => {
    const r = h.scenario(HR, `select hr_change_assignment('${E.ngozi}', 'role_change', current_date, '{"job_title": "Senior Nurse"}', 'Promotion after review') as r`,
      [`select job_title from employees where id = '${E.ngozi}'`,
       `select previous ->> 'job_title' as before, reason from employee_assignments where employee_id = '${E.ngozi}' and kind = 'role_change'`])
    const { out, seen } = await r
    expect(out[0][0].r).toMatchObject({ applied: true })
    expect(seen[0][0].job_title).toBe('Senior Nurse')
    expect(seen[1][0]).toEqual({ before: 'Nurse', reason: 'Promotion after review' })
  })

  it('needs a reason and an effective date, and refuses fields the change does not cover', async () => {
    expect(await h.fails(HR, `select hr_change_assignment('${E.ngozi}', 'role_change', current_date, '{"job_title": "X"}', '')`)).toMatch(/reason is required/)
    expect(await h.fails(HR, `select hr_change_assignment('${E.ngozi}', 'role_change', null, '{"job_title": "X"}', 'Because')`)).toMatch(/effective date/)
    expect(await h.fails(HR, `select hr_change_assignment('${E.ngozi}', 'manager_change', current_date, '{"job_title": "X"}', 'Because')`)).toMatch(/cannot be changed/)
  })

  it('a future-dated change waits, then the scheduler applies it on the day; a pending change can be cancelled', async () => {
    const { seen } = await h.scenario(HR, [
      `select hr_change_assignment('${E.ngozi}', 'role_change', current_date + 30, '{"job_title": "Matron"}', 'Appointed from next month')`,
    ], [
      `select job_title from employees where id = '${E.ngozi}'`,
      // the day arrives (history rows are immutable, so the test steps around the guard to move the clock)
      `alter table employee_assignments disable trigger employee_assignments_guard`,
      `update employee_assignments set effective_date = current_date where kind = 'role_change' and applied_at is null`,
      `alter table employee_assignments enable trigger employee_assignments_guard`,
      `select hr_apply_due_assignments() as n`,
      `select job_title from employees where id = '${E.ngozi}'`,
    ])
    expect(seen[0][0].job_title).not.toBe('Matron')
    expect(seen[4][0].n).toBe(1)
    expect(seen[5][0].job_title).toBe('Matron')

    const { seen: cancelled } = await h.scenario(HR, [
      `select hr_cancel_assignment(((hr_change_assignment('${E.ngozi}', 'role_change', current_date + 30, '{"job_title": "Matron"}', 'Next month')) ->> 'id')::uuid, 'Plans changed')`,
    ], [
      `select cancelled_at is not null as cancelled, cancel_reason from employee_assignments where kind = 'role_change' and applied_at is null`,
      `select hr_apply_due_assignments() as n`,
    ])
    expect(cancelled[0][0]).toEqual({ cancelled: true, cancel_reason: 'Plans changed' })
    expect(cancelled[1][0].n).toBe(0)
  })

  it('suspension and reinstatement are HR administration: payroll and a records clerk cannot', async () => {
    expect(await h.fails(PAYROLL, `select hr_change_assignment('${E.ngozi}', 'suspension', current_date, '{}', 'Investigation')`)).toMatch(/not allowed/)
    expect(await h.fails(PUBLISHER, `select hr_change_assignment('${E.ngozi}', 'suspension', current_date, '{}', 'Investigation')`)).toMatch(/not allowed/)
    const { seen } = await h.scenario(HR, [
      `select hr_change_assignment('${E.ngozi}', 'suspension', current_date, '{}', 'Pending investigation')`,
    ], [`select status from employees where id = '${E.ngozi}'`])
    expect(seen[0][0].status).toBe('suspended')
  })

  it('an empty change is refused; a real one tells the employee through the staff bell', async () => {
    expect((await h.scenario(HR, [`select hr_change_assignment('${E.ngozi}', 'department_change', current_date, '{}', 'Nothing')`])).error).toMatch(/Nothing to change/)
    const r = await h.scenario(HR, [`select hr_change_assignment('${E.ngozi}', 'role_change', current_date, '{"job_title": "Charge Nurse"}', 'Acting role')`],
      [`select staff_id, kind, title, is_owner from staff_notifications where kind = 'hr_action' order by created_at desc limit 1`])
    expect(r.seen[0][0]).toMatchObject({ staff_id: STAFF_ID[NURSE], kind: 'hr_action', is_owner: false })
  })

  it('reporting lines stay inside the business and cannot go round in a circle', async () => {
    expect(await h.fails(HR, `select hr_change_assignment('${E.musa}', 'manager_change', current_date, '{"manager_id": "${E.bisi}"}', 'Loop')`)).toMatch(/circle/)
    expect(await h.fails(OWNER, `select hr_change_assignment('${E.ngozi}', 'manager_change', current_date, '{"manager_id": "${E.tunde}"}', 'Other branch')`)).toMatch(/same business/)
  })
})

describe('transfers between branches', () => {
  it('need employee permission at both ends: HR of the head office cannot move someone into the branch', async () => {
    expect(await h.fails(HR, `select hr_change_assignment('${E.ngozi}', 'transfer', current_date, '{"business_id": "${BRANCH}"}', 'Lekki needs a nurse')`)).toMatch(/not allowed/)
  })

  it('the owner can; the login (which belongs to the old business) is unlinked and the old manager and department cleared', async () => {
    const { out, seen } = await h.scenario(OWNER, [
      `select hr_change_assignment('${E.bisi}', 'transfer', current_date, '{"business_id": "${BRANCH}"}', 'Moved to Lekki') as r`,
    ], [
      `select business_id, staff_id, manager_id from employees where id = '${E.bisi}'`,
      `select from_business_id, business_id, previous ->> 'staff_id' as old_login from employee_assignments where employee_id = '${E.bisi}' and kind = 'transfer'`,
    ])
    expect(out[0][0].r.warnings).toEqual(['login_unlinked'])
    expect(seen[0][0]).toEqual({ business_id: BRANCH, staff_id: null, manager_id: null })
    expect(seen[1][0]).toEqual({ from_business_id: BIZ, business_id: BRANCH, old_login: STAFF_ID[CASHIER] })
  })
})

describe('personal details and documents', () => {
  beforeAll(async () => {
    await h.as(HR, `insert into employee_private_details (employee_id, date_of_birth, home_address, emergency_contact_name)
                    values ('${E.ngozi}', '1990-04-01', '3 Bode Thomas, Surulere', 'Chidi Okafor')`)
  })

  it('are read by employee managers and the employee; not by their manager, payroll or attendance-only roles', async () => {
    expect((await h.as(HR, `select home_address from employee_private_details`)).length).toBe(1)
    expect((await h.as(NURSE, `select home_address from employee_private_details`))[0].home_address).toBe('3 Bode Thomas, Surulere')
    expect(await h.as(PAYROLL, `select * from employee_private_details`)).toEqual([])
    expect(await h.as(MANAGER, `select * from employee_private_details`)).toEqual([])
    expect(await h.as(CASHIER, `select * from employee_private_details`)).toEqual([])
  })

  it('a medical document is always confidential: HR administration reads it, a records clerk does not', async () => {
    const path = `${BIZ}/${E.ngozi}/sick-note.pdf`
    await h.as(HR, `insert into employee_documents (employee_id, category, title, storage_path, mime_type, size_bytes, confidential)
                    values ('${E.ngozi}', 'medical', 'Sick note', '${path}', 'application/pdf', 2000, false)`)
    await h.as(HR, `insert into employee_documents (employee_id, category, title, storage_path, mime_type, size_bytes)
                    values ('${E.ngozi}', 'contract', 'Contract', '${BIZ}/${E.ngozi}/contract.pdf', 'application/pdf', 2000)`)
    expect((await h.as(HR, `select confidential from employee_documents where category = 'medical'`))[0].confidential).toBe(true)
    expect((await h.as(PUBLISHER, `select title from employee_documents order by title`)).map((r) => r.title)).toEqual(['Contract'])
    expect((await h.as(NURSE, `select title from employee_documents order by title`)).map((r) => r.title)).toEqual(['Contract', 'Sick note'])
    expect(await h.as(MANAGER, `select title from employee_documents`)).toEqual([])
  })

  it('a records clerk cannot file a confidential document; a file must be in the employee\'s own folder', async () => {
    expect(await h.fails(PUBLISHER, `insert into employee_documents (employee_id, category, title, storage_path, mime_type, size_bytes)
      values ('${E.ngozi}', 'disciplinary', 'Warning', '${BIZ}/${E.ngozi}/w.pdf', 'application/pdf', 10)`)).toMatch(/row-level security/)
    expect(await h.fails(HR, `insert into employee_documents (employee_id, category, title, storage_path, mime_type, size_bytes)
      values ('${E.ngozi}', 'contract', 'Contract', '${BIZ}/${E.musa}/x.pdf', 'application/pdf', 10)`)).toMatch(/folder/)
  })

  it('an employee files their own certificate; documents are archived, never deleted or re-pointed', async () => {
    await h.as(NURSE, `insert into employee_documents (employee_id, category, title, storage_path, mime_type, size_bytes)
                       values ('${E.ngozi}', 'certificate', 'Nursing licence', '${BIZ}/${E.ngozi}/licence.pdf', 'application/pdf', 900)`)
    expect(await h.fails(HR, `delete from employee_documents`)).toMatch(/permission denied|never deleted/)
    expect(await h.fails(HR, `update employee_documents set storage_path = '${BIZ}/${E.ngozi}/other.pdf' where title = 'Contract'`)).toMatch(/can be changed/)
    await h.as(HR, `update employee_documents set archived_at = now() where title = 'Contract'`)
    expect((await h.as(HR, `select archived_by from employee_documents where title = 'Contract'`))[0].archived_by).toBeTruthy()
  })
})

describe('history is kept', () => {
  it('employees, history and audit cannot be deleted or rewritten through the API', async () => {
    expect(await h.fails(OWNER, `delete from employees where id = '${E.musa}'`)).toMatch(/permission denied|never deleted/)
    expect(await h.fails(OWNER, `update employee_assignments set reason = 'x'`)).toMatch(/permission denied/)
    expect(await h.fails(OWNER, `delete from hr_audit_events`)).toMatch(/permission denied/)
  })

  it('removing a staff login keeps the employee and their history, unlinked', async () => {
    const { seen } = await h.scenario(null, [], [
      `delete from staff where id = '${STAFF_ID[MANAGER]}'`,
      `select staff_id, status from employees where id = '${E.musa}'`,
      `select count(*)::int n from employee_assignments where employee_id = '${E.musa}'`,
    ])
    expect(seen[1][0]).toEqual({ staff_id: null, status: 'onboarding' })
    expect(seen[2][0].n).toBeGreaterThan(0)
  })

  it('every change is in the audit with who made it, readable by HR administration only', async () => {
    const rows = await h.as(HR, `select entity, action, actor_email from hr_audit_events where entity = 'employees' and action = 'update' order by id`)
    expect(rows.length).toBeGreaterThan(0)
    expect(rows[0].actor_email).toBeTruthy()
    expect(await h.as(PUBLISHER, `select id from hr_audit_events`)).toEqual([])
    expect(await h.as(PAYROLL, `select id from hr_audit_events`)).toEqual([])
    expect(await h.as(STRANGER, `select id from hr_audit_events`)).toEqual([])
  })
})

describe('structure and settings', () => {
  it('departments belong to one business and cannot nest in a circle; teams use their own business\'s departments', async () => {
    const [d1] = await h.as(HR, `insert into hr_departments (business_id, name) values ('${BIZ}', 'Pharmacy') returning id`)
    const [d2] = await h.as(HR, `insert into hr_departments (business_id, name, parent_id) values ('${BIZ}', 'Dispensary', '${d1.id}') returning id`)
    expect(await h.fails(HR, `update hr_departments set parent_id = '${d2.id}' where id = '${d1.id}'`)).toMatch(/inside itself/)
    const [b] = await h.as(OWNER, `insert into hr_departments (business_id, name) values ('${BRANCH}', 'Front shop') returning id`)
    expect(await h.fails(HR, `insert into hr_teams (business_id, department_id, name) values ('${BIZ}', '${b.id}', 'Night')`)).toMatch(/another business|row-level/)
    expect(await h.fails(MANAGER, `insert into hr_departments (business_id, name) values ('${BIZ}', 'Sneaky')`)).toMatch(/row-level security/)
    expect((await h.as(CASHIER, `select name from hr_departments order by name`)).map((r) => r.name)).toEqual(['Dispensary', 'Pharmacy'])
  })

  it('a business time zone must be a real one', async () => {
    expect(await h.fails(OWNER, `update businesses set timezone = 'Mars/Olympus' where id = '${BIZ}'`)).toMatch(/Unknown time zone/)
  })

  it('a platform admin holds no HR permission', async () => {
    expect((await h.as(ADMIN, `select hr_can('${BIZ}', 'canManageEmployees') a, hr_can('${BIZ}', 'canManagePayroll') b`))[0]).toEqual({ a: false, b: false })
  })

  it('the role switch must be JSON true; anything else grants nothing', async () => {
    await h.db.exec(`update roles set permissions = permissions || '{"canManagePayroll": "yes"}' where name = 'Payroll Officer'`)
    expect((await h.as(PAYROLL, `select hr_can('${BIZ}', 'canManagePayroll') ok`))[0].ok).toBe(false)
    await h.db.exec(`update roles set permissions = permissions || '{"canManagePayroll": true}' where name = 'Payroll Officer'`)
    expect((await h.as(PAYROLL, `select hr_can('${BIZ}', 'canManagePayroll') ok`))[0].ok).toBe(true)
  })
})


describe('who may hand out pay and HR administration', () => {
  // Musa manages staff through a custom role (the live guards' own test, can_manage_staff_as) but is not the owner.
  beforeAll(async () => {
    await h.db.exec(`insert into roles (business_id, name, permissions) values ('${BIZ}', 'Team Lead', '{"nav":["staff"],"canManageStaff":true}');
                     update staff set role = 'Team Lead' where email = '${MANAGER}'`)
  })
  afterAll(async () => {
    await h.db.exec(`update staff set role = 'Manager' where email = '${MANAGER}'; delete from roles where name = 'Team Lead'`)
  })
  const OWNER_ONLY = /Only the business owner can/
  const role = (name, perms) => `insert into roles (business_id, name, permissions) values ('${BIZ}', '${name}', '${JSON.stringify(perms)}')`
  // As the server (the live create_staff_invitation runs with the service role): rolled back, returns the refusal or null.
  const asServer = async (sql) => {
    await h.db.exec('begin')
    try { await h.db.query(sql); return null } catch (e) { return e.message } finally { await h.db.exec('rollback') }
  }
  const invite = (role, inviter) => `insert into staff (business_id, full_name, email, role, status, invited_by_email)
    values ('${BIZ}', 'New Person', 'new@pharm.ng', '${role}', 'invited', ${inviter ? `'${inviter}'` : 'null'})`

  it('a staff manager who is not the owner cannot create, change or delete a role with pay or HR administration', async () => {
    expect((await h.scenario(MANAGER, role('Pay Clerk', { canManagePayroll: true }))).error).toMatch(OWNER_ONLY)
    expect((await h.scenario(MANAGER, role('HR Clerk', { canAdministerHR: true }))).error).toMatch(OWNER_ONLY)
    expect((await h.scenario(MANAGER, `update roles set permissions = permissions || '{"canAdministerHR": true}' where name = 'Store Lead'`)).error).toMatch(OWNER_ONLY)
    // a role that already has one: not even renamed (staff hold roles by name) or deleted
    expect((await h.scenario(MANAGER, `update roles set name = 'Cashier' where name = 'Payroll Officer'`)).error).toMatch(OWNER_ONLY)
    expect((await h.scenario(MANAGER, `update roles set permissions = permissions - 'canManagePayroll' where name = 'Payroll Officer'`)).error).toMatch(OWNER_ONLY)
    expect((await h.scenario(MANAGER, `delete from roles where name = 'HR Officer'`)).error).toMatch(OWNER_ONLY)
  })

  it('the same staff manager still hands out every other switch, as the live guard allows', async () => {
    const r = await h.scenario(MANAGER, role('Leave Desk', { canApproveLeave: true, canManageEmployees: true, canManageAttendance: true }),
      [`select count(*)::int n from roles where name = 'Leave Desk'`])
    expect(r.error).toBeUndefined()
    expect(r.seen[0][0].n).toBe(1)
    // a switch that is anything but JSON true grants nothing (hr_can), so it is not guarded either
    expect((await h.scenario(MANAGER, role('Odd', { canManagePayroll: 'yes' }))).error).toBeUndefined()
  })

  it('only the owner gives someone a role with pay or HR administration; taking it away is not restricted', async () => {
    expect((await h.scenario(MANAGER, `update staff set role = 'Payroll Officer' where email = '${NURSE}'`)).error).toMatch(OWNER_ONLY)
    expect((await h.scenario(MANAGER, `update staff set role = 'HR Officer' where email = '${NURSE}'`)).error).toMatch(OWNER_ONLY)
    expect((await h.scenario(MANAGER, `update staff set role = 'Store Lead' where email = '${NURSE}'`)).error).toBeUndefined()
    expect((await h.scenario(MANAGER, `update staff set role = 'Cashier' where email = '${PAYROLL}'`)).error).toBeUndefined()
    const r = await h.scenario(OWNER, [role('Pay Clerk', { canManagePayroll: true }), `update staff set role = 'Payroll Officer' where email = '${NURSE}'`],
      [`select role from staff where email = '${NURSE}'`])
    expect(r.error).toBeUndefined()
    expect(r.seen[0][0].role).toBe('Payroll Officer')
  })

  it('an invitation to such a role needs the owner as the inviter; server code without an inviter passes', async () => {
    expect(await asServer(invite('Payroll Officer', MANAGER))).toMatch(OWNER_ONLY)
    expect(await asServer(invite('HR Officer', MANAGER.toUpperCase()))).toMatch(OWNER_ONLY)
    expect(await asServer(invite('Payroll Officer', OWNER))).toBeNull()
    expect(await asServer(invite('Store Lead', MANAGER))).toBeNull()
    expect(await asServer(invite('Payroll Officer', null))).toBeNull()
  })
})

void json; void q; void OTHER

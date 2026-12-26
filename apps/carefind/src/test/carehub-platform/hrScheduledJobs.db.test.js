// @vitest-environment node
// carehub_20270337_hr_scheduled_jobs on PGlite. PGlite has no pg_cron, so this covers what can run here: the migration
// applies cleanly and schedules nothing where pg_cron is absent (as on local databases), it refuses to run before the HR
// migrations, and the two jobs do the right thing when run the way pg_cron runs them (as the owner, with no signed-in
// user), including when the hourly job runs again. The schedule itself was checked in production (the Status line).
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { startDatabase, migration, BIZ, HR } from './platformHarness.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })

const HR_ALL = ['carehub_20270328_hr_employees.sql', 'carehub_20270329_hr_attendance.sql', 'carehub_20270330_hr_core.sql', 'carehub_20270331_hr_advanced.sql']
const JOBS = 'carehub_20270337_hr_scheduled_jobs.sql'

let h
// pg_cron runs a job as the user who scheduled it (postgres here) with no request claims: no signed-in user.
const asScheduler = async (sql) => {
  await h.db.query('select set_config($1, $2, false)', ['request.jwt.claims', ''])
  return (await h.db.query(sql)).rows
}

beforeAll(async () => {
  h = await startDatabase([...HR_ALL, JOBS].map(migration))
})

describe('scheduling the HR jobs', () => {
  it('applies cleanly where pg_cron is not installed, and schedules nothing there', async () => {
    expect((await h.db.query(`select to_regnamespace('cron') is null as no_cron`)).rows[0].no_cron).toBe(true)
    // applying it again is harmless too
    await h.db.exec(migration(JOBS))
  })

  it('refuses to run before the HR migrations', async () => {
    const bare = await startDatabase([])
    await expect(bare.db.exec(migration(JOBS))).rejects.toThrow(/Apply carehub_20270328_hr_employees and carehub_20270331_hr_advanced first/)
  })

  it('the schedule is hourly at :05 for due changes and 06:00 GMT (07:00 Lagos) for reminders, running only the two functions', () => {
    const sql = migration(JOBS)
    expect(sql).toContain(`cron.schedule('hr-apply-due-assignments', '5 * * * *', 'SELECT public.hr_apply_due_assignments()')`)
    expect(sql).toContain(`cron.schedule('hr-send-due-reminders', '0 6 * * *', 'SELECT public.hr_send_due_reminders()')`)
    expect(sql).not.toMatch(/\bgrant\b/i)
  })
})

describe('the jobs as the scheduler runs them', () => {
  it('the hourly job applies a change on its effective date once; later runs change nothing', async () => {
    const id = (await h.as(HR, `insert into employees (business_id, first_name, last_name, job_title, start_date)
                                values ('${BIZ}', 'Kemi', 'Test', 'Cashier', '2026-01-05') returning id`))[0].id
    // "Tomorrow" is the business's tomorrow (hr_today, Lagos): the UTC date is a day behind from 23:00 to 24:00 UTC.
    await h.as(HR, `select hr_change_assignment('${id}', 'role_change', hr_today('${BIZ}') + 1, '{"job_title": "Senior Cashier"}', 'Promoted from tomorrow')`)
    // not due yet: nothing happens, however often the job runs
    expect((await asScheduler(`select hr_apply_due_assignments() as n`))[0].n).toBe(0)
    expect((await asScheduler(`select job_title from employees where id = '${id}'`))[0].job_title).toBe('Cashier')
    // the day arrives (history rows are immutable, so the test steps around the guard to move the clock)
    await h.db.exec(`alter table employee_assignments disable trigger employee_assignments_guard;
                     update employee_assignments set effective_date = hr_today('${BIZ}') where employee_id = '${id}' and applied_at is null;
                     alter table employee_assignments enable trigger employee_assignments_guard;`)
    expect((await asScheduler(`select hr_apply_due_assignments() as n`))[0].n).toBe(1)
    expect((await asScheduler(`select job_title from employees where id = '${id}'`))[0].job_title).toBe('Senior Cashier')
    // the next hourly runs
    expect((await asScheduler(`select hr_apply_due_assignments() as n`))[0].n).toBe(0)
    expect((await asScheduler(`select hr_apply_due_assignments() as n`))[0].n).toBe(0)
    expect((await asScheduler(`select count(*)::int as n from employee_assignments where employee_id = '${id}' and kind = 'role_change' and applied_at is not null`))[0].n).toBe(1)
  })

  it('the daily reminder job runs with no signed-in user and sends each reminder once', async () => {
    const id = (await h.as(HR, `insert into employees (business_id, first_name, last_name, job_title, start_date)
                                values ('${BIZ}', 'Sade', 'Test', 'Nurse', '2026-01-05') returning id`))[0].id
    await h.db.exec(`insert into hr_onboarding_tasks (business_id, employee_id, title, due_date, status)
                     values ('${BIZ}', '${id}', 'Return the signed contract', current_date - 1, 'pending')`)
    expect((await asScheduler(`select hr_send_due_reminders() as n`))[0].n).toBeGreaterThan(0)
    expect((await asScheduler(`select hr_send_due_reminders() as n`))[0].n).toBe(0)
  })
})

# HR, attendance and payroll

Status: implemented on 2026-12-16; the migrations below were applied to production on 2026-12-17 (§10). CareHub is
deployed with this work: Vercel deploys `main` to CareHub production on every push (§10, step 6).

This is Part C of the CareHub platform programme: employee records, time and attendance, core HR (recruitment, onboarding, lifecycle, leave) and advanced HR (payroll, performance, training, formal actions, self-service, reports).

| Migration | Stage | What it adds |
|---|---|---|
| `carehub_20270328_hr_employees.sql` | 4 | `businesses.timezone`, the permission helpers, departments and teams, employees, private details, job history, documents (private `hr-documents` bucket), the HR audit trail and notification helpers |
| `carehub_20270329_hr_attendance.sql` | 5 | Attendance rules, workplaces, shifts, patterns, roster changes, terminals, clockings, corrections and the day calculation |
| `carehub_20270330_hr_core.sql` | 6 | Recruitment, onboarding, exit and rehire, leave types, holidays, entitlements and requests |
| `carehub_20270331_hr_advanced.sql` | 7 | Pay settings, pay items, pay, pay runs, adjustments, payslips; performance; training; formal records; change requests; reminders; reports |
| `carehub_20270337_hr_scheduled_jobs.sql` | — | The two pg_cron jobs: `hr-apply-due-assignments` (hourly at :05 GMT) and `hr-send-due-reminders` (daily 06:00 GMT, 07:00 Lagos) |

Apply them in order. They were applied to production on 2026-12-17 (§10). Each has WHAT / WHY / SECURITY / ROLLBACK
sections in its header.

## 1. Principles

**The database decides.**
- Every table has row level security, per business.
- Every change that matters (a job change, a leave decision, hiring, an exit, a correction, a pay run) is a SECURITY DEFINER function. Each one checks the caller, refuses self-approval (the owner level excepted) and writes `hr_audit_events`.
- The screens only hide what a role cannot use. Hiding a button is never the gate.

**Nothing is deleted.**
- Employees leave: they are not removed.
- Documents are archived, warnings are withdrawn, shift patterns are ended, roster changes are cancelled, and workplaces, shifts and terminals are switched off.
- A clocking is never edited: a correction adds a new entry and marks the original as replaced.
- Sales, attendance, leave and payroll stay with the employee record after an exit.

**Logins are separate from employment.**
- An employee may exist without a CareHub login.
- `employees.staff_id` links an existing login (a `staff` row) without copying any credential. Removing the login never removes the employee (ON DELETE SET NULL).
- Login invitations and deactivation stay in the Staff module. An exit reports that a login is still active; it does not change the login.

**Branches.** A branch is its own business, as everywhere in CareHub. A transfer between branches needs permission at both ends. A login that belongs to the old branch is unlinked, with a warning.

**Time.** Dates are read in the business's time zone: `businesses.timezone`, default `Africa/Lagos`.

## 2. Permissions

HR access is always an explicit switch on a custom role. Preset roles (Manager, Cashier, …) grant nothing, so managers are not given HR access by default.

| Switch | Gives | Implied by |
|---|---|---|
| `canAdministerHR` | Formal records (warnings), suspension, sickness absence, confidential documents, the HR audit trail, turnover | — |
| `canManageEmployees` | Employee records, structure, job changes, onboarding, training verification, change requests, headcount | `canAdministerHR` |
| `canApproveLeave` | Deciding non-sickness leave, the leave report | `canAdministerHR` |
| `canManagePerformance` | Review cycles, reviews, objectives, feedback | `canAdministerHR` |
| `canManageRecruitment` | Vacancies and applicants | never implied |
| `canManagePayroll` | Everything about pay | never implied |
| `canManageAttendance` | Attendance setup; requesting corrections for others | never implied |
| `canApproveAttendance` | Deciding corrections | never implied |
| `canUseSelfService` | My HR (on unless switched off) | — |

**Owner.** The owner level of a business holds every switch above. "Never implied" means only that another switch does not grant it.

**Who may hand out pay and HR administration.** Only an owner-level person may create, change, rename or delete a role that grants `canManagePayroll` or `canAdministerHR`, or give such a role to someone, including through an invitation (checked against the inviter, `invited_by_email`). This is the rule the live guards (`guard_role_writes`, `guard_staff_writes`) apply to "Manage staff". Without it, a staff manager who is not the owner could pass pay or sickness details to a colleague. The database enforces it with `guard_role_hr_switches` (on `roles`) and `guard_staff_hr_roles` (on `staff`), next to the live guards rather than inside them. Taking such a role away is not restricted. In the app only the Owner sees role editing, so the guards close the direct-API path. Every other switch is handed out as before: any staff manager may grant it.

**Line managers.** Line management is a relationship (`employees.manager_id`), not a switch. A line manager may:
- see their reports' attendance;
- decide their reports' non-sickness leave;
- complete their reports' reviews and set their objectives;
- give feedback and record praise.

They never see warnings or sickness details.

**Exact match.** A switch counts only when it is the JSON value `true`. `hr_can` (SQL) and `hrCapabilities` (`apps/carehub/src/modules/hr/services/hrService.js`) apply the same rule. The pages are registered in `apps/carehub/src/lib/permissions.js` (`hr`, `attendance`, `my-hr`), so business-type module restrictions and custom roles apply to them as to every other module.

### Confidential data

| Data | Who can read it |
|---|---|
| Pay | Payroll holders. Employees see their own payslips once a pay run is approved (`hr_my_payslips`, `hr_payslip`). No public API, general employee query or ordinary staff permission returns pay. |
| Sickness absence (type, reason, document) | The employee and HR administration. Everyone else sees "on leave". |
| Personal details | Employee managers and the employee |
| Medical, disciplinary and payroll documents | HR administration only |
| Audit trail | Split by scope (`hr`, `attendance`, `leave`, `recruitment`, `payroll`, `performance`). Each scope is readable only by the holders of its permission. |

## 3. Attendance

**Clocking.**
- `attendance_clock` records the **server's** time. The phone's own time is kept for information only.
- An impossible sequence is refused, and a double tap returns the entry already recorded.
- A position is stored only when the employee clocks; employees are never tracked.
- A clocking away from the workplace is recorded and flagged, never refused or moved.
- The business chooses whether phones may clock (`allow_mobile`) and whether a position is required (`require_location`).

**Terminals.** This is an integration boundary only: no device protocol is implemented.
- A server integration calls `attendance_ingest_device_event` with the service role, never from a browser.
- The call is idempotent on the device's own event id and matched by employee number.
- A terminal must be registered in Attendance → Setup; an unregistered one is refused.

**The day calculation.** `attendance_day_rows` is internal and shared with payroll. The API reads it through `attendance_day_summary`, which checks the caller. For each person and work date it gives:
- the scheduled shift, first in, last out;
- worked and break minutes, lateness, early departure and overtime;
- a status: present, incomplete, absent, on leave, scheduled or day off;
- exceptions: missing clock-in or clock-out, an unended or orphan break, or work on a day off.

An overnight shift belongs to the date it starts. A range covers at most 93 days.

**Exceptions are never fixed silently.** A missing entry stays missing until a correction is approved. Correction rules:
- An employee may request one for themselves; an attendance manager may request one for anyone.
- `canApproveAttendance` decides, never on their own request.
- Declining needs a reason, and the employee is told either way.

**Screens.**

| Screen | Path | Tabs |
|---|---|---|
| Attendance | `apps/carehub/src/modules/attendance/` | Today, Timesheets (day/week/month, filters, CSV), Needs attention, Corrections, Reports, Setup |
| My HR → Attendance | `apps/carehub/src/modules/my-hr/` | Clock in and out, my timesheet, my corrections |

## 4. Core HR

**Recruitment.** Vacancies, applicants, stages, interview notes and ratings. Moving an applicant to rejected needs a note. Hiring creates the employee in onboarding, optionally with a checklist. CVs are stored under `<business>/recruitment/` in the private bucket.

**Onboarding.**
- Checklists and tasks: documents, orientation, policies, account.
- The employee completes "read and confirm" and "provide a document" tasks themselves.
- The account task completes when a login is linked.
- Activation is a job change.

**Lifecycle.** Role, department and line-manager changes, transfers, suspension and reinstatement, exit and rehire, all with effective dates.
- A future-dated change is applied by `hr_apply_due_assignments`, which the pg_cron job `hr-apply-due-assignments` runs
  every hour at :05 GMT: within about an hour after midnight in the business's own time zone (00:05 in Lagos).
- An exit ends the shift pattern and cancels pending leave and leave after the last day.

**Leave.**
- **Types** set paid or unpaid, sickness, whether a document is needed, whether the type counts against a balance, and working or calendar days.
- **Holidays** are the business's own list. No statutory calendar is seeded.
- **Days** are computed by the server from the employee's schedule and holidays.
- **Overlaps** are refused.
- **Balances** are checked at the request and again at approval, so concurrent approvals cannot overdraw them. A balance is always derived from approved requests, never stored, so cancelling approved leave restores it.
- **Starting leave.** An employee may cancel leave until it starts; after that, HR does it.

## 5. Payroll

Payroll records and calculates. It **does not move money** and **calculates no tax, pension, NHF or any other statutory item**.

**Statutory items.** A statutory deduction is a pay item whose amount the business enters, from its own accountant's advice, for example "PAYE (as advised by our accountant)".

**Pay.** `hr_set_compensation` sets versioned pay: a monthly, daily or hourly basis, an overtime rate and recurring lines, effective from a date.

**Pay runs.**

| Step | Rule |
|---|---|
| Calculate | Takes inputs from attendance (days worked, overtime) and leave. Unpaid leave and absence reduce pay only if the business turns that on. Warnings flag what needs a person's judgement. |
| Adjust | A one-off adjustment needs a second payroll holder's approval. |
| Approve | Approval locks the run and publishes payslips. The approver must not be the person who calculated it (the owner level excepted). |
| Paid | Records the bank's payment reference. Corrections after approval go into the next period. |

### Salary payments and personnel costs (`carehub_20270421`, applied 2026-12-26)

Owner brief 2026-12-19, "HRM and expenses integration". Applied 2026-12-26 with the owner's approval (version
20261226200014): no pay run had been marked paid, so the backfill wrote no rows; checked live as a staff member
without payroll rights (rolled back), personnel costs read `{"allowed": false}`, no salary row is visible, and a
"Salaries" expense is refused by the database.

* **Where pay is recorded.** Salaries, allowances and bonuses are recorded in HR ▸ Payroll ▸ **Salary payments**,
  never in Expenses. Expenses refuses a personnel category such as Salary, Wages, Payroll, Bonus or Allowance
  (trigger `expenses_refuse_personnel`). Its category list no longer offers Salary. Existing Salary expenses are kept.
* **Salary payments** (`hr_salary_payments`).
  * Each row is one payment: employee, optional payslip, kind (salary, allowance, bonus, other), period, amount
    (kobo), status (pending, paid, failed, reversed), date, method, reference, note and source.
  * It is written only by `hr_record_salary_payment`, which is idempotent on its request key and refuses more than is
    still to pay on a payslip, and by `hr_set_salary_payment_status`. A paid payment can be reversed or marked failed
    with a reason; it is never edited. Every change is audited.
  * Read only by payroll holders.
* **Mark as paid.** Mark as paid on a pay run now writes one salary payment per payslip for what is still unpaid on it,
  so a run and its payments agree. `hr_mark_payroll_paid` takes the payment method.
* **Personnel cost in reports.**
  * `get_personnel_expense_summary` returns one total of paid salary payments, by payment date, in the report's
    period. It also returns the count and pending amount.
  * It is answered only to the Owner, payroll holders and roles given **See personnel cost totals**
    (`canViewPersonnelCosts`, Owner-only to give). Anyone else gets `{allowed: false}` and no figure.
  * Financial Reports adds it to total expenses and net profit as "Personnel expenses — ₦X". Without access, the
    report shows operating figures labelled "before personnel costs", and the CSV says the same. No individual's pay
    appears anywhere.
* **Counting once.** Operating expenses come from Expenses, and personnel from salary payments. Where old Salary
  expenses fall in a period that also has salary payments, Reports warns that they may be counted twice.

### Salary disbursement: requirements, not implemented

CareHub records salary payments made outside it. **It sends no money.** The Salary payments tab says so. The existing
Paystack integration takes customer payments and does not support payroll or bulk transfers. Paying salaries from
CareHub (Capability B) needs:

1. **A payout provider** with a transfer or bulk-transfer API and a contract for payroll use. This is an owner
   decision; Paystack Transfers is one candidate and needs its own approval.
2. **Credentials** held server-side only (environment secrets for an edge function). They are never in the browser or
   the database.
3. **Verified recipients.** Each employee's bank account is verified with the provider before first use, and changes
   to it are audited and confirmed by a second person.
4. **Approval.** A transfer batch is approved by a payroll holder other than the one who prepared it, within limits
   set by the Owner.
5. **Idempotency and reconciliation.** One transfer per salary payment request key. The provider's webhooks set each
   payment to paid or failed. A daily reconciliation against the provider's statement lists anything unmatched.
6. **Failure handling.** A failed transfer becomes a failed salary payment with the provider's reason. Nothing is
   shown as paid until the provider confirms it.

## 6. Performance, training, formal records and self-service

**Performance.**
- Review cycles: self review → manager review → completed → acknowledged.
- Objectives: the manager sets them; the employee updates progress.
- Feedback: shared with the employee or kept private.

**Training and certifications.** Records have expiry dates. An employee may add their own; HR verifies.

**Formal records** (`hr_actions`).
- Recognition and commendation may be recorded by line managers, performance managers and HR administration.
- Warnings and improvement plans are HR administration only. They are withdrawn with a reason, never deleted.
- The employee sees a record when it is shared, and may acknowledge and respond.

**Self-service** (`hr_change_requests`).
- Contact and emergency details apply at once.
- Legal name and date of birth wait for an employee manager, who cannot approve their own.
- The previous values are kept.

**Notifications.** These use the existing staff bell (`staff_notifications`), as personal rows only. Links open the matching tab, for example `/dashboard/hr?tab=leave`, `/dashboard/attendance?tab=corrections` or `/dashboard/my-hr?tab=payslips`. `hr_send_due_reminders` (service role, idempotent; run daily at 07:00 Lagos by the pg_cron job `hr-send-due-reminders`) sends:
- expiring documents and certifications;
- overdue onboarding tasks;
- leave left waiting more than three days.

## 7. Reports

| Report | Needs | Notes |
|---|---|---|
| Headcount on a date | `canManageEmployees` | By location, department, type and status; may include branches where the caller holds the same permission |
| Starters, leavers, turnover | `canAdministerHR` | Up to two years; may include branches |
| Leave | `canApproveLeave` or HR administration | Up to one year. Sickness only for HR administration. |
| Attendance totals | `canManageAttendance` or `canApproveAttendance` | Up to 93 days |
| Audit trail | The scope's permission | Shows field names only. The values stay in the database for whoever may read them. |

Every report is a database function that checks the caller. Nothing is filtered only in the browser. Each report exports to CSV. They are in HR → Reports, and the attendance ones also in Attendance → Reports.

## 8. Screens

| Route | Page | Shown to |
|---|---|---|
| `/dashboard/hr` | `modules/hr/HR.jsx`: Employees, Departments, Leave, Recruitment, Onboarding, Performance, Training, Requests, Payroll, Reports (tabs by permission) | The owner and any HR switch |
| `/dashboard/attendance` | `modules/attendance/Attendance.jsx` | The owner, `canManageAttendance`, `canApproveAttendance` |
| `/dashboard/my-hr` | `modules/my-hr/MyHR.jsx`: Attendance, Leave, Payslips, Performance, Training, Documents, Records, My details, My team (line managers only) | Staff with self-service; not the owner |

Every screen has loading, empty, error and "not switched on yet" states. The last appears when the migrations are not applied: a missing function or table is recognised and explained instead of shown as an error. Forms are checked before sending, and the database's own message is shown when it refuses.

### Staff, HR and Attendance together (A139, 2026-12-18)

The Staff page manages **logins**: who can sign in, their role and what they can open. HR manages **employment**:
records, leave and pay. Attendance reads employees. The only link between them is `employees.staff_id`
(`hr_link_staff`). Without that link a person:
- cannot clock in (`attendance_clock` needs their employee record);
- cannot use My HR (`hr_my_employee_ids`);
- cannot request leave or see payslips.

Each page now shows the other side and links to it.

| Where | What it shows | Who sees it |
|---|---|---|
| Staff, each person's card | **Employee record:** the linked record's job title and status, or **No employee record**. Two mismatches are shown as warnings: HR recorded an exit but the login can still sign in, or the login is deactivated but HR still employs them. **Open in HR** (`/dashboard/hr?tab=employees&employee=<id>`) and **Add to HR**. | Roles that may read employee records (`staffLink.canSeeEmployees`, which mirrors `hr_can_any`): the owner and any HR or attendance switch. **Add to HR** needs `canManageEmployees`. **Open in HR** needs the Employees tab. Owner-level logins are not asked for a record. |
| Staff, Add Staff Member | **Add them to Human Resources too**, on by default. After the invitation is sent, the employee form opens, filled in from it: onboarding, linked to the new login. It can be cancelled. | The owner, when they can read and manage employees |
| HR, Employees | **N people have a login but no employee record**, active or invited, owner level left out. Each has **Add to HR**, which opens the form filled in from the login and linked to it. | `canManageEmployees` |
| HR, an employee's record | **No login:** "Without a CareHub login they cannot clock in or use My HR". The owner also gets **Invite <name> to CareHub** (`/dashboard/staff?invite=<employee id>`). It opens Add Staff Member filled in from the record and links the new login to the record once the invitation is sent. **Left, login still active:** a warning. The owner also gets **Deactivate their login** (`/dashboard/staff?deactivate=<staff id>`), which opens the usual confirmation with DEACTIVATE typed. | Anyone who can open the record. The links are for the owner only; others are told the owner can do it. |
| Attendance, Today | The same list of logins without a record (they are not in the timesheet because they cannot clock in). **Add them in HR** appears when the role can also manage employees. | `canManageAttendance` or `canApproveAttendance` |

**One way to add an employee.**
- The form is `hr/components/AddEmployeeDialog.jsx`, used by HR, the Staff page and the invitation.
- The calls are in `hr/services/employeeRecords.js`: the insert, then `hr_link_staff`. If the link is refused, the
  record is kept and the database's reason is shown.
- The rules are in `hr/services/staffLink.js`, which has no network calls.

**Nothing changes the other side by itself.**
- Deactivating a login does not record an exit.
- Recording an exit does not deactivate the login.

Deactivating can be temporary, and an exit has a date, a reason and pay consequences that only HR can record. Coupling
them would make one confirmation do more than the person agreed to. Instead each page says what the other side still
needs and links to it.

Other rules:
- Removing a login keeps the employee record (`ON DELETE SET NULL`); the Remove and Revoke confirmations say so.
- The Deactivate confirmation says the employee record is not changed.
- Field check-ins (`staff_checkins`, visits by an enterprise's field representatives) are a separate feature, not
  attendance, and are unchanged.

**Security implications.**
- No migration, grant, endpoint or permission was added.
- Every read and write is an existing one that the database checks:
  - reading employees: `hr_can_any`, self or line manager;
  - creating one: the insert policy, `canManageEmployees`;
  - linking a login: `hr_link_staff` (the same switch, the same business, and a login not already linked);
  - inviting: `api/staff-invitations`, owner only;
  - deactivating: the existing `staff` update and its guards.
- The screens ask for no more than the database grants.
  - A role that cannot read employees makes no employee request from the Staff page and is shown nothing. A refused
    or empty read is never shown as "No employee record".
  - A staff list that cannot be read hides the "no employee record" lists.
- Attendance and HR read the `staff` list. That is the same read the Staff page makes, and any staff member of the
  business may already make it (the policy "authenticated staff view own business"). The screens show only a name,
  role and invited status.
- The links only open existing dialogs. Each dialog keeps its confirmation and its server check.
  - A link naming a record outside the business finds nothing, because the lists are already limited by row level
    security.
  - Anyone but the owner following `?invite=` or `?deactivate=` gets nothing.

## 9. Tests

| Where | What |
|---|---|
| `apps/carefind/src/test/carehub-platform/hrEmployees.db.test.js` | Permissions (including who may hand out pay and HR administration), isolation, job changes, documents, audit |
| `…/hrAttendance.db.test.js` | Clocking, terminals, the day calculation (late, early, overtime, absence, overnight), corrections |
| `…/hrCore.db.test.js` | Recruitment, onboarding, exit and rehire, leave (overlaps, balances, sickness privacy) |
| `…/hrAdvanced.db.test.js` | Payroll (confidentiality, separation of duties, calculation inputs), performance, formal records, change requests, reports |
| `apps/carehub/src/modules/hr/__tests__/hr.test.jsx` | Capabilities, change helpers, formatting, repositories, the HR page and reports |
| `apps/carehub/src/modules/attendance/__tests__/attendance.test.jsx` | Workplace time, corrections, timesheets, setup checks, repository, the Attendance page |
| `apps/carehub/src/modules/my-hr/__tests__/myHr.test.jsx` | Who gets My HR, the unlinked state, clocking, the line-manager tab, profile changes |
| `apps/carehub/src/modules/hr/__tests__/staffLink.test.jsx` | Staff ↔ HR ↔ Attendance: who may see records, the form filled in from a login, mismatches, creating and linking (a refused link keeps the record), HR's and Attendance's "no employee record" lists, the `?employee=` link and the invite and deactivate links (owner only) |
| `apps/carefind/src/test/carehub-platform/personnelPayments.db.test.js` | Salary payments (record, replay, payslip cap, status changes, audit), Mark as paid writing payments, the personnel summary for the Owner, payroll and the new switch, `{allowed: false}` for everyone else, Expenses refusing personnel categories |
| `apps/carehub/src/modules/hr/__tests__/salaryPayments.test.jsx` | The Salary payments tab (filters, empty, unavailable, error, record with one request key, replay, status changes) and the payroll repository |
| `apps/carehub/src/modules/reports/Reports.personnel.test.jsx` | Personnel expenses in Financial Reports: shown, hidden, error with retry, older database, the double-count warning and the CSV for each |
| `apps/carehub/src/modules/staff/Staff.hr.test.jsx` | The Staff page's employee-record line, Add to HR, the employee record after an invitation (and with the switch off), `?invite=` and `?deactivate=` (owner only), the Remove and Deactivate wording |

The database tests run on PGlite (PostgreSQL in WebAssembly) with every migration applied in order, after the live roles guard (`carehub_20270322_roles_guard_capture`).

## 10. Deployment steps

1. Done 2026-12-17, with the owner's go-ahead. `carehub_20270328` to `carehub_20270331` were applied to production, in
   order, after the live `carehub_20270322_roles_guard_capture`. Versions 20261217063837, 20261217065119,
   20261217065524 and 20261217070245. Each recorded text is md5-identical to the file; the evidence is in each file's
   Status line and in CODE_AUDIT A129. They do not depend on the publication migrations (now `carehub_20270332`
   to `_36`). Every business's `timezone` is `Africa/Lagos` (41 of 41).
2. Done 2026-12-17, with the owner's go-ahead: `carehub_20270337_hr_scheduled_jobs` (version 20261217083812) scheduled
   two pg_cron jobs inside the database, with no secret and no outbound call:
   - `hr-apply-due-assignments`: `hr_apply_due_assignments()` every hour at :05 GMT. Hourly rather than once at Lagos
     midnight, because each business's dates are in its own time zone; a run applies only changes not yet applied, so
     repeating it changes nothing.
   - `hr-send-due-reminders`: `hr_send_due_reminders()` daily at 06:00 GMT (07:00 Lagos). Each reminder is sent once.
   The first run (`hr-apply-due-assignments`, 09:05 UTC on 2026-12-17) succeeded. Each run is in
   `cron.job_run_details`. To stop them: `cron.unschedule('hr-apply-due-assignments')` and
   `cron.unschedule('hr-send-due-reminders')`.
3. Set each business's `timezone` if it is not in Lagos.
4. Terminals: build the server integration for the chosen device vendor. It should authenticate the device and call `attendance_ingest_device_event` with the service role. Register each terminal in Attendance → Setup.
5. Give roles the HR switches in Staff → Roles. Nobody but the owner has HR access until a role is given a switch.
6. CareHub: done. CareHub has no separate deploy step: Vercel deploys every push to `main` to CareHub production. The
   HR screens went live with 3f9dc03 (2026-12-16 23:49 UTC), about seven hours before their tables existed. Until
   `_28`–`_31` were applied (06:38–07:02 UTC on 2026-12-17), the HR, Attendance and My HR screens got "not found"
   from the API: 138 requests, every one a read. No HR write was attempted, so nothing was lost. Since then,
   the same reads return 200; checked in the API logs to 09:15 UTC.

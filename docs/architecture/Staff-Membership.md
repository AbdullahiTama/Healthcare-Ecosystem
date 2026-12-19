# CareHub Staff Membership: Joining, Scope and Removal

How a person becomes staff, what they can reach, and what happens when they are removed. The database enforces every
rule here; the app only explains them.

## Joining (C21, live since 2026-10-09)

- Staff join by invitation only (`POST /api/staff-invitations` → `create_staff_invitation`). A direct insert is
  refused. The invitee sets their own password on `/accept-invite`.
- If the invitee has no account, accepting creates one, and `staff.owns_login` is set. If they already have a
  confirmed account (for example on CareFind), they sign in with it and their password is never changed.
- `owns_login` is false for these existing accounts.

## One person, one business

| Rule | Enforced by |
|---|---|
| One email is one staff record anywhere, case-insensitive | unique index `staff_email_lower_key` |
| A staff member sees and changes only their own business, never its branches | `current_business_ids()` (owners still get their whole tree) |
| An email that is staff somewhere cannot become a business login | trigger `guard_business_email_not_staff` |
| A business login cannot be invited, accepted or reactivated as staff | `staff_email_conflict()` in the invitation, acceptance and `guard_staff_writes` |
| A member's business, email and login cannot be edited | `guard_staff_writes` |

To work for another business, the person is removed and invited there. To work at a branch, they are invited at that
branch.

## Activate and Deactivate

**Deactivate** keeps the person, their login, role and records, but cuts them off at once: sign-in looks up active staff
only, and `current_business_ids()` gives an inactive member no business, so row-level security refuses every record.
**Activate** gives the same access back. Only the Owner sees the buttons; the database (`guard_staff_writes`) lets
anyone who may manage staff make the change, never to themselves, and only the Owner for someone who manages staff.

Neither runs from one tap ([Sensitive-Action-Confirmation.md](Sensitive-Action-Confirmation.md)): Deactivate opens a
dialog that says what the person loses and what is kept, and needs **DEACTIVATE** typed; Activate is confirmed without
typing. A refusal from the database is shown as the database words it, and logged (`[staff] status change failed`).

Reactivation still refuses an email that has since become a business login or staff elsewhere
(`staff_email_conflict()`). The guard runs as the caller, and `authenticated` may not run `staff_email_conflict()`
(given any email, it would say whether it is a CareHub login), so the guard asks through
`staff_reactivation_conflict(staff_id)`. That function answers only for a staff member the caller may manage, and
gives everyone else the same refusal whether or not the id exists.

**Incident 2026-12-14 ([CODE_AUDIT A109](../../planning/CODE_AUDIT.md)).** Before `carehub_20270314_staff_reactivation`
the guard called `staff_email_conflict()` directly, so every Activate since C21 failed with "permission denied" (shown
as "Could not update status. Please try again."). A Mekron Pharmacy Limited staff member deactivated by an accidental tap
was reactivated directly in the database the same day, after the same conflict check (none), with a `staff.reactivated`
row in `audit_log`. No other staff member anywhere was inactive. At 16:53 UTC the same person was deactivated again
by one tap: the confirmation step reached production only at 17:11 (Vercel deploy of `0088b24`), and Activate was
refused again until the fix was applied. After it was, they were reactivated at the owner's request through
`guard_staff_writes` itself (the Activate path, every rule checked), with a second `staff.reactivated` audit row.

**Status of `carehub_20270314_staff_reactivation`: applied 2026-12-14** (version 20261214173050) and probed live; the
result is in the migration's Status line. Activate works in the app again.

## Removal (`remove_staff_member`, carehub_20261219)

The Staff page's **Remove** (or **Revoke** for an unanswered invitation) calls `remove_staff_member(staff_id)`. A direct
DELETE is refused.

**Who may remove:**
- The Owner and platform admins.
- Staff whose role grants "Manage staff".
- Only the Owner may remove someone who manages staff.
- Nobody may remove themselves.

| Data | What happens |
|---|---|
| Staff record | Deleted |
| Login | Deleted when it was created for this membership and nothing else uses it. A personal CareFind account (wallet, posts, orders, etc.) is kept but has no access to the business |
| Notifications, activity viewer and default-viewer entries, order watching, territory assignments, CareFind profile claims, rep customers, colleagues and entries | Deleted |
| Sales, payments, till shifts, orders, internal messages, field reports, comments and reactions, directory suggestions, ADR notification log | Kept and unlinked; they already store the person's name |
| Warehouse manager slot | Emptied |
| Attendance check-ins | Kept, with the name stored in `staff_checkins.staff_name`. They still appear in the Owner's Activity feed |
| `audit_log` | One `staff.removed` row: who removed whom, and whether the login was deleted |

Append-only ledgers (`sale_payments`, `staff_checkins`) and the directory-suggestion guard accept exactly one change
from server code: clearing the removed person's link, with every other column unchanged. Browser users still cannot
edit them.

Auth-user ids recorded on audit, stock and attendance rows (`audit_log.actor_id`, `stock_movements.actor_id`,
`sale_payments.received_by`, `staff_checkins.user_id`) are kept as they are. They are history, not membership.

## Employee records in Human Resources (A139, 2026-12-18)

A staff row is a login. Employment (job, leave, pay, attendance) lives in HR's `employees`, linked by
`employees.staff_id`. The Staff page now shows that link without changing how joining, Deactivate or Remove work:
- **Each card**, for roles that may read employee records, shows "Employee record:" with the linked job title and
  status, or "No employee record". It also warns when HR recorded an exit while the login is still active, and when
  the login is deactivated while HR still employs them. "Open in HR" and "Add to HR" link to HR. Owner-level logins
  are not asked for a record.
- **Add Staff Member**, for the owner, has "Add them to Human Resources too", on by default. After the invitation,
  the employee form opens, filled in and linked to the new login.
- **Links from HR.**
  - `?invite=<employee id>` opens Add Staff Member filled in from an employee who has no login. The invitation is
    linked to that record once it is sent.
  - `?deactivate=<staff id>` opens the usual Deactivate confirmation, with DEACTIVATE typed.
  - Both work for the owner only.
- **Remove and Revoke** say the employee record stays in HR, without a login. **Deactivate** says the employee record
  is not changed, so an exit is recorded in HR.

The rules and their security implications are in [HR-and-Attendance.md](HR-and-Attendance.md), §8 "Staff, HR and
Attendance together". Tests: `src/modules/staff/Staff.hr.test.jsx`.

## Status

**Applied to production 2026-10-28** (run from the SQL editor, recorded as `carehub_20261219_staff_offboarding_and_scope`).
Verified the same day:
- every object exists, and only `authenticated` may run `remove_staff_member`;
- direct deletes are refused, and the invitation records `owns_login`;
- 3 of the 4 existing staff logins are marked CareHub-owned; the pre-existing personal account is not;
- the Activity feed is patched.

## Existing data (2026-10-28)

- Three inactive staff records whose emails later became other businesses' owner logins were removed on 2026-10-28
  through `remove_staff_member`, acting as each business's owner. Each removal has a `staff.removed` audit row, and no
  staff email is a business login any more.
- One active staff member (no login) belongs to a business with a branch. After this change they can reach only
  their own business.

## Test plan

- PGlite `apps/carefind/src/test/plan-enforcement/staffOffboarding.db.test.js` (12 tests). It covers:
  - authorisation (outsiders, plain staff, yourself, staff admins vs managers);
  - complete removal, record by record;
  - logins: a minted one is deleted, a personal one is kept;
  - the ledgers still refuse other changes;
  - the Activity feed name;
  - branch scope, case-insensitive uniqueness, the business-email guard and reactivation.
- The same file, since 2026-12-14 (A109), with the C21 grants exactly as live (`staff_email_conflict` closed to
  `authenticated`; the default PUBLIC grant is what hid the defect). 18 tests. It adds:
  - the defect itself: before `carehub_20270314`, the Owner's Activate fails with "permission denied for function
    staff_email_conflict";
  - the Owner reactivates and the person reaches the business again; a staff manager deactivates and reactivates;
  - plain staff, outsiders and the person themselves still cannot; an invitation still cannot be activated by hand;
  - `staff_email_conflict` stays closed; `staff_reactivation_conflict` answers the Owner and staff managers only, and
    refuses outsiders, plain staff, unknown ids and anon alike.
  - Mutations: the old direct call fails 3 tests; dropping the permission check fails 1.
- CareHub `src/modules/staff/Staff.status.test.jsx` (7 tests): Deactivate and Activate confirmations, the database's
  refusal shown and logged, only the Owner sees the buttons. `Staff.remove.test.jsx`: Remove needs REMOVE typed.
- Live probe, run 2026-12-14 after applying (rolled back, on a QA business whose plan is active; a business with an
  expired plan cannot take the probe's staff rows): as its Owner, deactivate and reactivate a staff row (succeeds);
  reactivate a row whose email is a business login (refused with the business-login message); call
  `staff_reactivation_conflict` as another business's owner, with that row and with an unknown id (same refusal); call
  `staff_email_conflict` as `authenticated` and the helper as `anon` (permission denied). All passed.
- Unit: `src/modules/staff/repositories/index.test.js` and `src/modules/staff/Staff.remove.test.jsx` (remove, revoke,
  refusal shown in plain words).
- Manual, after applying the migration:
  1. Invite a test staff member, accept, record a sale, then Remove them. The sale stays under their name, and they
     can no longer sign in.
  2. As a staff member of a business with branches, confirm the branches' data is not visible.

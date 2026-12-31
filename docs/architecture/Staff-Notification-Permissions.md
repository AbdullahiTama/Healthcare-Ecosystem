# Staff Notification Permissions

Owner review 2026-12-01, item 3: the business owner or an administrator decides which staff members may see the
business's notifications; staff see only what they were authorised to; changes take effect promptly.

Migration `carehub_20270225_staff_notification_access`: **applied 2026-12-01** (version 20261201225342) and probed live
(see the migration header). The app also works without it (it falls back to the earlier reads).

## 1. How notifications worked (read live 2026-12-01)

`staff_notifications` holds two kinds of row:

| Kind | Who it is for | Examples (live counts) |
|---|---|---|
| **Business** (`is_owner = true`) | the business | stock alerts (≈1,100), shop orders and payments, ADR cases, appointments, CareFind leads |
| **Personal** (`staff_id` set) | one staff member | comments on their activity, a stock alert they raised as an owner-level staff member, ADR routing addressed to them |

One `FOR ALL` policy let a business row be read only through the business's own email, and a personal row only by
its staff member. The owner had no way to share the business's notifications with anyone, and opening that policy to
staff would also have opened UPDATE and DELETE. There is one `read_at` per row, so a staff member marking a shared
row read would have cleared it for the owner too.

## 2. What changes

### Categories

The bell's tabs and the permissions share one mapping (`lib/notificationCategories.js`), mirrored in SQL by
`notification_category()`; `notificationCategories.test.js` reads the migration and fails if the two differ.

| Category | Kinds |
|---|---|
| Appointments | `booking_created`, `booking_confirmed`, `booking_paid`, `booking_completed`, `booking_interest` |
| Inventory | `low_stock`, `out_of_stock`, `sales_velocity`, `stock_transfer_sent`, `stock_transfer_short`, `external_transfer_received` |
| Expiring Products | `product_expiring_soon`, `product_expired` |
| **Orders & Payments** (new) | `shop_order`, `shop_order_paid`, `shop_order_status` |
| **Safety Reports** (new) | `adr_case_routed`, `adr_routing_review_needed` |
| CareFind Social | `contact_lead`, `review_created`, `facility_review` |
| General | everything else, including kinds added later |

Orders and ADR cases were in General. They are separate so an owner can share stock alerts with a pharmacist without
also sharing payments or adverse-reaction reports. Three kinds that fell into General by mistake now have their
category (`booking_completed`, `booking_interest`, `facility_review`).

### Grants

- `staff_notification_access (staff_id, business_id, categories[])`: per staff member, the categories of business
  notifications they may see. **No row means none**, which is what every staff member has today: nothing widens until
  someone grants it.
- Set only through `set_staff_notification_access(staff, categories)`, with the rules of staff edits
  (`guard_staff_writes`, `remove_staff_member`):
  - the caller manages staff for the business (`can_manage_staff_as`: the owner level, or an active staff member whose
    role has "Manage staff");
  - nobody changes their own access;
  - only the owner level changes the access of someone whose role manages staff;
  - unknown categories are refused; categories are stored unique and sorted.
- Every change writes one `audit_log` row (`staff.notification_access_changed`, the categories before and after).
  A save that changes nothing writes none.
- Readable by the staff member and by whoever manages staff; removed with the staff member (cascade).

### Reading

- **Policy on `staff_notifications`:** the `FOR ALL` policy is split. SELECT keeps the earlier condition **or** lets
  an active staff member read a business row whose category they were granted (`can_view_business_notification`).
  INSERT, UPDATE and DELETE keep exactly the earlier condition: a granted staff member can read business rows but
  never edit, delete or mark them read for the owner.
- **`my_notifications(business, limit)`:** the caller's notifications with `scope` (`personal` / `business`) and their
  own read state. The owner gets the business rows; a staff member gets their personal rows plus the business rows of
  their categories.
- **`mark_notifications_read(business, ids | null)`:** the owner marks `read_at`; a staff member marks their personal
  rows' `read_at` and records their own mark on business rows (`staff_notification_reads`), so the owner's badge is
  untouched.

### When a change takes effect

The policy is evaluated on every read, so a grant or a revocation applies to the staff member's next read: opening
the panel after the tab was hidden, a page load, or the next live notification (Realtime evaluates the same SELECT
policy for each subscriber, so a revoked category stops arriving live). An open panel keeps what it already shows
until then.

### Screens

- **Staff page:** each card says what the person sees ("Personal notifications only", "Business notifications:
  Inventory, Orders & Payments", "All business notifications"). **Notifications** opens a dialog: an "All
  business notifications" checkbox (mixed when some are chosen), one checkbox per category with what it covers, a count,
  Save. Shown to the Owner and to roles with "Manage staff", never for your own card. The database's refusal is shown
  as worded. Until the migration is applied the button is disabled with an explanation; a failed load offers Try again.
- **Notification bell:** reads `my_notifications`; business notifications shown to staff carry a **Business** tag; two
  new tabs; a business row arriving live for a staff member makes the bell read the list again (the database decides
  whether it is visible). The bell now shows Loading and a failed load with Try again; before, a failure showed
  "Nothing yet".

## 3. Security

- Widens **reading only**, by an explicit grant from the owner level or a staff manager, per person and category, and
  only within the staff member's own business (`current_business_ids` gives staff exactly one business, never its
  branches). An inactive staff member's grant has no effect.
- Writes are not widened. Every grant change is audited (append-only `audit_log`).
- New functions are `SECURITY DEFINER` with a pinned `search_path`, answer only for the caller (`auth.email()`), and are
  executable by `authenticated` only.
- Grant drift closed in the same migration: `anon` loses every privilege on `staff_notifications` (RLS already denied
  it every row) and `authenticated` loses `TRUNCATE`, `REFERENCES`, `TRIGGER` (TRUNCATE is not subject to RLS; not
  reachable through PostgREST).
- The migration refuses to run if `staff_notifications` has a policy it does not know, and asserts the end state
  (four policies, none `FOR ALL`, RLS on).

## 4. Release order

1. Deploy the app. Before the migration it falls back to the earlier reads (`isMissingObject`): everyone sees exactly
   what they saw before, and the Staff page says the setting becomes available after the database update.
2. With owner approval, apply `carehub_20270225`. Probe: as a staff member with no grant, `select count(*) from
   staff_notifications where is_owner` is 0; after granting Inventory, only those kinds; their mark leaves the
   owner's unread; TRUNCATE refused; anon refused.

Rollback is in the migration header.

## 5. Tests

| File | What |
|---|---|
| `apps/carefind/src/test/staff-notifications/staffNotificationAccess.db.test.js` (PGlite, 18) | Before: staff cannot read business rows. After: nothing widens without a grant; a granted category becomes readable and only that one; revoking applies on the next read; no update, delete or forged insert; the staff member's read mark leaves the owner's unread; the owner's mark uses `read_at`; a staff manager can grant, not for themselves, not for another staff manager (the owner can); staff without the permission, another business and anon refused; direct writes refused; unknown category refused; categories unique and sorted; audited with before/after, not on an unchanged save; who can read a grant; another business out of reach; inactive staff; removal cascades; anon and TRUNCATE; idempotent; refuses over an unknown policy |
| `apps/carehub/src/lib/notificationCategories.test.js` | Six categories with labels and descriptions; new and corrected kinds; **SQL and app mappings identical** |
| `apps/carehub/src/modules/notifications/repositories/index.test.js` | `my_notifications`, `mark_notifications_read`, the fallbacks before the migration, other errors not hidden, access read and save |
| `apps/carehub/src/components/layout/__tests__/NotificationBell.test.jsx` | Business tag on shared rows only; new tabs; failed load with Try again; a live business row re-reads the list |
| `apps/carehub/src/modules/staff/Staff.notifications.test.jsx` | Card summaries; granting saves and updates the card; All / none; a refusal shown in the dialog; staff managers see only this control and never for themselves; no control for others; before the migration; failed load with retry |

## 6. Manual check (after the migration)

1. As the Owner, Staff › a cashier › Notifications: tick Inventory, Save. The card says so.
2. Sign in as the cashier: the bell lists the low-stock and expiry alerts with a Business tag, not orders or ADR cases.
   Open one: it is read for the cashier; the Owner's bell still shows it unread.
3. As the Owner, untick it. The cashier opens the bell again: the business alerts are gone.
4. As a staff member whose role has Manage staff: the Notifications button appears on others' cards, not on your own;
   changing another staff manager's access is refused with "Only the business owner…".
5. Phone width: the dialog's checkboxes and descriptions wrap; nothing scrolls sideways.

## Inventory and Expiring Products (carehub_20270458)

They were one category. The database now puts each kind in its own (`notification_category`), so existing notifications moved
without being rewritten and kept their read state. Staff who had Inventory were given Expiring Products too.

- `my_notification_feed(business, category, limit, offset)`: one tab of the bell, 50 at a time ("Show older").
- `my_notification_counts(business)`: unread per category over all the caller's notifications, not only the latest 50.
- `mark_notification_category_read(business, category)`: "Mark Expiring Products as read" leaves Inventory alone.
- Repeats: a stock or expiry alert that repeats one sent the same day (Lagos), word for word, is not stored. The dashboard's
  once-a-day rule is kept per browser, so each device used to send its own copy.
- Expiry alerts still start 60 days before the date (`EXPIRY_SOON_DAYS`).

Applied 2026-12-31. Without the migration the bell shows both tabs, sorted from the latest 50, and access to Inventory includes expiry.

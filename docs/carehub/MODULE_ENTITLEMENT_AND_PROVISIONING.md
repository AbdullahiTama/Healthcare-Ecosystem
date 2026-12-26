# Module entitlement and provisioning

## The report and its cause

Healthdictive (an active "Other Healthcare" business) had neither Appointments nor Clinical Care. The registry gave the
type `other` neither module, so **every** Other Healthcare business was affected; nothing was wrong with the account. The
fix is in the registry. There is no reference to Healthdictive in the code.

## One resolver

`resolveModules({ brand, role, customRoles, context })` in `apps/carehub/src/lib/permissions.js` answers "which modules may
this person open?". It is an intersection:

| Input | Rule |
|---|---|
| Business type | `MODULES[id].types`. `businessTypeOf(brand)` reads it; known spellings are mapped by `BUSINESS_TYPE_ALIASES` |
| Account status | anything but `active` opens nothing, for the owner too |
| Plan | a module may name `plans`. None does today: every plan includes every module of the type, and plans differ by limits on staff, locations and products (`lib/planLimits.js`) |
| Role | preset, or the business's own role from `roles.permissions.nav`. The owner has every module of the type |
| Database | hospitals and laboratories: `hospital_my_access` (service switched on, role) through `context.hospitalAccess` |

The sidebar, the sidebar search, the route guards and the Reports tabs all use it, so a listed module opens and a typed
address of an unlisted one is sent to the person's landing page.

**An unknown or missing type** gets only the modules every type shares. Eight screens used to assume `skincare` when the type
was missing; none does now, and sign-up no longer falls back to it.

## What changed for each type

| Type | Added |
|---|---|
| Other Healthcare | Appointments; Clinical Care (the pharmacy workspace); preset roles Doctor and Therapist |
| Laboratory | Appointments |
| Hospital | Appointments in the menu: the hospital's existing appointment book, for reception, triage or doctor access |

## Provisioning

Modules are derived from the type on every load; nothing is stored per business. A new business has its modules when it is
approved and an existing one has them on the next load, with no backfill. The device's saved account is re-read from the
database at load, and again when the person returns to an open tab (`useAccountRefresh`): a changed type, plan, status or role
takes effect without signing out.

## Security

- Showing a module never grants data. RLS decides every read and write.
- `carehub_20270433_clinical_access_other_healthcare` **narrows** access: today any member of an Other Healthcare business can
  read clinical records through the API; after it, only the owner and roles whose menu includes Clinical Care can.
  Drafted and tested on PGlite, **not applied**. Apply it with this release.

## Tests

`src/lib/__tests__/moduleResolution.test.js`, `permissions.test.js`, `permissions.hospital.test.js`,
`src/pages/dashboard/__tests__/useAccountRefresh.test.js`, `BusinessDashboard*.test.jsx`,
`src/components/layout/__tests__/ModuleSearch.test.jsx`; database:
`apps/carefind/src/test/clinical-care/pharmacyClinicalAccess.db.test.js`.

## Sidebar search

The search button sits beside Notifications (at the top of the tablet rail). It filters the resolved list, so it cannot reveal a
module the person lacks. Arrow keys and Enter choose; Escape or the close button puts the menu back as it was.

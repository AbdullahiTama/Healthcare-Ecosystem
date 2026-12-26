# Business Types and the Module Registry

**Status:** current as of 2026-12-26. The resolver, provisioning and account status are described in
[docs/carehub/MODULE_ENTITLEMENT_AND_PROVISIONING.md](../carehub/MODULE_ENTITLEMENT_AND_PROVISIONING.md).

## The single source of truth

`apps/carehub/src/lib/permissions.js` owns the module registry. Every surface that lists modules — the sidebar (`components/layout/Sidebar.jsx`), route guards (`pages/dashboard/BusinessDashboard.jsx`), the Roles & Permissions editor (`modules/staff/Staff.jsx`), the Reports Hub tabs, and the consultation shortcut in `modules/clients/Clients.jsx` — derives from it. No surface hardcodes a business-type list.

Flow: **Business Type → `MODULES` registry → available modules (`getModulesForType`) → role editor / nav / route guards**.

## The two taxonomies

CareHub carries two business-type taxonomies at once:

1. **Legacy types** on rows created before the Sep 2026 Register redesign:
   `skincare, pharmacy, dental, optical, wellness, hospital, manufacturer_importer, wholesale`.
2. **Signup taxonomy** in `src/config/constants.js` (`BUSINESS_TYPES`, the Register wizard and landing-page list):
   `pharmacy, hospital, clinic, laboratory, aesthetic, spa, cosmetics, haircare, manufacturer_importer, wholesale, other`.
   `manufacturer_importer` was dropped in the Sep 2026 redesign and restored on 2026-11-07 (owner's decision): importers
   choose an operating model on the form (see Importer-Operating-Models.md). `wholesale` was restored the same day; it
   gets the enterprise modules but no operating-model choice.

Both must resolve in the registry. `getModulesForType` / `rolesForType` map known spellings to their type (`BUSINESS_TYPE_ALIASES`) and resolve any value the registry doesn't know (a typo, an empty string, `null`, a future addition) to the universal set only: never an empty app, and never another vertical's modules.

## What each signup type gets

Universal set (the `ALL_TYPES` gate, 18 modules):
`overview, dashboard, pos, inventory, mastercatalog, clients, expenses, debts, purchases, demand, carefind, locations, staff, wallet, reports, adr-reports, ecommerce, settings`.

| type | adds | clients label | ADR presentation | preset roles offered |
|---|---|---|---|---|
| clinic | appointments, consultations | Patients | hospital | Owner, Manager, Receptionist, Doctor, Cashier |
| laboratory | lab (only clinical module), appointments | Clients | hospital | Owner, Manager, Lab Technician, Cashier |
| aesthetic | appointments, consultations | Clients | skincare (Adverse Cosmetic Event) | Owner, Manager, Therapist, Receptionist, Cashier |
| spa | appointments, consultations | Clients | skincare | Owner, Manager, Therapist, Receptionist, Cashier |
| haircare | appointments, consultations | Clients | skincare | Owner, Manager, Therapist, Receptionist, Cashier |
| cosmetics | — | Clients | skincare | Owner, Manager, Receptionist, Cashier |
| manufacturer_importer | the enterprise set, representatives (owner and ledger roles), my company account (representatives) | Clients | industry (with PV Tracker) | none (custom role names) |
| wholesale | the enterprise set (no representatives pages) | Clients | industry (with PV Tracker) | none (custom role names) |
| other | appointments, Clinical Care | Clients | community_pharmacy (fallback) | Owner, Manager, Doctor, Therapist, Receptionist, Cashier |

These follow the product notes in `src/pages/landing/data/businessTypes.js` (which are written against this registry). Clinical modules (`reception, triage, doctor, rx_inbox, lab, imaging`) stay with `hospital` — plus `lab` for stand-alone laboratories. Enterprise modules (`activity, discovery, orders, warehouses, stock, territories, messages, pv-tracker`) stay with `manufacturer_importer` / `wholesale`.

Ordering: `clinic` has its own `NAV_ORDER` list (appointment book and consultations lead); `laboratory` reuses the hospital ordering (only the lab bench passes its gate from the clinical block).

## Wallet policy

Unchanged by the taxonomy work:

- `wallet` is in the universal set, so **every owner of every business type** sees Wallet in the nav. RLS (`business_id IN current_business_ids()`) is authoritative.
- The wallet row is **created by the first credit**, not at signup — a business without one simply reads zero. (Verified 2026-10-19: **3 of 28** production businesses have a row; the missing 25 are benign.)
- No staff preset (any business type) includes Wallet in its nav. A **custom role** (Staff → Roles → New Role) can tick **Wallet**; `getPerms` resolves the custom role by name, so the tick adds the nav item and passes the route guard.

**Resolved 2026-10-19 (was: known gap, decision owed).** The Wallet *page* now accepts a granted non-owner **read-only**: `Wallet.jsx` takes `perms`, and any role whose nav includes `wallet` (the same predicate the route guard uses) sees balances, transactions, withdrawal history and CSV export, with Withdraw, Top Up and both dialogs owner-only — matching the server, where `initiate-business-withdrawal` already authorises only the verified owner (then withdrawal PIN + emailed OTP); RLS already allowed staff to read their business's wallet rows. A role without the tick still gets the "restricted to the business Owner" screen. Pinned by `Wallet.test.jsx` ("a custom role granted the Wallet module sees it read-only"). Follow-up 6 in `docs/superpowers/plans/2026-10-18-business-type-taxonomy-registry.md` — closed.

## ADR presentation mapping

The ADR module type (`community_pharmacy | hospital | industry | skincare`) is presentation only — RLS remains the access control. There is exactly **one** business-type map:

- `src/modules/adr/repositories/index.js` → `getModuleTypeFromBusinessType(businessType)`
- `AdrNav.js` and `formEngine.getModuleType` consume it (re-exported by `adr/services.js`); `validation.js` resolves through the same chain. Do not add parallel maps.

## Adding a business type

Checklist:

1. `src/config/constants.js` — add to `BUSINESS_TYPES` (id, name, icon).
2. `src/lib/permissions.js` — add the id to `ALL_TYPES`, plus any specialty gate in the `MODULES` table (`RETAIL_TYPES` = appointments, `CONSULT_TYPES` = consultations, etc.).
3. Ordering — reuse `default` / `hospital` / `enterprise`, or add a `NAV_ORDER` list + `familyOf` branch if it needs its own.
4. `labelByType` if a module presents differently (e.g. `clients` → `Patients`).
5. `ROLES_FOR_TYPE` — preset roles whose nav the type's modules can actually show (a neutralised role is worse than no role).
   **Clinical modules are also enforced by the database** (`hospital_clinical_modules`, carehub_20270124_hospital_access): it mirrors
   which business types have `reception`/`triage`/`doctor`/`rx_inbox`/`lab`/`imaging` and which preset role has which. Changing a
   clinical module's `types`, or a preset role's clinical `nav`, needs the same change there in a migration, or the screen and
   the database disagree (see [Hospital-Phase-0.md](Hospital-Phase-0.md) §2). Since Phase 1 the presets live in
   `hospital_role_nav` (carehub_20270208), `hospital-setup` is a hospital-only module decided by `hospital_can_configure`,
   and `src/lib/__tests__/permissions.hospital.test.js` fails if the JS and SQL presets differ. At runtime the menu also
   follows the database's own answer (`hospital_my_access` → `getNavItems` context `hospitalAccess`): see
   [Hospital-Phase-1-Foundation.md](Hospital-Phase-1-Foundation.md). `patient-records` (Patient Records) is access-ruled
   (`hospital-clinical`), not role-granted: it shows at hospitals to anyone with a clinical module, and each part of the
   record follows the modules that may read it ([Hospital-Patient-and-Encounter-Foundation.md](Hospital-Patient-and-Encounter-Foundation.md)).
6. ADR — add it to `getModuleTypeFromBusinessType` only.
7. Tests — the `signup taxonomy (config/constants.js BUSINESS_TYPES)` block in `src/lib/__tests__/permissions.test.js` iterates `BUSINESS_TYPES` directly, so a new type is automatically held to: non-empty owner nav, wallet reachable, no clinical/enterprise leaks (`manufacturer_importer` and `wholesale` are the sign-up types allowed the enterprise set; both are still held to no clinical modules).

## Test map

| what | where |
|---|---|
| registry gates, consultation/appointment families, unknown-type normalisation, roles per type, ordering | `src/lib/__tests__/permissions.test.js` |
| ADR nav per business type | `src/modules/adr/AdrNav.test.js` |
| ADR presentation map | `src/modules/adr/repositories/index.test.js` |
| e-commerce segment per type (all signup types → retail) | `src/lib/__tests__/ecommerceSegments.test.js` |

## Related

- `Hospital-Model-Current-State-and-Gap-Analysis.md`: the registry is the only enforcement of the Hospital Model
  boundary today (the database does not check business type for clinical tables); see its §3.1 and CODE_AUDIT A35.

- `src/pages/landing/data/businessTypes.js` — per-type product notes (the claims this registry backs).
- `src/lib/roleTemplates.js` — New Role templates for pharmacy / hospital / enterprise (clinic, laboratory and beauty template sets are a follow-up content pass).
- `docs/superpowers/plans/2026-10-18-business-type-taxonomy-registry.md` — the plan and decision record for this reconciliation.

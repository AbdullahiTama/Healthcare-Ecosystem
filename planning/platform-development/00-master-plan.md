# Platform Development Update: Master Plan

Business websites (Part A), staff attendance (Part B) and Human Resource Management (Part C).

Status: **PLAN — awaiting owner approval. Nothing is built.** Written 2026-12-12 against branch
`claude/friendly-rubin-yycnz6`, after reading the README, `docs/PROJECT_OVERVIEW.md`, `planning/CODE_AUDIT.md` and the
existing code listed in section 2. `planning/ROADMAP.md` does not exist yet (owner-maintained); this plan does not
replace it.

Source requirement: "CareHub | Platform Development Update: Additional CareHub Requirements" (Parts A, B, C, sections
1–15).

---

## 1. Principles that shape every decision below

1. **Extend, never fork.** Each part builds on a system that already exists and works in production:
   the Online Store (`ecommerce_products`, `shop_orders`, the settlement engine), check-ins (`staff_checkins`), and
   staff and roles (`staff`, `roles`, `current_business_ids()`). No parallel catalogue, order table, wallet or
   attendance log is created.
2. **The database is the gate.** As everywhere else in CareHub: RLS on every new table, sensitive writes through
   `SECURITY DEFINER` functions with client write grants revoked, append-only ledgers guarded by triggers, and the
   UI only explaining the rules.
3. **Money stays server-authoritative.** Website payments go through the one settlement path
   (`payment_intent` → `settle_payment_intent()` → `_settle_shop_order`). No new money code path.
4. **Ship in small, independently releasable phases**, each with its own migration (PGlite-tested before it is
   applied), architecture note, test plan and rollback.
5. **Sensitive HR data is restricted by default.** Compensation, payroll, disciplinary and sickness details are
   readable only by roles that are explicitly granted them, and every read of the most sensitive records is audited.

---

## 2. What exists today (and what each part reuses)

| Area | Existing implementation | Reused for |
|---|---|---|
| Product catalogue | `products` (inventory, stock through the stock ledger) | Single product record for every channel |
| Online Store listing | `ecommerce_products` (one row per product: description, category, `ecommerce_price_kobo`, `status`, restrictions), `ecommerce_product_images` (bucket `ecommerce-images`), `ecommerce_applications` (approval + terms), CareHub `modules/ecommerce` (`Ecommerce.jsx`, repository with `mergeInventoryStatus`) | The listing the website shows; the place the channel control lives |
| Public catalogue read | CareFind `modules/shop/shopRepository.js`, public RLS: `status = 'Active'`, approved vendor, in stock, not restricted | Same rows, filtered by channel |
| Orders | `shop_orders`, `shop_order_items`, `shop_order_status_history`, `create_shop_order(...)`, `update_shop_order_status`, tracking, returns, quotes, expiry of unpaid orders; vendor view in `Ecommerce.jsx` / `shopVendorRepository.js` | Website orders, with a recorded channel |
| Payments | `initiate-shop-payment`, `verify-shop-payment`, Paystack webhook → `settle_payment_intent()` → `_settle_shop_order`; credits `subtotal − commission` to `business_wallets.held_balance`, released after the return window; refund engine; reconciliation (`Settlement-Engine.md`, `Payment-Security-Matrix.md`) | Website checkout, unchanged |
| Promotions, reviews | `shop_promo_codes`, CareFind business and product reviews | Website promotions and testimonials |
| Customer accounts | CareFind accounts (Supabase Auth), order pages `/orders/:id` | Website customer accounts and order history |
| Appointments | CareHub appointments, CareFind booking (`booking_enabled`, `booking_interest`) | Website appointment requests (blocked by audit A108, see risks) |
| Staff & roles | `staff` (one email = one business), `roles` per business with permission switches mirrored by `lib/permissions.js`; DB checks `is_business_owner()`, `is_business_manager()`, `can_edit_stock()`, `can_add_products()` | Employees, managers, HR roles |
| Branches | Branches are `businesses` rows with `parent_business_id`; owners see their tree via `current_business_ids()`; staff see only their own branch | Multi-branch HR and attendance scope |
| Attendance | `staff_checkins` (append-only; `workday_checkin` / `workday_checkout` / `location_capture`; location with accuracy; failure reasons), `record_checkin()`, `manager_checkin_overview()` (audited), `location_access_log`; CareHub `modules/checkins`; privacy note `CareHub-Location-and-Privacy.md` | Clock events (extended, not replaced) |
| Hospital structure | `hospital_units` (department / unit / ward …, hospital-only) | Optional link from HR departments |
| Audit, exports, notifications | `audit_log` (append-only), `record_export_audit` / `lib/auditedExport.js`, `shared-notifications`, staff notification categories (`Staff-Notification-Permissions.md`), email outbox | Every new module |

---

## 3. Architecture overview

```
                        ┌──────────────── one Supabase project (RLS, SECURITY DEFINER, audit) ────────────────┐
 CareHub (apps/carehub) │  products ─ ecommerce_products (+ channel flags) ─ shop_orders (+ channel)          │
  Online Store screen   │  business_websites ─ website_versions (draft/published)                              │
  Website builder       │  staff ─ employees ─ departments ─ employment_events ─ compensation / payroll         │
  Attendance, HR        │  staff_checkins (raw clock events) ─ shifts ─ attendance_days ─ corrections           │
                        │  leave_types ─ leave_ledger ─ leave_requests                                         │
                        └──────────────────────────────────────────────────────────────────────────────────────┘
 CareFind (apps/carefind)   public website renderer by host (hosted address or own domain), cart, checkout, accounts
 CareHub on manage.<own domain>  the same dashboard, white-labelled by host (Option 2)
 business_domains            own domains per business: public site + dashboard, verified, provisioned through the host's API
 packages/shared-storefront  NEW: website templates + section components, used by CareHub preview AND CareFind render
 Paystack ── webhook ──▶ settle_payment_intent()  (unchanged)
 Attendance terminals ──▶ CareHub /api/attendance-terminal (signed, idempotent)  ──▶ record_terminal_clock_event()
```

Key architectural choices (each argued in its part):

- **Website rendering lives in CareFind**, because CareFind already has the public shop, cart, checkout, customer
  accounts, payment handlers, SEO tooling and Paystack callback pages. CareHub hosts the builder and admin.
- **Templates are a shared package** (`packages/shared-storefront`, same pattern as `shared-marketplace`), so the
  CareHub preview and the public site render from the same code. Both apps send `X-Frame-Options: DENY`, so the
  preview cannot iframe CareFind; it renders the shared components directly.
- **Website configuration is data, not code**: a template key plus validated JSON (theme tokens, sections), stored
  as draft and published versions. No business-supplied HTML, CSS or scripts are ever rendered.
- **Attendance is computed in the database** (one authoritative calculation, used by screens, exports and payroll),
  not in the browser.
- **HR is ledger-shaped where history matters**: employment events and leave balances are append-only entries with
  effective dates; current state is derived, like the stock ledger.

---

## 4. Part A: Online Store and personal business websites

### A.0 The two website options (owner clarification, 2026-12-12)

When a business is onboarded it chooses how it wants to be online. Confirmed with the owner:

| | **Option 1: Personal website** | **Option 2: Own-domain website** |
|---|---|---|
| Public address | Hosted by CareHub: `<business>.<hosted sites domain>` (D2) | The business's own domain, e.g. `www.mypharmacy.com` |
| Features | Shop, ordering, payments, wallet, appointments, enquiries, promotions, reviews, customer accounts | **Exactly the same features** |
| Design | Industry templates with branding (logo, colours, banners, content, sections) | The same templates with **more freedom**: extra pages, layout variants, fonts, freer colours (contrast-checked), navigation menu, CareHub branding removed |
| Where the business manages everything | Its CareHub account at `app.carefindhub.com` | **On its own domain**: the full CareHub dashboard at `manage.mypharmacy.com`, showing the business's name, logo and colours; staff sign in there. `app.carefindhub.com` keeps working for the same accounts |
| Domain | None needed | **Either** the business brings a domain it owns, **or** buys one through CareHub |
| Catalogue, orders, payments, wallet, staff, HR | The one CareHub record | The same one CareHub record |

Rules that follow from this:

1. **One product, two presentations.** Both options run on the same code, database, catalogue, order table,
   settlement engine and wallet. Option 2 = Option 1 + a custom domain + advanced customisation + a white-label
   dashboard. Nothing is built twice; a feature added for one is available to both.
2. **Every website always has its hosted address.** An own-domain business is live on its hosted address at once,
   while DNS is set up, and the hosted address redirects to the custom domain once that is verified (one canonical
   address for search engines).
3. **The choice can be changed later**: "Decide later", Option 1 → Option 2 (upgrade, nothing re-uploaded, orders
   and history kept) and Option 2 → Option 1 (domain detached, hosted address becomes canonical again).
4. **Onboarding:** the existing registration flow (`register-business`, onboarding screens) gains one step,
   "Your website": *Personal website*, *My own domain* (then *I have a domain* / *Buy a domain*), or *Decide later*.
   The step records the choice and creates the draft website; it never blocks registration.

#### How the own-domain option is served

```
www.mypharmacy.com     ──▶ CareFind Vercel project ── host → business_domains → render that business's website
mypharmacy.com         ──▶ redirect to www (or the reverse, per business)
manage.mypharmacy.com  ──▶ CareHub Vercel project  ── host → business_domains → white-label CareHub dashboard
```

- **Why `manage.` and not `/manage`:** a domain can be attached to only one Vercel project, and the public site and
  the dashboard are two projects. A separate subdomain also gives the staff dashboard its own browser origin, so a
  problem on the public site (for example injected content) cannot reach a signed-in staff session. `/manage` on the
  public site simply redirects to `manage.`.
- **`business_domains`** (new): `domain`, `business_id`, `purpose` (`public_site` / `dashboard`), `source`
  (`brought` / `purchased`), `status` (`pending_dns` → `verifying` → `active` / `failed` / `removed`),
  verification token, hosting-provider ids, `verified_at`, `last_checked_at`. Unique on `domain`. Written only by
  server functions; a public `resolve_site_domain(host)` returns branding and the website id only, never anything
  private.
- **Provisioning (bring your own):** the business enters its domain → the server adds it to the right Vercel
  project through the Vercel API (new server secret, never in the browser) → CareHub shows the exact DNS records to
  create (with guides for common Nigerian and international registrars) → "Check now" plus a scheduled check verify
  it → TLS is issued automatically by the host → status `active` → hosted address starts redirecting.
- **Buying a domain through CareHub:** search and price, the business pays through the existing Paystack flow (new
  intent purpose `domain_purchase` handled by the settlement engine, so a paid domain is bought exactly once and a
  failed purchase is refunded), then the domain is registered through a registrar API and provisioned as above.
  Renewal is yearly and charged in advance with reminders. **The domain is registered in the business's name and
  can be transferred out on request**, so the business never loses its address if it leaves (D14). `.ng` / `.com.ng`
  domains need a NiRA-accredited registrar; which registrar is used is a decision (D14).

#### What the white-label dashboard needs (phase A6)

| Need | Design |
|---|---|
| Branding by host | CareHub loads `resolve_site_domain(host)` at start: business name, logo, colours, favicon, and an installable app manifest (staff can install "My Pharmacy" on their phones, which suits attendance clocking) |
| Only that business's people | After sign-in on a dashboard domain, the app and the API router check that the user is the owner or staff of that business (or its branches) and refuse others with a plain message. RLS remains the real data gate; this check stops the domain being used as a general login page |
| Sign-in, invitations, password reset | Supabase Auth must accept each verified `manage.` domain as a redirect URL (added automatically through the Supabase Management API when the domain becomes active, removed when detached). Invitation and reset emails link to the business's dashboard domain instead of the global `CAREHUB_APP_URL` |
| Email sender | Emails still send from CareHub's verified sending domain, with the business name as the display name. Sending from the business's own domain is a later option (needs per-business sender verification) |
| Payments | Paystack callback URLs are allowed only for active `business_domains` and CareHub/CareFind origins (prevents an open redirect). The webhook is unchanged |
| Security headers | Today both apps send `Strict-Transport-Security ... includeSubDomains; preload` on every host. That must not be sent for a business's domain (it would commit all of the business's other subdomains to HTTPS and request browser preload for a domain we do not own). Headers become host-conditional |
| Branding removed, honestly | The dashboard and public site drop CareHub branding, but the customer sign-in, privacy notice and payment pages must still say who processes the data and payments (D13) |
| Plan lapses | Defined behaviour (D15): the public site switches to a contact-only page (no new orders), open orders still complete, and the owner can always reach renewal |


**Current state:** a listing is public on CareFind when `ecommerce_products.status = 'Active'` (plus approved
vendor, stock > 0, not restricted). There is no notion of channel.

**Change:** add two flags to `ecommerce_products`, and keep `status` as the listing's readiness lifecycle:

| Column | Default | Meaning |
|---|---|---|
| `show_on_carefind boolean not null` | `true` (so every listing live today stays live: no behaviour change on deploy) | Listed in the CareFind shop |
| `show_on_website boolean not null` | `false` | Listed on the business's own website |
| `channels_changed_at`, `channels_changed_by` | | Audit of the last change (full history in `audit_log`) |

The four options map exactly: CareFind only (`t,f`), Website only (`f,t`), Both (`t,t`), Neither (`f,f`).
"Neither" keeps the product, its stock and its listing untouched; it is simply not public. A product with no listing
row at all is already internal-only and stays so.

- One control: a single 4-option selector on the product row/drawer in the existing Online Store screen
  (`Ecommerce.jsx`), plus a bulk action. No second setting is created anywhere else.
- Written through `set_listing_channels(listing_id, carefind, website)` (SECURITY DEFINER): checks the caller may
  manage the store (new permission `website.manage` or existing store rights, see section 7), that a public channel
  is only chosen for a listing that passes the existing activation gate (description, category, image, not
  restricted), and writes an audit row. It never touches stock, price or the `products` row.
- Public RLS for CareFind gains `AND show_on_carefind`; the website read gains `AND show_on_website AND the
  business's website is published`.
- Edits propagate automatically because every channel reads the same `products` + `ecommerce_products` +
  `ecommerce_product_images` rows. Nothing is copied.

### A.2 Business website and templates (requirement §2, §5)

**Tables**

| Table | Purpose |
|---|---|
| `business_websites` | One per business (unique `business_id`): `slug` (unique, reserved-word list, immutable after first publish except by a controlled rename with redirect), `template_key`, `status` (`draft` / `published` / `unpublished` / `suspended`), `published_version_id`, `custom_domain` (nullable, later phase), timestamps |
| `website_versions` | Immutable snapshots: `config jsonb` (theme + sections), `created_by`, `created_at`, `published_at`. The draft is the newest unpublished version; publishing points `published_version_id` at a version. Gives preview, rollback and audit for free |
| `website_templates` | Registry rows: key, label, business categories it suits, JSON schema of allowed sections and fields, version. Seeded by migration; code in `shared-storefront` renders each key |
| Storage bucket `website-assets` | Logos and banners; private write scoped by business folder, public read of published assets only; size/MIME limits like `ecommerce-images` |

**Templates (initial set)**, chosen from `businesses.business_type` / `enterprise_type`, overridable:

| Template | Sections emphasised |
|---|---|
| Manufacturers & Importers | Company profile, product range / catalogue, distributor and bulk enquiry, certifications, contact |
| Community Pharmacy | Shop, opening hours, services (consultation, vaccination…), prescription notice, location map |
| Hospital & healthcare facility | Departments and services, doctors (opt-in), appointment request, emergency contact, location |
| Cosmetics & beauty | Visual product grid, collections, promotions, testimonials, social links |
| Generic | Fallback and the base the others extend; new categories are a template row + component, no schema change |

**Configurable content** (validated against the template schema, server-side, in `save_website_draft`): logo, a
palette from a constrained set of design-system tokens (contrast checked so text stays readable), banners,
description, contact details, location (reusing the business's existing address and map fields by default),
opening hours (reusing `businesses.hours`), services, and section order/visibility. Text is plain or limited markup,
sanitised with the existing sanitiser; no raw HTML.

**Lifecycle:** Preview (CareHub renders the draft through `shared-storefront`), Publish (`publish_website`,
permission `website.publish`), Unpublish, Update (new draft → publish). Platform admins can suspend a site (abuse,
plan expiry) from the existing admin console.

**Public address:** the hosted address `<slug>.<hosted sites domain>` (one wildcard domain on the CareFind
project; D2), with `https://carefind.app/s/<slug>` as a path fallback that needs no DNS change. Own domains are
phase A4 (see A.0). The template schema has two levels: the standard set (Option 1) and the advanced set (Option 2:
extra pages built from section blocks, layout variants, font pairs, navigation editing, no CareHub branding). The
level is an entitlement checked on the server in `save_website_draft`, not a separate template system.

**SEO:** server-rendered crawler pages and structured data reuse `docs/architecture/SEO-and-AI-Search-Visibility.md`
tooling (LocalBusiness / Pharmacy / Hospital and Product schema), canonical URLs, a per-site sitemap, `noindex` on
anything unpublished or in preview.

### A.3 Website orders, payments and wallet (requirement §4)

- **Orders:** add `shop_orders.channel text not null default 'carefind' check (channel in ('carefind','website'))`
  and `website_id uuid null`. `create_shop_order` gains an optional `p_channel` (default `'carefind'`, so current
  callers are unchanged) and refuses any item whose listing is not visible on that channel. Everything else (stock
  reservation, price recomputation, delivery rules, quotes, expiry, returns) is the existing function.
- **One order dashboard:** the existing vendor order list in CareHub gains a Channel column and filter
  ("CareFind" / "Website"). No new order screen.
- **Payments:** the website checkout calls the existing `initiate-shop-payment` / `verify-shop-payment` handlers.
  The intent purpose stays `shop_order`; settlement, the held → available release, refunds, fees and withdrawals are
  untouched, so the same wallet and ledger are used and duplicate credits remain impossible (already proven by
  `centralSettlement.db.test.js` and `shopSettlementConcurrency.pg.test.js`).
- **Webhook:** unchanged (one Paystack webhook URL). The redirect callback URL is built from the request host; for
  website hosts it must be validated against an allowlist (CareFind origins, `/s/` paths, published subdomains and
  verified custom domains) to avoid an open redirect.
- **Commission:** whether website orders carry the same commission as CareFind orders is a business decision (D1).
  The settlement code already takes the commission recorded on the order, so either answer needs only
  `create_shop_order` to pick the rate by channel.
- **Reconciliation:** the existing nightly reconciliation covers website orders automatically; the channel is added
  to the admin reconciliation and revenue views so totals can be split by channel.

### A.4 Website features (requirement §5)

| Feature | Built on | Phase |
|---|---|---|
| Business information, contact, location map | `businesses` fields, `Maps.md` | A2 |
| Product browsing and ordering | `shopRepository` (channel-filtered), CareFind cart/checkout | A3 |
| Customer accounts and order history | CareFind accounts and `/orders` | A3 |
| Promotions / discounts | `shop_promo_codes` (optionally scoped to channel) | A3 |
| Reviews / testimonials | existing reviews, approved display only | A3 |
| Service enquiries | new `website_enquiries` table → CareHub notification + messages inbox | A3 |
| Appointment requests | existing appointments / booking flow | A3, after A108 is fixed |

### A.5 Part A phases

| Phase | Scope | Depends on |
|---|---|---|
| **A1** | Channel flags, `set_listing_channels`, CareFind RLS filter, Online Store selector + bulk action, `shop_orders.channel`, `create_shop_order(p_channel)`, Channel column/filter in orders | — |
| **A2** | Option 1 core: `business_websites`, versions, template registry, `shared-storefront` package with 5 templates, builder in CareHub (branding, sections, preview, publish/unpublish), hosted address, the onboarding "Your website" step, information pages and read-only catalogue | A1, D2 |
| **A3** | Website commerce: cart and checkout through the existing order + payment handlers, callback allowlist, customer accounts and order history, promotions, testimonials, enquiries, appointment requests (after A108), SEO pages and sitemaps, channel in reconciliation views | A2, A108, SD-4 |
| **A4** | Own domains, bring-your-own: `business_domains`, Vercel API provisioning, DNS guide and verification, TLS, canonical redirect, host-conditional security headers | A3, D3 |
| **A5** | Advanced customisation for Option 2: extra pages, layout variants, fonts, navigation, branding removed | A2 |
| **A6** | Business dashboard on its own domain: white-label CareHub at `manage.<domain>`, membership gate, Supabase redirect URLs automated, email links per domain, installable branded app | A4, D12, D13 |
| **A7** | Buy a domain through CareHub: registrar integration, `domain_purchase` payment, renewals, transfer-out | A4, D14 |

---

## 5. Part B: Staff attendance and clock-in / clock-out

### B.1 Clock events (requirement §7)

**Extend `staff_checkins`, do not replace it.** It is already append-only, tenant-scoped, location-aware and
referenced by Staff Activity and offboarding.

- New event types: `break_start`, `break_end` (in addition to `workday_checkin` / `workday_checkout`, which are
  shown as Clock in / Clock out).
- New columns: `clock_method` (`mobile`, `terminal`, `manager_entry`), `device_id` (authorised device) or
  `terminal_id`, `work_location_id`, `within_geofence boolean`, `branch_id` (= the staff member's business, explicit
  for reporting), `client_event_id` (idempotency, unique per staff).
- `record_checkin()` keeps its signature for existing callers; a new `record_clock_event()` adds breaks, device and
  geofence checks. Duplicate and out-of-order events (two clock-ins without a clock-out, break end without start)
  are recorded and flagged, never silently dropped, so the raw log stays a true record.

**Authorised mobile devices:** `attendance_devices` (staff, device label, hashed device key, status
`pending` / `approved` / `revoked`, approved_by). A device registers once (a random key kept in the browser /
installed app), a manager approves it, and clock events from unapproved devices are either refused or accepted as
"unverified" per business setting. Honest limit: a web app cannot prove a device's hardware identity; this binds a
browser profile, which raises the bar against casual buddy-punching but is not hardware attestation. Location is
checked against the work location's geofence with the reported accuracy.

**Physical terminals (phase B4):** `attendance_terminals` (business, branch, label, vendor/model, hashed API secret,
status). Terminals push events to a CareHub serverless route (`/api/attendance-terminal`, through the existing
router, so no new Vercel function), signed with HMAC and carrying a terminal event id for idempotency; the staff
member is identified by an employee/badge code mapped in HR. Vendor-specific protocols (for example push protocols
used by common biometric terminals) are adapters behind that route, built once the owner names the device models
(D6). **Biometric templates are never sent to or stored by CareHub**: matching stays on the device; only "badge X
clocked in at T on terminal Y" arrives.

### B.2 Work configuration (requirement §7)

| Table | Purpose |
|---|---|
| `work_locations` | Name, branch, latitude/longitude, geofence radius (defaults from the branch's map position) |
| `attendance_policies` | Per business (optionally per branch/department): grace periods (late, early leave), break allowance, overtime threshold and rounding, minimum shift for a day to count, auto-close rule for missing clock-out, device and geofence enforcement modes. Versioned with `effective_from` so past days are calculated with the rule in force at the time |
| `shift_templates` | Named shifts: start, end (overnight allowed), paid break minutes, working days |
| `shift_assignments` | Roster: staff + date (or recurring pattern) + shift template; the source of "scheduled hours". Shared with HR leave (Part C) |

### B.3 Calculation, exceptions and corrections (requirement §8)

- `attendance_days` (staff, business day in Lagos time per `lib/businessDay.js`, scheduled shift, first in, last out,
  worked minutes, break minutes, late minutes, early-leave minutes, overtime minutes, status: present / absent /
  on leave / holiday / incomplete, exception flags, `calculated_at`, `policy_version`). Maintained only by
  `recalculate_attendance_day()` (SECURITY DEFINER), triggered by new events, approved corrections, roster or leave
  changes. Clients cannot write it.
- **Exceptions:** missed clock-in, missed clock-out, overlapping/duplicate events, out-of-geofence, unverified
  device, break not ended. Missing clock-out is detected by a scheduled job; this depends on the database scheduler
  (audit A49 says the every-minute scheduler never ran in production) or, failing that, on the existing daily cron
  slot. See risks.
- **Corrections:** `attendance_corrections` (staff, day, proposed event(s), reason required, requested_by,
  status `pending` / `approved` / `rejected`, decided_by, decision note). Staff can request; managers with
  `attendance.approve` decide; nobody approves their own. An approved correction adds a `manager_entry` event that
  references the correction; raw events are never edited or deleted. Settings changes and approvals write to
  `audit_log`.

### B.4 Views and reports

- Daily board (who is in, late, absent, on break), weekly and monthly grids, per-person history.
- Filters: staff member, branch, department (from Part C), date range, exception type.
- Export to Excel/CSV through `lib/auditedExport.js` (export audit row with reason), and PDF where useful.
- Staff see their own history and roster ("My attendance").

### B.5 Part B phases

| Phase | Scope | Depends on |
|---|---|---|
| **B1** | Work locations, policies, shift templates and roster, clock events with breaks, devices and geofence, Clock panel upgrade | Permissions foundation (§7) |
| **B2** | `attendance_days` calculation, exceptions, corrections workflow with audit, missing-clock-out job | B1, scheduler (A49) |
| **B3** | Daily/weekly/monthly views, filters, exports, self-service history | B2, departments (C1) |
| **B4** | Terminal integration (generic signed ingest, then vendor adapters) | B2, D6 |

---

## 6. Part C: Human Resource Management

### C.1 Employee records and organisation (requirement §9)

**Relationship to `staff`:** `staff` stays the *access* record (login, role, notification rights). A new
`employees` table is the *HR* record. They are linked 1:1 by `employees.staff_id` (nullable, unique), because:
- not every employee has a CareHub login (cleaners, drivers, security);
- `remove_staff_member` deletes the staff row on offboarding, but employment history must be retained.

To avoid duplicate profiles, creating an employee for an existing staff member links to it and pre-fills from it,
and inviting a new hire to CareHub uses the existing `create_staff_invitation` and links the result. The display
name and work email are kept in step by a trigger when linked (HR record is the master for personal data;
`staff.email` remains the login and cannot change, per `guard_staff_writes`).

| Table | Purpose |
|---|---|
| `employees` | business (branch) id, `staff_id`, employee number, names, contact, emergency contact, job title, department, employment type, start date, reporting manager (`employees.id`), status (`active`, `on_leave`, `suspended`, `exited`), badge code (for terminals) |
| `departments`, `teams` | Per business tree; optional link to `hospital_units` for hospitals instead of duplicating their department list (D7) |
| `employment_events` | Append-only, effective-dated: hire, confirmation, transfer, role/title change, department change, manager change, pay change reference, suspension, reinstatement, exit. Current fields on `employees` are maintained from these events by `apply_employment_event()` |
| `employee_documents` | Metadata; files in a **private** bucket `hr-documents` read only through short-lived signed URLs issued by a function that checks permission and logs the access (lesson from audit A104, an open attachments bucket) |

### C.2 Recruitment, onboarding and offboarding (requirement §10)

- `vacancies`, `applicants`, `application_stages` (configurable pipeline), `interview_notes` (restricted to the
  hiring panel and HR), `hiring_decisions`. Hiring converts an applicant into an employee (and optionally sends a
  staff invitation). Applicant personal data has a retention period (NDPA, see §8).
- `onboarding_templates` / `onboarding_tasks`: checklists (documents to collect, role to assign, orientation),
  assignee and due date.
- **Transfers between branches:** today a staff member cannot move business (`guard_staff_writes`); they must be
  removed and re-invited. HR needs a controlled `transfer_employee()` that moves the employee and, if linked, the
  staff membership within the same owner's tree, with effective date and audit. This relaxes an existing security
  rule in one audited path, so it needs owner approval (D8).
- **Offboarding:** exit checklist (assets, access, final pay inputs), an `exit` employment event, then the existing
  `remove_staff_member()` for access. The employee record is kept as history.

### C.3 Leave, absence and shifts (requirement §11)

- `leave_types` (annual, sick, maternity, paternity, compassionate, study, unpaid … configurable per business, with
  paid/unpaid and whether medical evidence is required).
- `leave_policies` (entitlement per year, accrual method, probation rules, carry-over cap, by employment type).
- `leave_ledger` (append-only: accrual, taken, adjustment, carry-over, expiry). **Balance = sum of entries**, as with
  the stock ledger, so balances are always explainable.
- `leave_requests` (dates, half days, reason, status, approver chain, decision reason). Approval writes the "taken"
  ledger entry and marks the affected `attendance_days` as on leave, so attendance does not report them absent.
- Sickness absence: the medical reason and documents are visible only to HR roles with `hr.view_sensitive`; the
  manager sees only "on sick leave".
- Shifts come from Part B's `shift_assignments`, so scheduled vs actual is one comparison, not two systems.

### C.4 Compensation and payroll records (requirement §12)

**Scope proposed for this programme: records and calculation inputs, not salary payment.** Paying salaries out of
the business wallet (bank transfers) is a separate, later decision (D9) because it moves real money at scale.

- `compensation_records` (effective-dated base pay, pay frequency, allowances, recurring approved deductions,
  bank details reference for the employee, pension and tax identifiers).
- `payroll_periods`, `payroll_runs` (draft → reviewed → approved → locked; four-eyes approval), `payroll_items`
  (per employee: gross, each allowance and deduction, statutory lines, net), `payslips` (issued statement kept
  exactly as issued, with a hash, like hospital issued documents).
- Inputs pulled from approved data only: approved `attendance_days` (overtime, unpaid absence) and approved leave.
- **Nigerian statutory items** (PAYE income tax, pension contributions, National Housing Fund, NSITF, ITF, and any
  others) are implemented as **versioned configuration tables with effective dates, never hard-coded**. The rates
  and bands must be supplied or confirmed by a qualified Nigerian payroll/tax adviser before the calculation is
  switched on (D10), because tax law changed recently (Nigeria Tax Act 2025) and errors here have legal
  consequences for the business. Until confirmed, payroll runs record inputs and manual statutory amounts only.
- Visibility: only roles with `payroll.view` / `payroll.manage`; employees see their own payslips; every view of
  another person's compensation is logged.

### C.5 Performance, training and employee relations (requirement §13)

- `review_cycles`, `objectives`, `appraisals` (self, manager, outcome, sign-off).
- `training_programmes`, `training_records` (attendance, certification, expiry) with renewal reminders.
- `employee_relations_records` (recognition, warnings, formal actions, outcome, appeal) restricted to
  `hr.relations` and audited on read.
- `hr_reminders`: due reviews, probation ends, certification renewals, document expiries, contract ends. Generated
  by the scheduled job; delivered through the existing notifications and email outbox.

### C.6 Self-service, notifications and reports (requirement §14)

- **My HR** (any employee with a login): own profile (with change requests reviewed by HR), attendance history,
  roster, leave balances and requests, payslips, HR requests.
- Notifications: new categories `attendance` and `hr` in the staff notification permissions, used for leave
  decisions, shift changes, attendance exceptions and HR actions.
- Reports: headcount, joiners/leavers and turnover, status, leave usage and liability, attendance summaries, all
  filtered by branch/department/date and exported through audited export.

### C.7 Part C phases

| Phase | Scope | Depends on |
|---|---|---|
| **C1** | Employees, departments/teams, reporting lines, employment events, documents, link to staff, My HR profile | Permissions foundation |
| **C2** | Leave types/policies/ledger/requests, sickness privacy, attendance linkage, self-service leave | C1, B1 |
| **C3** | Recruitment, onboarding, offboarding, transfers | C1, D8 |
| **C4** | Compensation, payroll periods/runs/items, payslips (statutory calculation behind D10) | C2, B2 |
| **C5** | Performance, training, employee relations, reminders | C1 |
| **C6** | HR reports, notification categories, export polish | C2–C5 |

---

## 7. Permissions and multi-business security (requirements §5, §15)

### 7.1 Permission foundation (phase F0, before B1/C1)

Today each permission is a column-style switch on `roles` plus, where enforced in the database, a dedicated
function (`can_edit_stock`, `can_add_products`). Adding ~20 HR/attendance/website permissions that way would create
20 near-identical functions. Proposal:

- One function `has_business_permission(p_business_id uuid, p_key text) returns boolean` (SECURITY DEFINER,
  `search_path` pinned): true for the owner and platform admins, otherwise reads the caller's staff role. Existing
  `can_edit_stock` / `can_add_products` keep their names and delegate to it (no behaviour change, proven by their
  existing tests).
- New keys (also added to `lib/permissions.js` and `roleTemplates.js`, and as switches on the Staff page):

| Key | Grants |
|---|---|
| `website.manage` / `website.publish` | Edit website draft and channel visibility / publish and unpublish |
| `attendance.clock` | Clock in/out (default for all staff) |
| `attendance.manage` | Locations, shifts, roster, policies, devices |
| `attendance.approve` | Approve corrections and exceptions |
| `attendance.reports` | Team attendance views and exports |
| `hr.view` / `hr.manage` | Employee directory / maintain records, documents, org structure |
| `hr.view_sensitive` | Sickness details, personal identifiers, documents marked confidential |
| `hr.relations` | Disciplinary and formal HR records |
| `hr.recruit` | Vacancies and applicants |
| `leave.approve` | Approve leave (in addition to the reporting manager for their reports) |
| `payroll.view` / `payroll.manage` / `payroll.approve` | Compensation and payroll, separated so preparer ≠ approver |

- **Supervisor scope:** a reporting manager may see and act on their direct (and optionally indirect) reports'
  attendance and leave without holding the business-wide key. Implemented as `manages_employee(employee_id)` using
  the reporting line.

### 7.2 Branch scope

Staff currently see only their own branch (`current_business_ids()`), by design. A head-office HR officer needs the
whole tree **for HR and attendance data only**. Proposal: `hr_business_ids()` returns the caller's branch, plus the
owner's tree when the caller holds an HR key granted "all branches" by the owner. It is used only in the RLS of the
new HR/attendance tables, so it does not widen access to sales, stock or any existing table. This is a deliberate,
narrow widening and needs owner approval (D8).

### 7.3 Own domains and the white-label dashboard

- A domain becomes `active` only after DNS proof of control; until then nothing is served on it. A detached or
  lapsed domain is removed from the hosting project and from the Supabase redirect list in the same step.
- Domain management (`website.domains`, new key) is owner-only by default: pointing a business at a domain, or
  removing it, changes where its staff sign in.
- Look-alike protection: domains resembling CareHub, CareFind or another active business are held for platform
  review; every business site carries a "Report this site" link; platform admins can suspend a site or domain.
- The membership gate on `manage.` domains, host-conditional security headers, and the Paystack callback allowlist
  are described in A.0.
- Customer accounts: one platform account works on every CareHub-powered site (D13). Each site's sign-in and privacy
  notice must state this.

### 7.4 Isolation guarantees (tested for every table)

- A business can never read or write another business's websites, listings' channel flags, orders, payments,
  employees, attendance or payroll (cross-tenant PGlite tests for every table and function).
- All HR/attendance writes go through SECURITY DEFINER functions; client write grants are revoked and the migration
  asserts its own grants, as `carefind_20261022` does.
- Audit: every approval, correction, settings change, publish/unpublish, channel change, transfer, pay change,
  payroll approval and sensitive-record view writes `audit_log`.

---

## 8. Privacy and compliance

- **Nigeria Data Protection Act 2023 (NDPA):** employee and applicant data, location data and health (sickness)
  data are personal and, for health, sensitive. Needs: a staff privacy notice for attendance location capture
  (extending `docs/privacy/field-activity-location.md`), purpose limitation (attendance location only at clock
  events, no continuous tracking), retention periods per record type, and access restricted as in §7.
- **No biometrics stored** (B.1).
- **Payroll and tax** behind adviser confirmation (D10).
- **Labour law:** leave entitlements and working-hours rules are configuration owned by each business; CareHub
  provides defaults clearly labelled as editable, not legal advice.

---

## 9. State management (front end)

Consistent with the existing module convention (`components/`, `services/`, `repositories/` with an injected
`request`):

- New CareHub modules: `modules/website`, `modules/attendance` (evolving `modules/checkins`), `modules/hr`
  (sub-areas: employees, leave, recruitment, payroll, performance), `modules/my-hr`.
- Server state is fetched through repositories and held per screen; derived values (status badges, filters,
  report grouping) are pure service functions with unit tests. The authoritative numbers (attendance minutes,
  leave balances, payroll lines) come from the database and are never recomputed differently in the browser.
- Website builder: draft edits held locally and saved as a server draft (debounced, conflict-checked by version,
  following the clinical draft pattern in `Pharmacy-Clinical-Care.md`), so nothing is lost on reload.
- Every screen: loading, error (with the server's reason in plain words), empty state, responsive layout, keyboard
  and screen-reader support, and the shared Pager for tables.

---

## 10. Testing strategy

| Layer | What | Where |
|---|---|---|
| Database | Every migration on PGlite with live table shapes: RLS per role, cross-tenant refusal, function authorisation, append-only guards, grant assertions; attendance calculation table-driven cases (overnight shifts, grace periods, breaks, duplicates, DST-free Lagos day); leave ledger balances; payroll rounding | `apps/carefind/src/test/*/*.db.test.js` |
| Money | `create_shop_order` with channel (refuses hidden listings), website settlement end-to-end, replay/idempotency, callback allowlist; mutation gate extended to touched money code | `redTeam.db.test.js`, `shop-payment.engine.test.js`, shared-payments |
| Domains & white-label | Host → business resolution (unknown, pending, removed, look-alike hosts); a stranger refused on another business's `manage.` domain; callback allowlist; host-conditional headers (no HSTS preload on business domains); Supabase redirect URL added on activation and removed on detach; Option 1 → 2 → 1 switching keeps catalogue, orders and history; `domain_purchase` settles once and refunds on registrar failure | handler tests, PGlite, Playwright against preview hosts |
| Repositories | Recording transports; correct RPCs and filters | per module |
| Services | Pure logic (template schema validation, report grouping, display formatting) | per module |
| Components | Loading/error/empty states, permissions hiding, a11y roles | per module (`react-dom` + `act`) |
| End to end | Website renders on phone/tablet/desktop (Playwright), checkout to paid order in sandbox, clock-in on a mobile viewport | new Playwright specs |
| Manual | Per-phase checklist in each architecture note | docs |

Acceptance checks from requirement §6 become named tests in phase A1/A3 (all four visibility combinations; publish
an existing product without re-upload; edits and stock reflected on every channel; orders from both channels in one
dashboard with the right source; no duplicate credits; one business cannot touch another's data).

---

## 11. Documentation

Per phase: a `docs/architecture/` note (Business-Websites.md, Product-Channels.md, Attendance.md, HRM-*.md),
migration headers (problem, fix, security implications, rollback, status), an entry in `docs/PROJECT_OVERVIEW.md`
§10, `CODE_AUDIT.md` items for anything found or deferred, and an update to this plan's status table.

---

## 12. Recommended delivery order

| # | Phase | Why here |
|---|---|---|
| 1 | **A1** Channel visibility + order channel | Small, high value, unblocks Part A, low risk (defaults preserve today's behaviour) |
| 2 | **F0** Permission foundation | Needed by everything after it |
| 3 | **A2** Option 1 core: builder, templates, hosted address, onboarding step | Every business can be online |
| 4 | **A3** Website commerce | Completes Option 1 |
| 5 | **A4** Own domains (bring your own) | Starts Option 2; needs the hosting decision (D3) |
| 6 | **A5** Advanced customisation | Completes Option 2's public site |
| 7 | **C1** Employees and org structure | Departments and badge codes feed attendance |
| 8 | **B1** Clock events, shifts, devices | |
| 9 | **A6** Dashboard on the business's own domain | Largest security surface; built on a settled A4 |
| 10 | **B2** Calculation, exceptions, corrections | |
| 11 | **C2** Leave and absence | Needs roster and attendance days |
| 12 | **B3** Attendance views and exports | |
| 13 | **A7** Buy a domain through CareHub | After D14 |
| 14 | **C3** Recruitment, onboarding, offboarding, transfers | |
| 15 | **C4** Compensation and payroll records | After D10 |
| 16 | **C5, C6** Performance, training, relations, HR reports | |
| 17 | **B4** Attendance terminals | After D6 |

Each phase is one branch of work, one or more migrations applied deliberately (never by pipeline), and a release.

---

## 13. Decisions needed from the owner

| ID | Decision | Recommendation |
|---|---|---|
| D1 | Commission on website orders: same as CareFind, lower, or none (subscription-based instead)? | Same rate initially; channel-aware so it can change later |
| D2 | Hosted address for Option 1: `<business>.carefindhub.com`, `<business>.carefind.app`, or a dedicated sites domain? | A dedicated sites domain, so a business's page can never be mistaken for the CareHub sign-in at `app.carefindhub.com` or for CareFind itself; `carefind.app/s/<slug>` as fallback |
| D3 | Hosting for own domains: Vercel's Hobby plan is for non-commercial use and limits domains per project. Move both projects to a paid plan (or another host) before A4? | Yes, before A4; confirm the plan's domain limits against expected business numbers |
| D4 | Which plans include a website, HR and attendance? | Website on paid plans; HR/attendance tiered by headcount |
| D5 | Clock events from unapproved devices or outside the geofence: refuse, or accept and flag? | Per-business setting, default accept-and-flag |
| D6 | Which attendance terminal models (if any) are in use or planned? | Name them before B4 |
| D7 | Hospitals: reuse `hospital_units` as departments, or keep HR departments separate and link? | Link (one optional FK), no duplication |
| D8 | Allow (a) HR officers to see all branches for HR data, and (b) audited transfers of staff between branches? Both relax current rules narrowly | Yes, both, as designed in §6.2 and §7.2 |
| D9 | Salary payment out of the business wallet: in scope? | Not in this programme; records and payslips first |
| D10 | Who confirms Nigerian statutory payroll rates (PAYE bands, pension, NHF, NSITF, ITF)? | A named adviser; statutory calculation off until confirmed |
| D11 | Retention periods for applicants, exited employees, attendance location data | Propose in C1 with the privacy notice |
| D12 | Dashboard address on own domains: `manage.<domain>` (recommended, separate origin) or another subdomain name? Should `app.carefindhub.com` stay available to those businesses? | `manage.`; keep `app.carefindhub.com` available |
| D13 | Customer accounts on own-domain sites: one platform account across all sites and CareFind (recommended, with a clear notice), or separate accounts per business? Must "Powered by CareHub" appear anywhere? | One account, disclosed at sign-in and in the privacy notice; "Powered by" only on payment and privacy pages |
| D14 | Buying domains: which registrar (including `.ng` / `.com.ng` through a NiRA-accredited registrar), who is the registrant (recommended: the business), price mark-up, renewal and what happens if renewal is unpaid | Business as registrant, transfer-out on request, renewal reminders at 60/30/7 days |
| D15 | When a plan lapses: what happens to the website, the own domain and the white-label dashboard? | Public site contact-only (no new orders), open orders complete, owner can still renew; domain kept for a grace period |
| D16 | Pricing: is Option 1 included in every paid plan, and Option 2 a higher tier or add-on (and is a purchased domain charged separately)? | Option 1 in paid plans; Option 2 a higher tier; domains at cost plus a fee |

---

## 14. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Scheduler not running in production (A49) | Missing clock-outs, leave accrual, HR reminders never generated | Fix A49 first, or run these in the existing daily cron step with a monitor |
| Appointments Confirm/Complete fail (A108) | Website appointment requests unusable | Fix A108 before A3 |
| Trusting customer-entered delivery distance (SD-4) | Website checkout inherits free-delivery abuse | Decide SD-4 before A3 |
| Vercel Hobby limits (2 daily crons, one router) | No room for new crons or functions | All new endpoints go through the existing routers; jobs in the database scheduler |
| Template content abuse (phishing, impersonation on a business site) | Reputational, legal | No custom HTML/scripts, admin suspend, report link on every site, published-only indexing |
| Open redirect via payment callback host | Customer sent to a hostile site after paying | Callback host allowlist (A3) |
| Web-based device binding is not hardware attestation | Buddy punching remains possible | Geofence + device approval + manager review; terminals for stricter sites |
| Payroll miscalculation | Legal and financial harm to businesses | Statutory config behind adviser sign-off, four-eyes approval, locked runs, payslip hash |
| Sensitive HR data exposure | Privacy breach | Separate permission keys, private bucket with signed URLs, read audit, PGlite tests per role |
| Scope size (17 phases) | Long programme; partial delivery | Each phase independently useful and releasable; Part A core first |
| Migration drift (A3) | Applied state differs from repo | Each migration self-asserts its objects and grants; status header updated with evidence |
| Hosting plan terms and domain limits | Option 2 cannot be offered at scale, or breaches hosting terms | D3 before A4 |
| A business's domain used for phishing (fake CareHub sign-in) | Staff or customers give passwords to an attacker | DNS-verified activation, membership gate, look-alike review, report link, admin suspend |
| DNS set-up is hard for many businesses | Option 2 stalls at "pending DNS" | Hosted address live from day one; step-by-step registrar guides; "Check now"; buy-through-CareHub option (A7) |
| Supabase Auth redirect list grows with every domain | Limits or manual errors break sign-in on some domains | Automated add/remove with tests; confirm the project's limits before A6 |
| Domain lapses after non-payment | Business loses its address and search ranking | Business is registrant, renewal reminders, grace period (D14, D15) |

---

## 15. Status

| Phase | Status |
|---|---|
| Plan | Owner clarified the two website options on 2026-12-12 (A.0). Awaiting approval and decisions D1–D16 |
| A1–A7, F0, B1–B4, C1–C6 | Not started |

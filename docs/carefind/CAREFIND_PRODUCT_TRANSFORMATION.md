# CareFind product transformation

The programme for making CareFind a patient-first healthcare discovery and access platform: what is true today, what
was changed, and what comes next, in order. **This document owns the programme's decisions and status.** Evidence for the
design direction lives in [CAREFIND_UI_REFERENCE_RESEARCH.md](CAREFIND_UI_REFERENCE_RESEARCH.md). Defects with severity
and closing conditions are indexed in [planning/CODE_AUDIT.md](../../planning/CODE_AUDIT.md) (A145–A153). Earlier plans
stay where they are: `CAREFIND_IMPLEMENTATION_PLAN.md`, `_PROGRESS.md`, `_TECHNICAL_DECISIONS.md`, `_TEST_REPORT.md`.

Started 2026-12-19 on `main` at `b27d2c1`, checked against the live Supabase project `szdybxmgmhndoytqanfb` (read-only).

---

## 1. Product vision

Find the right healthcare service, discover nearby providers, understand the options, and take the next step towards
care without unnecessary difficulty. Discovery and access come first. Community, news, creators and payments support
that mission and do not compete with it. Success is a **confirmed healthcare connection**, not time on screen.

## 2. User groups and their needs

| Group | Main need | What blocks them today |
|---|---|---|
| Patients and caregivers | Find a medicine, a facility or a professional near them; know whether it is available; contact or book | The public home led to the social feed; facility search had no type filter; no place to see one's own bookings |
| People searching for medicines | Who has it, at what price, is it in stock *now* | Stock is a number with no "last confirmed" time; stale stock reads as available |
| Pharmacies, hospitals, labs | Be found accurately, take bookings, update stock through CareHub | Only 7 of 30 listed facilities have coordinates; no laboratory is listed yet |
| Healthcare professionals | A trustworthy profile, bookings, publishing | The badge is a manual document review, which is not regulator verification |
| Administrators | Keep listings honest, handle reports | QA records sit in public discovery; no verification evidence model for businesses |

## 3. Repository baseline (Phase 0)

- **Branch:** `main` is both the development and production branch, in sync with `origin/main`, clean working tree.
- **Deployment:** CareFind production has been frozen since 2026-10-21 (`6248c0f`). Every push to `main` builds only a
  Vercel Preview of project `healthcare-ecosystem` (CODE_AUDIT **A48**, owner action in Vercel). **Nothing in this
  programme, or in about two months of earlier CareFind work, reaches patients until A48 is fixed.** That includes
  the booking repair (A119), whose database half is already live.
- **Stack:** React 18 + Vite, React Router 7, TanStack Query, Supabase (RLS), Vercel serverless `api/`, Leaflet/Google
  Maps, Lucide icons, GSAP for marketing motion only. No new dependency was added.
- **Live data (2026-12-19):** 30 facilities listed (19 pharmacies, 4 hospitals, 3 skincare, 2 manufacturers, 1 wholesale,
  1 other); 7 have usable coordinates; **0 laboratories, 0 clinics** listed. 14,687 products in the public view.
- **Instructions read:** `AGENTS.md`, `.claude/CLAUDE.md`, `README.md`, `docs/PROJECT_OVERVIEW.md`, `planning/CODE_AUDIT.md`.
  `planning/ROADMAP.md`, which both instruction files require, **does not exist** (recorded as A152).

## 4. Current user-journey findings

Traced through the code to the database. "Live" means checked against production data.

| ID | Journey | Finding | Severity | Status |
|---|---|---|---|---|
| J1 | Open CareFind | `/` was a marketing page whose main action, "Enter CareFind", opened the **social feed**; "Home" in both navigations is the feed | High (mission) | **Fixed** (§10.2): `/` asks "How can we help you today?" |
| J2 | Find a hospital / lab | Facilities tab: no type filter, so a patient typed "hospital" and hoped `business_type` matched | High | **Fixed** (§10.1) |
| J3 | Facility search fails | The query's error was discarded, so a network failure showed "No health facilities found": a false answer | High | **Fixed**: error state with Try again |
| J4 | Facility search text | Raw user text was put inside a PostgREST `or()` filter; a comma or bracket broke or changed the filter | Medium | **Fixed** (`filterSafe`), also for professionals |
| J5 | Facility list | First 40 rows, unordered, no way to see more; "Near me" sort state is never set anywhere (dead code) | Medium | Paging **fixed**; distance search → Phase 3 (A148) |
| J6 | Facility profile | Every business showed **"✓ Verified"** and **"Verified on CareHub"** with no data behind it; the header's accessible name called every business "Black-owned"; the header was `role="img"`, hiding the `<h1>` and Back link from screen readers; fallback cover photo hot-linked from Unsplash | **High (trust)** | **Fixed** (§10.3) |
| J7 | Landing header | "Sign up" opened `/search`, not sign-up; the header floated over content and was invisible on a light page | Medium | **Fixed** |
| J8 | Footer "Near me" | Linked to `/business-discovery`, which reads a table that does not exist (A114) | Medium | **Fixed** (link removed) |
| J9 | Medicine search | QA businesses' 310 products appeared in patient search, live | High | **Fixed in production 2026-12-19** (§10.4, A145) |
| J10 | Product visibility | `carefind_products` does not check the business: 1,666 products of businesses **not** visible on CareFind are public, live | High (owner decision) | Open (A146) |
| J11 | Booking | Every CareFind booking failed since ~2026-08-27; DB fix live 2026-12-15, app fix waits on A48 | High | Open (A119, A48) |
| J12 | After booking | **No patient screen listed their appointments**, so a patient could not check status, cancel or reschedule | High | **Partly fixed** (§10.5): `/appointments`; reschedule open (A149) |
| J13 | Contact a facility | Facility profile deliberately removed Call and WhatsApp (an earlier decision); the phone is plain text | Medium | Phase 3 decision (§10, A150) |
| J14 | Stock | `products.updated_at` moves only when stock crosses zero, so there was no "last stock update": only 1,813 of 9,907 in-stock public products had a stock figure touched in the last week | Medium | **Fixed** (§10.7): database live 2026-12-19, screens with A48 |
| J15 | QA accounts | `sql/qa_seed_carehub.sql` created production logins whose shared password is committed in the repo | High (security) | Owner action (A151) |
| J16 | `/search` default | Bare `/search` opened the **Shop** storefront, not discovery; Shop and Products are two medicine tabs | Low | **Fixed** (§10.6): opens Products; naming still open |
| J17 | Duplication | Three copies of the Nigerian states list (Search now shares `lib/ngStates.js`; AddressForm and AgentRegistration remain) | Low | Partly fixed |

## 5. Design reference research summary

See the appendix. In short: patients decide on one or two constraints at a time (Zocdoc, GoodRx), so filters must name
those constraints plainly (NN/g). One search box can accept any need if it says so and routes predictably (Practo).
No-results and error states must offer a way forward (NN/g, Baymard). WCAG 2.2 adds target size, focus visibility and
consistent help (W3C). NAFDAC's Med Safety app is the formal adverse-reaction channel, and PCN offers public premises
and pharmacist checks. **Limit:** design galleries and competitor sites could not be opened from the session; no
visual decision depends on them.

## 6. Competitor benchmarking

| Product | Strength to learn from | Weakness / not for CareFind | Opportunity |
|---|---|---|---|
| Zocdoc | Constraint-first filters; ranking states why | Insurance-first funnel | Show "accepts online booking", "price shown" as facts, not ads |
| GoodRx | One drug, many sellers, one variable | Coupon model | Drug profile as seller comparison with freshness |
| Practo | Single box; labs with home collection and accreditation | Symptom search; density | Labs need structured test data first |
| NAFDAC Med Safety | The official ADR channel | Not a discovery product | Hand off to it, never imitate it |
| WellaHealth, OneHealth, Vezeeta, Pharmarun | Not inspected (blocked) | — | Phase 2 research item |

## 7. Information architecture

**Decision (target):** five primary destinations, the same on every page.

| Destination | Route | Contains |
|---|---|---|
| Home | `/` | The question, search, tasks, trust limits |
| Discover | `/search` (opens Products, not Shop) | Medicines, facilities by type, professionals, Shop as a tab |
| Appointments | `/appointments` (new, Phase 4) | Upcoming, past, status, cancel, reschedule, receipts |
| Community | `/feed` | Feed, news, live, playlists |
| Account | `/profile` | Saved, orders, wallet, notifications, support, settings |

Wallet sits in Account: it serves payments and creator earnings, not discovery. News moves under Community, with a
link from Home ("Health information"). **Done 2026-12-19** (§10.6): the phone's bottom bar and the desktop sidebar both
read the five destinations from one list (`components/navigation/primaryDestinations.js`), which also decides which
destination each screen belongs to.

## 8. Visual direction

Keep the existing CareFind identity and tighten it (appendix, "Visual direction"): teal on warm off-white, serif display
headings, colour for state only, one card language (white, 1px border, 14px radius, 16px padding, 40px icon tile),
44px minimum targets, no decorative photography in task paths, no animation in the first viewport.

## 9. Core user journeys (target)

1. **Find a medicine:** Home search "Amoxicillin" → Products tab, nearest available sellers → drug profile listing
   sellers with price (where shown), availability state and its date → call, WhatsApp, directions, or ask availability.
2. **Find a facility:** Home tile or "pharmacy in Ikeja" → Facilities, type and place applied → profile → contact,
   directions, book.
3. **Book:** "Book an appointment" → facilities accepting bookings → slot → payment if required → **"Request sent,
   awaiting the provider"** until the provider confirms → Appointments shows the state at every step.
4. **Report:** a side effect → CareFind safety report, plus a pointer to NAFDAC Med Safety; a wrong listing → report.

## 10. Functionality improvements made in this programme

### 10.1 Facility discovery (Phase 3, slice 1) — done, tested

- `healthcare-discovery/facilityTypes.js`: patient categories (Pharmacies; Hospitals & clinics; Laboratories) mapped to
  stored `business_type` values only; no invented imaging type.
- `healthcareRepository.buildBusinessesQuery`: sanitised text; place matches state **or city**; type and "accepts
  online booking" filters; ordered by name then id for stable pages.
- `useSearchResults`: throws on error; pages of 20 with "Show more facilities"; keeps rows on screen while the next page
  loads, and only then.
- `Search.jsx`: type chips and booking toggle; `?type=`, `?state=`, `?bookable=1` are linkable; error state with Try
  again; empty states say what was searched ("No laboratory listings found in Kano yet.").

### 10.2 Patient-first home (Phase 2, slice 1) — done, tested, checked in a browser

- `/` opens on **"How can we help you today?"**: one search (`searchIntent.js` opens Products, Facilities by type, or
  Professionals from plain words, never interpreting symptoms), an optional place, eight task tiles into pre-filtered
  screens, and an emergency note (112).
- "What CareFind checks, and what it doesn't": the professional badge is a manual document review, not a council check;
  listings are not licence checks; prices and stock can lag; reviews are opinions. Side effects: CareFind's form plus
  NAFDAC Med Safety.
- Removed: the photographic hero, the floating sample cards with invented ratings and prices, and the fixtures behind them.
  No photo or animation in the first viewport.
- Header in normal flow with visible controls; "Sign up" opens `/login?mode=signup`.

### 10.3 Trust on the facility profile (Phase 1) — done, tested

No verification claim (the table has no evidence to back one); "Listed on CareFind · type · city" instead. Accessible
header and logo text. The provider's own cover photo or the brand gradient, never a third-party stock photo.

### 10.4 QA records out of public discovery (Phase 1) — **applied to production 2026-12-19**

`supabase/pending/carefind_data_fix_2026-12-19_hide_qa_listings.sql`: hides the five QA businesses and unlists their
products, records every old value for an exact undo, checks each id still carries its expected name, and runs as one
transaction. Verified on PGlite (fix, re-run, undo, guard), then run on production with the owner's go-ahead: listed
businesses 30 → 25, public products 14,687 → 14,377 (exactly the 310 QA products); nothing else changed. This takes
effect immediately, independent of A48, because it is data, not app code.

### 10.5 Patient appointments (Phase 4, slice 1) — done, tested; live with A48

A patient can now see their bookings after making them (J12, A149).

- **Who a booking belongs to.** A signed-in booking sends the session token, and `api/_handlers/booking.js` records the
  **verified** account in `patient_user_id` (a body field is ignored; a missing or failed token is still an anonymous
  booking, so booking never needs sign-in). This is the column CareHub already reads (`appointments_portal_link`,
  refund routing), so no migration was needed.
- **Reading them.** `GET /api/my-appointments` verifies the token and returns that account's bookings (newest 100)
  with a fixed list of patient-safe fields and the facility's name, place and phone. Why not an RLS policy: the table is
  CareHub's, and its rows carry the business's working fields (notes, staff, clinical links, payment references); a
  patient policy would expose every column of their rows to the browser.
- **The screen.** `/appointments` (signed in): Upcoming (soonest first) and Past. Each booking shows the service,
  facility (linked), date and time, in person or online, the server's status in words ("Awaiting confirmation" for
  pending, never "booked") and the payment line from the payment fields. Actions: **Cancel** only when the server would
  allow it (pending or confirmed, 24 hours or more ahead), behind a dialog that states the consequence and the refund
  route; **Call** the facility; **Join** for a confirmed online booking with an https link; **Book again**. Loading,
  error with Try again (a failure is never shown as "no appointments"), and an empty state with a way forward.
- **Security fix found on the way (A153).** The public phone lookup returned each booking's id, and an id is all
  `cancel-appointment` needs from a patient, so anyone with a patient's phone number could cancel their bookings. The
  lookup no longer returns ids or names.
- **Not done:** bookings made before this change, or without signing in, are not listed (the facility page's phone
  lookup still finds them); patient reschedule (needs a server action that moves the slot atomically); provider
  confirmation notifications.

### 10.7 Stock freshness (Phase 3, slice 1) — database applied 2026-12-19; screens live with A48

Before: "In stock" meant "the last stock figure was above zero", however old. Live 2026-12-19: of 9,907 public products
showing stock, 1,813 had been touched by a stock process in the last 7 days, 3,434 in 8–30 days, 2,456 longer ago and
2,204 never.

- **Data** (`supabase/migrations/carefind_20270319_stock_freshness.sql`, applied 2026-12-19): no new data entry. The
  date comes from CareHub's existing stock records: `stock_movements` (sales, receipts, counts, edits, restocks,
  returns, opening figures) and `stock_validation_items` (stock checks, including those that changed nothing). Product
  deletion, merge/unmerge and operating-model switches are excluded as bookkeeping. Kept by triggers that can never
  block the stock write that fires them; backfilled from history; read by the public only as
  `carefind_products.stock_checked_at` (the table itself is closed). The PGlite test caught a trigger bug before release
  (a stock check would have failed reading a column its table lacks).
- **One rule** (`lib/stockAvailability.js`, `components/StockAvailability.jsx`): confirmed within 7 days → **In stock**
  or **Low stock** (the seller's own reorder level) with "Updated 2 days ago"; older → **Last recorded in stock** with
  "Updated 3 weeks ago · confirm with the seller"; never → **Stock not confirmed**; zero → **Out of stock**. Colour only
  with words. Shown on product cards (medicine search and shop), the shop item page, a medicine's "where to buy" list and
  the facility page (replacing raw "Stock: 12"). The shop still lets a buyer try an unconfirmed item; only "out" blocks
  the cart.
- **Ranking**: on a medicine's page, sellers with recently confirmed stock come first, then the rest by distance and
  price; out of stock stays last. Medicine search follows the same rule since 2026-12-20 (`carefind_20270325`, applied):
  within the name-match group, confirmed in stock first (a listing with no business counts here, having no stock
  process to confirm), then business listings whose stock is unknown, unconfirmed or older than 7 days, then out of
  stock; distance orders each tier. The browser fallback (`rankProducts`) mirrors it. Live check: "amox" kept the same
  100 results, reordered with its 24 confirmed listings first; "paracetamol" and "vitamin" match more than 100 rows, so
  the cut now keeps more confirmed listings; the browse list with no search term was unchanged. PGlite test
  `searchStockFreshness.db.test.js`.
- **Search engines**: structured data claimed `InStock` for every priced offer. Now `InStock` only when confirmed,
  `OutOfStock` at zero, and no availability claim otherwise.
- **MED Market (2026-12-20)**: the shop's default order (Shop.jsx) weighs the stock date the same way: confirmed in the
  last week, then older or never confirmed, then distance. The date was already on each item (the shop reads product
  details from `carefind_products`); an earlier note here said it was not, which was wrong. An explicit sort (price,
  newest, rating) is left as chosen. Test `Shop.nearby.test.jsx`.
- **Filter (2026-12-20)**: MED Market's "In stock only" box was ticked by default but filtered nothing (the shop
  never lists sold-out items), and its label claimed "in stock" for items reading "Stock not confirmed". Replaced, by
  the owner's choice, with "Stock confirmed this week", unticked by default: ticked, it keeps only items whose stock was
  updated in the last 7 days, and an empty result says why and how to see every item. Offered only on the shop tab,
  where it works. On 2026-12-20, 0 of the 8 items for sale were confirmed, which is why it is not on by default.
  Tests: `Shop.filters.test.jsx`, `FilterSheet.test.jsx`.
- **Filter sheet (2026-12-20)**: the sheet offers only what each tab applies. Shop gets every filter; Products gets
  the sale type only (the one filter medicine search takes); Facilities and Professionals have no Filters button
  (their own controls are on the page) and the location field takes the full row. The badge and "Active" chips count
  only the tab's own filters. The "Max ₦" field no longer runs past the edge at 360px. The sheet is now a labelled
  modal dialog (focus moves in on open and back on close), the sale type says which is chosen, the section titles
  name their controls, and each chip's × has a name and a 24px target. Tests: `FilterSheet.test.jsx`,
  `Search.test.jsx`; checked in a browser at 360px on all four tabs.
- **Seller prompt (2026-12-20, CareHub; live once CareHub is deployed)**: Stock Validation names the CareFind listings with stock but
  no check in 7 days and adds them to the count 50 at a time; CareFind Profile shows the number with a link. Found and
  fixed on the way: the count screen dropped products found right, so a count never confirmed them; every counted line
  is now saved (no stock movement for an unchanged one). On 2026-12-20, 8,190 of 14,375 business listings, across 13
  businesses, needed a check (largest: 1,556). Details: [Stock-Ledger.md](../architecture/Stock-Ledger.md)
  "Products counted and found right".

### 10.8 Facility search with distance (Phase 3, slice 2) — database applied 2026-12-19; screens live with A48

Before: the Facilities tab read rows in name order and could only sort what it had already loaded; a "Near me" switch
existed in code but nothing ever turned it on.

- **Data** (`supabase/migrations/carefind_20270320_facility_search.sql`, applied 2026-12-19):
  `search_carefind_businesses(query, place, types, bookable, lat, lng, limit, offset)` returns ranked ids with
  `distance_m`. It runs with the caller's rights, so the public sees only active, listed facilities, exactly as before.
  Order: name matches first, then nearest, then name. A facility without a valid location (none, out of range, or 0,0)
  has no distance and comes after those that have one; nothing is invented.
- **Location**: sent only when the patient has already shared it on this device (rounded to about 100 m). Correction
  2026-12-20 (A158): the shared location hook did show the browser's prompt when Search, a facility page or a medicine
  page opened. It is now opt-in: **Use my location** or a chosen place (since A159 a permission already granted no
  longer starts it; [CareFind-Geospatial-Services.md](../architecture/CareFind-Geospatial-Services.md) §3). Without it the list is in name order, as before.
- **Screen**: the tab keeps the server's order, so "Show more" only appends. With a location it says "Closest matches
  first, using your location." Loading, error with Try again, and empty states are unchanged.
- **Safe rollout**: if the function is not installed, the app warns in the console and uses the previous query.
- **Checked**: PGlite test of the SQL (8 cases); screen tests; live call as anon; 360px browser check (nearest first,
  distance labels, no overflow).
- **Found on the way**: anonymous reads can see some private business columns (CODE_AUDIT A154). Fix prepared as
  `carefind_20270321_close_anon_business_columns` (revokes seven columns from anon; tested; **applied to production 2026-12-19**, live check passed).

### 10.6 Five destinations everywhere (Phase 2, slice 2) — done, tested, checked in a browser; live with A48

- Phone bottom bar: **Home** (`/`), **Discover** (`/search`, with the cart count), **Appointments**, **Community**
  (`/feed`), **Account** (`/profile`). Desktop sidebar: the same four plus Account at its foot, Health news under
  Community, and Create for signed-in users as before.
- Each screen marks exactly one destination as current (`aria-current="page"`); a screen outside the five marks none.
- Create left the bottom bar: it is an action, not a destination. On phones the feed shows its own **Create** button
  above the bar, which opens the same selector in place (logged as `feed-fab`).
- `/` shows the bottom bar on phones, so Home is a real destination. The home page's header landmark is now named
  "Site", so a phone no longer has two navigation landmarks both called "Primary".
- Bare `/search` opens **Products** (medicine search); the Shop is one tab away (J16).
- Checked at 360px: all five labels fit, no horizontal overflow, the Create button clears the bar.

## 11. Content and consistency findings

- Unsupported claims removed: "✓ Verified", "Verified on CareHub", "Black-owned" (J6); sample ratings and prices (J1).
- Mislabelled action: "Sign up" went to search (J7).
- Terminology to unify (Phase 2): "MedMarket" / "Shop" / "Products" / "Marketplace" name overlapping things; "Facilities"
  vs "Businesses"; "Book Appointment" in Title Case beside sentence case elsewhere.
- `About.jsx` still hot-links an Unsplash photo (low-bandwidth and availability risk).
- Business hours are free text (`businesses.hours`), so no "open now" can be stated truthfully until hours are structured.

## 12. Security and trust requirements

**Verification ladder** (target data model, Phase 1–3; none of the upper levels exists yet):
listing submitted → contact confirmed → business claimed (exists: `business_claims`) → documents reviewed (exists for
professionals only: private credential bucket, manual approval) → registration checked against a public register (PCN
offers premises and pharmacist checks) → regulator verification → expired / renewal due. Each level records **who
checked, when, against which source and evidence**, and is shown in words, never as a bare tick. No direct regulator
integration is claimed anywhere.

Already sound (earlier audits): credential documents in a private bucket with signed URLs; storage upload guards
(A72, A96); admin permissions enforced server-side (A95); the side-effect report states it is not a regulatory submission.

Closed: A145 QA records (2026-12-19). Fixed in code, live with A48: A153 (the public appointment lookup returned the
id that cancels a booking). Open: A146 product visibility, A151 QA logins with a known password. Health content governance (author,
designation, references, review dates, corrections) builds on News's existing author and review model in Phase 5.

## 13. Accessibility requirements

Target WCAG 2.2 AA. Applied in this programme: one `<h1>` per page; labelled `role="search"` form; real labels on
fields; targets ≥ 44px; `aria-pressed` on filter chips; `role="alert"` on the failed-search state; header no longer
hidden behind `role="img"`; no first-viewport motion, and reduced-motion respected below. Checked: keyboard order on
the home (logo, Sign in, Sign up, Menu, search, place, Search, tasks), no horizontal overflow at 360px and 1366px.
Not yet audited: colour contrast across the app, screen-reader pass on discovery, consistent help placement (3.2.6).

## 14. Technical recommendations

1. **Server-side facility search** (A148): a `search_carefind_businesses(q, lat, lng, radius, types, bookable, limit,
   cursor)` function like `search_carefind_products`, with keyset paging and distance only for coordinates that pass
   `lib/geo.js`'s rule. Replaces the browser sort and the dead `nearMe` state.
2. **Stock freshness** (A147): `products.stock_confirmed_at`, set by CareHub stock writes (sale, count, purchase, edit),
   and one availability rule shared by card, profile and drug page: *in stock* (confirmed ≤ 7 days), *low* (≤ reorder
   level), *out*, *unconfirmed* (older or never), *price on request*.
3. **Patient appointments** (A149): read the patient's own `appointments` under RLS; show the server's status only.
4. Keep one source of truth: CareHub owns stock and listings; CareFind reads views. No CareFind-side copies.

## 15. Prioritised roadmap

| Phase | Next slices, in order | Depends on |
|---|---|---|
| 0 | Done: baseline, research appendix, this document | — |
| 1 | **A48 release** (owner, Vercel); decide A146; rotate or disable QA logins (A151); business verification ladder, data model first | Owner |
| 2 | Done: five destinations (§10.6), `/search` opens Products. Next: one name for the medicine marketplace; design-system card, chip and empty-state components extracted from this slice | A48 |
| 3 | Done: stock freshness and freshness in medicine search ranking (§10.7), facility search with distance (§10.8). A154 option B steps 1–2 done (public listing view live; CareFind reads it); step 4 after the A48 release. Done 2026-12-20: CareHub prompt to confirm stale listings (§10.7, live once CareHub is deployed). Next: facility contact decision (A150); structured hours; lab test catalogue | Migrations need owner approval |
| 4 | Done: Appointments screen with cancel (§10.5). Next: patient reschedule (server action); provider confirmation notifications; rate-limit the phone lookup (A153) | A119 live |
| 5 | Health content governance; reporting from every post; professional profile ↔ verified credentials | — |
| 6 | Contrast and screen-reader audit; slow-network tests; end-to-end patient journeys in CI | — |

## 16. Acceptance criteria

A slice is complete only when interface, query, database, permissions, error/empty/loading states, responsive layout and
tests work together, **and it is live** (A48). Slices 10.1–10.3 and 10.5–10.7 meet everything except "live". For every later slice:
no claim without data behind it; no placeholder actions; every failure shown as a failure; every listing state dated.

## 17. Success metrics

Kept separate: **contact attempts** (call, WhatsApp, directions taps: `contactLeads`) are not **outcomes**.

| Metric | Definition | Source |
|---|---|---|
| Search success rate | Searches followed by a profile view or contact within the session | `search_logs` + contact leads |
| Zero-result rate | `found = false` / all searches, by tab and type | `search_logs` (exists) |
| Facility search failure rate | Error states shown / facility searches | client log (to add) |
| Stock freshness | Share of public products confirmed in the last 7 days | `carefind_products.stock_checked_at` (1,813 of 9,907 in stock, 2026-12-19) |
| Listing completeness | Facilities with coordinates, hours, phone, services | `businesses` (7 of 30 located today) |
| Booking request → confirmation | Confirmed / requested, and median time to confirm | `appointments` |
| Payment failure rate | Failed / started payments | payments tables |
| Incorrect listing reports | Reports per 100 listings, and time to resolve | reports (to add for listings) |
| Accessibility task completion | Keyboard-only and screen-reader completion of the five core journeys | Phase 6 test runs |

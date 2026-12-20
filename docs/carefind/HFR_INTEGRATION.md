# Federal Health Facility Registry (HFR) integration

CareFind reads official facility records from the Federal Ministry of Health's Health Facility Registry, keeps them
apart from CareFind businesses, and lets an admin link the two after review. This file covers what is built, what it
needs to run, and how to switch it on.

**Status (2026-12-20): built and tested with fixtures only. Not operational.** Two things are missing:

1. **An HFR API key.** Approved developers get one from the registry. It is not in this repository and must never be.
2. **The response format.** The official documentation was read on 2026-12-20 (see below). It documents the request
   but not a successful response for the facility endpoints, so where the list sits, how the last page is signalled
   and the facility field names are unknown. `apps/carefind/api/_lib/hfr/schema.js` therefore still holds
   `HFR_SCHEMA = null`. They are to be copied from one real response once a key exists; nothing has been guessed.

Until both are in place, **Sync now** makes no request to the registry. It records a run with status `not_configured`
and the reason, and the admin screen shows what is missing. No registry data is shown to patients, because none has
been imported.

## What the brief states (and the code relies on)

| Fact | Where used |
|---|---|
| REST v1 base URL `https://backend.hfr.fmohconnect.gov.ng/api/v1` | `config.js` `DEFAULT_HFR_BASE_URL` |
| FHIR base `https://backend.hfr.fmohconnect.gov.ng/api/fhir` | Not used: REST v1 is enough for a read-only import |
| Authentication: `X-API-Key` header | `client.js` |
| Read-only JSON API | The client sends only `GET` |

Everything else comes from `HFR_SCHEMA`, which is validated (`validateSchema`) before any request: the facilities path,
fixed query parameters, the pagination style (page numbers or a "next" link), where the items are in the response, and
which response field holds each value.

## What the documentation states (read 2026-12-20)

Documentation: `https://backend.hfr.fmohconnect.gov.ng/docs/`, linked from `https://hfr.fmohconnect.gov.ng/developers`.
The API root (`GET /api/v1`) answers without a key and lists the endpoints.

| Fact | Documented value |
|---|---|
| Facility endpoints | `GET /facilities` (hospitals and clinics), `/pharmacies`, `/laboratories`, `/imaging`, each with `/{id}`; `/facilities/{id}/services`; `/facilities/statistics` |
| Lookups | `/lookups/states`, `lgas`, `wards`, `facility-types`, `facility-levels`, `ownership`, `ownership-types`, `operational-statuses`, `registration-statuses`, `license-statuses`, `accreditation-statuses`, `service-categories`, `services` |
| Paging | `page` (from 1), `per_page` (1 to 100, default 25) |
| Sorting | `sort_by`: `facility_name`, `state`, `lga` or `updated_at`; `sort_order`: `asc` or `desc` |
| Filters | `search`, `state_id`, `lga_id`, `ward_id`, `facility_type_id`, `facility_level_id`, `ownership_id`, `ownership_type_id`, `operational_status_id`, `registration_status_id`, `license_status_id`, `has_coordinates`, `service_ids` |
| Authentication | `X-API-Key` header. Without it: `401 {"status":"error","code":"MISSING_API_KEY", ...}` (confirmed live) |
| Rate limit | `x-ratelimit-limit: 60` per the example headers |
| Getting a key | A self-service request (`POST /api/v1/request-key`); an HFR administrator approves it and the key is emailed. `GET /api/v1/request-key/status` checks a request by email |
| **Not documented** | A successful response for the facility endpoints: the envelope, the paging metadata and every facility field name |

The registry also exposes FHIR `Organization` resources with ids prefixed by type (`hosp-`, `lab-`, `pharm-`, `img-`).
They are not used.

## Switching it on

1. **Request a key** through the registry's developer page (`https://hfr.fmohconnect.gov.ng/developers`). The request
   is made in the owner's name and the key arrives by email. Keep it in a password manager, not in chat or email
   threads.
2. **Fill in `HFR_SCHEMA`** in `apps/carefind/api/_lib/hfr/schema.js`. Take the request side from the table above:
   `facilitiesPath: '/facilities'`, `pageParam: 'page'`, `pageSizeParam: 'per_page'`, `pageSize: 100`,
   `firstPage: 1`, `maxRequestsPerMinute: 60`, and `query: { sort_by: 'updated_at', sort_order: 'asc' }` so pages are
   stable while reading. Take the response side (`itemsPath`, `totalPagesPath` and `fields`) from **one real response**
   made with the key, because the documentation does not show it. Set `verifiedAgainst` to the documentation URL, the
   date, and "response sample of <date>". If a field is not in the response, leave it out: optional fields are stored
   as empty, and empty is better than wrong.
3. **Add a contract test** that uses one real response page, saved with identifying details removed, so a change in the
   registry's format fails a test rather than a sync.
4. **Apply the migration** `supabase/migrations/carefind_20270413_healthcare_access_foundation.sql`, with the owner's
   go-ahead (repository rule: migrations are tested on PGlite and applied only when the owner approves).
5. **Set the server variables** in Vercel (Production, and Preview only if needed):
   - `HFR_API_KEY`: the key. It is server-only. Never give it a `VITE_` prefix.
   - `HFR_API_BASE_URL`: optional. Only `https://backend.hfr.fmohconnect.gov.ng/...` is accepted.
   - `HFR_SYNC_TIME_BUDGET_MS`: optional, default 8000. How long one run reads before it stops itself.
6. Grant the **Healthcare data** permission (`healthcare_data`) to the admin role that will run syncs (Admin, Teams &
   roles). Super admins have it already.
7. Open **Admin, Healthcare data** and choose **Start a full sync**. Then check the run's counts and its **Problems**.

## How a sync works (`api/_lib/hfr/sync.js`)

- **One at a time.** `registry_begin_sync` inserts a `running` row. A unique partial index allows only one per source,
  so a second start fails with `sync_already_running` (HTTP 409). A run that has made no progress for 15 minutes is
  marked failed by the next start, so a crashed run cannot block syncing for ever.
- **Paged reads** follow the documented pagination. The client sends `X-API-Key` and has a 20 s timeout per request.
  It retries rate limits (429) and server errors (5xx) with exponential backoff and jitter, and honours `Retry-After`.
  It keeps to the documented `maxRequestsPerMinute`, and it never follows a "next" link to another host.
- **Validation.** Each record is normalised (`normalize.js`). A record without an identifier or a name is refused and
  logged in `registry_sync_errors` with the reason. A record is still kept when it has only invalid coordinates
  (0,0, out of range, or half a pair), but with no location: no location is better than a wrong one.
- **Storage.** Each page is stored in one transaction (`registry_apply_page`), keyed on `(source, external_id)`. A new
  record is inserted. A changed one (different payload hash) is updated in place. An unchanged one only has its
  "last seen" time moved. Records are never duplicated, and a sync never changes `business_id` or a location an admin
  corrected (`verified_manual`). The raw payload goes in `registry_facility_payloads`, which only the service role
  can read.
- **Honest results.** `succeeded` means the pass reached the last page and every page was stored. `partial` means the
  run stopped at its time limit or page limit, or a page could not be stored. `failed` means nothing was stored.
  `not_configured` means no request was made.
- **Continuing.** A run that stopped part-way, with every page it read stored, can be continued with **Continue the
  stopped sync**. The database decides where to continue (`resume_from`). A run with a page it could not store cannot
  be continued: the next sync starts a new pass, so the skipped page is read again.
- **Records gone from the registry.** Only a pass that is complete and fully stored marks records
  `missing_from_source`, and only records not seen since the pass began. A partial or failed run marks nothing.
  A record gone from the registry is hidden from patients, and admins can still see it.

There is no scheduled sync yet. The project is on Vercel's Hobby plan, whose cron allowance is already used (a test
guards the cron count), and a nightly import is not needed until the key exists. To add one, call
`runHfrSync({ trigger: 'cron', resume: true-or-false })` from an existing cron handler, or add a cron once the plan
allows it.

## Registry records and CareFind businesses are separate

| | `registry_facilities` | `businesses` |
|---|---|---|
| Source | The Federal registry | The provider or CareFind staff |
| Who writes | The sync, with the service role only | The business's members, and admins |
| Public label | "Official registry record" | Its own listing |
| Booking, prices, services | Never: the registry does not say what is available today | Yes, from the provider |

The public view `carefind_registry_facilities` shows active records only, and only the columns a patient needs. Search
(`search_care_facilities`) lists a registry record only while it is **not** linked to a business. Once linked, the
business shows, with "Matches an official registry record".

### Matching (`api/_lib/hfr/matching.js`, admin only)

`suggest_registry_matches` scores the CareFind businesses in the same state. It compares the name, with generic words
such as "hospital" and "clinic" ignored, the distance (within 150 m or 1 km), the phone number and the LGA or city.
Pairs above 0.35 are saved as candidates with their reasons. A score is a reason to check, never proof. Nothing links
automatically.

- **Link** (`registry_link_business`): one record per business and one business per record. It records the specific
  verification `registry_record_matched` and writes an audit entry in `registry_mapping_audit`, in the same
  transaction. Other candidates for the record are closed.
- **Unlink** needs a reason. It revokes that verification and is audited.
- **Not the same** rejects a candidate, with an optional note.
- **Correct location** needs a reason. It sets `coordinates_source = 'verified_manual'`, which later syncs keep.

`registry_mapping_audit` is append-only: a trigger refuses updates and deletes.

## What patients see, and do not see

- "Official registry record": the facility is listed by the Federal registry, with the date CareFind last synced it.
- Never "verified", "open", "operational", "offers X" or "NHIA accredited" because of a registry record alone. Services
  and availability come only from the provider (`business_services`), and insurance only from
  `facility_insurance_listings`, each with its own source and date.

## Security

- The key is read only on the server (`process.env.HFR_API_KEY`). `publicStatus()` reports only whether it is set.
  It never appears in a response, a log line or an error message: error messages come from the status code, not from
  the registry's response body.
- Only the official host is accepted as the base URL, over HTTPS. A "next" link to another host is refused, so a
  tampered response cannot send the key elsewhere.
- Every registry table is service-role-only. The admin actions run through `POST /api/admin-auth`, which delegates to
  `api/_handlers/healthcare-admin.js`. Each action needs an active admin (`requireAdmin`) and the `healthcare_data`
  permission (`authorizeAdminAction`, deny by default). The actor is always the verified admin, never a value from the
  request.

## Files

| File | Purpose |
|---|---|
| `apps/carefind/api/_lib/hfr/schema.js` | The documented API shape (empty until confirmed); `validateSchema` |
| `apps/carefind/api/_lib/hfr/config.js` | Environment, allowed host, public status |
| `apps/carefind/api/_lib/hfr/client.js` | HTTP client: key header, timeout, retries, rate limit |
| `apps/carefind/api/_lib/hfr/normalize.js` | Record validation and normalisation, payload hash |
| `apps/carefind/api/_lib/hfr/sync.js` | One sync run |
| `apps/carefind/api/_lib/hfr/matching.js` | Match suggestions |
| `apps/carefind/api/_handlers/healthcare-admin.js` | Admin actions |
| `apps/carefind/src/modules/admin/sections/HealthcareDataSection.jsx` | Admin screen |
| `supabase/migrations/carefind_20270413_healthcare_access_foundation.sql` | Tables, functions, policies |

## Tests

- `apps/carefind/api/_lib/hfr/__tests__/hfr.test.js`: schema validation, configuration, client (header, retries,
  `Retry-After`, refused key, foreign host), normalisation, sync outcomes (not configured, success, partial, failed,
  time limit, continuing, overlap) and matching. **These use a made-up `TEST_SCHEMA`, not the HFR format.**
- `apps/carefind/api/_handlers/__tests__/healthcareAdmin.test.js`: authorisation, validation and error mapping.
- `apps/carefind/src/test/healthcare-access/healthcareAccessFoundation.db.test.js`: the SQL on PGlite (no duplicates,
  one run at a time, dead lock expiry, missing marking across a pass, corrections kept, permissions, linking and audit).

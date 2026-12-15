# CareFind: request a product that is not available (Part E, item 15)

Platform update Part E. A shopper who cannot find a product under MedMarket > Products can ask the CareFind team to
find or source it. The team sees every request in the admin panel and on the admin dashboard, and follows up using the
contact details given.

## What exists today (2026-12-15)

- **Products tab** (`src/modules/healthcare-discovery/Search.jsx`):
  - shows "No products found" for a search with no result, and nothing after the last result;
  - offers no next step.
- **Searches that find nothing** are already logged (`search_logs`, found = false): 312 in total, 45 in the last 30
  days. Admins see them under Search insights, but without anyone to contact.
- **No product-request table, form or admin screen exists.** `customer_requests` is a different thing: CareHub's
  per-pharmacy demand log, which a pharmacy keeps for its own customers.
- **Admin panel:**
  - every action goes through `/api/admin-auth` (service role);
  - the action is checked against `ADMIN_ACTIONS` (`lib/adminAccess.js`) before anything is read;
  - sensitive actions are written to `admin_audit_log`;
  - private files are shown through 5-minute signed links (as for credentials);
  - the dashboard counts are each gated by their section's permission.
- **The CareFind API** is one serverless function (`api/router.js`), so a new endpoint adds no function.

## Plan

### E-a: data (`supabase/migrations/carefind_20270312_product_requests.sql`)

- **Table `product_requests`:**
  - the request: `product_name` (required), `details` (strength, brand, form, quantity…), `search_query` (what was
    searched);
  - the requester: `requester_name` (required), `phone` and/or `email` (at least one), `location` (optional), `user_id`
    when signed in;
  - `photo_path` (optional);
  - follow-up: `status` (new, in progress, found, not available, closed), `admin_note`, `handled_by`, `handled_at`;
  - `created_at`, and `ip_hash` (a keyed hash, never the address) for the rate limit.
- **Access:**
  - RLS on with no policies; anon and authenticated hold no privileges;
  - only the server (service role) reads or writes, through the submission endpoint and the admin API.
  - A requester's contact details are personal data and are never readable from the browser.
- **Retained:** a trigger refuses DELETE, so a request cannot disappear. Deleting a user account keeps the request and
  clears its `user_id` (ON DELETE SET NULL). An erasure request is handled as a deliberate, recorded maintenance step.
- **Private bucket `product-request-photos`:** 5 MB, JPEG, PNG or WebP; no storage policies, so the server alone writes
  and signs.
- **`submit_product_request(...)`** (service role only) checks the rate limit in the database, so it holds across
  serverless instances:
  - at most 5 requests an hour from the same network (`ip_hash`);
  - at most 5 a day for the same phone or email.

### E-b: submission (`api/_handlers/product-request.js`, `POST /api/product-request`)

- **Guests may submit.** The requirement asks for name and contact details, so no account is needed. When the caller
  is signed in, the request records the user.
- **Validation:**
  - lengths;
  - a Nigerian or international phone number, and/or a valid email;
  - a hidden honeypot field.
- **Photo:**
  - resized in the browser (`utils/imageResize.js`, 1280 px JPEG) and sent with the request;
  - the server checks it is really an image from its first bytes, not its name, and that it is at most 3 MB;
  - it is stored under the new request's id; if the database step fails, the photo is removed again.
- **Answer:** the reference number only. Errors are plain sentences, never database text.

### E-c: the shopper's side (CareFind)

- **"Can't find this product? Request it"** in two places:
  - in the Products tab's empty result;
  - after the last result, for when what is listed is not what they need.
- **`ProductRequestForm`** (a dialog):
  - product name, prefilled from the search;
  - details;
  - an optional photo with a preview and a Remove button;
  - name, phone, email and area, prefilled for a signed-in user.
- **States:**
  - field errors linked to their inputs;
  - Sending…;
  - a confirmation with the reference number and what happens next;
  - a retryable error that keeps everything typed.
- Keyboard and screen-reader usable; a full-height sheet on phones.

### E-d: the CareFind team's side (admin)

- **Permission:** a new key `product_requests` (section "Product requests", under Business & Commerce). The super
  admin has it; other roles can be granted it in Teams & roles.
- **Actions** (`ADMIN_ACTIONS`):
  - `list_product_requests`: newest first; filter by status; search by product, name, phone or email; paged;
  - `product_request_photo_url`: a 5-minute signed link, recorded in the audit log;
  - `update_product_request`: status and note, recorded in the audit log with before and after.
- **Section:**
  - each request shows the product, its details, the searched words, the photo, the requester's name, phone, email
    and area, and the date and time;
  - Call, WhatsApp and Email links to contact the requester;
  - status and note.
- **Dashboard:** "New product requests" count, linked to the section (only for admins with the permission).

## Security implications

- **Contact details:** visible only to admins granted `product_requests`, and only through the server. Every photo view
  and status change is in the audit log.
- **Public endpoint:** the abuse surface is spam and storage filling.
  - Bounded by the database rate limits, the size and type checks, and the honeypot.
  - No guest can write to the database or to storage directly.
- **Network address:** never stored. `ip_hash` is a keyed SHA-256, kept only to count requests.

## Tests

- **PGlite:**
  - no browser access (anon and authenticated cannot read, insert or update);
  - DELETE refused;
  - checks on the fields;
  - the rate limits in `submit_product_request`.
- **Endpoint:**
  - validation, honeypot, guest and signed-in;
  - photo type and size;
  - photo removed when the database step fails;
  - rate-limit answer;
  - no database text in errors.
- **Admin API:** permission gating (deny without the key), listing, signed photo link with audit, status update with
  audit.
- **Screens:** the request link on an empty and a non-empty result, form validation, photo optional, success, error
  with retry, and the admin section and dashboard count.

## As built (2026-12-15)

Built as planned. Where the build differs from the plan, or adds to it:

- **Shared rules:** `src/lib/productRequest.js` holds the field limits, the validation, the photo types and
  `referenceFor` (the `PR-XXXXXXXX` reference). The form, the endpoint and the admin section all import it; the
  database checks the same limits again.
- **Shopper side:**
  - `src/modules/product-requests/ProductRequestForm.jsx`: the dialog and `ProductRequestPrompt` (the full card in the
    empty result, the compact "Request it" link after the last result). Mounted only while open, so each opening starts
    fresh with the latest search as the product name.
  - `src/modules/product-requests/productRequestService.js`: `preparePhoto` (JPEG, PNG or WebP only; shrunk to 1280 px
    on the long side; refused if still over 3 MB) and `submitProductRequest` (sends the signed-in shopper's token when
    there is one; a guest sends none; network and server failures go to Sentry).
  - **The photo never blocks sending:** a photo the browser cannot use is never attached, and its message says the
    request can go without it. If the server refuses only the photo, the form sends the request again without it and
    the confirmation says the photo was not saved.
  - Wired into `modules/healthcare-discovery/Search.jsx` (Products tab).
- **Admin side:**
  - permission key `product_requests` (`lib/adminAccess.js`), the menu item under Business & Commerce
    (`navigation.js`), the section `sections/ProductRequestsSection.jsx`;
  - `list_product_requests` does not send the storage path, only `has_photo`; the photo is reached through
    `product_request_photo_url`, which checks again that the path is inside the request's own folder;
  - `update_product_request` records `handled_by` and `handled_at` from the verified session; the response says
    whether the audit entry was written (`audited`);
  - dashboard metric `new_product_requests` in the "Needs attention" group (`lib/dashboardMetrics.js`), counted only
    for admins holding the key.
- **Not built:** telling the shopper by email or SMS when the status changes. The team contacts them with the Call,
  WhatsApp and Email links. A notification can be added later without changing the data.

### Tests

| Area | File | Tests |
| --- | --- | --- |
| Database (PGlite) | `src/test/product-requests/productRequests.db.test.js` | 18 |
| Validation rules | `src/lib/productRequest.test.js` | in 28 with the endpoint |
| Endpoint | `api/_handlers/product-request.test.js` | |
| Admin actions | `api/_handlers/admin-auth.productRequests.test.js` | 12 |
| Admin section | `src/modules/admin/sections/ProductRequestsSection.test.jsx` | 5 |
| Form and service | `src/modules/product-requests/*.test.*` | 16 |
| Products tab | `src/modules/healthcare-discovery/Search.test.jsx` | 2 added |

### Release (applied and probed live 2026-12-15)

- **Applied:** `carefind_20270312_product_requests` (version 20261215030235) and the follow-up
  `carefind_20270313_product_requests_retention` (version 20261215030433).
- **Why the follow-up:** the first live probe showed `service_role` holding DELETE and TRUNCATE on the table.
  - Supabase's default privileges grant every table privilege to `service_role`, and 20270312 revoked only from the
    browser roles.
  - DELETE was still stopped by the row trigger, but TRUNCATE fires no row trigger.
  - The follow-up revokes DELETE, TRUNCATE, REFERENCES and TRIGGER from `service_role`, and adds a BEFORE TRUNCATE
    trigger that refuses everyone else.
  - The PGlite fixture now applies Supabase's default privileges, so a migration that forgets to take them back fails
    its tests. Checked: without the follow-up, 3 tests fail.
- **Probe:** run as `service_role` in a transaction that was rolled back, so no row was left (table has 0 rows after).

| Check | Result |
| --- | --- |
| RLS on, no policies; anon and authenticated: no read, insert or update, no submit function | yes |
| `service_role` privileges | exactly INSERT, SELECT, UPDATE |
| Bucket `product-request-photos` | private, 5 MB, JPEG/PNG/WebP, empty |
| Submit through the function, input tidied, status `new` | yes |
| Follow-up (status, note, handled_at) can change | yes |
| Phone (a submitted field) changed | refused |
| DELETE and TRUNCATE by `service_role` | permission denied |
| 6th request from one network in an hour | refused (P0001) |
| No phone or email | refused (22023) |
| Security advisor | only "RLS enabled, no policy" (INFO, intended) |

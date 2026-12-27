# Laboratory operations

**Migration:** `supabase/migrations/carehub_20270436_diagnostic_operations.sql` (applied to production 2026-12-27) and
`carehub_20270438_diagnostic_details.sql` (**not applied yet**; the screens show less until it is). On a database without
it a hospital keeps its laboratory workspace and a stand-alone laboratory its bench, exactly as before.

Orders, samples, results, validation, release, amendments and critical alerts are the existing hospital laboratory
(`docs/architecture/Hospital-Laboratory.md`). This adds what surrounds them. Nothing there was replaced.

## What it adds
| Section | What it does |
|---|---|
| Queue and results | The existing workspace, plus queues for rejected samples and cancelled requests, search (name, visit, test, reference, sample number), priority and payment filters, referral, "past its time", and a printed sample label with a QR code. Scanning the label into the search opens the request, whichever queue it is in |
| New request | A client has tests without a doctor's visit: find or add the client, choose several tests, priority, who referred them and when. A reference number is given |
| Billing | What each client has to pay, what was paid (with its sale), what was waived and why |
| Tests and prices | Code, name, description, category, specimen, preparation, price, turnaround, offered or not. Ten common tests can be added by name |
| Quality control | The laboratory's own controls, limits, lots and runs |
| Equipment | Register (maker, model, installation date, service provider), documents, maintenance and calibration dates, history, status |
| Consumables | What one test uses, from Inventory, in any of the product's units |

## Rules
- **Identity.** The client is the business's own client record. The visit names the client; nothing copies them, so merging
  duplicates still works. Clients are never merged automatically.
- **No invented figures.** Prices, units, reference ranges and control limits are the laboratory's. A result without a range
  gets no flag. A test without a price makes no charge.
- **Charges.** One per ordered test, at the price of that moment. It is paid by an ordinary POS sale whose line names
  `charge_id`; the database links them, checks the price and refuses a second payment. Removing the line, or deleting the sale,
  makes it payable again. Cancelling an unpaid test cancels its charge.
- **Results are never held back for money.**
- **Quality control.** A control marked "needed to release" holds back its test until its last run passed and is recent
  enough. Runs cannot be edited or deleted.
- **Consumables** are taken once per test through the stock ledger. A shortage is listed and can be retried; it never stops
  a result. A repeat run is an ordinary stock adjustment.
- **Notification.** The person who ordered is told when all results are in. The message carries no values.

## Details since `20270438`
- **Queue.** `diagnostic_lab_queue` splits, searches, filters, counts and pages in the database. Closed requests are listed for
  90 days; the patient's record keeps them all.
- **Samples** keep where they were collected and their condition on receipt. Neither can be changed afterwards.
- **Files on a result** (JPEG, PNG, WebP, PDF, DICOM) are added before validation. A doctor sees them once that result is
  released. To add one later, amend the result: the file waits for the amendment's release. Same private store and record
  of openings as `IMAGING_OPERATIONS.md`.
- **Referral.** Received, accepted, sent to another facility (which one), declined (why), report sent. It is a record: it
  cancels no test. Reception, the laboratory and imaging can update it.

## At the POS
Only at a hospital or laboratory, and only when the chosen customer owes for tests, one line offers to add them. The till is
otherwise unchanged. A charge line is sold once at its listed price; use the sale discount to reduce it.

## Data
`diagnostic_services`, `diagnostic_requests`, `diagnostic_charges`, `lab_qc_controls`, `lab_qc_runs`,
`diagnostic_equipment`, `diagnostic_equipment_events`, `diagnostic_consumables`, `diagnostic_consumable_use`. Keys, indexes,
functions and the rollback are in the migration's header. No existing row is changed.

## Security
- Row level security on every table; no direct writes; every write is a function that checks the caller. `anon` can run none.
- Prices, limits, equipment details, consumables and waivers: the owner or a hospital administrator. Requests, runs and
  equipment entries: laboratory staff. Requests: reception too.
- Charges name the test, which is health information. They are read by reception, laboratory, imaging and people whose role
  has the till, and by no one at another business.
- `hospital_can_configure` now also accepts the owner of a business of type `laboratory`, so it can keep its own catalogue.

## Screens
`apps/carehub/src/modules/diagnostics/` (shared with imaging), `modules/hospital/results/LabWorkspace.jsx`,
`modules/pos/UnpaidTests.jsx`.

## Tests
| Suite | Covers |
|---|---|
| `apps/carefind/src/test/hospital/diagnosticOperations.db.test.js` | Rights, requests, charges, quality control, equipment, consumables (20) |
| `apps/carefind/src/test/hospital/diagnosticDetails.db.test.js` | Queue, samples, files, referral, equipment, and the imaging details (11) |
| `scripts/db-tests/diagnosticSales.pglite.mjs` | Charges through the real sale, edit and delete functions (30) |
| `modules/diagnostics/laboratoryOperations.e2e.test.jsx` | The real screens against the real database functions |
| `modules/diagnostics/service.test.js`, `modules/pos/UnpaidTests.test.jsx`, `modules/pos/POS.unpaidTests.test.jsx` | Rules and the till |

## Deploying
Apply `20270436` after the hospital migrations to `20270220`; `20270432` (product units) first if units are wanted for
consumables. `20270438` goes after `20270437`. Then the owner sets prices. Requests made before a price was set can be charged from Billing (30 days back).

## Limits
- Payment status is shown, not enforced.
- Printing uses the browser's print dialog and a 50 × 25 mm label. No analyser is connected.

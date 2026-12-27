# Imaging operations

**Migrations:** `carehub_20270436_diagnostic_operations.sql` (shared with the laboratory) and
`carehub_20270437_imaging_operations.sql`. Both were applied to production on 2026-12-27. `carehub_20270438_diagnostic_details.sql` is **not applied
yet**; the screens show less until it is. On a database without them, imaging shows its worklist
and reports exactly as before.

Ordering, performance, findings and impression, verification, release, amendments and printed reports are the existing
radiology workflow (`docs/architecture/Hospital-Radiology-and-Reports.md`). Nothing there was replaced.

## What it adds
| Section | What it does |
|---|---|
| Worklist and reports | The existing workspace, plus search, reference, referral, machine and payment |
| New request | A client or a referral without a doctor's visit: scans, priority, indication, who referred them, from where and when |
| Billing | As in the laboratory: charges, payment at the POS, waivers with a reason |
| Scans and prices | Code, name, description, the machines that can do it, modality, body part, preparation, price, length |
| Equipment | Register (maker, model, installation date, service provider), documents, maintenance and calibration dates, history, status |
| Consumables | What one scan uses; taken from stock when it is performed |
| Images and files | On each examination: JPEG, PNG, WebP, PDF, DICOM, up to 50 MB each, 50 per examination |

## Booking a machine
- `schedule_imaging` takes a machine and a length: the one given, else the price list's, else 30 minutes.
- A machine that is not in service cannot be booked. Two examinations never overlap on one machine; the machine's row is
  locked while booking, so two people booking at once cannot both succeed.
- When the price list names the machines of a scan, only those can be booked for it (`20270438`).
- A member of imaging can be named on the booking. Their bookings may overlap, since one person can run two machines.
- A booking without a machine is still allowed, for hospitals that do not list theirs.
- Each booking keeps one ordinary appointment. It moves, completes and is cancelled with the examination. Appointments
  shows it as "Imaging examination", never the scan's name, because every member of the business can read appointments.
- Reception or Imaging can mark the patient arrived; it is one fact, shown in both. "Start examination" records when and by whom.
  Neither is a new status in the database: the examination stays scheduled until it is performed. Moving the time clears both. Moving or cancelling is done in Imaging.
- The hospital's usual notices and reminders apply, with the client's consent and no clinical detail.

## Files
1. The database issues a path to this person for this file.
2. The file goes to the private bucket `imaging-files` with that person's own session.
3. The database checks that it arrived and takes its size and type from storage.

Opening a file records who and when, then gives a link that works for two minutes. A doctor sees and opens files once the report
is released. A removed file can no longer be opened; its record, the reason and the stored object stay.

## Data
`imaging_requests` gains `equipment_id`, `duration_minutes`, `appointment_id`. New: `imaging_files`,
`imaging_file_access`. Since `20270438`, `imaging_files` also holds the files of a laboratory test or a piece of equipment
(exactly one of the three). No existing row is changed.

## Security
- No public access, and no update or delete rule on the bucket. SVG, HTML and office files are refused.
- `imaging_files` and `imaging_file_access` cannot be read directly, only through functions that check role and visit.
- The screen checks a file's first bytes, not its name. **Nothing scans for viruses.**
- `anon` can run none of the functions.

## Tests
| Suite | Covers |
|---|---|
| `apps/carefind/src/test/hospital/diagnosticDetails.db.test.js` | Machines per scan, staff, arrival and start, referral, files of tests and equipment (11, shared with the laboratory) |
| `apps/carefind/src/test/hospital/imagingOperations.db.test.js` | Booking, appointment, files, rights, client merge (11) |
| `apps/carefind/src/test/hospital/diagnosticConcurrency.pg.test.js` | On real PostgreSQL: nine people booking one machine at once, nine tills taking one payment; one succeeds (2, needs `PG_CONCURRENCY_URL`) |
| `modules/diagnostics/imagingOperations.e2e.test.jsx` | The real screens against the real database functions |

The storage rules were tested against a copy of the storage tables, not the live Storage service. Check one upload and one
opening after applying.

## Deploying
Apply `20270436`, `20270437`, then `20270438`. Add machines, then prices and lengths. The Supabase project's upload limit must allow
50 MB.

## Limits
- No DICOM viewer: the file opens or downloads in the browser. Studies can still be linked to an outside viewer.
- Equipment documents are read by that service's staff and the owner; opening one is recorded too.
- An upload left unfinished stays as a pending row and is never shown.
- A client record that has an appointment cannot be merged into another (an existing rule), so one with a machine booking
  cannot either.

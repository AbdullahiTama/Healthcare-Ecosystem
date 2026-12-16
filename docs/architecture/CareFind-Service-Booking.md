# CareFind service booking (CODE_AUDIT A119)

Status: fixed in code 2026-12-15. Migration `carefind_20270318_service_booking_slot` **applied live 2026-12-15**, check passed (section 6). The app release is still needed.

## 1. What was wrong

Read on the live database on 2026-12-15:

| Finding | Effect |
|---|---|
| `appointments` has no `service_id` and no `amount` column. `carehub_20260828_business_services` is recorded as applied, but those two columns are missing. | — |
| `book_appointment_slot` inserts both columns. | Fails on every call. |
| `api/_handlers/booking.js` then fell back to a direct insert that **also** wrote `service_id` and `amount`, for every booking. | PostgREST refuses unknown columns, so **every CareFind booking failed**, with or without a service. The last CareFind booking live was created 2026-08-27. |
| The function stored the time as `HH:MM:SS` and left `source` at its default `carehub`. | A service booking would not look like a CareFind booking. Paying with CareCoins refuses it (`source <> 'carefind'`). |
| The one-active-appointment-per-slot unique index of 20260828 does not exist live. | Nothing in the database stops a slot being booked twice. |
| Visitors cannot read `service_availability` (RLS allows the business's own staff only), and the form also selected a column that does not exist (`start_time`). | The form always showed the daily slots, while the API checked the service's slots. |
| The API compared slot times from Postgres (`HH:MM:SS`) with the request's `HH:MM`. | Every service slot would have been refused. |
| On any unexpected function error the API fell back to a plain insert. | That fallback skips the slot lock. |

The handler tests passed because the shared fake Supabase client accepts any column.

## 2. The fix

**Migration `carefind_20270318_service_booking_slot`:**

1. Adds `appointments.service_id`: nullable, references `business_services`, `on delete set null`, with a partial index.
2. Adds the unique index `appointments_one_per_slot` on `(timeslot_id)` where status is pending or confirmed.
   - No live row has a timeslot, so it cannot fail on existing data.
   - No business/date/time index is added, because CareHub staff may book two clients at one time.
3. Rewrites `book_appointment_slot` with the same signature, on the live columns:
   - the fee is in `fee_amount` only, set only when above zero;
   - the time is stored as `HH:MM` and the source as `carefind`;
   - the slot row is locked `FOR UPDATE` and marked booked in the same transaction.
   - `EXECUTE` stays with `service_role` only. The fee comes from the service price on the server.
4. Adds `carefind_service_open_times(business, service, date)`. It is SECURITY DEFINER, granted to `anon` and `authenticated`, and returns `text[]` of open `HH:MM` times.
   - It returns times only for an active service of an active business that is listed and taking bookings.
   - It returns no appointment ids and no booked or blocked slots. The table itself stays closed to the public.

**App changes:**

- `api/_handlers/booking.js`:
  - **A service with slots** books only through `book_appointment_slot`. A failure there is final:
    - slot taken: 409;
    - inactive service: 400;
    - closed business: 403;
    - anything else: logged, then a plain 500.
  - **Any other booking** is a direct insert of live columns only. There is no `amount`, and `service_id` is sent only with a service.
  - **Times and messages:** slot times are normalised (`toHourMinute`). Insert errors are logged and never shown to the client as database text. The clash pre-check takes one row, so two earlier clashes no longer slip through.
- `businessProfileRepository.getServiceAvailability` calls `carefind_service_open_times`.
  - If the function is missing (before the migration) the form falls back to the daily slots, as it does today.

## 3. Release order

**Apply the migration first, then release the app.**

- **The migration alone** breaks nothing. The deployed app keeps failing as it does today, until it is released.
- **The app alone** restores every booking that names no service.
  - A booking that names a service still fails until the migration adds `service_id`.
  - The form sends a service whenever the visitor picks one, and live has 2 active services.

## 4. Security

- The booking function stays service-role only. The fee is never taken from the client.
- The new public function exposes only open times of businesses that already publish booking slots. It replaces no policy and opens no table.
- The unique index makes the database the final guard against double-booking a slot.

## 5. Tests

- `src/test/payments/serviceBookingSlot.db.test.js` (PGlite, live `appointments` shape, 9 tests):
  - the live function failing first;
  - applying the migration twice;
  - paid and free bookings in the CareFind shape;
  - a slot booked once;
  - refusals;
  - the unique index, with CareHub same-time bookings still allowed;
  - open times for the public;
  - grants.
- `src/test/payments/serviceBooking.test.js` (handler, 13 tests):
  - every insert checked against the live column list;
  - the slot lock with no fallback;
  - time normalisation;
  - error mapping.
- `src/modules/business-profiles-reviews/__tests__/businessProfileRepository.serviceTimes.test.js` (3 tests).
- Mutants A1191–A1199, all killed.

## 6. Live probe

Applied live 2026-12-15. Rolled-back check, as `service_role` on an active service, using two temporary slots:

| Check | Result |
|---|---|
| Booking a slot | id returned; `source` carefind, `time` 10:00, `fee_amount` 250000, `payment_status` unpaid, service and slot linked |
| The slot after booking | booked and linked to the appointment |
| Booking the same slot again | refused: "Slot not available for this service on this date/time" |
| A second active appointment on the slot, inserted directly | refused by `appointments_one_per_slot` |
| The API's direct-insert row, with `service_id` | accepted |
| Open times as `anon` | before: 10:00 and 14:30; after the booking: 14:30; with bookings turned off: none |
| `anon` and `authenticated` calling `book_appointment_slot` | denied |
| `anon` reading `service_availability` | denied |

After the rollback: 16 appointments and 0 slot rows, as before, with no probe rows. The column and the index are present.
Security advisors: the only new notices are `anon`/`authenticated` can execute `carefind_service_open_times`, which is intended.

## 7. Rollback

1. Drop `appointments_one_per_slot` and `carefind_service_open_times`.
2. Restore the earlier function body from `carehub_20260828_business_services` (it fails live, as before).
3. `service_id` can stay.

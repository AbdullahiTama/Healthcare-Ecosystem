# CareHub appointments: Confirm and Complete (CODE_AUDIT A108)

Status: built, tested and applied live 2026-12-15 (migration `carehub_20270315_appointment_confirm_complete`, applied on the
owner's go-ahead); live probe passed.

## 1. What fails, and why (read from the live catalog, 2026-12-15)

| # | Finding | Effect |
| --- | --- | --- |
| 1 | `confirm_appointment` writes `appointments.confirmed_at`, a column that does not exist. It is also SECURITY INVOKER and **not granted to `authenticated`**. | Confirm cannot work from the browser: permission is refused before the missing column is ever reached. |
| 2 | `complete_appointment_and_release` reads `appointments.amount` and writes `completed_at`, and neither exists (`carehub_20260828_business_services` was only partly applied). It also refuses any booking without a fee (`no_fee`). | Complete fails for every booking. Free bookings could never be completed anyway. |
| 3 | The repository's fallback PATCHes `confirmed_at` / `completed_at` whenever an error mentions the function name or "does not exist". | Every failure ends in a second failure, and the screen shows the PostgREST error. If the columns existed, the fallback would bypass the function's checks entirely. |
| 4 | The payment release trigger `trg_appointments_release` is **AFTER UPDATE**, yet it sets `NEW.released_at` and `NEW.dispute_until`. In an AFTER trigger those assignments are discarded. | A paid booking never records its release, so the screen keeps showing the money as "Held". The "release once" guard (`released_at is null`) never takes effect. |
| 5 | The row policy lets any business member UPDATE `status` directly, and the trigger releases whenever status moves *to* `completed`. | completed → confirmed → completed releases the booking credit **again**, from other customers' held money, because #4 means `released_at` never stops it. |
| 6 | `reconcile_business_wallets` counts every ledger row except `shop_release`. A booking `release` row moves held to available and changes no total. | The first completed paid booking would make that wallet fail reconciliation. |
| 7 | The `confirm_pos_payment` / `confirm_transfer_payment` fallbacks PATCH `payment_status = 'paid'`, which the live guard trigger refuses. | They are dead code that would only replace a clear error with a confusing one. |
| 8 | The payments test fixture (`liveSchemaSubset.sql`) adds `amount` and `completed_at` to `appointments`, and models the trigger as BEFORE UPDATE. Production has neither column, and the trigger is AFTER. | Why the tests passed while production failed. |

Separate finding, not fixed here: `book_appointment_slot` also reads `amount` and so fails. CareFind's booking handler falls back to a
direct insert when it does, so bookings still work. Recorded in CODE_AUDIT.

Live data: 15 bookings, all unpaid, none with a timeslot, and no `release` or `booking_credit` ledger rows. No money is held for a
booking, so nothing has to be repaired.

## 2. Plan

### Migration `carehub_20270315_appointment_confirm_complete.sql`

1. Add the two status-time columns the app and functions use: `confirmed_at` and `completed_at` (`timestamptz`). Do **not** add `amount`:
   the fee is `fee_amount`, one source.
2. `confirm_appointment(p_appointment_id)`
   - SECURITY DEFINER, `search_path = public, pg_temp`; locks the row.
   - Returns:
     - `not_found`;
     - `forbidden` if the caller is not a member of the booking's business (or a platform admin);
     - `hospital` if the business is a hospital (hospitals use Care Coordination, `hospital_confirm_appointment`);
     - `not_pending`;
     - `ok` after setting `status = 'confirmed'` and `confirmed_at = now()`.
   - EXECUTE for `authenticated` and `service_role` only.
3. `complete_appointment_and_release(p_appointment_id)`
   - Same checks; `not_confirmed` unless the booking is confirmed.
   - **No fee is required**: a free or cash booking can be completed.
   - Sets `completed_at` and frees its timeslot.
   - Still holds no money logic of its own; the trigger releases.
4. Release trigger `appointments_after_update`, kept AFTER UPDATE OF status:
   - **Once, by ledger.** Nothing happens if a `release` row exists for the booking. A unique partial index on
     `business_wallet_transactions (appointment_id) where type = 'release'` enforces this.
   - Releases only what this booking's `booking_credit` put on hold (card and CareCoins, paid).
   - Refuses, with an exception, if the held balance is below that credit, instead of driving it negative.
   - Writes `released_at` / `dispute_until` with an UPDATE of its own. That UPDATE touches no `status`, so it does not re-fire the trigger.
5. Status guard (new BEFORE UPDATE trigger, browser callers only, non-hospital businesses):
   - A direct UPDATE may not set `status` to `confirmed` or `completed`; those go through the two functions.
   - It may not move a booking out of `completed`.
   - Cancel stays a direct UPDATE, as the page does today.
   - Server code (service role, SECURITY DEFINER functions) is unaffected.
6. `reconcile_business_wallets`: a `release` row is an internal move (held → available), the same as `shop_release`.

### App (CareHub `modules/appointments`)

- The repository's `confirm` and `complete` call the functions and return their result word, with no PATCH fallback. The POS and transfer
  fallbacks are removed too.
- The page shows a specific message for each result: `not_pending`, `not_confirmed`, `forbidden`, `hospital` and `not_found`.
- The generic status update is used only for Cancel and no longer sends the non-existent columns.

### Security implications

- Confirm becomes callable by signed-in users, which was the intent, and checks business membership itself.
- Complete keeps its membership check.
- Money movement becomes stricter: release once by ledger, never from other bookings' holds, never negative.
- Browser callers lose the ability to set confirmed/completed directly (they could before), which closes #5.

### Tests and checks

- PGlite (`apps/carefind/src/test/payments/appointmentConfirmComplete.db.test.js`) on the live shapes: no `amount` or `completed_at`, and
  an AFTER trigger. It first proves the live defects (both functions fail; the double release works), then applies the migration and
  covers:
  - confirm and complete;
  - free booking;
  - paid CareCoins booking released exactly once, with `released_at` saved;
  - completed → confirmed → completed refused;
  - wrong business, anon and hospital refused;
  - cancel still allowed;
  - reconciliation clean after a release.
- Financial mutants for the release-once rule, the held-balance check, the membership check and the status guard.
- Repository and page unit tests.
- A rolled-back live probe after apply, as the QA pharmacy owner.

## 3. As built

### Decisions made while building

- **Confirm is granted to `authenticated` again, on purpose.** `carefind_20261115_business_wallet_reconciliation` revoked it. That
  migration said an older `confirm_appointment` body moved held money to available with no ledger, and that the function had "zero
  callers". The live body no longer moves money, and CareHub's repository *is* the caller, so the revoke is why Confirm stopped working
  for staff.
  - The new body changes status only and checks business membership and state.
  - A test proves Confirm moves no money, even on a paid booking.
  - That migration's own test (`businessWalletReconciliation.db.test.js`) still asserts the revoke at its point in history. It is
    unchanged and passes.
- **The booking credit is written `pending`, so reconciliation skips it.** `fn_credit_business_booking` leaves the status to the live
  column default, `pending`.
  - As a result, reconciliation would flag any wallet that holds a paid booking. That gap was there before this change.
  - No paid booking credit exists live, so nothing is flagged today. It is recorded as CODE_AUDIT A120, not fixed here.
  - What this change owns: a `release` adds nothing to the reconciled total. The test compares reconciliation before and after a
    completion.
- **`book_appointment_slot`** still reads `amount`. It is recorded as CODE_AUDIT A119; CareFind's booking handler falls back to a
  direct insert.

### Files

| File | Change |
| --- | --- |
| `supabase/migrations/carehub_20270315_appointment_confirm_complete.sql` | §2 items 1–6. |
| `apps/carefind/src/test/payments/appointmentConfirmComplete.db.test.js` | 19 tests. |
| `apps/carefind/src/test/payments/mutation/mutants.mjs` | A1081–A1087. |
| `apps/carehub/src/modules/appointments/repositories/index.js` | `confirm`, `complete`, `confirmPos` and `confirmTransfer` call their function once and return its word. No PATCH fallback. |
| `apps/carehub/src/modules/appointments/appointmentSteps.js` | One sentence per result word. |
| `apps/carehub/src/modules/appointments/Appointments.jsx` | Confirm/Complete show the sentence for a refusal and refresh when the booking changed underneath. Success names a release only when one happened. Cancel no longer sends non-existent columns. Refusals and failures are logged with a `[appointments]` prefix. |

### Tests

The PGlite test uses the payments harness, reshaped to the live tables. First it reproduces the live defects:
- Confirm is refused permission;
- Complete fails on `amount`;
- completed → confirmed → completed releases twice, taking another customer's hold, and `released_at` stays empty.

Then it applies the migration (twice, to prove it re-applies cleanly) and covers:
- confirm then complete, with times recorded;
- a free booking completes;
- Confirm moves no money;
- out-of-order steps get a result word;
- another business's booking is refused, and anon cannot call either function;
- a hospital booking is refused;
- completing frees the timeslot;
- a paid card booking releases its 80% share once, with `released_at` and a 72-hour dispute window saved;
- a member cannot move a booking back or set confirmed/completed directly;
- a privileged re-completion cannot release twice (ledger check plus unique index);
- a cash or unpaid booking moves nothing;
- a release larger than the held balance is refused and rolls back;
- Cancel still works directly;
- reconciliation is unchanged by a release.

Mutation gate: A1081–A1087 (release once, held-balance condition, both membership checks, both status-guard rules, and the
reconciliation rule) are all killed.

CareHub unit tests: repository (no fallback for any of the four steps; scalar or array word) and `stepMessage`.

### Live probe

Applied 2026-12-15. One DO block on the QA test pharmacy, rolled back at the end (afterwards: no probe booking, no release
row, wallet 0 / 500,000 as before). As the pharmacy's owner unless stated:

| Check | Result |
|---|---|
| Confirm a free booking | `ok`; `confirmed_at` set |
| Confirm it again | `not_pending` |
| Complete a pending booking | `not_confirmed` |
| Complete the free booking | `ok`; `completed_at` set, nothing released |
| Set a completed booking back to confirmed directly | 42501 A completed appointment cannot be changed. |
| Set a pending booking to confirmed directly | 42501 Use Confirm or Complete to change an appointment to confirmed. |
| Cancel directly | allowed |
| Paid card booking (credit 10,000 kobo, held 10,000): confirm, complete | `ok`, `ok`; one release row; wallet held 0, available 510,000; `released_at` set, dispute window 72 h |
| Same booking moved confirmed -> completed again with privileged SQL | still one release row; wallet unchanged |
| Reconciliation for the wallet, after the credit vs after the release | same delta (500,000, the wallet's earlier seeded balance with no ledger row, unrelated to this change); the release is counted as released, not as income |
| Wholesale owner (another business): confirm, complete | `forbidden`, `forbidden` |
| anon: confirm | 42501 permission denied for function confirm_appointment |
| Hospital owner on a hospital booking: confirm | `hospital` |

Grants afterwards: `confirm_appointment` and `complete_appointment_and_release` to authenticated and service_role only;
the two trigger functions and `reconcile_business_wallets` to neither anon nor authenticated. Security advisor: the only
new finding is `authenticated_security_definer_function_executable` for the two functions, which is intended (both check
the caller's business first), the same as the other appointment functions.

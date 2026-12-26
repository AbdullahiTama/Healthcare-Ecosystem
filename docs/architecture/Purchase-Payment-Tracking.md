# Purchase payments: status, instalments, reversal and payment-date filters

Owner brief 2026-12-19, "Purchase payment status and date filtering". Migration
`carehub_20270420_purchase_payment_tracking`, **applied 2026-12-26** (version 20261226195729). Independent of 20270410 and 20270419. Builds on
`carehub_20270412` (applied 2026-12-20; [Purchase-Expiry-and-Payment-Filters.md](Purchase-Expiry-and-Payment-Filters.md)),
which added the Payment status filter. Tested on PGlite by `scripts/db-tests/purchasePaymentTracking.pglite.mjs`
(86 checks, with 20270412's list functions loaded underneath from its file).

## Problem

* A payment could not be undone. A bounced cheque stayed "paid", or was hidden by editing the purchase's amount paid,
  with no link to the payment it undid.
* Payments had no reference and no request key, so a second tap or a retry recorded the instalment twice.
* The payment date defaulted to the database's UTC date, not the business's day.
* Purchases could be filtered only by supply date. There was no way to find what was paid today. 20270412 added a
  Paid / Partially paid / Unpaid filter, read from the purchase's stored figures; those cannot tell a payment that
  later bounced from one that cleared.

## Design

* **Each instalment is a transaction.** A `purchase_payments` row carries its date, amount, method, reference and
  request key. Rows are never edited except to mark one reversed or failed.
* **Reversal, not overwrite.** `reverse_purchase_payment` (Owner or *Edit purchases*, reason required) writes a
  negative `reversal` row pointing at the payment, marks the payment `reversed` or `failed`, and puts the amount back
  on the purchase's balance and its supplier debt. A supplier-account payment spread over several purchases is
  reversed as a whole. It is retry-safe and audited. One reversal per payment.
* **Status is derived.** What a purchase has been paid is the sum of its payment rows, and the status follows from that
  and the total: **Paid** (nothing outstanding), **Partially paid**, **Unpaid**. Client totals are never trusted.
  This is the status 20270412's `purchase_payment_status` gives wherever the payment history adds up to the amount
  paid, as every write path keeps it; the PGlite suite checks they agree on paid, partial and unpaid purchases.
* **One list function, not two.** `get_purchases_page` and `get_purchase_totals` replace 20270412's versions with
  supersets: the same parameters in the same order, then `p_paid_from` and `p_paid_to`. The old signatures are
  dropped, not overloaded (PostgREST matches named calls by name), so the app's current calls keep resolving. The
  migration's PRE-APPLY query lists any purchase whose status would change; expect none.
* **Duplicates.** The same request key returns the payment already recorded (`replayed`), even once the purchase is
  fully paid.
* **Dates.** A payment defaults to today in the business's time zone (`hr_today`) and may not be dated after it.

## Screens (`apps/carehub/src/modules/purchases`)

* **Purchases list**
  * The **Payment status** select of 20270412 (Paid, Partially paid, Unpaid), unchanged on screen; with this
    migration the database answers it from the payments.
  * **Period by: Supply date | Payment date.** By payment date the period presets are Today, Yesterday, This week,
    This month or Custom (`PAYMENT_PRESETS`, Lagos dates). It matches purchases with a valid payment dated in that
    range, whatever their supply date, and shows the paid-in-period amount. Without this migration the choice goes
    back to Supply date and says why, and the status filter keeps working.
* **Payment activity tab**
  * Every payment row by the date the money moved, paged, with its purchase.
  * A summary that says what it counts: valid payments; reversed or failed payments (not counted as paid); reversals
    and corrections.
* **Record payment**: reference field; one request key per form, kept across a retry after a lost answer.
* **Payment history**: each row's status. **Reverse or mark failed** (Owner or *Edit purchases*) asks for a reason.
  It is refused for a supplier-account allocation that also paid debts (see Limits).

## Security

Every function is SECURITY DEFINER with a pinned search_path and checks membership first. Reversing needs
`can_edit_purchases`. `purchase_payments` stays select-only to members, with no client writes. Amounts come from the
stored rows. Nothing new is exposed: payment amounts were already visible to members.

## Limits

* A supplier-account payment whose allocation also paid `debt_payments` legs is not reversed here. Reverse it from the
  supplier account (refused with that message).
* The business time zone comes from `businesses.timezone` in the database. The browser's presets use Lagos dates, as
  the rest of CareHub does.

## Rollout

**Applied 2026-12-26** with the owner's approval. The PRE-APPLY query found 2 purchases whose status changed from
partly paid to paid: each had a balance under one kobo (floating-point remainder) that Supplier accounts already
treated as settled. After applying, amount paid equals the payment rows for every purchase, and the list and totals
agree for every business. The rollback is in the migration header (section 2 of 20270412 again). Deploy the app.

Against a database without the migration, the app turns off the payment-date period and the reversal action, keeps
20270412's status filter, and records payments as before.

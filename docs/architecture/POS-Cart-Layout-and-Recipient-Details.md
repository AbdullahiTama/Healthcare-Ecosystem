# POS cart layout, recipient details and credit transaction records

Owner brief, 2026-12-17 ("URGENT: CareHub POS layout optimisation, cart accessibility, recipient details and credit
transaction management"), in the owner's order of priority:

1. The products in the current sale must be visible at 100% browser zoom on a laptop.
2. Optional **Recipient Details** at the till: who collected the products, a note, a drawn signature.
3. Recipient details on the printed, downloaded (PDF) and shared receipt.
4. A customer's individual credit transaction shows its full record, with the recipient apart from the account holder.
5. Print, Save PDF and Share (WhatsApp included) of one credit transaction, from that transaction.

The customer stays the account holder throughout: the sale, its debt and the customer's balance are theirs, whoever
collects. Nothing is assumed for sales recorded without recipient details. Database change: one migration,
`supabase/migrations/carehub_20270408_sale_recipient_details.sql`, applied to production 2026-12-18 (see *Rollout* and
CODE_AUDIT A138).

## 1. The Current Sale panel at 100% zoom

**Problem.** The cart panel is a column the height of the till. Its payment block (discount, subtotal, payment
methods, amounts, credit customer, stock banner, total, Hold, Charge) never shrank, so on a 1366 × 768 laptop at 100%
zoom it took the whole column and squeezed the list of products in the sale. Measured on the code before this change
(window 1366 × 657): 146 px, one line fully visible, for a cash sale; 16 px, no line visible and **Charge** below the
window, for a credit sale (1280 × 609: 98 px and 16 px). The cashier could not see or change what they were selling
without zooming out.

**Fix** (`POS.jsx`, the existing panel: no control was rebuilt):

| Part, top to bottom | Behaviour |
|---|---|
| Heading "Current Sale" (`h2#pos-current-sale`, units badge), customer, recipient | fixed at the top (`flexShrink: 0`) |
| Products in the sale (`data-testid="pos-cart-list"`, `<ul aria-label="Products in this sale">`) | takes the free height (`flex: 1 1 0`) and scrolls on its own; never below `CART_LIST_MIN_HEIGHT` = `clamp(150px, 34%, 280px)` |
| Payment details (`pos-checkout`): discount, subtotal, payment chips, amounts, credit customer, stock banner | shrinks first and scrolls inside its own area on a short screen (`flex: 0 1 auto; overflow-y: auto; min-height: 0`) |
| Total, **Hold**, **Charge** (`pos-checkout-actions`) | pinned at the bottom (`flexShrink: 0`), always in view |

The panel keeps the A132 width (32% of the till, 300–420 px) and becomes a `<section aria-labelledby>` landmark. The
Sell view uses the whole width on a large monitor (`contentMaxWidth='none'` for `/dashboard/pos` in
`BusinessDashboard.jsx`); every other page keeps the content width. The product grid's columns follow the width
(`auto-fill`), so a wider screen shows more cards rather than bigger ones.

Each line shows name, line total, unit price ("₦500 each", or the price field when the cashier may edit prices),
quantity stepper and remove. The controls are the existing ones; they now carry the product's name for screen
readers ("Decrease quantity of Amoxicillin 500mg", "Quantity of …", "Increase quantity of …", "Remove … from the
sale"). Changing a line only changes the draft: stock moves when the sale is charged, as before.

**Measured** in Chromium (harness with the real `POS.jsx`, 210 px sidebar), with 4, 6 (credit) and 12 lines:

| Window (browser content area) | Products list height | Panel width | Grid columns | Heading and Charge in view | Page scroll |
|---|---|---|---|---|---|
| 1366 × 657 (a 1366 × 768 laptop) | 223 px | 370 px | 5 | yes | no |
| 1366 × 768 | 261–293 px | 370 px | 5 | yes | no |
| 1440 × 789 (1440 × 900) | 268–314 px | 394 px | 5 | yes | no |
| 1920 × 969 (1920 × 1080) | 342–494 px | 420 px | 8 | yes | no |
| 1280 × 609 (small laptop) | 207 px | 342 px | 4 | yes | no |
| 1024 × 768 (tablet, landscape) | 261 px | 300 px | 3 | yes | no |
| 768 × 1024 (tablet, portrait) | 345–511 px | 300 px | 2 | yes | no |

On a phone the panel sits under the products as before (A132's "Review and pay" bar scrolls to it).

## 2. Recipient details at the till

Under the customer field, **+ Add Recipient Details (Optional)** opens `RecipientDetailsModal.jsx`:

* **Received by** (`#pos-recipient-name`, at most 120 characters), **Additional note** (`#pos-recipient-note`, at most
  500, with a counter), **Recipient's signature** (the existing consultation `SignaturePad`: finger, stylus or mouse;
  **Clear signature**).
* **Save recipient details**, **Cancel**, and **Remove details** when editing. Every field is optional; a sale with
  none is recorded exactly as before.
* After saving, the dialog closes, a toast confirms, and a small line replaces the button: "Received by Tama Sani ·
  note · signed" with **Edit**, which reopens the dialog with the saved values until the sale is charged.

The details live in the till's draft (`posDraft.js`: kept on the device like the cart, so a reload keeps them) and are
cleared with the cart after the sale. A signature that is not a PNG data URL is dropped when the draft is read back.
They are **not** kept with a held sale: the Hold dialog says so, because the person collecting is known only when the
products are collected. `recipientDetails.js` holds the rules (limits, tidying, what is sent, what a stored sale says);
the components only draw them.

On **Charge**, only the filled fields are sent with the sale (`recipient_name`, `recipient_note`,
`recipient_signature`), in the same single insert as the rest of the sale (and the same offline queue entry). The
completed-sale card says "Received by … · signed".

## 3. How it is stored (carehub_20270408)

* `sales.recipient_name`, `sales.recipient_note`: optional text, trimmed, 1–120 and 1–500 characters (CHECK).
* `sale_recipient_signatures (sale_id PK → sales ON DELETE CASCADE, business_id, signature, created_at)`: the drawn
  signature, a PNG data URL of at most 300 000 characters (CHECK). A signature is 18–70 KB; every sales list reads
  whole rows (`select=*`), so keeping it on `sales` would make a month's report carry megabytes of images.
* The till sends the signature in `sales.recipient_signature`; the BEFORE INSERT trigger
  `sales_store_recipient_signature` (SECURITY DEFINER, fixed `search_path`) moves it into the table, clears the column
  (CHECK: always NULL once stored) and sets `sales.recipient_signed`. Sale and signature are saved together or not at
  all; the foreign key is DEFERRABLE INITIALLY DEFERRED because the signature row is written a moment before its sale
  row, in the same statement.
* `sales.recipient_signed` (default false) is set only by the trigger, so lists can say "signed" and the app reads the
  image only for a sale that has one (`saleRepository.getRecipientSignature`, when a sale is opened, printed or shared).
* Older sales keep NULL name and note and `recipient_signed = false`: nothing is created for them.

## 4. Receipts (printed, PDF, shared, thermal)

`receiptContent()` (`receiptPrint.js`) adds a **RECIPIENT DETAILS** section after the payment, with only the fields
that have content: "Received by", "Note", then the signature image. When there is a recipient the customer line reads
**Customer/Account:** so the two names cannot be confused. A held sale's invoice has none.

| Output | Where |
|---|---|
| Print and on-screen preview (HTML) | `buildReceiptHtml`: escaped text; the signature as an `<img>` (PNG data URLs only), at most 60 × 24 mm |
| PDF (Save PDF, Share: the device's share sheet, which is how WhatsApp is reached) | `receiptPdfDefinition`: the same rows and the image |
| Thermal printer (ESC/POS over WebUSB) | `buildReceiptEscpos`: the rows, and the signature as a raster image (`GS v 0`; `signatureRaster` / `packRaster` in `receiptDocument.js` / `receiptEscpos.js`, 256 dots wide on 58 mm paper, 384 on 80 mm); "Signature: on record" when it cannot be drawn |
| Receipt page (`/receipt/...`) | `ReceiptPage.jsx`: the recipient rows |

A reprint from a stored sale (`saleToReceipt`) carries the name and note; `ReceiptPreview` reads the signature for a
sale that has one before it prepares the receipt, and falls back to "Signature: On record" if that read fails.

## 5. A credit transaction under the customer's account

Debts → **Customers** (`ReceivableAccounts` → `ReceivableAccountProfile`) is unchanged: open a customer's account to
see all its transactions and payments. Opening one transaction now also shows `CreditTransactionRecord.jsx`:

* Date and time, cashier / staff, payment method, payment status (Settled / Part paid / Unpaid (on credit)), total,
  amount paid, outstanding — from the sale row (read with `useSaleRecord` when the transaction is opened) and the
  account activity (`get_receivable_activity`: products, quantities, unit prices, line totals, payments).
* **Recipient** (`RecipientDetails.jsx`, shared with the sale detail window): received by, note, signature, and
  "Ibrahim Musa is the account holder". A sale recorded without recipient details says "No recipient details were
  recorded with this sale."; a hand-recorded debt shows neither.
* **Print, save or share**: the whole record as one document (`creditTransactionDocument.js`, shared document model
  and `DocumentPreview`): business name and contact, customer and phone, reference, date and time, products (qty, unit
  price, discount, line total), amounts (subtotal, discount, refunded, total, amount paid, outstanding balance),
  payments (date, amount, method, staff, balance after, reference), payment method and status, cashier, recipient
  name, note and signature. Print, Save PDF and Share (the device share sheet: WhatsApp, email…; where the browser
  cannot share files it says to save the PDF and attach it). File name
  `credit-transaction-<txn>-<date>.pdf`.

Loading, error with **Try again**, and empty states are handled for the sale row and for the signature separately (the
name and note stay visible if only the signature cannot be read). The sale detail window (Sales & Accounts, Debts, the
till's Recent list) shows the same recipient block, and Credit → visits show "Received by … · signed".

## 6. What did not change

Debt matching to customers, customer-based credit records and balances, partial payments, payment history, account
payments, refunds, edits and deletions of sales, stock movements and the existing receipt generation. Recipient
details never change who owns the sale or its debt: `client_name` / `client_id` are untouched, and the credit sale
still requires a customer.

## 7. Security implications

* **No grant on `sales` changed.** `authenticated` already inserts sales, so the till can send the new columns; it may
  UPDATE only eight held-content columns (carehub_20270101), so recipient details cannot be changed or removed after
  the sale by any client. The row policy "sales of own business" covers them like every other column. `anon` has
  nothing.
* **Signatures**: RLS on; `authenticated` may only SELECT, and only its own businesses' rows
  (`current_business_ids()`, as for `sale_payments`). No client role may insert, update or delete: only the trigger
  writes, from a sale insert that the sales policy already allowed. `anon` has nothing. A stored signature is always a
  PNG data URL (CHECK), and the app draws it only as an image, so it cannot carry HTML or script.
* `recipient_signed` cannot be forged: the trigger sets it from what was stored.
* The trigger function's EXECUTE is revoked from PUBLIC, `anon` and `authenticated`.
* All recipient text is escaped in HTML receipts and documents (tested with markup in the name).
* A signature is personal data: it is read only when one sale or transaction is opened, printed or shared, never in
  lists, and is not logged. Logs record only whether details were added (`[pos] recipient details saved`,
  `[debts] credit transaction record opened`), never the name, note or image. Until the sale is charged, the details
  sit in the till's draft on that device, like the cart.

## 8. Rollout

**Applied to production 2026-12-18** with the owner's approval. Before applying: the live `sales` grants, row policy and
13 triggers were re-read and matched what the PGlite tests use; no BEFORE INSERT trigger on `sales` can skip a row (so
a signature can never be left without its sale). After applying: the self-check passed; the trigger function's source
matches the file; `sale_recipient_signatures` is SELECT-only for `authenticated`, closed to `anon`, RLS on; the
function is executable only by `postgres` and `service_role`; no existing sale (9 522) has recipient data. The
security advisor reports nothing for these objects.

**Live probe** (rolled back, nothing kept), as the Owner and the Cashier of Test Pharmacy — QA and the Owner of Test
Hospital — QA:

| Check | Result |
|---|---|
| Sale with name, note and signature (Owner; Cashier) | stored; `recipient_signature` NULL, `recipient_signed` true; one signature row |
| Sale without recipient details | `recipient_signed` false, no signature row |
| `recipient_signed: true` sent without a signature | stored as false |
| UPDATE `recipient_name` / `recipient_signed` (Owner; Cashier) | permission denied |
| INSERT / UPDATE / DELETE on `sale_recipient_signatures` (Owner; Cashier) | permission denied |
| Signature that is not a PNG data URL; name with leading spaces | refused, no sale recorded |
| The same sale sent again | duplicate key (the app's replay treats it as already recorded) |
| Signatures read by the pharmacy's Owner and Cashier | visible (2 of 2) |
| Signatures and sales read by the other business's Owner; its insert into the pharmacy | 0 rows; refused |
| `anon` reads signatures or recipient columns | permission denied |
| Deferred link checked immediately | both signatures linked to their sales |

**If it is ever rolled back** (rollback in the migration header), the app falls back as it did before 2026-12-18: sales
without recipient details record as before; at the till a sale with them is refused and nothing is recorded (the
cashier sees "Recipient details cannot be saved yet … Remove the recipient details to complete this sale now."); a sale
rung up offline with them is recorded at sync without them and named in the sync message
(`syncQueued(...).withoutRecipient`); records show no recipient.

## 9. Tests

| File | What |
|---|---|
| `pos/POS.recipient.test.jsx` (10) | button and dialog; save, edit, cancel, remove; skipping sends nothing; charge payload with signature; credit sale stays on the customer; not-ready message records nothing; hold warning; line contents and named controls; cart edits change totals without writing stock; panel structure |
| `pos/POS.layout.test.jsx`, `POS.barcode/locationSwitch/stock` | panel width and landmark; controls found by their new names |
| `pos/recipientDetails.test.js` (11), `pos/posDraft.test.js` | the service rules; draft normalisation |
| `pos/receiptRecipient.test.jsx` (23), `receiptDocument.test.js` | receipt content, HTML (escaping, PNG only), PDF (real PDF with an image), ESC/POS raster and fallback, preview signature loading |
| `pos/SaleDetailModal.recipient.test.jsx` (4) | recipient block, no read for an unsigned or older sale, signature retry |
| `pos/repositories/*.test.js` | signature read scoped to the business; offline replay without recipient columns only for that error |
| `debts/creditTransactionDocument.test.js` (9), `debts/components/CreditTransactionRecord.test.jsx` (6) | the record's blocks and amounts; nothing for older sales or debts; open, print, save and share from the account; loading errors |
| `apps/carefind/src/test/pos/saleRecipientDetails.db.test.js` (13, PGlite) | the migration against the live grants and policy: storage, forging, bad signatures, duplicates, other business, no UPDATE, read access by role, anon, trigger not callable |

Manual check in a browser: the sizes in section 1, and the dialog at 1366 × 657, 1024 × 768, 768 × 1024 and 390 × 844
(fits the window, focus starts on the name, saved summary and Edit, Charge still in view).

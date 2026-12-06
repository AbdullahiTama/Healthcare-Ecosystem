# Barcode scanning at the POS counter

A till takes barcodes through three entry points. They all have to resolve to
the same product, or staff hit "the barcode exists but the POS cannot find it":

| Entry point | Who uses it | Implementation |
| --- | --- | --- |
| Search box (`Search products or scan...`) | hardware USB scanners, which type like a keyboard and press Enter | `onSearchKeyDown` + the `visible` filter |
| Camera button | phones / tablets with `BarcodeDetector` | `startScan` → `detect` interval |
| Camera fallback prompt | desktop browsers without `BarcodeDetector` (`'BarcodeDetector' in window` is false on most of them) | `startScan` → `prompt()` |

## Observed symptom

Scanning a registered barcode showed the code sitting in the search box over
"No products match your search." — even though Inventory listed the product
with that exact barcode. Chain:

1. A hardware scanner types the digits into the search box and sends Enter.
2. The grid filter in `POS.jsx` ONLY matched `name` and `generic_name`, so the
   barcode filtered every product away. Enter was not handled either, so the
   scan could not add anything.
3. The fallback prompt (path 3 above) also matched only `name` — it never read
   `p.barcode` — so on desktop the camera button failed the same way.

The camera path with a real `BarcodeDetector` did check `p.barcode === code`;
the other two paths made it look like the product's barcode was wrong.

## The fix

One lookup rule, one definition (`findByBarcode` in `POS.jsx`):

```js
const findByBarcode = code => products.find(p => (p.barcode || '').trim() === String(code).trim())
```

- **Grid filter** — a query now matches name, generic name OR barcode
  (trimmed, case-insensitive `includes`), so a scanned code immediately shows
  its product instead of the empty state.
- **Enter in the search box** — when the whole query is an exact barcode match,
  it is treated as a scan: stock check, `add(product)`, "Added: …" toast, and
  the field resets so the next scan starts clean. A non-barcode Enter stays a
  plain text search and never adds anything.
- **Camera path and fallback prompt** — both call `findByBarcode` first,
  then keep the pre-existing name-includes fallback. The prompt path also
  gained the same "Added: …" toast the camera path always had.

Trim-only equality is deliberate: a stray space from a scanner (or a label
saved with one) must not break the lookup, while a partial barcode must never
auto-add a product — partial matches only filter the grid.

Out-of-stock products follow the existing rule everywhere: the scan warns
("… is out of stock.") and does not add, and the grid explains it via
"All matching products are out of stock."

## Tests

| File | Covers |
| --- | --- |
| `src/modules/pos/POS.barcode.test.jsx` | barcode query shows the product; unregistered barcode shows the empty state; Enter adds and resets the field; out-of-stock Enter warns without adding; non-barcode Enter never adds; fallback prompt resolves by barcode |

## USB scanner with focus anywhere on the Sell tab (2026-11-04)

**Symptom (same as Purchases, `Purchases-Editing-and-Analytics.md` "USB scanner routing"):** a keyboard-mode
scanner types into whichever field has focus. At the till that is often Cash received, Discount, Amount paid
now, a split amount, or a cart line's quantity or unit price, so a scan wrote a 13 digit code into the sale
(a 13 digit quantity, or a huge "change"). With a button focused (a product card, Remove item, Charge), the
scanner's Enter pressed it. Only the search box understood scans.

**Fix:** the shared `useKeyboardScanner` hook (`src/hooks/useKeyboardScanner.js`, built on
`createKeyboardScanDetector` in `lib/barcodeScanner.js`, also used by `PurchaseForm.jsx`) listens on the
window in the capture phase while the Sell tab is showing. A scan is recognised by its pace (6+ keys, each
within 50 ms, ended by Enter/Tab or a 100 ms pause), so typing by hand is untouched. On a scan:

1. The sale draft and the grid filters go back to exactly how they were before the first scanned key.
2. The code is looked up with `findByBarcode` (exact after trimming, as every other path): a product is added
   ("Added: …"), an out-of-stock one warns, and an unknown code goes into the search box with
   "No product has the barcode …". A scan typed into the search box clears it after adding.
3. The scanner's Enter/Tab is swallowed: no button is pressed and focus stays where it was.

Inventory has the same fix (`Inventory-Barcode-Scanning.md`).

Left alone: open dialogs (hold sale, out of stock), text areas, and inputs outside the POS screen. The Held,
Recent and Credit tabs and the receipt screen are not covered. A scan with nothing focused now adds the
product too. Cart quantity inputs gained an accessible name ("Quantity of …").

Tests: `POS.barcode.test.jsx` "USB scanner works wherever focus is" (cart quantity, same product twice,
Discount, Cash received with a Tab suffix, a focused button, nothing focused, text already in search,
unknown and out-of-stock codes, no-suffix scanner; hand typing and fields outside the POS untouched).
9 of its 11 tests fail against the previous POS; the other 2 check what must not change.

## Search clears after a product is picked (2026-11-19)

**Symptom:** after a cashier searched (for example "amox") and picked the product from the grid, the text stayed in
the search box, so they deleted it by hand before looking up the next item.

**Cause:** the grid cards called the cart's `add` directly; only the barcode paths (Enter on a code in the search
box, the USB scanner) cleared the search. A camera or typed-prompt scan also left any earlier unmatched code in the box.

**Fix (`POS.jsx`, app only):** cards call `pickProduct`, which adds the product and, when the add succeeds, clears the
search so the full list returns. When the add is refused (all units already in the sale), the text stays, so the
product is still on screen next to the warning. With a mouse or keyboard (`(pointer: fine)`), focus goes back to the
search box for the next item; on touch screens it does not, so the on-screen keyboard does not open over the grid.
A successful camera or prompt scan clears the box too. The layout is unchanged.

**Tests:** `POS.search.test.jsx` "POS search clears after a product is picked": cleared with the full list back, kept
on a stock-limit refusal, focus returned with a fine pointer, not focused on touch. 3 of the 4 fail against the
previous POS; the fourth checks what must not change.

**Manual check:** search "para", tap a product: the box is empty and the full grid shows; on a desktop, type the next
name straight away. Add a product until its stock is used up, search it, tap Add: the warning shows and the text stays.

## Search results stay after a pick; clickable cards (2026-12-01)

**Owner review (2026-12-01):** clearing the box after a pick (2026-11-19, above) also brought the full list back, so a
cashier adding several products from one search ("para": tablets, syrup, suppository) searched again for each one.
The box should clear, and the results should stay as they were until another search is typed. The whole product card
should also be clickable, not only its Add button.

**Fix (`POS.jsx`, app only, no database change):**

- The box text (`search`) and the search the grid shows (`gridQuery`) are separate states. Typing sets both
  (`searchFor`); a successful pick, an Enter-on-barcode add, and a camera or prompt scan clear only the box
  (`clearSearchBox`). Nothing is refetched or re-sorted: the grid is the same memoised result for the same query.
- A new search (typing, including deleting back to an empty box) replaces the results. An unknown scanned code goes
  into both, as before.
- A USB scan restores the grid to what it showed before the scanner typed (`snap.gridQuery`), so a scan never
  leaves the grid filtered to its digits.
- While the box is empty and the grid still shows an earlier search, a status line (`role="status"`, polite) reads
  `Showing results for "…"` with a **Show all products** button, so the narrowed list is never unexplained.
- The product card's whole surface adds the product. The Add button stays the keyboard and screen-reader control;
  its click stops propagation so one tap adds one unit. The card has no `role` (a button inside a
  `role="button"` is a nested interactive control); it is a larger pointer target, not a new control.
- Refused adds (stock limit) keep the text, and focus returns to the box with a fine pointer only, both as before.

**Tests:** `POS.search.test.jsx`: box cleared with the results unchanged and the status line shown; the next product
added from the same results; a new search replacing them; Show all products; clicking the card body; one unit per
Add click. The first four, and the card click, fail against the previous POS. The earlier test "clears the box and
shows the full list again" was replaced: that behaviour is what the owner asked to change.

**Manual check:** search "para", tap the second card: the box is empty, the same cards stay, the status line shows;
tap another card: it is added without searching again. Type "amox": only amoxicillin shows. Tap Show all products:
the full grid returns. Scan a barcode with a USB scanner while results are held: the product is added and the same
results remain.

## The search bar stays on screen (2026-12-04)

Owner review: the search bar must stay visible while products are added and the sale is charged. On a desktop the
Sell view now fits the shell's visible content area (only the grid and the cart scroll); on a phone the search row is
sticky and clear of the menu button; search is focused when Sell appears (mouse or keyboard only). See
[POS-Search-Always-Visible.md](POS-Search-Always-Visible.md).

## If you hit this in the wild

Update to a build containing the fix — no data is affected, the barcode was
always stored correctly. If a product still will not scan, compare the stored
barcode in Inventory with what the scanner emits (some scanners emit 12-digit
UPC-A where the label shows 13-digit EAN-13 with a leading zero); the lookup
is exact after trimming, so those two forms are different strings.

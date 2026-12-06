# Product Duplicate Detection

Owner review 2026-12-01, item 4: a product is a potential duplicate only when its **brand name, generic name and
strength** match. Different brands, different strengths and different generic names are never duplicates.

App only. No database change.

> **2026-12-06 (CODE_AUDIT A93):** the database applies the same rule before a merge (`product_identity()` in
> `carehub_20270302_merge_keeps_products`, applied 2026-12-06), kept in step with this file by a parity test
> (`apps/carefind/src/test/inventory/mergeKeepsProducts.db.test.js`). The parity test found that "20 mg/tablet" left
> "let" in the brand: `tablet` is now tried before `tab`. Change the rule in both places together.

## Before

`lib/productMatches.js` flagged a product when **one** field matched: the same name **or** the same generic name.

- Every brand of a generic was a "duplicate" of every other: Panadol 500mg, Emzor Paracetamol 500mg and Tylenol 500mg
  all matched on Paracetamol. Adding one showed "Product Already Exists".
- The warning offered only **Cancel** or **Update Existing Product**, so a legitimately different product could not be
  added at all from that dialog (it was blocked, not just flagged).
- **Clean up duplicates** grouped transitively (A shares a generic with B, B shares a name with C: one group) and
  offered to merge different products, moving their stock into one.
- The bulk upload had already stopped using the generic name (A33) but matched the name alone.

## The rule

| Field | Taken from | Compared |
|---|---|---|
| Brand name | the product name with its strength removed | exactly (case, spacing and punctuation ignored) |
| Generic name | the generic name with its strength removed | exactly **when both products have one**; a blank generic name is unknown, not different, and does not decide |
| Strength | the name, else the generic name; a row's own `strength` field when it has one (library, master catalogue) | exactly; a blank strength matches only another blank one |

Products have no strength column, so strength is read from the text (`parseStrength`): a quantity and unit, optionally
per a volume or amount. Written forms are made comparable: `500mg` = `500 mg` = `500MG`; mass in mg, so `0.5 g` =
`500 mg` = `500,000 mcg` and `1g` = `1000mg`; `125 mg / 5 ml` = `125mg/5ml`; `10,000 IU` = `10000iu`; combinations
(`20mg + 120mg`, `500mg/125mg`) and percentages (`1%`) are kept whole. "B12", "D3" and plain counts are not strengths.

Why a blank generic does not decide but a blank strength does: the generic field is optional and often skipped when a
product is added ("Amoxil 500mg" is still the Amoxil 500mg in stock), while strength is what tells products apart
("Panadol" must never quietly match both "Panadol 500mg" and "Panadol 1000mg").

## Where it applies

| Place | Behaviour |
|---|---|
| Inventory › Add product | Warns only on a potential duplicate. The warning says the rule, shows each side's strength, and offers **Cancel**, **Add as a separate product** (new) and **Update Existing Product**. Nothing is blocked. |
| Inventory › Clean up duplicates | Groups exact matches only; no chaining. A product without a generic name joins its brand-and-strength group only when that group has a single generic name; with two or more, which group it belongs to would be a guess, so it is left out. Groups are in catalogue order (the first is kept). The dialog states the rule. |
| Inventory › bulk upload | A row is a duplicate when it matches a product already stocked, or an earlier row of the file, by the rule, or has a barcode already used. The reason names the product and its generic name. |
| Purchases (which product a purchase line is) | Unchanged: `findByProductName`, the exact normalised name, as before. A purchase line has no generic name; this is identification, not duplicate flagging. |

One implementation (`lib/productMatches.js`): `parseStrength`, `stripStrength`, `productIdentity`, `isSameProduct`,
`findDuplicate`, `findAllDuplicateGroups`, `createDuplicateIndex` (O(1) per query; `add()` for the upload's own rows),
`findByProductName`.

## Master Catalog (`catalogue_pairs`)

The Master Catalog's duplicate review (importers and manufacturers) pairs items by barcode, the same letters and digits
in the name, or a near-identical name with the same numbers. It already kept different strengths in the name apart,
but never read the `generic_name` and `strength` columns. `carehub_20270228_catalogue_pairs_generic_strength`
(**applied 2026-12-02**, version 20261202104329, with the owner's go-ahead) adds the owner's rule there: a name or similar-name
pair is not suggested when both items have a generic name and they differ, or both have a strength and they differ
(case, spaces and punctuation ignored); a blank one does not decide; a shared barcode is still always suggested.
Checked on live data 2026-12-02 (every business's suggestions before and after, rolled back): 143 suggestions become
141. One dropped pair is correctly not a duplicate (Ciprotab eye/ear drops, ciprofloxacin, vs Ciprotab-D, ciprofloxacin
with dexamethasone); the other is likely a real duplicate whose generic names are worded differently ("IV INFUSION
SET" vs "IV Administration Set"), which the owner's rule hides from the review (the owner chose to apply the rule as written; the pair can still be merged
by hand). Strength units are not converted there (`0.5 g` and `500 mg` read as
different, so such a pair is not suggested).

## Security

None: matching only. No data access changes.

## Tests

| File | What |
|---|---|
| `lib/__tests__/productMatches.test.js` (36) | Strength parsing (spacing, case, unit conversion, per-volume, combinations, %, IU, non-strengths); identity; the owner's cases: same product however typed; different brand, strength or generic not duplicates; blank generic does not decide; blank vs stated strength; many brands of one generic give no groups; no chaining; ambiguous blank generic left out; catalogue order; index equals `findDuplicate`; `add()`; Purchases' name matcher |
| `inventory/csvImport.test.js` | A different brand, strength or generic of a stocked product imports; a row without a generic is still a duplicate; repeats in the file; reasons |
| `inventory/Inventory.stock.test.jsx` › duplicate warning | Another strength and another brand added without a warning; a true match warns with the rule and the strength and can be added as a separate product (no stock moved) |
| `inventory/components/InventoryImportModal.test.jsx` | The duplicate reason shown |
| `apps/carefind/src/test/catalogue/cataloguePairsGenericStrength.db.test.js` (PGlite) | Master Catalog: pairs with different generic names or strengths suggested before, not after; a blank generic still pairs; a shared barcode always pairs; near-identical names with equal generic and strength still pair; other businesses refused; re-runnable |

## Manual check

1. With "Panadol 500mg" (Paracetamol) in stock, add "Emzor Paracetamol 500mg" (Paracetamol): added, no warning. Add
   "Panadol 1000mg" (Paracetamol): added, no warning.
2. Add "PANADOL 500 mg" (Paracetamol): the warning appears, both sides read "Strength: 500mg". Choose **Add as a
   separate product**: added. Repeat and choose **Update Existing Product**: the units are added to the existing one.
3. Clean up duplicates lists only the two Panadol 500mg entries, not the other brands or strengths.
4. Upload a file containing those rows: the different brands and strengths import; an exact repeat is skipped with
   its reason.

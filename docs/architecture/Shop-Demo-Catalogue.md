# CareFind Shop: demonstration catalogue (2026-12)

For the CareFind social app launch, the public Shop needed enough products to demonstrate browsing, product pages, the
cart and checkout. On 2026-12-10 it showed 8 items. This change lists 23 more, all real stock of **Carefind pharmacy**
(Lagos, business `384dc8d7-092e-47bc-84ef-2799a62ba123`, an approved e-commerce vendor).

## 1. What was done, and what was not

| | |
|---|---|
| **Listed** | 23 products the pharmacy already stocks in CareHub: one `ecommerce_products` row each (Active, description, category, warnings) and one `ecommerce_product_images` row. |
| **Not changed** | Products, stock, prices, the schema, RLS, triggers, functions or app code. No sample or made-up product was created. |
| **Price** | The shop price is each product's current CareHub selling price (`products.price` × 100, in kobo), read when the script ran. |
| **Images** | Served by CareFind itself: `apps/carefind/public/images/shop/<slug>.jpg` → `https://www.carefind.app/images/shop/<slug>.jpg`. |
| **Script** | `scripts/shop-catalogue/carefind-pharmacy-2026-12-list.sql` (list) and `...-unlist.sql` (undo). Data, not a migration. |

These are **real listings**. A shopper can buy any of them and pay through Paystack, and Carefind pharmacy then receives
and fulfils the order in CareHub > E-commerce exactly as for any other listing. That was the owner's choice (real stock
rather than a separate store with invented products, which would have needed a schema change to stop real purchases).

## 2. How products were chosen

From the pharmacy's 748 in-stock, priced, unlisted products:

1. **Not prescription-restricted.** Every product has `rx_status = pharmacy_only`; `ecommerce_product_sellable()` is
   true for all 23. Antibiotics, antihypertensives, antidiabetics, hormonal products, controlled analgesics and similar
   were left out even when the database would allow them.
2. **A photo of the actual product.** Each listing shows the same brand and pack the pharmacy sells. Products were dropped
   where the only photo found was a different variant (Strepsils Orange for Strepsils Original, Robb inhaler for the Robb
   ointment), an unclear size (Neurogesic, Orheptal), or a multi-pack sold here by the unit (Dynamogen box of 20 ampoules,
   Osteo card of 6 inhalers, bulk gauze and crepe bandages, Ibucap capsules box).
3. **Units stated.** Where the photo shows a box but the price is for a strip or sachet, the description says so
   (Panadol: strip of 10 caplets; Danacid: strip of 8 tablets; Procold: sachet of 4 tablets). These units are inferred
   from the price; **the pharmacy should confirm them** (and can edit any description in CareHub).
4. **Descriptions repeat the pack.** Indications are those printed on the pack; warnings are general safe-use advice
   (dose, external use, when to ask a pharmacist or see a doctor). No new medical claim was made.

| Product (CareHub name) | Category | Image |
|---|---|---|
| Panadol regular | medicine | `panadol-pain-fever-caplets` |
| Ibucap (cold flu) syrup | medicine | `ibucap-cold-and-flu-syrup` |
| Cofex syrup Child & Adult | medicine | `cofex-cough-syrup` |
| procold | medicine | `procold-cold-tablets` |
| Diclomol Gel | medicine | `diclomol-gel` |
| Lofnac Gel | medicine | `lofnac-gel` |
| LOFNAC Rollon | medicine | `lofnac-roll-on` |
| antallerge eye drop | medicine | `antallerge-eye-drops` |
| Diastop suspension | medicine | `diastop-suspension` |
| Gestid susp. 200ml | medicine | `gestid-suspension-200ml` |
| Polygel susp.. | medicine | `polygel-suspension-200ml` |
| Rulox | medicine | `rulox-suspension-100ml` |
| Gascol | medicine | `gascol-antacid-suspension` |
| Danacid | medicine | `danacid-tablets` |
| Mist Pot | medicine | `moko-mist-pot-cit-200ml` |
| Liquid Paraffin (Moko) | medicine | `moko-liquid-paraffin-200ml` |
| Benzyl Benzoate Lotion | medicine | `moko-benzyl-benzoate-lotion` |
| Calamine Lotion | medicine | `moko-calamine-lotion` |
| nixoderm | medicine | `nixoderm-ointment` |
| Dexorange | wellness | `dexorange-syrup-200ml` |
| Epsom Salts powder | medicine | `moko-epsom-salts` |
| moko gentian violet | medicine | `moko-gentian-violet-paint` |
| moko iodine | medicine | `moko-iodine-tincture` |

Several of these have only 2–4 in stock. A demonstration order really reserves and sells that stock.

## 3. Images and credits

All 23 photos are from Wikimedia Commons, taken in a Nigerian pharmacy by the Commons user **Abdsomod** and released
under **CC0 1.0** (public domain dedication: commercial use allowed, no attribution required; credited here anyway).
Each was cropped to the product (removing the shop floor and counter), placed on a square canvas over a blurred,
lightened copy of the same photo, and saved as a 720 × 720 progressive JPEG (about 60 KB each, 1.4 MB in total).
The shop shows images with `object-fit: cover` in wide boxes, so a square with the product centred keeps the label
visible on the card and the product page.

| Image | Source |
|---|---|
| `panadol-pain-fever-caplets` | [File:Panadol_Tab.jpg](https://commons.wikimedia.org/wiki/File:Panadol_Tab.jpg) |
| `ibucap-cold-and-flu-syrup` | [File:IBUCAP.jpg](https://commons.wikimedia.org/wiki/File:IBUCAP.jpg) |
| `cofex-cough-syrup` | [File:Cofex.jpg](https://commons.wikimedia.org/wiki/File:Cofex.jpg) |
| `procold-cold-tablets` | [File:Procold.jpg](https://commons.wikimedia.org/wiki/File:Procold.jpg) |
| `diclomol-gel` | [File:Diclomol_Gel.jpg](https://commons.wikimedia.org/wiki/File:Diclomol_Gel.jpg) |
| `lofnac-gel` | [File:LOFNAC_GEL.jpg](https://commons.wikimedia.org/wiki/File:LOFNAC_GEL.jpg) |
| `lofnac-roll-on` | [File:LOFNAC_Roll_On.jpg](https://commons.wikimedia.org/wiki/File:LOFNAC_Roll_On.jpg) |
| `antallerge-eye-drops` | [File:Antallerge.jpg](https://commons.wikimedia.org/wiki/File:Antallerge.jpg) |
| `diastop-suspension` | [File:Diastop.jpg](https://commons.wikimedia.org/wiki/File:Diastop.jpg) |
| `gestid-suspension-200ml` | [File:Gestid_Suspension.jpg](https://commons.wikimedia.org/wiki/File:Gestid_Suspension.jpg) |
| `polygel-suspension-200ml` | [File:Polygel_Antiacides.jpg](https://commons.wikimedia.org/wiki/File:Polygel_Antiacides.jpg) |
| `rulox-suspension-100ml` | [File:Rulox.jpg](https://commons.wikimedia.org/wiki/File:Rulox.jpg) |
| `gascol-antacid-suspension` | [File:Gascol.jpg](https://commons.wikimedia.org/wiki/File:Gascol.jpg) |
| `danacid-tablets` | [File:DANACID.jpg](https://commons.wikimedia.org/wiki/File:DANACID.jpg) |
| `moko-mist-pot-cit-200ml` | [File:Moko_Mist._Pot._Cit.jpg](https://commons.wikimedia.org/wiki/File:Moko_Mist._Pot._Cit.jpg) |
| `moko-liquid-paraffin-200ml` | [File:MOKO_Liquide_Paraffin.jpg](https://commons.wikimedia.org/wiki/File:MOKO_Liquide_Paraffin.jpg) |
| `moko-benzyl-benzoate-lotion` | [File:BENZYL_BENZOATE_LOTION.jpg](https://commons.wikimedia.org/wiki/File:BENZYL_BENZOATE_LOTION.jpg) |
| `moko-calamine-lotion` | [File:Calamine_Lotion_B_P.jpg](https://commons.wikimedia.org/wiki/File:Calamine_Lotion_B_P.jpg) |
| `nixoderm-ointment` | [File:Nixoderm.jpg](https://commons.wikimedia.org/wiki/File:Nixoderm.jpg) |
| `dexorange-syrup-200ml` | [File:DEXORANGE.jpg](https://commons.wikimedia.org/wiki/File:DEXORANGE.jpg) |
| `moko-epsom-salts` | [File:Epsom_Salts.jpg](https://commons.wikimedia.org/wiki/File:Epsom_Salts.jpg) |
| `moko-gentian-violet-paint` | [File:Gentian_Violet_Paint.jpg](https://commons.wikimedia.org/wiki/File:Gentian_Violet_Paint.jpg) |
| `moko-iodine-tincture` | [File:IODINE_TINCTURE.jpg](https://commons.wikimedia.org/wiki/File:IODINE_TINCTURE.jpg) |

**Why the app's own folder, not the `ecommerce-images` bucket or a link to Commons.** Uploading to the bucket needs a
signed-in vendor session or the service-role key, neither of which belongs in a scripted data change. Linking straight
to Wikimedia would make the live shop depend on a third party that rate-limits heavy use (it refused most requests
while these were collected). Files under `public/` ship with every CareFind deploy and are versioned with this note.
The pharmacy can replace any photo in CareHub at any time; the new upload goes to the bucket as usual.

## 4. Security implications

- **No access is widened.** The script inserts rows a vendor could create through CareHub. It runs as the database owner,
  which skips RLS for the insert only; the table triggers still ran and passed (`guard_ecommerce_products_approved`: the
  vendor is approved; `ecommerce_products_rep_account_refused`: not a representative account). Who sees a listing is still
  decided by the unchanged public read policy (Active, not restricted, approved vendor, no prescription, sellable).
- **No cost price or private data is exposed.** Shoppers read product details through the `carefind_products` view, which
  has no cost price (CODE_AUDIT A51).
- **Money is unchanged.** Orders are priced and settled by the server (`create_shop_order`, Paystack, the settlement
  engine); the listing only supplies the selling price that CareHub already holds.
- **Patient safety.** Only non-restricted, pharmacy-only products, with safe-use warnings; nothing a pharmacist would
  normally refuse without a prescription.

## 5. Verification

- **Dry run (2026-12-10, rolled back):** the whole script on the live database inside a transaction ended by a raised
  error. The script's own check passed for 23 of 23. As `anon` (a signed-out shopper): 23 listings, 23 images, 23
  product details visible; the shop's visible total went from 8 to 31. Afterwards none of the rows existed.
- **Images:** every `https://www.carefind.app/images/shop/<slug>.jpg` must answer 200 `image/jpeg` before the script is
  run (checked after the deploy; see section 6).
- **Applied:** see section 6.

### Manual test plan (demonstration)

1. Signed out, open CareFind > MED Market / Shop: the 23 products appear with photos, prices and "Carefind pharmacy".
2. Search "Panadol", "Lofnac", "Moko"; filter by category Wellness (Dexorange).
3. Open a product: photo, description, warnings, price; add to cart; checkout shows the right total.
4. Complete one small order with Paystack, then in CareHub (Carefind pharmacy) see it under E-commerce > Orders, move it
   through fulfilment, and refund or deliver it. Stock drops by the quantity ordered.
5. Phone width (375 px) and keyboard only: cards and the product page are usable.

## 6. Applying and undoing

1. Deploy CareFind with `apps/carefind/public/images/shop/`. A push to `main` builds only a Preview of the Vercel
   project `healthcare-ecosystem`; production moves when that Preview is promoted by hand (CODE_AUDIT A48).
2. Check the 23 image URLs answer 200.
3. Run `scripts/shop-catalogue/carefind-pharmacy-2026-12-list.sql` in the Supabase SQL editor. It commits only if all
   23 listings are Active with their image; a product that already had a listing is left untouched.
4. Undo: `carefind-pharmacy-2026-12-unlist.sql` pauses the 23 listings (removed from the Shop at once, kept for orders
   and history, reactivatable in CareHub). Its last statement, commented out, removes the photos too.

**Status:** not yet applied (waiting for the images to be deployed).

## 7. Notes for later

- The listings are named by product id in the undo script, not by a tag, because CareHub's product save sends
  `attributes: null` and so overwrites `ecommerce_products.attributes` on every edit.
- Two earlier listings use photos linked from `images.unsplash.com`. They work, but depend on that site staying up.

# Healthcare discovery data model

How CareFind stores what a patient needs to find care: who provides a service, whether it is available, what it costs,
where the facility is, which insurance it is listed for, and what has actually been checked. Migration:
`supabase/migrations/carefind_20270413_healthcare_access_foundation.sql` (**written and tested on PGlite, not applied**;
it needs the owner's go-ahead).

Design rules:

- **Reuse first.** Services stay in `business_services` and facilities in `businesses`. Medicines stay in `products`.
  New tables hold only what has no home yet.
- **No claim without a source.** Every availability, price, location, insurance listing and verification carries who
  said it, and when. Patients are shown that, not a general "verified" badge.
- **Nothing is assumed.** A facility type does not mean a service is offered. A registry record does not mean the
  facility is open. A map pin does not mean a healthcare provider.

## Facility identity

| Table | What it is |
|---|---|
| `businesses` (existing) | A CareFind provider listing, managed by its members |
| `registry_facilities` (new) | An official record from the Federal Health Facility Registry, written only by the sync. See [HFR_INTEGRATION.md](HFR_INTEGRATION.md) |

A registry record can be linked to one business, after an admin review. Search shows the business once it is linked,
and the registry record only while it is not.

`care_facility_category(type)` maps free-text facility types (business `type`, registry `facility_type`) to a small set
used for filters: `pharmacy`, `primary_health_centre`, `laboratory`, `imaging`, `dental`, `eye`, `hospital`, `clinic`,
`other`.

## Service catalogue

`healthcare_service_catalogue` holds the services patients search for, each with a slug, a plain name, a category
(`general`, `maternal_newborn`, `diagnostics`, `specialist`, `pharmacy`) and synonyms, for example "scan" for
ultrasound or "ANC" for antenatal care. It also names the facility categories where the service is *typically* found.
That is used only to say "this type of facility may offer it: call to check", never "offers it".

Seeded with about 37 common services (outpatient, emergency, antenatal care, delivery, emergency obstetric care,
caesarean section, laboratory tests, imaging, dental, eye, specialist care, chronic-condition care and pharmacy
services). Readable by everyone.

## Service availability (`business_services`, extended)

A provider links each of its services to a catalogue entry (`catalogue_service_id`) and states its availability:

| `availability_status` | Meaning | Shown to patients as |
|---|---|---|
| `provider_confirmed` | The provider says it is available | "Available, confirmed by the provider on {date}" |
| `temporarily_unavailable` | The provider says it is paused | "Temporarily unavailable (provider, {date})" |
| `not_offered` | The provider does not offer it | Not listed as available |
| `awaiting_confirmation` | Default: listed, not yet confirmed | "Listed: call to confirm" |
| `patient_reported` | Reported by a patient, not the provider | Only admins and the service role can set it |

A confirmation lasts `service_confirmation_period()` (90 days) unless the provider sets `availability_review_due_at`.
`service_availability_effective()` reports `confirmation_expired` once that passes, so an old "available" is never
shown as current.

The trigger `business_services_stamp_provenance` records who confirmed and when, from the signed-in user, not from
the request. It stops members from setting `patient_reported` and keeps the stamps from being edited by hand.

### Prices

| `price_type` | Needs |
|---|---|
| `fixed` | `price_kobo` (the existing price column) |
| `starting_from` | `price_min_kobo` |
| `range` | `price_min_kobo` ≤ `price_max_kobo` |
| `requires_assessment` | none: "Price after assessment" |
| `contact_provider` | none: "Contact the provider for the price" |
| `unavailable` | none |

Also stored: `price_conditions`, `price_currency` (`NGN`), `price_includes_all_components`, and `price_updated_at`
(stamped), and `price_source`. Existing `price_kobo` values were backfilled as `fixed` and everything else as
`contact_provider`. When a business sets `show_prices = false`, the public view hides its prices.

**Writers that only know `price_kobo`** (older CareHub builds, the booking flow) keep working. While a write leaves
`price_type` unchanged, a `fixed` or `contact_provider` price follows `price_kobo`: an amount makes it `fixed`, and
clearing the amount makes it `contact_provider` (it does not fail the shape check). A `starting_from` or `range`
price is never rewritten this way. A new row with an amount is `fixed`.

**`price_kobo` is also the booking price.** A service with no `price_kobo` is booked at the business's consultation
fee (`BusinessProfile.jsx`, `feeKobo`), so a missing price is never shown as "Free" anywhere. The booking menu shows
the fee that will apply. Only a `fixed` price sets `price_kobo`; CareHub's service form says so.

**Where providers edit it.** CareHub, Settings, Services (`apps/carehub/src/modules/settings/ServiceCareFields.jsx`;
rules in `services/serviceForm.js`). The form shows the catalogue service, availability and price shape only once
`healthcare_service_catalogue` can be read, so before the migration it saves exactly the old columns.

**Words.** Patients see the statements through `apps/carefind/src/lib/careLabels.js`: one module for the search card,
the facility page and the records section, so they never disagree.

## Location provenance (`businesses`, extended)

Patients read business listings through the `carefind_businesses` view (CODE_AUDIT A154), never the table. This
migration appends three columns to that view: `lga` (for the LGA filter), `coordinates_source` and
`coordinates_verified_at`. Nothing else in the view changes, and no table grant is added.

`coordinates_source`: `verified_manual` (checked by CareFind staff) > `provider_confirmed` > `hfr` > `google_geocode`.
`coordinates_verified_at` and `coordinates_accuracy_m` go with it. The trigger `businesses_zz_coordinate_provenance`
stamps a signed-in member's move as `provider_confirmed` with the date. It refuses an automated, lower-ranked source
that would overwrite a valid higher-ranked location. Existing coordinates were backfilled as `provider_confirmed`
with **no** date, because nobody knows when they were checked.

## Insurance

- `insurance_schemes`: seeded with NHIA only (`https://www.nhia.gov.ng`). HMOs and state schemes are added by admins,
  each with its official site.
- `facility_insurance_listings`: a business or registry record, a scheme, an optional plan, and:

| `listing_status` | `source` | Shown as |
|---|---|---|
| `listed_in_network` | `official_list` or `insurer_confirmed`, with a reference and `verified_at` | "Listed in {scheme} network (checked {date})" |
| `provider_reported` | `provider_reported` | "The provider says they accept {scheme}: check with your scheme" |
| `listing_ended` | any | Not shown |

A listing never means a patient's own plan covers a particular service. The page says so.

## Accessibility

`facility_accessibility_features`: `wheelchair_access`, `ramp`, `accessible_toilet`, `accessible_consultation_room`,
`lift`, `accessible_parking`, `sign_language`, `communication_assistance`. Each row has a status and is stamped with
who confirmed it and when. A business's members manage its own rows; `confirmed_by` is not public.

## Verification records

`facility_verifications` (service role only) records one specific check: `facility_identity`,
`registry_record_matched`, `professional_credential`, `professional_licence`, `pharmacy_premises`,
`nhia_network_listing`, `service_availability` or `provider_claim_approved`. Each has its source, its evidence
reference, the admin who checked it, and optionally an expiry. Records are revoked, never deleted.

The public view `carefind_facility_verifications` shows the kind, the source, the date and whether the record has
expired. It does not show the evidence or the admin. The interface says what was checked ("Pharmacy premises licence
checked against PCN register, 12 March 2027"), never just "Verified".

## Medicine stock freshness

Not part of this migration. `carefind_20270319_stock_freshness` (CODE_AUDIT A147) already records when each product's
stock was last touched by a real stock process (sales, receipts, counts, validations), in `product_stock_freshness`.
`carefind_products.stock_checked_at` exposes it, and `lib/stockAvailability.js` turns it into the labels MED Market
shows. This work reuses that.

## Saved facilities

`saved_facilities` (own rows only, by `auth.uid()`): a business or a registry record, with a note.

## Referrals (`care_referrals`, carefind_20270414)

A referral **as the patient recorded it**. It is basic referral navigation (prompt 8.3), not clinical referral
exchange: CareHub has no consent model for sharing a referral between providers, so nothing here is sent to anyone.

**Fields**
- What it is for: a catalogue service (`service_id`) or text (`service_text`). One is required.
- Who referred: a listing (`referred_by_business_id`) or a name.
- `referred_on`: the date. Not in the future.
- Where the patient is going: one of a listing, a registry record (`receiving_registry_id`) or a name. The
  constraint allows at most one linked receiver. The page offers listings and typed names.
- `status`: finding_provider, provider_chosen, appointment_booked, attended or no_longer_needed.
- `outcome_note`, `private_note`.

**Rules (trigger `care_referrals_stamp`)**
- The owner is always `auth.uid()` and cannot be changed.
- At most 200 per person.
- Timestamps are set by the database.

**Access.** RLS limits every operation to own rows. A named provider is the patient's statement, never a claim that
the provider offers the service.

## Health content labels and reports (carefind_20270414)

**News labels**
- `news.content_label` is one of `news`, `official_public_health`, `clinician_reviewed` or `sponsored`. The
  constraint `news_content_label_shape` ties each label to its evidence:
  - an official source name and an https link;
  - a reviewer (`clinical_reviewer_id`) and `clinical_reviewed_at`;
  - a sponsor name.
- **Setting a label.** Only `news_set_content_label` (service role, called by the admin action `set_news_label`) sets
  a label. It re-checks that the admin is active with the News permission, and that a reviewer is a verified
  professional.
- **Lapsing.** A clinician review lapses to `news` when the headline, subtitle, body or hero image or its
  description changes (`news_label_lapse`).
- The label columns are readable by everyone.

**Posts.** `posts.is_promotion` is the author's declaration that a post promotes something. Once set, the author
cannot unset it (`posts_promotion_guard`); the service role can.

**Reports**
- `reports` gains `news_id` (an article) and `category`. The categories are dangerous_health_advice,
  misleading_health_claim, undisclosed_promotion, spam, harassment, inappropriate and other.
- A report has at most one target (`reports_one_target`).
- A signed-in user may insert only (reporter_id, post_id, news_id, reason, category). The status is forced to
  pending (`reports_guard_insert`). There is one open report per reader per article.
- Anonymous visitors lose all access to `reports`; they had every privilege before.



One function, `SECURITY DEFINER`, callable by everyone. Filtering, ranking and paging run on the server. Business rows
come from `carefind_businesses`, so it follows the public listing rule exactly (active, listed, not deleted).

It extends, and does not replace, `search_carefind_businesses` (carefind_20270320, A148). That function still serves
the MED Market Businesses tab by name and distance. This one adds what care search needs: services and their
availability, prices, insurance, accessibility, verification records and official registry records.

Parameters: `p_query` (name or area text), `p_service_slugs`, `p_state`, `p_lga`, `p_lat`/`p_lng`/`p_radius_km`,
`p_categories`, `p_ownership`, `p_scheme_slug`, `p_accessibility`, `p_bookable_only`, `p_confirmed_only`,
`p_max_price_kobo`, `p_include_registry`, `p_limit` (≤ 50) and `p_offset` (≤ 1000). Text is matched literally: `%`
and `_` are escaped.

Each row: `kind` (`business` or `registry`), identity and address, coordinates and their source, `distance_m` (only
when the patient gave a location), contact, `booking_enabled`, `registry_matched` and `registry_synced_at`,
`matched_services` (catalogue services with effective availability and price), `service_match` (`listed`,
`facility_type_only` or `not_requested`), `confirmed_service`, `lowest_price_kobo`, `insurance_listed`,
`verification_kinds`, `accessibility_features` and `total_count`.

Ranking, in order: the requested service listed by the provider; then availability confirmed and current; then the
facility type fits; then distance; then insurance listed; then a price shown; then verification records. Registry-only
records come after listings that state the service.

## Metrics: `healthcare_access_metrics(p_days)`

Counts for the admin Healthcare data screen, over 1 to 365 days (clamped). `connections.successful_connections` counts
appointments with `source = 'carefind'` that the provider marked `arrived`, `checked_in` or `completed`.
`bookings_requested`, `bookings_cancelled`, `call_taps` and `whatsapp_taps` (from `contact_leads`) are reported
beside it and never added in. `data_quality` counts public listings, confirmed locations (`verified_manual`,
`provider_confirmed`, `hfr`), services listed, in the catalogue, confirmed and current, expired and priced, current
check records, and active and linked registry records. Service role only; no patient-level data.

## Access summary

| Object | anon | authenticated | service role |
|---|---|---|---|
| `healthcare_service_catalogue` | read | read | all |
| `carefind_businesses` (view, 3 columns appended) | read | read | read |
| `business_services` (new columns) | read active rows through existing policy | members write own business | all |
| `carefind_facility_services`, `carefind_registry_facilities`, `carefind_facility_verifications` (views) | read | read | read |
| `registry_*` tables | none | none | all (through the functions) |
| `insurance_schemes`, `facility_insurance_listings` | public columns | public columns | all |
| `facility_accessibility_features` | public columns | members write own business | all |
| `facility_verifications` | none (use the view) | none | all |
| `saved_facilities` | none | own rows | all |
| `care_referrals` (20270414) | none | own rows | all |
| `news` label columns (20270414) | read | read | all (`news_set_content_label`) |
| `reports` (20270414) | none (was all) | read own; insert listed columns | all |
| `search_care_facilities` | execute | execute | execute |
| `healthcare_access_metrics` | none | none | execute |

## Rolling back

The migration header lists the statements. In short: drop the new views, functions and tables, then the new columns
on `business_services` and `businesses`, and restore the `carefind_businesses` definition from `carefind_20270322`.
Nothing existing is renamed or deleted.

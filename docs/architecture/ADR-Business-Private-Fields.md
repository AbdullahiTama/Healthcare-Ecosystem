# ADR: Keeping business private fields to the business (CODE_AUDIT A154)

Status: **Accepted: option B** (owner, 2026-12-19). Steps 1–2 done (step 1 live); step 3 is the releases; step 4 is
prepared in `supabase/pending/` and must not be applied before them.

## Context

`public.businesses` holds both a facility's public listing (name, type, place, phone, hours, booking) and private
account data: `owner` (the owner's name), `email` (also the CareHub login), `plan`, `plan_expires_at`,
`referring_agent_id`, `referral_code_used`, `consultation_medium_link`.

Row access comes from RLS. The policy "public can view active visible businesses" applies to **every role**, so any
row CareFind lists can be read in full by whoever may read the columns:

- `anon`: closed 2026-12-19 by revoking the seven columns (`carefind_20270321_close_anon_business_columns`, applied).
- `authenticated`: still open. Anyone can create a CareFind account, so in practice the fields stay public.

## What was checked (2026-12-19)

- **Policies on other tables** look up the caller's own business by `businesses.email`: `shop_order_returns`,
  `staff_notifications` (4), `vendor_ratings`. So do the policies on `businesses` itself. These run with the
  caller's privileges.
- **Database objects that read `businesses` as the caller**: `search_carefind_businesses`, `search_carefind_products`
  (SECURITY INVOKER), the `staff_directory` view (security_invoker). `carefind_products` is a definer view, but
  PostgREST embeds of `businesses(...)` from it are read as the caller.
- **Browser reads**: CareFind has about 21 table reads and 24 embeds of `businesses` in 16 files. CareHub has
  about 20 reads in 9 files: its own business (login lookup by email, settings, branches), platform-admin lists (all
  businesses, by agent, directory suggestions), and a few cross-business reads (`growth` reads every business's state;
  `lib/places.js` lists businesses).

## Options

### A. Revoke the seven columns from `authenticated` too (as for anon)

Rejected. Column privileges cannot depend on the row, so owners and admins would lose them as well:

- the seven policies above would fail with "permission denied" (they read `email`);
- CareHub login (`getBusinessByEmail`), plan checks, settings and every `select=*` would fail;
- platform admins would need separate definer functions for every list.

### B. Narrow the rows, and serve public listings through a public view (recommended)

1. Add `carefind_businesses`, a definer view over active, listed businesses with **public columns only**, granted
   to anon and authenticated. Point `search_carefind_businesses` and `search_carefind_products` at it.
2. Move every CareFind read and embed of `businesses` to `carefind_businesses`. Move CareHub's cross-business reads
   to it as well (or to a definer function where they need more, e.g. admin analytics).
3. **Release both apps** (CareFind is A48; CareHub as usual), then watch for errors.
4. Only then change "public can view active visible businesses" to apply to `anon` alone. Signed-in accounts keep
   full rows only where a policy already relates them to the business (owner by email, member, branch owner,
   platform admin). Later, `anon` can also drop the table entirely.

The seven policies keep working, because they only look up the caller's own business. CareHub's own-business reads
are unchanged. The rule becomes simple: a business's full row is visible only to its own people and platform admins.

**Risks and checks**

- PostgREST must infer the `carefind_products` → `carefind_businesses` relationship through the views. Test against a
  real PostgREST (local binary) before switching embeds; otherwise read businesses by id in a second step, as
  facility search already does.
- Step 4 before step 3 would hide every facility from signed-in patients. The migration for step 4 must not be
  applied until both releases are live.
- Each move is covered by tests that assert the private columns never appear in public selects.

### C. Move the private fields to a separate table (`business_private`)

Cleanest end state, but it changes every writer and reader of those fields in both apps, plus registration and
billing functions. Not justified while B achieves the same exposure rule with less change. Revisit if more private
fields are added.

## Decision

**B**, chosen by the owner on 2026-12-19.

## Progress

| Step | State | Where |
|---|---|---|
| 1. Public listing view; both searches read it | **Applied to production 2026-12-19.** Both searches returned identical results before and after (4 fingerprinted probes as anon); the view serves the same 25 facilities | `supabase/migrations/carefind_20270322_public_business_listing.sql`; PGlite `publicBusinessListing.db.test.js` |
| 2. CareFind reads the view | **Done in code.** Facility search and profile, medicine and shop sellers, the facility page's products, review and claim names, feed facility lookups and the staff claim screen. The profile falls back to the table so an owner can still preview a hidden listing. CareHub needs no change (see below) | Guard test `src/test/security/publicBusinessReads.test.js` fails on any new direct read outside its allowlist |
| 3. Release CareFind (A48) and CareHub | Owner | — |
| 4. Limit the public row policy to anon | **Prepared, not applied** | `supabase/pending/carefind_a154_step4_limit_public_business_rows_to_anon.sql` (refuses to run without the view; tested on PGlite) |

**Checked against a real PostgREST 12.2.3** (local Postgres 16 with this schema, before and after step 4): embeds
through the view work from a view (`carefind_products`), from tables (`reviews`, `business_claims`,
`ecommerce_products`) and nested (`staff_claims → staff → carefind_businesses`); a hidden business embeds as `null`,
as today. After step 4 a signed-in stranger reads no `businesses` row; the owner reads only their own (hidden ones
included); listings, embeds and both searches are unchanged.

**What stays on the table, on purpose** (CareFind): the admin console and dashboard (platform admins), the owner's
own businesses, the claimant's own listings, and writes. **CareHub**: its reads are its own business, platform-admin
screens (all businesses, growth coverage, directory suggestions), or owner-rights functions
(`discover_facilities_cursor`, `discover_directory_listings`). One degradation after step 4: `lib/places.js` reads
`businesses` directly only if `discover_facilities_cursor` fails, and that fallback then returns the user's own
businesses alone.

**Found on the way**: `getMyBusinesses` / `useOwnedBusinesses` filter on `businesses.owner_id`, a column that does not
exist, so "my businesses" in CareFind always errors. Recorded separately; not changed here.

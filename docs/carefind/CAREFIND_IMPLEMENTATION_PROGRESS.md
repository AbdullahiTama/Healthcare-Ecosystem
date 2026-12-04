# CareFind News and MED Market: Implementation Progress

What has actually been done, phase by phase. Plan: [CAREFIND_IMPLEMENTATION_PLAN.md](CAREFIND_IMPLEMENTATION_PLAN.md).

| Phase | Scope | Status | Date |
|---|---|---|---|
| 0 | Codebase audit and plan | **Done, approved** | 2026-12-04 |
| Hotfix | A72 `news-images` open uploads (+ B1 submit crash, same function) | **Done**: migration applied and probed; app on `main` (live after A48) | 2026-12-04 |
| 1 | MED Market simplification | **Done: awaiting owner approval** (app only; live after A48) | 2026-12-04 |
| 2 | News editor, submission, admin approval | Not started | |
| 3 | Multiple authors | Not started | |
| 4 | Engagement | Not started | |
| 5 | Article pages, SEO, AI discoverability | Not started | |

Blocking every phase from reaching users: **A48**, CareFind production does not deploy from `main` (last Production
deployment `7fc4ffb`, 2026-11-26).

## Phase 0: audit (2026-12-04)

**Done**

- Read `README.md`, `docs/PROJECT_OVERVIEW.md`, `planning/CODE_AUDIT.md`, the SEO architecture note; `planning/ROADMAP.md`
  does not exist.
- Read the News module, the Admin News tab and its server actions, MED Market (`Search.jsx`, `ShopHero.jsx`, `Shop.jsx`),
  gifting, media upload, SEO, sitemap and Open Graph code.
- Read, without changing anything, the live database catalogue: columns, constraints, policies, grants, triggers and
  functions for `news` and its engagement tables, `gifts`, `send_gift`, storage buckets and their policies; counts of
  live rows (no article content read).
- Ran the CareFind tests for the affected areas (see the test report).
- Recorded new defects in `planning/CODE_AUDIT.md` as A72–A76 and updated A48.

**Changed:** documentation only (`docs/carefind/*`, `planning/CODE_AUDIT.md`, `docs/PROJECT_OVERVIEW.md` index).
No application code, no database change.

**Approved** by the owner 2026-12-04, with the instruction to fix A72 first, then start Phase 1. Q1 and Q3–Q8 remain
open (Q2 answered: hotfix now).

## Hotfix: A72 `news-images` uploads (2026-12-04)

**Done**

- `supabase/migrations/carefind_20270301_news_images_upload_guard.sql`: bucket limited to 5 MB and JPEG/PNG/WebP;
  uploads for signed-in writers into their own `<uid>/` folder only (plus, transitionally, the flat
  `news-<own uid>-<ms>.<ext>` name the deployed app writes, because of A48); listing for owners only. **Applied** with
  owner approval (version 20261204214432) and probed live in a rolled-back block.
- `src/modules/news-publishing/newsImageUpload.js` (new): one upload helper for News images (hero now, inline images in
  Phase 2): checks the file, resizes to JPEG (1600 px), refuses other types and files over 5 MB with a message the
  writer can act on, uploads into the writer's folder with an explicit content type.
- `News.jsx`: the hero image goes through the helper; a non-image is refused when picked; an unusable image stops the
  submission (the writing is kept); a network or storage failure still submits without the image and says so, as before.
- B1 fixed in the same function: the insert is awaited in `try/catch` (the repository throws on failure), and the
  button is released in `finally`, so a saved story is confirmed and a refused one explains why.

**Database changes:** storage bucket settings and two storage policies (above). **API changes:** none.

**Known limitations**

- Until A48 is fixed, production runs the old composer: it uploads the original file, so a photo over 5 MB or in
  another format is refused by the bucket and that app submits the story without its image (it shows a warning).
- The transitional flat-name branch must be removed once the new composer is live (recorded in A72).
- The Storage API's type and size enforcement and public URL serving were not checked over HTTP from this session
  (the network policy blocks the project host).

## Phase 1: MED Market simplification (2026-12-04)

**Done**

- Removed the promotional banner from the Shop tab of MED Market (`/search`): the "Healthcare marketplace" kicker, the
  "Find trusted health products near you" heading, its description, the trust badges and the pharmacist photo.
- Deleted `src/modules/shop/ShopHero.jsx`, its test, and its CSS (`.cf-shop-hero*` in `src/styles/global.css`).
- Kept what other screens use: `src/modules/marketplace/trustPoints.js` and `/images/login-pharmacist*.jpg` (Login page).
- Order on the Shop tab is now: tabs → search card (product search, city/state, Search, Filters) → filter chips →
  wishlist and cart → Featured products → listings. On a phone the search card moved up 235 px and the first row of
  products is now above the fold (before: no product visible); on desktop it moved up 232 px.

**Not changed (on purpose)**

- The Products tab's "Featured promotions" rail with "Promo" badges (Q1, unanswered): kept, as recommended, since it is
  not the banner and shows admin-managed promotions. Removing it is a small follow-up if wanted.
- The tabs stay above the search card: they set what the search looks for (shop, products, facilities, professionals).
- No change to search, location filtering, filters, wishlist, cart, featured products or listings.

**Files:** modified `src/modules/healthcare-discovery/Search.jsx`, `Search.test.jsx`, `src/styles/global.css`; deleted
`src/modules/shop/ShopHero.jsx`, `ShopHero.test.jsx`. **Database / API changes:** none.

**Known limitations:** reaches users only after A48. The screenshots used fixture data, not live listings.

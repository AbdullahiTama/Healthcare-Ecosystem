# CareFind News and MED Market: Test Report

Plan: [CAREFIND_IMPLEMENTATION_PLAN.md](CAREFIND_IMPLEMENTATION_PLAN.md).

## Phase 0 baseline (2026-12-04, `main` at `1bac2ef`)

**Command** (in `apps/carefind`, after `npm ci`):

```
npx vitest run src/modules/news-publishing src/modules/admin/AdminPanel.news.test.jsx src/modules/shop \
  src/modules/healthcare-discovery src/modules/marketplace src/lib/seo
```

**Result:** 34 test files, 319 tests, all passed (10 s). jsdom logs "HTMLCanvasElement.prototype.getContext not
implemented" from the drawing block; noise, not a failure.

**What the passing suite does not catch**

- B1 and B2: `News.test.jsx` mocks `insertArticle`, `addReaction`, `removeReaction` with the old `{ error }` return
  shape, so the mismatch with the real repository (returns nothing, throws on error) is invisible. Phase 2 and 4 tests
  must use the real repository with a recording transport.
- B3, B4, S1–S5 live in the database (foreign key, invoker function without an UPDATE policy, storage and table
  policies, grants); no test covers the `news` tables on PGlite yet.

**Live checks (read-only catalogue queries, Supabase project `szdybxmgmhndoytqanfb`)**

| Check | Result |
|---|---|
| `news` policies | select: approved or own; insert: own and `pending`; no update or delete policy |
| `saved_news` select policy | `true` (S2) |
| `news-images` storage | insert for `public` with bucket check only; bucket without size or MIME limits (S1) |
| `gifts.post_id` | FK to `posts(id)` (B3) |
| `increment_news_view` | `SECURITY INVOKER`, plain `update news` (B4) |
| Grants on news tables | `anon`/`authenticated`: all privileges incl. TRUNCATE (S5) |
| Duplicate submissions | none (6 articles, 6 distinct author + headline pairs) |
| Last submission | 2026-09-05; last publication 2026-08-09 |

No live writes, no probes that change data.

## Hotfix A72 (2026-12-04)

| Test | Result |
|---|---|
| `src/test/security/newsImagesUploadGuard.db.test.js` (PGlite, live policies and `storage.foldername` verbatim, migration file unchanged) | 10/10 passed. The first test reproduces the live hole before the migration (anon uploads `evil/page.html`, anyone lists the bucket) |
| `src/modules/news-publishing/newsImageUpload.test.js` | 7/7 passed: own-folder path, content type, resize parameters, HEIC and SVG refused, 5 MB edge, signed-out refused, storage error passed through |
| `src/modules/news-publishing/News.test.jsx`, new "News submission" block | 6/6 passed; **all 6 fail on the previous `News.jsx`** (checked by running them against `HEAD`): saved submission confirmed and button released (B1), refused insert explained with the writing kept, hero uploaded through the helper, non-image refused at pick, unusable image stops before saving, storage failure submits without image |
| Full CareFind suite (`npx vitest run`) | 308 files passed, 10 skipped; 3,858 tests passed, 72 skipped |
| `npm run lint` on changed files, `npm run lint:undef` | no errors |
| `npm run build` | built (2,856 modules) |

**Live (after applying, version 20261204214432)**

| Check | Result |
|---|---|
| Catalogue | only "news-images owner write" (INSERT, authenticated) and "news-images owner read" (SELECT, authenticated); bucket public, 5 MB, JPEG/PNG/WebP |
| Rolled-back probe as anon | upload `probe/page.html` and `<uid>/a.jpg`: REFUSED (RLS); listing: 0 rows |
| Rolled-back probe as a signed-in user | own folder: ALLOWED; `news-<own id>-<ms>.jpg`: ALLOWED; another user's folder, root `page.html`, `news-<other id>-…`: REFUSED |
| Objects after probing | 3 (unchanged) |
| HTTP through the Storage API (declared `text/html`, size limit, public URL) | **Not run**: this session's network policy refuses the project host (proxy 403) |

## Phase 1: MED Market simplification (2026-12-04)

| Test | Result |
|---|---|
| `Search.test.jsx`, new "shop tab layout and search card" block (replaces the two banner tests) | 6/6 passed: no banner, copy, trust badges or photo on the Shop tab; on every tab the search card (with city/state) directly follows the tabs; the storefront comes after the search card. The two Shop-tab tests **fail on the previous `Search.jsx`** (checked against `HEAD`) |
| Market, shop, marketplace and account (Login uses `trustPoints.js`) suites | 38 files, 380 tests passed |
| Full CareFind suite | 307 files passed, 10 skipped; 3,858 tests passed, 72 skipped (one file fewer: `ShopHero.test.jsx` removed) |
| Lint (changed folders), `lint:undef` | no errors; warnings 14 → 12 (none added) |
| `npm run build` | built |

**In the browser** (Vite dev server; every Supabase request answered by Playwright from fixtures, no real data):

| Check | Before | After |
|---|---|---|
| Search card top, phone 390 px (iPhone 13) | 371 px | 136 px |
| Search card top, desktop 1280 px | 392 px | 160 px |
| "Featured products" heading, phone / desktop | 536 / 505 px | 301 / 273 px |
| Products visible without scrolling on a phone | none | first row |
| Horizontal overflow at 390, 768, 1280 px | none | none |
| Search with query and city submits (`?q=` in the URL), Cart opens the mini cart, Wishlist links to `/wishlist` (390 and 768 px) | | all work; no page errors |

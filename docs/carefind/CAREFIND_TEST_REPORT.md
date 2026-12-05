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

## Phase 2: News editor, submission and admin approval (2026-12-05)

| Test | Result |
|---|---|
| `src/test/news/newsEditorialWorkflow.db.test.js` (PGlite, live table shapes, roles anon/authenticated/service_role) | 71/71 passed: before-state (contact details readable, author can set counters, baseline idempotent); reading, submitting, refusal table, hero cases, the deployed app's insert, no direct update/delete/truncate, author edit and resubmit, published refusal, throttles, admin review (save with an editor-folder image, allow-list, permission, inactive admin, reject reason and notification, approve and notification, take down, old admin path still recorded), queue info, counters, profile delete; browser/database validator parity over 23 cases; idempotent re-run. Mutation check: breaking the grants, the pending guard or the folder check fails 8 tests |
| `api/_handlers/admin-auth.news.test.js` (new) | 33/33: permission gate on all six actions (401 and 403, nothing written); list defaults, filters, paging, page-size cap, search with PostgREST syntax stripped, load failure reported; detail; review calls go through `news_admin_review` with the acting admin and expected version, never `news` directly; allow-list; error mapping (409 conflict, 400, 403, 404, generic 500 without internals); audited delete, kept when the audit fails. Mutation: removing the permission check fails 6 |
| `src/modules/admin/tabs/NewsTab.test.jsx` (new) | 18/18: queue and counts, filters, debounced search, empty and filtered-empty, paging, load failure with retry, permission and expired-session messages; detail (contact links, history, back), approve once with the version, reject requires a reason and sends it, take down on published, reason shown on rejected, save sends only changed fields, local validation, edit conflict reloads, discard confirmation, delete confirmation. Mutation: removing the local check fails 1; removing the in-flight guard fails none (the button is inert while busy, which the test also covers) |
| `AdminPanel.news.test.jsx` (rewritten) | 4/4: the panel asks for the pending queue; the bell counts pending stories; it uses the server's count of the whole queue (73 + 1 = 74); the panel survives a News permission error. The replaced cases asserted values they had just set on their own mocks |
| `articleBlocks.test.js`, `articleFormat.test.js`, `articleEditor.test.jsx`, `News.test.jsx`, notification presentation | passed (news-publishing 168 tests; notifications 27) |
| Full CareFind suite | 311 files passed, 10 skipped; 4,039 tests passed, 72 skipped |
| Full CareHub suite (shared `Modal` changed) | 447 files, 4,567 tests passed |
| `npm run lint` | 0 errors (2 before, in `articleFormat.js`); warnings 420 → 418 |
| `lint:undef`, `npm run build` | clean; built |

**In the browser** (Vite dev server, Chromium; Supabase and `/api/admin-auth` answered from fixtures, a fake signed-in
session; no real data), admin News at iPhone 13 (390 px) and 1280 px:

| Check | Phone | Desktop |
|---|---|---|
| Horizontal overflow: list, story, editor | none | none |
| Focus moves to the story heading when opened | yes | yes |
| Inline image renders with its alt text; list and link (`rel="noopener noreferrer nofollow ugc"`) render | yes | yes |
| Reject dialog: focus in the reason field; empty reason refused with a message; reason and version sent | yes | yes |
| Page errors | none (only the realtime socket failing to reach the fake host) | same |

The check found that the shared dialog card was announced as a button (fixed) and that the phone menu button has no
name (A81, open).

**Not run:** live probes of the migrations (not applied, owner approval pending); HTTP against the live API (network
policy); the author-side composer in the browser was covered by component tests only.

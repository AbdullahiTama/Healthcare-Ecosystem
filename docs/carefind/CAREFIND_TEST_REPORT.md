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

## Phase 3: Multiple authors (2026-12-05)

| Test | Result |
|---|---|
| `src/test/news/newsContributors.db.test.js` (new; PGlite, baseline + workflow + contributors, live-shaped `profiles`) | 33/33: no direct writes or internal functions for clients; who can read credits; `submit_news` single author, several in order with the snapshot in the first revision, bad lists save nothing (11+, duplicate, lead writer, unknown member, null), exactly 10, Phase 2 rules and the 5-a-day limit still apply, anon refused, the deployed app's direct insert; `update_my_news` list-only change is a new version, content + list bump once, removal, unchanged list and the old 8-argument call change nothing, stale version / outsider / published refused, resubmitting a rejected story with its list; editor replace with audit, other edits keep the list, invalid input, conflict after an author change, approval notifies the lead writer and each co-author, correcting a published story; `leave_news_byline` with renumbering and notification, refusals; account deletion (history keeps the name); search; idempotent re-run. Mutation check: removing the version bump fails the list-only tests; the lead-writer refusal fails 3; the published refusal fails 1; opening the RLS policy alone fails none, because the policy's subquery is itself limited by `news` RLS (a second layer, noted in the test) |
| `api/_handlers/admin-auth.news.test.js` | 43/43 (10 new): co-authors in the list and the detail (who added them, recorded name), revisions with snapshots and actor names, `fields.contributors` checked (not a list, over 10, unknown id, duplicate) and passed to `news_admin_review`, missing table tolerated, delete audit keeps the list |
| `src/modules/admin/tabs/NewsTab.test.jsx` | 26/26 (8 new): list byline, Authors card, single-author state, history changes and actors, other edits do not send the list, removing and adding a co-author (search) sends ids in order, publish in the same step; `contributorChange` |
| `admin/repositories/__tests__/contentRepository.news.test.js` (new) | 3/3: the detail keeps `contributors`; a response without them reads as none; save and approve send them. Mutation: dropping `contributors` (the bug found in the browser) fails 2 |
| `newsAuthors.test.js`, `Byline.test.jsx`, `ContributorPicker.test.jsx` (new) | 9, 4, 7: byline wording (1, 2, 3, 3+N), order and deduplication, https-only photos, profile links, the "All authors" list and roles; picker search threshold, keyboard, stale responses ignored, empty, error with retry, limit, removal focus |
| `News.test.jsx`, `newsArticle.test.jsx` | 22, 26: composer sends co-authors through `submit_news`, keeps them in the draft and on edit, preview byline; article byline and links, "Remove my name" confirmed, double tap guarded, failure shown |
| `seo.test.js`, `seoPages.test.js`, notification presentation | 16, 16, 28: several authors in the crawler page and JSON-LD (URLs for verified profiles only), missing table credits the lead writer, new notification types |
| Full CareFind suite | 316 files passed, 10 skipped; 4,126 tests passed, 72 skipped |
| Full CareHub suite | not run: no shared code changed (only `apps/carefind` and the migration) |
| `npm run lint` | 0 errors (418 warnings, unchanged) |
| `lint:undef`, `npm run build` | clean; built |

**In the browser** (Vite dev server, Chromium; Supabase and `/api/admin-auth` answered from fixtures; no real data),
at iPhone 13 (390 px) and 1280 px:

| Check | Phone | Desktop |
|---|---|---|
| Article with 5 authors: "By Joseph Bello, Daniel Okafor, Mary Eze and 2 others", three profile links, "All authors (5)" lists the lead writer and four co-authors | yes | yes |
| Composer: search finds members, keyboard and click add, lead writer marked "(you)" | yes | yes |
| Admin: list row names all authors; Authors card with who added each and the earlier name; history shows co-author changes and who made them; edit shows the picker with the current co-authors | yes (after the fix below) | yes |
| Horizontal overflow | none | none |
| Page errors | none (only the realtime socket failing to reach the fake host) | same |

The check found that the admin repository dropped `contributors` from the story detail (Authors card showed the lead
writer only; an editor's save would have removed every co-author). Fixed and covered by the repository test.

**Not run:** live probes (migration not applied); HTTP against the live API (network policy).

## Phase 4: Engagement (2026-12-05)

| Test | Result |
|---|---|
| `src/test/news/newsEngagement.db.test.js` (new; PGlite, baseline + workflow + contributors + engagement, roles anon/authenticated/service_role, several members) | 34/34: counts exact after likes by several members, unlike, repeats and direct inserts; unpublished stories refused on every path; comment length, trimming, one-level replies (a reply to a reply joins the thread), no reply to a removed comment; blanking keeps replies and the blank goes with the last reply; hidden comments unreadable and uncounted; moderation hide/restore with the thread, reason rules, permission, audit and notification; views once a day per member or browser key, writers excluded; shares once per channel and day, unknown channel refused; reposts create and remove the feed row together (either side); throttles; `saved_news` own rows; grants; idempotent re-run |
| `src/test/news/newsGifts.db.test.js` (new) | 4/4: a gift on a story to the lead writer or a co-author through the real coin ledger (books balance, chain intact); non-author, unpublished, two targets refused with nothing moved |
| Migration mutation checks (Phase 4a) | all caught: published-story guard (1 test), like counter (4), keep replies (1), view deduplication (2), gift author check (1), saved-news read (1), throttle (1), hidden comments readable (1) |
| `newsEngagement.test.js`, `readerKey.test.js`, `newsRepository.engagement.test.js` (new) | 7, 3, 12: error messages shown only for reader-facing codes, share channel mapping, threading, optimistic toggles and merge; reader key stored, validated, memory fallback; every repository call and its arguments |
| `News.test.jsx` | 27/27 (5 new): counts beside each card's link, Comments and Gifts open the article, one request for the reader's own state, a tap updates the list cache, **the seven-item order on the live bar** (added in 4e after the order mutation survived) |
| `newsArticle.test.jsx` | 39/39 (rewritten): view recorded with a browser key only when signed out, engagement after load, like/bookmark/repost with rollback, share counting per outcome, comments (post, reply, delete with confirmation, blanked, errors, empty, retry), gift panel recipients and refresh, unpublished stories show no engagement |
| `ShareSheet.test.jsx`, `GiftPanel.test.jsx` | 14, 14: channel URLs, outcome reporting, copy failure, focus; recipients, lead preselected, reader excluded, `p_news_id` only for stories, refusal messages |
| `newsReposts.test.jsx`, `Feed.test.jsx`, `postDisplay.test.jsx`, `SavedPosts.test.jsx`, `SavedArticles.test.jsx` | 6, 10, 15, 2, 4: repost cards (loading, unpublished hidden, undo, failure), feed and profile grids, Saved tabs, saved list with remove, states |
| `admin-auth.news.test.js`, `NewsTab.test.jsx` | 52, 33: comment list (filters, paging, names, permission), moderation (reason rules, 404, generic 500); Comments view, hide with reason, restore, thread replies, paging, errors |
| Frontend mutation checks (4e, scripted, each file restored and verified with `cmp`) | 14/14 caught: database messages for any error code, X not mapped to `x`, copy not counted, removed comments without replies kept, removed replies shown, browser key sent when signed in, `p_news_id` always / never sent, second tap not ignored, reposts of unpublished stories kept, **bar order** (survived at first: the old order test covered the composer preview only; new test added), unpublished repost card advertised, Restore offered on thread replies, saved-article removal not sent |
| Full CareFind suite | 324 files passed, 10 skipped; 4,245 tests passed, 72 skipped, 0 failed |
| `npm run lint` | 0 errors (413 warnings, none in the new files) |
| `npm run build` | built |

**Live probes, after applying `20270303`, `20270304` and `20270305`** (as a member and as anon, inside rolled-back
transactions; full results in each migration header): like on/again/off 8→9→9→8; repost 1→2→1 with the feed card
created and removed; comment trimmed and counted; delete with a reply blanked it; 2,001 characters refused; view and
share counted once; gifts refused for non-author, two targets, self, 0 coins, unknown story; the old six-argument gift
call resolves; pending story refused; client counter update and contact read refused (42501); anon: view counted with a
browser key, `saved_news` and `hidden_reason` refused, only approved stories visible, engage refused. Workflow and
co-authors: direct insert forced to pending, counters not insertable, duplicate headline and foreign image refused,
author edit and stale version, queue counts, `news_revisions` closed to clients. No probe row remained afterwards.
Counts after the migration match the rows (10 likes, 24 comments, 1 repost).

**In the browser** (Vite dev server, Chromium; Supabase and `/api/admin-auth` answered from fixtures; no real data),
at iPhone 13 (390 px) and 1280 px:

| Check | Phone | Desktop |
|---|---|---|
| Bar order and labels: "Like this article, 12 likes", "Comments, 3 comments", "Share this article, 4 shares", "Repost…, 2 reposts", 1.5k views, "Send a gift…, 1 gift", "Save this article" (on a phone the second group wraps to its own line) | yes | yes |
| Signed out: view sent with a browser key; Like goes to /login | yes | yes |
| Share sheet: WhatsApp, X, Facebook, LinkedIn, Telegram, Email, Copy link, system share; focus on WhatsApp; WhatsApp opens `wa.me` with the headline and the share is recorded as `whatsapp` only then | yes | yes |
| Signed in: view sent without a key; Like → "Unlike this article, 13 likes" | yes | yes |
| Comments: replies under their comment, "This comment was removed." with its reply kept, reply sent trimmed with the parent id | yes | yes |
| Gift panel: "Send to" Joseph Bello (Lead writer, selected) and Daniel Okafor (Co-author) | yes | yes |
| Saved › Articles tab selected from `?tab=articles`, story listed | yes | yes |
| Admin Comments: Visible/Hidden/All, hidden reason and moderator, Restore, thread reply hint; Hide refuses an empty reason, then sends `hide` with the reason | yes | yes |
| Horizontal overflow | none | none |
| Page errors | none (only the realtime socket failing to reach the fake host) | same |

**Not run:** HTTP against the live API (the session's network policy blocks the project host; the probes ran in SQL
with the same roles and grants); the concurrency suites that need a real Postgres server (skipped as in every run).

## Phase 5: Article pages, SEO, AI discoverability (2026-12-06)

| Test | Result |
|---|---|
| `src/test/news/newsSeo.db.test.js` (new; PGlite, baseline + workflow + contributors + engagement + SEO) | 15/15: columns start empty; public read only for published stories; clients cannot insert or update them; normalisation (spaces, case, repeats); audit before/after; version, "Updated" date and edit history unchanged; clearing; partial updates; set while approving; every rule's message; line breaks collapsed; `news` permission and active admin required; expected-version check; CHECKs hold even for the service role |
| Phase 4 contributors suite against the redefined `news_admin_review` | 33/33 (temporary copy, removed) |
| `newsSeo.test.js`, `articleHtml.test.js`, `ArticleBody.test.jsx` (new) | 18, 6, 1: rules and messages, keyword parsing, generated title and description, share image (main image, else first valid inline image, never a body URL), related picking; body HTML order, escaping, image address only from the storage path, heading shift, drawings; writer headings as `h2` in the app |
| `seo.test.js`, `openGraph.test.js`, `articleFormat.test.js` | 17, 63, 46: structured body, a later change only as `dateModified` (added in 5g after that mutation survived), plain text without heading or link markup, heading offset |
| `api/__tests__/seoPages.test.js` | 28/28 (12 new): one canonical page with no duplicate metadata; 301 for a bare id and an old slug with the query kept; pending and rejected 404 + `noindex` with nothing leaked and no redirect; body in order with one occurrence of each image; JSON-LD contents; editor SEO values used; related stories; business author as `Organization`; five preview bots get the page with the hero; people get the app; sitemap with images and only published stories |
| `newsArticle.test.jsx`, `newsRepository.seo.test.js` | 44 (5 new), 6: address replaced with the canonical one (query and fragment kept, only for the same story), `time` elements and "Updated", related links by canonical address; SEO columns read, with a retry without them before the migration, related by writer then newest, a failed writer query still shows the newest |
| `admin-auth.news.test.js`, `NewsTab.test.jsx` | 62, 39 (6 new): SEO fields accepted with type and size limits, the database's "not available" refusal mapped to a plain message; panel before the migration, generated values and previews, only changes sent and normalised, rule shown and Save disabled, nothing changed closes without a request, **saved values shown at once without waiting for the reload** (added in 5g after the browser check showed the old title until the reload arrived) |
| Mutation checks (scripted, each file restored and verified with `cmp`) | 23 frontend/API mutations: 22 caught at first; "dateModified earlier than published accepted" survived, a test was added and now catches it. Panel fix: removing it fails the new test |
| `smoke5.mjs` (plain Node, through the real crawler handler, no Vite) | 200 page for the canonical address, 301 for a bare id, JSON-LD parses, body order as written |
| Full CareFind suite | 329 files passed, 10 skipped; 4,324 tests passed, 72 skipped, 0 failed |
| `npm run lint` | 0 errors (413 warnings, none in the new files) |
| `npm run build` | built |

**In the browser** (Vite dev server, Chromium; Supabase and `/api/admin-auth` answered from fixtures; no real data),
at iPhone 13 (390 px) and 1280 px: `/news/<id>?ref=wa#comments` became the canonical address with query and fragment
kept and no extra history entry; an old slug also landed on it; one `h1` inside the article header; the writer's
"# What is changing" rendered as `h2`; dates "December 3, 2026 · Updated December 6, 2026" with `datetime`; the inline
image loaded with its alt and caption; two related links by canonical address (writer query, then newest); no
horizontal overflow. Admin: the panel showed the generated values and address; a 9-character title showed the rule and
disabled Save; after fixing it, the save sent only `seo_title` and the normalised keywords (`kano, maternity, primary
care` from "Kano, maternity,  kano , primary care") with the expected version; the panel showed the saved title at
once; with the columns missing, the panel explained and offered no form. No page errors (only the expected realtime
WebSocket failure against the mock host).

**Live probes, after applying `20270306`** (2026-12-06; one rolled-back block, full results in the migration header):
editor save normalised the title and keywords and was audited with before/after; content version, "Updated" date,
status and edit history unchanged; clearing one field kept the others; refused: short title, keywords not a list,
stale version, a line break even from the service role (CHECK); anon and members can read the fields on published
stories only and cannot update them or call the editor functions (42501). Nothing remained afterwards.

**Not testable here:** the live crawler and preview responses (A48: production still serves the old build). After the
deploy: fetch a story as Googlebot and as facebookexternalhit, run Google's Rich Results Test and the social
debuggers.

## Phase 6: Outstanding items A86–A90 (2026-12-06)

| Test | Result |
|---|---|
| `src/test/live/liveShowGifts.db.test.js` (new; PGlite, the payments ledger chain + engagement + `20270307`) | 6/6: a host gift moves coins through the ledger (books balance) and is linked to the show; a guest gift whatever the show's status; refusals (`show_not_found`, `not_a_host`, `invalid_target` with a post, session or story) move and record nothing; the earlier six-argument, live-session and article calls still resolve; gifts stay append-only and a deleted show nulls their link; one `send_gift`, members only, link readable by anon |
| `src/test/news/newsHeroAlt.db.test.js` (new; PGlite, baseline + workflow + contributors + SEO + `20270308`) | 24/24: rule on submit, writer edit and editor review (empty, spaces, too long); cleaning; dropped without an image; revisions record it; an alt-only change is a new version; same description is no change; removing the image removes it; older stories keep working while the image is unchanged (old and new calls); draft returns it; editor audit; a replaced image keeps the old one unless sent; type check; anon read on published stories; no client write; the production build's direct insert still accepted; CHECK holds when the guard is bypassed; signatures and privileges |
| Earlier PGlite suites (`src/test/news`, `src/test/live`) | 187/187 with both migration files present |
| `GiftPanel.test.jsx`, `showPresenters.test.js`, live-streaming `repositories.test.js`, `dbErrors.test.js` | 19, 3, 23, 1: host/guest choice, `p_live_show_id` sent with no other target, refusals in plain words, "not available yet" on PGRST202, show link in the notification; presenters; gift totals from `live_show_id` and none before the column exists, other errors thrown |
| `newsArticle.test.jsx`, `newsRepository.engagement.test.js` | 50, 16: comment paging (first page, next page after the cursor without repeats, a posted comment kept, failure and retry, the cursor moving on across pages); one-page query shape, cursor quoting, exactly one page means no more, empty page, errors; the main image alt (description, else decorative) |
| `News.test.jsx`, `newsRepository.heroAlt.test.js`, `newsRepository.seo.test.js` | 31, 8, 8: composer field (labelled, required, hint, 250, tidied, checked before upload), removal clears it, edit loads and sends it, an older story asks for one; repository sends it, leaves it out without an image, retries without it on PGRST202 (logged), throws other refusals; reads drop only the description column first |
| `NewsTab.test.jsx`, `admin-auth.news.test.js` | 45 (6 new), 67 (5 new): before the migration no field and nothing sent; description under the image and as alt; alt-only save; older story publishable unchanged; emptied description refused before sending; replaced image starts empty; removal sends both; API passes it, refuses wrong types, maps the database's refusals |
| `articleHtml.test.js`, `seo.test.js`, `newsSeo.test.js`, `seoPages.test.js` | 10, 19, 19, 29: title line left out only when it is the first block's first line and equals the title; feed post page body; hero alt on the crawler page and share card, headline for older stories; crawler read keeps the SEO values when only the description column is missing |
| Database mutation checks | `20270308`: 16/16 caught (one survived at first, the editor re-sending an older story's unchanged image; a test was added). `20270307`: 10/11 caught; the survivor (dropping the column grant to anon) is equivalent live, where both roles hold table-level SELECT on `gifts` (checked); the header says so |
| App mutation checks (29, scripted, each file restored and verified with `cmp`) | All caught. Three equivalent survivors were removed from the code instead (a description clear that could never run, a redundant field guard); two real gaps found and closed with tests (exactly one page of comments; the cursor moving across pages) |
| Stress check of the Phase 5 flake | 4 parallel runs of the admin and news suites: 385/385 each, no leaked admin request |
| Full CareFind suite | 334 files passed, 10 skipped; 4,408 tests passed, 72 skipped, 0 failed (the first run had the flaky Phase 5 test failing; after the fix above, all pass) |
| `npm run lint` | 0 errors (413 warnings, unchanged) |
| `npm run build` | built |

**In the browser** (Vite dev server, Chromium; Supabase and `/api/admin-auth` answered from fixtures; no real data),
at iPhone 13 (390 px) and 1280 px: the article's main image had the writer's description as alt; 20 comments with
"Show more comments", then 23, "3 more comments loaded.", the button gone, and the next request used the quoted cursor;
in the composer the description field appeared with the image (required, 250, hint linked), Submit without it showed
"Describe the main image for readers who cannot see it." and nothing was uploaded, and with it the story was sent with
the tidied description; the review screen showed "Image description: …" and saved only `hero_image_alt` after a change;
on a live show the gift panel offered "Joseph Bello Host" and "Dr Mary Eze Guest", and sending to the guest called
`send_gift` with the guest, the show id and no post. No horizontal overflow; no page errors (only the expected realtime
WebSocket failure against the mock host). One fixture had to change: a hero on the host `mock-project.supabase.co` is
refused by the existing image rule (real project hosts have no hyphen), as the app should.

**Not testable here:** both migrations live (not applied: owner approval); the crawler page for feed posts in a browser
(no `/api` in the dev server; covered by the handler tests); anything on production before A48.

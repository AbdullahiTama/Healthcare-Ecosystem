# CareFind News and MED Market: Phase 0 Audit and Implementation Plan

2026-12-04. Phase 0 of the six-phase programme (MED Market simplification, News editorial workflow, multiple authors,
engagement, article pages and SEO). Checked against `main` at `1bac2ef` and, read-only, the live Supabase project
`szdybxmgmhndoytqanfb` on 2026-12-04. Nothing in the application or the database was changed.

Status of each phase: [CAREFIND_IMPLEMENTATION_PROGRESS.md](CAREFIND_IMPLEMENTATION_PROGRESS.md). Decisions and the
reasons for them: [CAREFIND_TECHNICAL_DECISIONS.md](CAREFIND_TECHNICAL_DECISIONS.md). Test evidence:
[CAREFIND_TEST_REPORT.md](CAREFIND_TEST_REPORT.md). New defects are also recorded in
[planning/CODE_AUDIT.md](../../planning/CODE_AUDIT.md) (A72 to A76).

`planning/ROADMAP.md`, which `CLAUDE.md` asks to be read first, does not exist yet (the overview says it is
owner-maintained and unwritten).

---

## 1. Existing architecture

The brief describes a MERN application. CareFind is not MERN, and the plan follows what is actually there:

| Layer | What CareFind uses | Where |
|---|---|---|
| Frontend | React 18 SPA on Vite, React Router 7, TanStack Query, inline styles plus `src/styles/global.css`, `@care-ecosystem/design-system` | `apps/carefind/src` |
| Backend | No Express server. Supabase (Postgres) with row-level security and `SECURITY DEFINER` functions for checked writes; one Vercel serverless router for privileged actions | `supabase/migrations`, `apps/carefind/api/router.js`, `api/_handlers/*` |
| Admin | Admin Panel at `/admin-panel`; every privileged action posts to `/api/admin-auth`, which checks the caller's Supabase session against `admin_users` (`api/_lib/requireAdmin.js`) and writes with the service role | `src/modules/admin`, `api/_handlers/admin-auth.js` |
| Media | Supabase Storage public buckets (`news-images`, `post-images`, `avatars`, `carefind-media`) | browser uploads with the anon key |
| SEO | Dynamic rendering for crawlers (same page models as the SPA), JSON-LD, slug URLs, sitemaps, IndexNow, Open Graph handler | `src/lib/seo/*`, `api/_handlers/seo.js`, `sitemap.js`, `og.js` |
| Tests | Vitest; components through `react-dom`; repositories with recording transports; migrations on PGlite with the live table shapes | `apps/carefind/src/**/*.test.*`, `src/test/*/*.db.test.js` |
| Deploy | Vercel through GitHub; migrations applied by hand with the owner's approval, each with a header and live-probe evidence | `docs/PROJECT_OVERVIEW.md` §5–6 |

**Schema drift.** The base `news` table, its policies, `news_reactions`, `news_comments`, `saved_news` and
`increment_news_view` are live but in no file under `supabase/migrations/` (created outside the repository). Only
`news_reposts`, `updated_at` and some indexes are. The first News migration must baseline them, as A37 did for the
hospital tables.

**Deployment (A48, still open).** Pushes to `main` build only a Preview of the CareFind Vercel project. GitHub shows one
more Production deployment since the audit entry, `7fc4ffb` on 2026-11-26; nothing pushed after that is live. **No
phase of this programme reaches users until A48 is fixed.** Social-preview and crawler tests in Phase 5 need it too.

## 2. Relevant files

| Feature | Files |
|---|---|
| MED Market ("Main Market") | `src/modules/healthcare-discovery/Search.jsx` (route `/search`, default tab `shop`), `src/modules/shop/ShopHero.jsx` (the banner), `src/modules/shop/Shop.jsx` (featured products and listings), `src/modules/marketplace/*` (tabs, cards, grid, `trustPoints.js`), `src/styles/global.css` (`.cf-shop-hero*`, `.cf-search-card*`), `src/components/BottomNav.jsx` |
| News list and composer | `src/modules/news-publishing/News.jsx` |
| Editor | `src/modules/news-publishing/ArticleEditor.jsx` (block editor: text blocks in `contentEditable`, drawing blocks) |
| Content model and renderer | `articleFormat.js` (marker dialect ↔ HTML, escaping), `articleContent.js` (publish-time loss guard) |
| Article page | `NewsArticle.jsx` (engagement, comments, gifts, related stories) |
| Listing engagement | `NewsEngagementBar.jsx` |
| Data access | `repositories/newsRepository.js`, `newsQueue.js`, `src/hooks/queries.js` (`useNewsArticles`, `useMyPendingNews`, `useNewsQueueInfo`, `useAdminNews`) |
| Admin review | `src/modules/admin/tabs/NewsTab.jsx`, `AdminPanel.jsx` (`approveNews`, `rejectNews`, `deleteNews`), `api/_handlers/admin-auth.js` (`list_news`, `approve_news`, `reject_news`, `delete_news`) |
| Gifts | `src/modules/subscriptions-monetization/GiftPanel.jsx` → `send_gift` (live function) → `gifts`, `transactions`, `_post_coin_transfer` |
| Comments with replies (reusable) | `src/modules/social-feed/components/CommentThread.jsx` |
| Profile search (reusable pattern) | `src/modules/healthcare-discovery/repositories/healthcareRepository.js` |
| Notifications | `src/services/notify.js` |
| Saved items | `/saved` → `SavedPosts` (feed posts only) |
| SEO | `src/lib/seo/pages.js` (`newsPage`, `articleModel`), `slugs.js` (`newsPath`), `render.js`, `useSeo.js`, `api/_handlers/seo.js`, `sitemap.js`, `og.js`, `src/utils/share.js` |

## 3. Existing functionality (verified)

- **Submission:** signed-in users write a headline, subtitle, hero image and a block body, preview it, give a contact
  phone and email (not shown publicly) and submit. The row is inserted as `pending` (the insert policy requires
  `author_id = auth.uid()` and `status = 'pending'`).
- **Review:** the Admin Panel's News tab lists the 60 newest submissions; Approve publishes (`published_at = now()`),
  Reject, Delete (with confirmation). Pending items raise the admin badge and bell (README, 2026-09-04).
- **Public visibility:** RLS lets anyone read approved rows and authors read their own. Pending and rejected rows are
  not readable by others through the API, the article page, the crawler page (404, `noindex`) or the sitemap.
- **Editor:** bold, italic, six highlight colours, headings via `#` markers (rendered, not offered in the toolbar),
  sanitised paste, drawings with captions inline between text blocks, a publish-time guard that refuses a body that
  lost content.
- **Engagement:** likes (unique per user), comments (flat), reposts (unique, trigger-maintained `repost_count`),
  bookmarks (unique), a share button (Web Share, else copy; shares the readable link, not the file), a view counter,
  a gift button.
- **SEO:** `/news/<headline-slug>-<uuid>` URLs (bare UUIDs still work), per-page title, description, canonical,
  `NewsArticle` JSON-LD with publisher and dates, crawler pages, sitemap entries with `lastmod`, Open Graph previews.
- **MED Market:** tabs, a search card with query, location and filters, featured products, listings, wishlist, cart.

Live data on 2026-12-04: 2 approved and 4 pending articles (pending since 2026-07-05 to 2026-09-05, never reviewed),
10 likes, 22 comments (no replies), 1 repost, 1 bookmark, 0 gifts on news, 87 views in total.

## 4. Defects and gaps found

Severity follows `planning/CODE_AUDIT.md`. "Verified" means read in the live catalogue or reproduced from the code's
contract; nothing was exercised against live data.

### 4.1 Security

| # | Sev. | Finding | Evidence | Fix (phase) |
|---|---|---|---|---|
| S1 | High | **Anyone, signed in or not, can upload any file of any size to the public `news-images` bucket.** | Storage policy "Anyone can upload news images": `INSERT` for role `public`, check `bucket_id = 'news-images'` only; bucket has no size limit and no MIME list | Authenticated only, own folder (`<uid>/…`), 5 MB, JPEG/PNG/WebP: the model `post-images` already uses (2) |
| S2 | Medium | **Everyone's bookmarks are public.** | `saved_news` policy "read saved news": `SELECT … USING (true)` for `public` | Read own rows only (4, or earlier) |
| S3 | Medium | **`approve_news` writes whatever `edits` the browser sends** (mass assignment): any active admin of any role can set any column (author, counters, `posting_as_business_id`, status). No section permission, no server-side audit (the audit entry is written from the browser), no content validation. | `admin-auth.js` `...(edits \|\| {})` into `update` | Allow-list, shared validator, permission check, server audit row (2) |
| S4 | Medium | **An author's insert can set any column** except author and status: `view_count`, `repost_count`, `published_at`, any `hero_image_url`, and `posting_as_business_id` for any business. The crawler page credits that business once approved. | Insert policy checks only `author_id` and `status`; `seo.js` `authorName(author_id, posting_as_business_id)` | Insert through a checked function; revoke direct insert (2) |
| S5 | Low | `anon` and `authenticated` hold every privilege, TRUNCATE included, on `news`, `news_comments`, `news_reactions`, `news_reposts`, `saved_news`. RLS limits rows; TRUNCATE ignores RLS but PostgREST does not expose it. | `information_schema.role_table_grants` | Revoke to what each role needs (2 and 4), same class as A67 |
| S6 | Info | Body rendering is safe as written: text is escaped before formatting; colours limited to hex; no links. New blocks (images, links) must keep this: URL scheme allow-list, image URLs only from the bucket, no raw HTML stored. | `articleFormat.js` | Design constraint (2) |
| S7 | Medium | No rate limiting on submissions, comments, likes, reposts or bookmarks; writes go straight to PostgREST, where Vercel-side limits cannot apply. | No throttle in functions or policies | Per-user throttles inside the checked functions (2, 4) |

### 4.2 Broken functionality

| # | Sev. | Finding | Evidence |
|---|---|---|---|
| B1 | High | **Submitting a story crashes after it is saved.** `News.jsx` destructures `{ error }` from `newsRepository.insertArticle`, which since 2026-11-10 (`8b403e5`) returns nothing and throws on error. On success the row is inserted, then a TypeError: the button stays on "Submitting…", no confirmation, the form is not cleared, so a writer resubmits and creates duplicates. In production since the 2026-11-26 deploy; nobody has submitted since 2026-09-05, so it has not been seen yet. Tests pass because their mocks return the old `{ error }` shape. | `News.jsx` `submitNews`; `newsRepository.js` `insertArticle` |
| B2 | High | **The like and bookmark buttons on the News list stop responding after one tap**: the same contract mismatch in `NewsEngagementBar` throws before `setBusy(false)`; failures are never rolled back. | `NewsEngagementBar.jsx` `toggleLike`, `toggleSave` |
| B3 | High | **Gifting from an article always fails.** `GiftPanel` passes the article id as `p_post_id`; `send_gift` inserts it into `gifts.post_id`, a foreign key to `posts(id)`, so the transaction rolls back (no coins are lost). 0 gifts have ever been recorded on news. Deduced from the live schema and code; not exercised. | `gifts_post_id_fkey`; `NewsArticle.jsx` → `GiftPanel` |
| B4 | Medium | **Article views stopped counting.** `increment_news_view` is `SECURITY INVOKER` and updates `news`, which has had no UPDATE policy for client roles since the RLS hardening removed "Manage news update"; the update matches 0 rows silently. No deduplication either. | live function definition and policies |
| B5 | Medium | **Queue position is wrong.** `newsQueue.js` reads all pending articles, but RLS returns only the writer's own, so "Position #" and "in queue" count only the writer's submissions. | `newsQueue.js`; select policy |
| B6 | Medium | Listing counts never show: the bar reads `like_count` and `comment_count`, which `news` does not have. | `NewsEngagementBar.jsx`; live columns |
| B7 | Medium | **Admins cannot review a full article**: the card shows 180 characters with JSON punctuation stripped, no body images; Edit is a plain textarea over the JSON block string (the content-loss path `articleContent.js` warns about) and only for pending items; 60 newest only, no status filter, no search, no paging; load errors are swallowed. | `NewsTab.jsx`, `list_news` |
| B8 | Low | Saved articles cannot be found again: `/saved` lists feed posts only. | `SavedPosts` |
| B9 | Low | Comment replies: `news_comments.parent_id` exists, the News UI has no replies. | live column; `NewsArticle.jsx` |
| B10 | Low | Crawler pages flatten the body to plain paragraphs: headings and inline images are lost for search and AI crawlers. **Fixed in Phase 5** (`articleBodyHtml`) | `pages.js` `splitParagraphs` |
| B11 | Owner | 4 submissions have waited 3–5 months for review. | live data |

### 4.3 Missing functionality, by phase

| Phase | Missing |
|---|---|
| 1 | Nothing missing; the banner is to be removed |
| 2 | Inline images with captions and alt text, reordering, lists, links, toolbar headings; author edits while pending; rejection reason; revision history; full admin review view and safe admin editing; status filter and search; author notified of the decision; preview with real author details |
| 3 | Everything: no contributor model, picker, attribution history or multi-author byline |
| 4 | Share tracking, view deduplication, replies, comment moderation, gifts on articles, saved-articles page, denormalised counts for lists, rate limits, the seven-item bar order |
| 5 | Editable SEO fields, multiple authors in JSON-LD and on the page, structured crawler body, image dimensions and lazy loading, redirect to the canonical slug |

## 5. Proposed architecture

Principles: extend what exists; checked writes in the database (`SECURITY DEFINER` functions, column grants) and
privileged writes in `admin-auth`; one content model and one renderer used everywhere; every migration tested on
PGlite first and applied only with the owner's approval.

### 5.1 Content model (Phase 2, decision D2)

Keep the existing JSON array of blocks stored in `news.body` and extend it. The 6 live articles, feed article posts and
the crawler already read this format, and no new dependency is needed.

```json
[
  { "id": "a1", "type": "text", "content": "## Why it matters\n\nParagraph with **bold** and [a link](https://who.int)." },
  { "id": "b2", "type": "image", "path": "<uid>/1733…-x.jpg", "url": "https://…/news-images/<uid>/1733…-x.jpg",
    "alt": "Nurse measuring a child's arm", "caption": "MUAC screening in Kano", "width": 1400, "height": 933 },
  { "id": "c3", "type": "text", "content": "- first point\n- second point" },
  { "id": "d4", "type": "drawing", "strokes": [], "caption": "…" }
]
```

- New `image` block; additive marker syntax for lists (`- `, `1. `) and links (`[text](url)`; http, https, mailto
  only; `rel="noopener noreferrer nofollow ugc"`). Existing markers are unchanged, so feed posts are unaffected.
- One validator (`articleContent.js`, extended) runs in the browser, in `admin-auth` and, for limits, in the database
  function: known block types only, image URLs only from `news-images` under the author's folder, required alt text,
  at most 20 images, body size limit.
- One renderer: an `ArticleBody` component used by the editor preview, admin review and the article page, and a pure
  HTML function for crawler pages, built on the same parse step, so all four show the same structure. Images stay where
  the writer put them; there is no gallery.

### 5.2 Database changes (all phases)

| Phase | Migration | Contents |
|---|---|---|
| 2 | `carefind_<date>_news_baseline` | The live `news`, `news_reactions`, `news_comments`, `saved_news`, policies and `increment_news_view` written into the repository as they are (no behaviour change) |
| 2 | `carefind_<date>_news_editorial_workflow` | `status` CHECK (`pending`, `approved`, `rejected`); `submitted_at`, `reviewed_by`, `reviewed_at`, `rejection_reason`, `content_version`; append-only `news_revisions` (who, when, kind: submit / author edit / admin edit / decision, the full snapshot); `submit_news()` and `update_my_news()` (pending or rejected only; returns to pending) as checked functions with throttles; direct insert revoked; `news_queue_position()` returning counts only; `news-images` hardening (S1); grants trimmed (S5) |
| 3 | `carefind_<date>_news_authors` | `news_authors(news_id, user_id, role primary/contributor, position, display_name_snapshot, avatar_snapshot, added_by, created_at)`, unique `(news_id, user_id)`, one primary per article; contributor changes recorded in `news_revisions`; `search_byline_profiles(q)` returning id, name, avatar, verification only (limit 10) |
| 4 | `carefind_<date>_news_engagement` | `like_count`, `comment_count`, `share_count`, `view_count` (existing), `gift_count`, `gift_coins` maintained by definer triggers; `news_views` (news, viewer key, day; unique) and `record_news_view()`; `news_shares` and `record_news_share(channel)`; `news_comments.hidden_at`, length CHECK, throttle; `gifts.news_id` (FK `news`) and `send_gift` taking an article (same ledger, `_post_coin_transfer`); `saved_news` own-rows read (S2) |
| 5 | `carefind_20270306_news_seo` | `seo_title`, `seo_description`, `seo_keywords text[]` (editors only, through `news_admin_review`; empty means generated from the story). `og_image_url` dropped at planning: the social image is the main image, else the first image in the story (no new URL to validate) |

### 5.3 API changes

- `admin-auth`: `list_news` gains `status`, `search` (sanitised like `sanitiseOrderSearch`), `page`, `pageSize` and
  returns counts per status; new `get_news` (full article, revisions, contributors); `approve_news` and new
  `update_news` take allow-listed fields, run the shared validator, require the News section permission, write a
  revision and an `admin_audit_log` row server-side; `reject_news` takes a reason; contributor edits (3); comment
  hide/restore (4); SEO fields (5).
- Database functions above replace direct table writes from the browser for submissions and engagement.

### 5.4 Frontend changes (per phase in §6)

`News.jsx` composer split into `NewsComposer` (form, draft autosave in the browser, preview) and `ArticleBody`;
`ArticleEditor` gains an image block, toolbar headings, lists, links, move up/down, replace/remove; `NewsTab` rebuilt
as list + detail with the same editor and renderer; contributor picker and byline component; engagement bar with the
seven actions in the required order; Saved › Articles.

## 6. Phase-by-phase execution plan

Each phase ends with tests, documentation and a stop for approval. Migrations: PGlite tests → owner approval → apply
→ live probe → app deploy (needs A48).

### Phase 1: MED Market simplification (app only)

| | |
|---|---|
| Modify | `healthcare-discovery/Search.jsx` (remove `<ShopHero />`, tighten spacing so tabs → search card → filters → featured products → listings), `styles/global.css` (remove `.cf-shop-hero*`) |
| Remove | `shop/ShopHero.jsx`, `shop/ShopHero.test.jsx` |
| Keep | `marketplace/trustPoints.js`: `account/Login.jsx` uses it |
| Database / API | None |
| Tests | Search and Shop suites; new test: Shop tab has no banner, the search form follows the tabs, wishlist, cart and featured products still render; screenshots at 390 px and 1280 px |
| Risk | Low. Open question Q1: the Products tab's "Featured promotions" rail with "Promo" badges |

### Phase 2: Editorial workflow and editor (critical)

| | |
|---|---|
| Order | (a) baseline migration; (b) security fixes S1, S3, S4, S5 and defects B1, B5; (c) content model, validator, renderer; (d) editor; (e) admin list/detail/edit; (f) notifications to the author |
| Modify | `News.jsx`, `ArticleEditor.jsx`, `articleFormat.js`, `articleContent.js`, `newsRepository.js`, `newsQueue.js`, `hooks/queries.js`, `NewsArticle.jsx` (body through `ArticleBody`), `admin/tabs/NewsTab.jsx`, `AdminPanel.jsx`, `api/_handlers/admin-auth.js`, `lib/seo/pages.js` (validator shared) |
| New | `news-publishing/ArticleBody.jsx`, `NewsComposer.jsx`, `ImageBlock.jsx`, `articleBlocks.js` (parse/validate/render), `admin/tabs/NewsReview.jsx`; the two migrations; PGlite tests |
| Tests | Validator and renderer units (every block type, hostile input: `javascript:` links, foreign image hosts, raw HTML, oversize); editor (insert image between paragraphs, keep typing, caption/alt, move, replace, remove; round-trip unchanged through preview, submit, admin edit, publish); `admin-auth` handler (allow-list, permission, audit); PGlite (author cannot set counters or publish, cannot edit after approval, revisions append-only, storage policy); B1 regression with the real repository contract |
| Risks | Breaking the 6 live articles or feed posts (mitigated: additive format, fixtures from live shapes); `execCommand` is deprecated (kept, already in use; isolated behind `applyFormat`); image weight on mobile (client resize, as `usePostComposer` does) |

### Phase 3: Multiple authors

| | |
|---|---|
| Modify | composer (picker before submit), `submit_news` / `update_my_news` (contributors), `admin-auth` (`get_news`, `update_news` contributors with history), article page and list byline, `pages.js` |
| New | `ContributorPicker.jsx`, `Byline.jsx` ("By Joseph, Daniel and Mary"; avatars; "+N more" past three; primary author marked), migration and tests |
| Tests | single author, several, remove, admin edit with history, only approved list published, profile links, an outsider cannot change contributors (PGlite) |
| Risks | Consent and privacy of being named (Q6); stale names (snapshots kept, live profile linked) |
| As built (2026-12-05) | Co-authors in `news_contributors` (lead writer stays `news.author_id`); one call `submit_news` saves a story and its co-authors; `update_my_news` and `news_admin_review` take the list; every revision snapshots it; a list change bumps the version; `leave_news_byline` lets a co-author remove their name (Q6 as recommended); `search_news_contributors` for the picker. Decisions D11–D13. Migration `carefind_20270304_news_contributors` (after `20270303`, before the app deploy) |
| Follow-up | After the app is deployed (A48), revoke the client INSERT grant on `news`: only `submit_news` will write new stories. Kept until then for the deployed app's direct insert |

### Phase 4: Engagement

| | |
|---|---|
| Modify | `NewsEngagementBar.jsx` (one bar for list and article, order Likes, Comments, Shares, Reposts, Views, Gifts, Bookmarks), `NewsArticle.jsx`, `newsRepository.js`, `GiftPanel.jsx` (article target), `utils/share.js` (WhatsApp and other channels), `SavedPosts` (Articles tab), `admin-auth` (comment moderation) |
| Reuse | `CommentThread` (replies), `send_gift` ledger, `notify()` |
| Share counting | Recorded only when an outcome is known: Web Share resolved, link copied, or a channel link (WhatsApp, X, Facebook, LinkedIn, Telegram) opened; one per person (or browser) per channel per article per day. Opening the share menu counts nothing |
| Views | One per signed-in user, or per browser key, per article per day; the author's own views excluded; no IP stored |
| Tests | Multiple users on PGlite (counts exact after concurrent likes, unlike, duplicate attempts refused, throttles), component tests for every action, loading/error/empty states |
| Risks | Reposts appearing in the community feed touches the feed query (Q5); gift split between authors (Q4); the screenshot reference was not supplied (Q3) |
| As built (2026-12-05) | Migration `carefind_20270305_news_engagement` (applied and probed live 2026-12-05, after `20270303` and `20270304`): counts on `news` kept by triggers (D14), guards and rate limits on every write path (D15), `news_engage` / `news_engagement` / `my_news_engagement`, `record_news_view` and `record_news_share` (D6, D16), `add_news_comment` / `delete_news_comment` with blanking and `news_admin_comment` moderation (D18), reposts as feed rows (D17), `send_gift` with `p_news_id` (D7), `saved_news` own rows. App: one `NewsEngagementBar` (list and article, the seven items in the agreed order) on `useNewsEngagement` (optimistic, reconciled with the database), `ShareSheet` channels, `NewsComments` (replies, removed placeholders), `GiftPanel` recipient choice, `NewsRepostCard` in the feed and profiles, Saved › Articles, admin Comments view. The old `utils/share.js` path and client-side like/comment notifications are gone (the database notifies) |
| Follow-up | A84 drop the duplicate `news_comments` → `profiles` key (owner); A85 anonymous count inflation (accepted); A86 live-show gifts (separate fix); A87 comment paging. Deploy the app (A48) now that all three migrations are applied, then revoke the client INSERT on `news` (Phase 3 follow-up) |

### Phase 5: Article pages, SEO, AI discoverability

| | |
|---|---|
| Modify | `NewsArticle.jsx` (semantic `article`/`header`/`figure`, all authors, updated date, related articles, image width/height and lazy loading), `lib/seo/pages.js` (authors array, image, SEO fields, structured body), `render.js`, `api/_handlers/seo.js` (301 to the canonical slug), `og.js`, `sitemap.js` (image entries), admin SEO fields |
| URLs | Keep `/news/<headline-slug>-<uuid>` (D5): unique by construction, old links keep working, title changes need no redirect table; add a redirect from any other slug to the current one |
| Tests | Direct URLs, 404 + `noindex` for pending/rejected/missing, canonical and OG tags, JSON-LD against schema.org `NewsArticle` requirements, sitemap contents, crawler HTML keeps headings and images in order, mobile rendering; social previews on the deployed site (needs A48) |
| Risks | Keyword meta has no ranking value (kept as an admin field only); dynamic rendering must stay content-identical to the SPA (already enforced by shared page models) |

**Detailed plan (2026-12-06, after reading the code)**

| Step | Work |
|---|---|
| 5a Database | `carefind_20270306_news_seo`: three nullable columns with CHECKs (title 70 characters at most, description 160, keywords 10 at most and 2–40 characters each, no line breaks); SELECT granted to `anon`/`authenticated` (public metadata of a public story; RLS still hides unpublished rows); no INSERT/UPDATE grant, so writers cannot set them; `news_admin_review` accepts `seo_title`, `seo_description`, `seo_keywords` (normalised: spaces collapsed, keywords lower-cased and de-duplicated, empty means "generated"), audit row carries the before and after values. SEO edits do not change `updated_at` or `content_version` (not a content change, so `dateModified` stays honest). PGlite tests; applied only with the owner's approval |
| 5b Shared model | `lib/seo/newsSeo.js`: limits and validator mirroring the database, generated defaults (title = headline, description = summary or the opening of the story, cut at a word), the social image (main image, else the first image in the story). `articleHtml.js`: the story body as safe HTML for crawlers, blocks in the writer's order, headings shifted one level (the headline is the only `h1`), images as `figure`/`img` (alt, caption, width, height) built from the validated storage path, drawings by their caption. Closes B10 |
| 5c Crawler pages | `newsPage` uses the SEO fields and the structured body; authors typed correctly (a business is an `Organization`, a person a `Person`, linked only when their page is public); `dateModified` from `updated_at`; `keywords`, `articleSection`, `wordCount`, `isAccessibleForFree`; "More from CareFind News" as internal links. `render.js` gains an article layout (`article`, `header`, `time datetime`), `article:modified_time`, `article:tag`, `og:image:alt`, `twitter:image`, keywords meta only when an editor set them. `seo.js`: 301 from any other slug (or a bare id) to the canonical URL, only for a published story; unpublished and missing stay 404 + `noindex` with no redirect (the slug would reveal the headline) |
| 5d Social previews | Preview bots on `/news/*` get the same page model (one source of truth; the canonical is the story's own URL, not the requested one) |
| 5e Sitemap | News entries carry `image:image` (main image) and `lastmod` from `updated_at`; only `approved` rows (anon read, RLS) |
| 5f App | `NewsArticle.jsx`: replaces a non-canonical URL with the canonical one (query kept), `article`/`header`/`time`, "Updated" date when the story changed after publication, hero `fetchpriority="high"`, related links by canonical URL, body text at a reading size; `ArticleBody` shifts body headings one level (visual size unchanged). Admin: "Search and social" panel in the review detail with counters, generated values shown, search-result and share-card previews |
| 5g Verify | Unit tests for every module above, mutation checks, PGlite, a crawler-HTML check (headings and images in order, valid JSON-LD), browser check at phone and desktop widths, full suite, lint, build |
| As built (2026-12-06) | As planned, except: the share image is not an editor field (`og_image_url` dropped: the main image or the first image in the story is used, so there is nothing to keep in step); related stories are links only (no images) to keep crawler pages small; the admin panel shows the stored values as soon as the save returns. Migration **applied** and probed live 2026-12-06 |
| Follow-up | Owner: deploy `main` (A48), then test previews and rich results on the live site. Later: A89 main-image description, A90 feed article posts on crawler pages, A88 remove the dead recommendations code |

### Phase 6: Outstanding items (A86 to A90)

Chosen by the owner on 2026-12-06 ("Clear outstanding items"); the original roadmap ends at Phase 5. Plan written after
reading the code and the live catalogue (read-only).

| Step | Work |
|---|---|
| 6a A88 dead code | Delete `src/components/SmartRecommendations.jsx` and `src/lib/recommendations.js`: imported by nothing but each other; its news query names columns `news` does not have. No behaviour changes |
| 6b A90 article posts | Crawler pages for feed article posts (`/post/<slug>-<id>`, a JSON block body like news) use `articleBodyHtml`: headings, lists, links, drawings by caption, in order. The title is the post's first line, so that line is left out of the body when it is the title (it is already the page's `h1`). `wordCount` added. App only |
| 6c A87 comment paging | Comments load 20 threads at a time, oldest first as today, each with all its replies (one level), with "Show more comments". Keyset paging on (`created_at`, `id`) of top-level comments, so comments posted or deleted meanwhile neither repeat nor go missing; rows merged by id. Uses the existing indexes (`news_id, created_at` and `parent_id`). App only |
| 6d A86 live-show gifts | **Correction to the audit:** live shows (`live_shows`, 22 rows, `LiveShow.jsx`) and live sessions (`live_sessions`, 1 row, `LiveSession.jsx`) are separate tables, and `gifts.live_session_id` points at sessions, so passing a show's id there would fail too. Migration `carefind_20270307_live_show_gifts`: `gifts.live_show_id` (foreign key to `live_shows`, indexed, readable like the other gift columns); `send_gift` gains `p_live_show_id` (last argument, default null, so every existing call resolves unchanged): the show must exist, the recipient must be its host or guest, and a gift has one target only. The ledger path is unchanged. App: `LiveShow` passes the show id as `liveShowId`; the panel lets the viewer choose host or guest when both exist; the show's gift totals and gifter list read `live_show_id`. Live-session gifts already work (correct column) and are not changed. The unused `live_gifts` table (0 rows, no ledger) is left alone and recorded |
| 6e A89 main-image description | Migration `carefind_20270308_news_hero_alt`: `news.hero_image_alt` (3 to 250 characters, cleaned like inline image descriptions) and the same column on `news_revisions`. `submit_news`, `update_my_news` and `news_admin_review` accept it and **require it whenever a main image is added or changed** (existing stories keep working until someone changes their image; the production build's direct insert, still live until A48, is not refused). A description change is a content change (version, revision, "Updated" date). App: required field under the main image in the composer and the review screen; the article page, crawler page, share card and structured data use it, falling back to the headline for older stories |
| 6f Verify | PGlite for both migrations (the coin books must balance after every gift), unit and component tests, mutation checks, browser check at phone and desktop widths, full suite, lint, build. Migrations applied only with the owner's approval |

**As built (2026-12-06):** as planned, with these differences. The description is 1 to 250 characters (the same rule
as inline image descriptions, not 3 to 250). The database can only check that a main image has a description, not that
an old one fits a replaced image, so the composer and the review form clear it when the image is replaced (D23). The
article page's main image is decorative (empty `alt`) for older stories rather than a second reading of the headline;
crawler pages and share cards keep the headline for them. Optional columns on crawler reads are now added in steps
(`publicData` `optional` takes a list), so a database with the SEO columns but not the description keeps the SEO
values. `showPresenters` moved to its own module so it could be tested. Decisions D21–D23.

## 7. Dependencies

```
A48 (deploy) ─────────────────────────────────────────────► every phase reaching users
Phase 1 ── independent
Phase 2 (content model, workflow, revisions, security) ──► Phase 3 (contributors use submit/update functions and revisions)
                                                     └──► Phase 4 (gifts/counters need the workflow; recipients need Phase 3)
Phase 2 renderer + Phase 3 authors ──────────────────────► Phase 5 (structured crawler body, authors in JSON-LD)
```

## 8. Risks

1. **A48**: nothing ships to CareFind users until Vercel production deploys from `main`.
2. **Hand-applied migrations and schema drift**: each migration needs the owner's approval; the news baseline must be
   compared with the live catalogue before anything else is applied.
3. **S1 is exploitable today**, independent of this programme (recommend fixing first, Q2).
4. **Shared formatter**: `articleFormat.js` also renders feed article posts; changes must be additive and tested with
   feed fixtures.
5. **Scope of Phase 2** is the largest; it is split into the ordered steps (a)–(f) and can be delivered in two parts if
   preferred.
6. **Testing the UI end to end** needs a Supabase environment; component and PGlite tests cover behaviour, and live
   probes follow each applied migration.

## 9. Questions for the owner

| # | Question | Recommendation |
|---|---|---|
| Q1 | The Products tab has a "Featured promotions" rail with "Promo" badges (not on the default Shop tab). Remove it in Phase 1 too? | Keep; it is not the banner and it carries admin-managed promotions |
| Q2 | Fix S1 (open uploads to `news-images`) as a hotfix now rather than at the start of Phase 2? | Now: it is exploitable today and small |
| Q3 | The engagement-bar screenshot reference was not attached. Please supply it before Phase 4 | Not supplied; built in the brief's order (Likes, Comments, Shares, Reposts, Views, Gifts, Bookmarks) |
| Q4 | Who receives a gift on a multi-author article? | The writer picks the author (default: primary); no automatic split. **Decided and built** (the reader picks; lead writer preselected) |
| Q5 | Should a repost put a card in the reposter's followers' feed? | Yes, as a link card to the article (Phase 4). **Decided and built** (D17) |
| Q6 | Must a contributor accept being named before publication? | No acceptance step; notify them and let them remove themselves |
| Q7 | URL format: keep `/news/<slug>-<uuid>` or move to bare slugs? | Keep (D5) |
| Q8 | The 4 submissions pending since July–September: review them now in the current tool, or after Phase 2? | Owner's call |

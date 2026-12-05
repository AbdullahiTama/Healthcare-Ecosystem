# CareFind News and MED Market: Implementation Progress

What has actually been done, phase by phase. Plan: [CAREFIND_IMPLEMENTATION_PLAN.md](CAREFIND_IMPLEMENTATION_PLAN.md).

| Phase | Scope | Status | Date |
|---|---|---|---|
| 0 | Codebase audit and plan | **Done, approved** | 2026-12-04 |
| Hotfix | A72 `news-images` open uploads (+ B1 submit crash, same function) | **Done**: migration applied and probed; app on `main` (live after A48) | 2026-12-04 |
| 1 | MED Market simplification | **Done, approved** (app only; live after A48) | 2026-12-04 |
| 2 | News editor, submission, admin approval | **Done in code: awaiting owner approval**, including approval to apply its two migrations (not applied) | 2026-12-05 |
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

## Phase 2: News editor, submission and admin approval (2026-12-04 to 2026-12-05)

Commits on `main`: `9a3ff40` (migrations and database tests), `d3bb7dc` (content model, renderer, editor blocks),
`988fd6e` (composer: edit, resubmit, inline images, drafts), `a277eac` (admin review), plus this documentation commit.

**Done**

- *Workflow (database).* Status is `pending` / `approved` / `rejected`, required and checked. Every write path goes
  through table triggers, including the deployed app's direct insert (A48): a new story is forced to pending with
  zero counters and no publication, review or business fields; the content is validated (below); 5 submissions per
  24 h; a second pending story with the same headline is refused. Authors edit through `update_my_news` (own story,
  not once published, version check, 30 edits an hour); editing a rejected story resubmits it. Editors act through
  `news_admin_review` (service role only, `news` permission, field allow-list, version check, required reason to
  reject). Every submission, edit and decision is kept in `news_revisions` by a trigger, and every editor action in
  `admin_audit_log` by the database. The author is notified of approval and rejection (with the reason).
- *Content model.* The body stays an ordered JSON array of blocks (D2): text with headings, bold, italic,
  highlight, bulleted and numbered lists and links; drawings; and image blocks that store only a path in
  `news-images`, plus required alt text, optional caption and size (D10). One validator in the browser
  (`articleBlocks.js`) and one in the database (`news_content_problem`), with the same limits and messages; a test
  runs both over the same 23 cases.
- *Rendering.* One renderer (`ArticleBody`) for the composer preview, the article page and the admin review. Text is
  escaped before formatting; links allow only http(s) and mailto and open with `noopener noreferrer nofollow ugc`;
  image URLs are built from the configured project, never read from the body.
- *Editor.* Toolbar (bold, italic, heading, subheading, lists, link, highlight, image, drawing) with accessible
  names; images inserted at the caret, several per article, with upload progress, required description, caption,
  move up/down, replace and two-step remove.
- *Composer* (`NewsComposer`, split from `News.jsx`): new story or edit, unsent new story kept in the browser, load
  and error states for an edit, preview with the byline, submit waits for uploads, the editor's reason shown on a
  rejected story. "Your submissions" shows queue position over the whole queue (B5), "Not approved" and Edit / Edit
  and resubmit.
- *Admin review* (`NewsTab` and `tabs/news/`): queue (pending oldest first) with filters and counts per status,
  headline/summary search, paging; the story as readers see it, the contact details for the editors, the edit
  history; edit with the same editor (an editor's images go to their own folder), save, save and publish, approve,
  reject or take down with a required reason, delete with a confirmation that names the gentler option. Loading,
  empty, error, permission and edit-conflict states. Server actions in `admin-auth.js` check the `news` permission
  and go through `news_admin_review`; delete writes its audit row first.
- *Security fixes in this phase:* A75 (admin writes any column; author sets counters, publication and business
  fields; client TRUNCATE), A79 (contact details readable by anyone), A80 (admin list ambiguous embed), A73/B5
  (queue position), the admin news hero drawn as a CSS `url()` from stored text (now an `<img>`, https only).
- *Found and fixed on the way:* the shared `Modal` announced its card as a button (design system, both apps).

**Not done / not applied**

- **Both migrations are not applied.** The plan requires the owner's approval for each migration
  (`carefind_20270302_news_baseline`, `carefind_20270303_news_editorial_workflow`). Checked read-only on
  2026-12-05: the live catalogue matches the baseline (no drift); all 6 live stories satisfy the new constraints;
  every query of the deployed build names its columns, so the column grants do not break it. Until they are applied
  the new app code cannot work against the live database (its RPCs and columns do not exist yet) — it is not
  deployed either (A48).
- Nothing reaches users before A48 is fixed. Order when approved: apply baseline → apply workflow → live probes →
  deploy.

**Files** (app paths under `apps/carefind/`): created `src/modules/news-publishing/articleBlocks.js`,
`ArticleBody.jsx`, `DrawingBlock.jsx`, `ImageBlock.jsx`, `NewsComposer.jsx`, `src/modules/admin/tabs/news/`
(`NewsReviewDetail.jsx`, `RejectNewsDialog.jsx`, `newsReviewLabels.js`), tests `articleBlocks.test.js`,
`src/test/news/newsEditorialWorkflow.db.test.js`, `api/_handlers/admin-auth.news.test.js`,
`src/modules/admin/tabs/NewsTab.test.jsx`, and both migrations; modified `ArticleEditor.jsx`, `articleFormat.js`,
`News.jsx`, `NewsArticle.jsx`, `newsImageUpload.js`, `repositories/newsRepository.js`, `hooks/queries.js`,
`admin/AdminPanel.jsx`, `admin/tabs/NewsTab.jsx`, `admin/repositories/contentRepository.js`, `admin/ui/FilterPills.jsx`,
`account/notificationPresentation.js`, `account/Notifications.jsx`, `api/_handlers/admin-auth.js`,
`packages/design-system/src/components/ui/Modal.jsx`, and their tests; deleted `news-publishing/newsQueue.js`.

**Database changes (not applied):** see the two migration headers. New columns on `news` (`submitted_at`,
`reviewed_by`, `reviewed_at`, `rejection_reason`, `content_version`), status and length checks, three indexes, table
`news_revisions`, triggers `news_guard_write` and `news_record_revision`, functions `news_content_problem`,
`news_media_folder_ok`, `update_my_news`, `get_my_news_draft`, `news_queue_info`, `news_admin_review`; column grants.

**API changes:** `/api/admin-auth` actions `list_news` (filters, paging, counts), `get_news` (new), `update_news`
(new), `approve_news` (now `fields` + `expectedVersion`, through the review function), `reject_news` (reason
required), `delete_news` (audited); all need the `news` permission. Supabase RPCs above for authors.

**Known limitations**

- The `delete_news` cascade removes the story's revisions; the audit row keeps the headline, status and author.
  Uploaded images are not removed from storage on delete or replace (no cleanup job yet).
- Search covers headline and summary, not the author's name.
- The editor still uses `contentEditable` with `execCommand` (D2).
- The double-tap guard on review actions is backed by the button becoming inert while busy; the in-flight guard
  behind it is not separately tested (the UI guard hides it).
- A81 (phone menu button with no accessible name) found, not fixed (outside this phase).
- Pre-existing, noted only: `recommendations.js` selects `news` columns that do not exist (`title`, `category`);
  `increment_news_view` still does not count (B4, Phase 4); duplicate author foreign keys (owner); broad client
  grants on `admin_audit_log` and `notifications` (outside News).

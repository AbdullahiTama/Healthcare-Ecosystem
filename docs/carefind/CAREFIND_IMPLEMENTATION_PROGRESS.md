# CareFind News and MED Market: Implementation Progress

What has actually been done, phase by phase. Plan: [CAREFIND_IMPLEMENTATION_PLAN.md](CAREFIND_IMPLEMENTATION_PLAN.md).

| Phase | Scope | Status | Date |
|---|---|---|---|
| 0 | Codebase audit and plan | **Done, approved** | 2026-12-04 |
| Hotfix | A72 `news-images` open uploads (+ B1 submit crash, same function) | **Done**: migration applied and probed; app on `main` (live after A48) | 2026-12-04 |
| 1 | MED Market simplification | **Done, approved** (app only; live after A48) | 2026-12-04 |
| 2 | News editor, submission, admin approval | **Done, approved.** Baseline and workflow migrations **applied** and probed live (workflow 2026-12-05, after earlier attempts timed out) | 2026-12-05 |
| 3 | Multiple authors | **Done, approved.** Migration `20270304` **applied** and probed live 2026-12-05 | 2026-12-05 |
| 4 | Engagement | **Done: awaiting owner approval.** Migration `20270305` **applied** and probed live 2026-12-05 (owner: "apply all the migrations you haven't before") | 2026-12-05 |
| 5 | Article pages, SEO, AI discoverability | **Done, approved.** Migration `20270306` (editor SEO fields) **applied** and probed live 2026-12-06 (live for readers after A48) | 2026-12-06 |
| 6 | Outstanding items A86–A90 (owner's choice) | **Done: awaiting owner approval.** Migrations `20270307` (show gifts) and `20270308` (main image description) written and tested on PGlite, **not applied** | 2026-12-06 |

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

- **Update 2026-12-05:** the baseline (`carefind_20270302`) is applied; it records the live state, so nothing
  changed live (`8014ea2`). The workflow migration is still not applied: the apply call timed out three times
  waiting for the owner's confirmation, and a read-only check showed none of it reached the database.
- **Update 2026-12-05: both migrations are now applied** (baseline 20261205113328, workflow 20261205213204) and probed
  live; the original note follows. Both migrations were not applied at the end of Phase 2. The plan requires the owner's approval for each migration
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

## Phase 3: Multiple authors (2026-12-05)

Commit on `main`: this commit (migration, database tests, app, admin, crawler pages, documentation).

**Done**

- *Model (database, `carefind_20270304_news_contributors`).* The lead writer stays `news.author_id`; co-authors are
  rows in `news_contributors` (story, member, position 1–10, the name at the time they were credited, who added
  them: the lead writer or an editor). Only existing profiles can be credited (foreign key and a check in
  `_news_apply_contributors`): no duplicates, never the lead writer, 10 at most. Deleting a member's account removes
  their credit; the edit history keeps their name. Readers see the credits of a published story only; the lead
  writer sees their own; nobody else can read or write the table directly (D11).
- *Submission.* A new story and its co-authors are saved in one call (`submit_news`), with every Phase 2 rule still
  applied by the table trigger (D12). The deployed app's direct insert still works and makes a single-author story.
- *Editing.* The lead writer changes the list with `update_my_news` while the story is pending or not approved, never
  once published. An editor changes it through `news_admin_review` (save, save and publish). A change to the list
  alone is a new version, so the author/editor conflict check covers it.
- *History.* Every revision keeps a snapshot of the co-authors; the admin history shows who added or removed whom
  (D13). Editor changes are also in `admin_audit_log` with the list before and after.
- *Consent (Q6, as recommended).* No acceptance step. Co-authors are told when the story is published, and a credited
  member can remove their own name from the article page ("Remove my name", confirmed first); the lead writer is told.
  Only an editor can credit them again.
- *Composer.* "Authors" section: the lead writer marked "(you)", co-authors with photo, name and a remove button; a
  member search (2+ letters, debounced, keyboard combobox, loading/empty/error/limit states announced). The list is
  kept in the unsent-draft copy, restored on edit, and shown in the preview byline.
- *Published display.* "By Joseph Bello, Daniel Okafor and Mary Eze": up to three stacked photos and names in the
  header, each name linked to the profile; past three, "and N others" plus an "All authors (n)" list that marks the
  lead writer and co-authors. News list cards show the same names as text. A single-author story looks as before.
- *Crawler pages and structured data.* The crawler article page credits every author; JSON-LD `author` is an array
  when there are several, and links a person only when their profile is verified (only verified profiles have
  crawlable pages). A story posted as a business is still credited to the business.
- *Admin.* The review screen has an "Authors" card (lead writer and co-authors, profile links, who added each, and the
  name they were credited under when it has since changed), co-author editing with the same picker, and co-author
  changes in the edit history. The list shows every author's name.

**Found and fixed in the browser check:** the admin repository dropped `contributors` from the story detail, so the
Authors card showed the lead writer only, and an editor's save would have sent an empty list and **removed every
co-author**. Fixed; a repository test now covers that boundary (mutation-checked).

**Not done / not applied**

- ~~The migration is not applied.~~ **Applied 2026-12-05** with `20270303` and `20270305`, in that order, and probed
  live (see the migration headers). Remaining: deploy the app (A48). The app reads `news_contributors` in the News list and article queries, so it must not
  be deployed before the migration. The crawler pages and the admin API read it tolerantly (a missing table credits the
  lead writer only).
- After the app is deployed, revoke the direct client insert on `news` (only `submit_news` will be needed). Kept while
  the deployed app (A48) still inserts directly.

**Files** (app paths under `apps/carefind/`): created `src/lib/newsAuthors.js`, `news-publishing/Byline.jsx`,
`news-publishing/ContributorPicker.jsx`, `src/test/accessibleText.js`, tests `newsAuthors.test.js`, `Byline.test.jsx`,
`ContributorPicker.test.jsx`, `src/test/news/newsContributors.db.test.js`,
`admin/repositories/__tests__/contentRepository.news.test.js`, and the migration; modified `NewsComposer.jsx`,
`News.jsx`, `NewsArticle.jsx`, `repositories/newsRepository.js`, `src/lib/seo/pages.js`, `api/_handlers/seo.js`,
`api/_handlers/admin-auth.js`, `admin/repositories/contentRepository.js`, `admin/tabs/NewsTab.jsx`,
`admin/tabs/news/NewsReviewDetail.jsx`, `admin/tabs/news/newsReviewLabels.js`,
`account/notificationPresentation.js`, and their tests.

**Database changes (not applied):** table `news_contributors` (RLS, column grants), column `news_revisions.contributors`
and revision kind `contributor_left`; functions `submit_news`, `leave_news_byline`, `search_news_contributors`,
`news_contributor_list`, `_news_apply_contributors`; `update_my_news` (new `p_contributors`, the 8-argument version
dropped), `get_my_news_draft`, `news_admin_review`, `news_guard_write`, `news_record_revision` redefined. Notification
types `news_coauthor_published`, `news_coauthor_left`.

**API changes:** `/api/admin-auth` `list_news` items carry `contributors`; `get_news` returns `contributors` (with
profile, who added them, recorded name) and revisions with their co-author snapshot and `actor_user_name`;
`update_news` / `approve_news` accept `fields.contributors` (member ids in byline order, checked by the handler and
again by the database); the `delete_news` audit keeps the co-authors. Supabase RPCs above for members.

**Known limitations**

- A member can be credited without asking them first (Q6); the safeguards are editor review before publication, the
  notification, and "Remove my name". There is no way to block a member from crediting you (no blocking feature
  exists).
- Member search is by name only, ten results, over profiles that are already publicly readable; it is limited by the
  database's 2–80 character rule, not by a rate limit of its own.
- The lead writer cannot be changed by anyone (out of scope).
- Composer: the lead writer's name is the header identity (e.g. the username) when the profile has no full name,
  as before.

## Phase 4: Engagement (2026-12-05)

Commits on `main`: `d252af1` (migration and database tests), `108d251` (bar, shares, comments, gifts, views),
`1128cda` (feed reposts, saved articles, comment moderation), the commit recording the applied migrations, and this
commit (bar-order test, documentation).

**Done**

- *Counts* (D14). Likes, comments, shares, reposts, views and gifts are stored on the story and moved only by database
  triggers, so the list shows them without counting rows (B6). Existing rows were counted once (10 likes, 24 comments,
  1 repost at apply time).
- *One engagement bar* for the News list and the article: Likes | Comments | Shares | Reposts, then Views | Gifts |
  Bookmarks, as the brief orders them. Each control states its count to screen readers ("Like this article, 3 likes"),
  shows the tap at once and settles on the database's answer; a second tap while one is in flight is ignored; failures
  roll back with a message. Signed-out readers are sent to sign in. On a list card, Comments and Gifts open the article
  at the comments or the gift panel (B2 fixed: the old bar froze after one tap).
- *Likes, bookmarks, reposts* through one function (`news_engage`): repeating an action changes nothing; the story's
  writer is notified at most once a day per person and kind.
- *Shares* (D6). WhatsApp, X, Facebook, LinkedIn, Telegram, email, copy link and the system share sheet. A share counts
  only once it happened (sheet completed, link copied, channel opened), once per person or browser, channel, story and
  day. Opening the menu counts nothing.
- *Views* (D6, D16). One per signed-in member or browser per story per day; the story's own writers are not counted
  (B4 fixed: views had stopped counting).
- *Comments* (D18). Replies one level deep (a reply to a reply joins the thread), 2,000 characters with a counter,
  Ctrl/Cmd+Enter to post, delete with confirmation; a comment with replies is blanked ("This comment was removed.") so
  the replies stay (B9). Writers are notified of comments, commenters of replies. Loading, error with retry and empty
  states.
- *Gifts to authors* (D7, Q4). The gift panel on an article lists the lead writer and co-authors (lead writer
  preselected, the reader excluded); the gift goes through the existing coin ledger with `p_news_id` (B3 fixed: gifts on
  articles always failed). The article's gift count refreshes after sending.
- *Reposts in the community feed* (D17, Q5). A repost appears in the feed, profile grids and search as a link card to
  the story; the reposter can undo it from the card; a repost of an unpublished story is not shown.
- *Saved articles* (B8). Saved now has Posts and Articles tabs (`/saved?tab=articles`, also linked from the profile
  menu), newest first, with remove, loading, error and empty states.
- *Moderation* (D18). Admin News has a Stories/Comments switch: comments across stories (or one story's, inside the
  review screen), Visible/Hidden/All, Hide with a required reason (the commenter is told), Restore; replies hidden with
  a thread point to the comment to restore. Audited; `news` permission required.
- *Protection on every path* (D15): unpublished stories cannot be engaged with; rate limits on likes, bookmarks,
  reposts and comments; `saved_news` readable by its owner only (A74); client privileges cut to what each role uses.

**Migrations applied 2026-12-05** (owner: "apply all the migrations you haven't before"): `20270303` → `20270304` →
`20270305`, each after a read-only readiness check (row data against the new constraints; for `20270305` the live
`send_gift` body compared with the file's, the unique keys `ON CONFLICT` needs, no `post_type` CHECK on `posts`). Live
probes ran as a member and as anon inside transactions that were rolled back; afterwards no probe row remained. Results
are in each migration's header. One probe of mine first ended without its closing `raise`; it was rolled back anyway by
the block's exception handler (the gift call's text result failed the JSON cast), and the follow-up check confirmed
nothing was written.

**Compatibility with production (A48, still `7fc4ffb`).** Checked every query in that build against the new grants:
all name their columns or use explicit foreign-key hints, except the comment list, whose `profiles(...)` embed was
already ambiguous before these migrations (A84, pre-existing; fixed on `main`). Its direct inserts of likes, bookmarks,
reposts and comments go through the new guards and counters. Its gift call (six named arguments) still resolves.

**Not done / limitations**

- The app reaches users only after A48 (production deploys from `main`). Now that all three migrations are applied,
  `main` can be deployed; deploying it before them would have broken the News list.
- Anonymous view and share counts can be inflated with invented browser keys (A85, accepted for now).
- Comments load all at once (A87); live-show gifts fail, as articles' did (A86, outside this phase).
- Q3 (the screenshot reference) was never supplied; the brief's order is used.

**Files** (app paths under `apps/carefind/`): created `src/utils/readerKey.js`, `news-publishing/newsEngagement.js`,
`useNewsEngagement.js`, `NewsComments.jsx`, `newsReposts.js`, `NewsRepostCard.jsx`, `SavedArticles.jsx`,
`admin/tabs/news/NewsCommentModeration.jsx`, the migration, and tests `newsEngagement.db.test.js`,
`newsGifts.db.test.js`, `newsEngagement.test.js`, `readerKey.test.js`, `newsRepository.engagement.test.js`,
`newsReposts.test.jsx`, `SavedArticles.test.jsx`, `SavedPosts.test.jsx`; modified `NewsEngagementBar.jsx`,
`NewsArticle.jsx`, `News.jsx`, `NewsComposer.jsx` (preview row), `repositories/newsRepository.js`,
`components/ShareSheet.jsx`, `subscriptions-monetization/GiftPanel.jsx`, `social-feed/Feed.jsx`, `postDisplay.jsx`,
`SavedPosts.jsx`, `account/Profile.jsx`, `hooks/queries.js`, `api/_handlers/admin-auth.js`,
`admin/repositories/contentRepository.js`, `admin/tabs/NewsTab.jsx`, `admin/tabs/news/NewsReviewDetail.jsx`, and their
tests; the headers of `20270303` and `20270304` (applied status).

**Database changes (applied):** columns `news.like_count`, `comment_count`, `share_count`, `gift_count`,
`gift_coins`; `news_comments.deleted_at`, `hidden_at`, `hidden_by`, `hidden_reason` (length checks); `gifts.news_id`;
`posts.repost_of_news` (unique per member and story); tables `news_views`, `news_shares`, `news_action_log`; triggers
for guards, counts, comment blanking/tidying and repost/feed pairing; functions `news_engage`, `news_engagement`,
`my_news_engagement`, `add_news_comment`, `delete_news_comment`, `news_admin_comment`, `record_news_view`,
`record_news_share`, `_news_throttle`; `send_gift` with `p_news_id`; policies and grants (S2, S5). Notification types
`news_like`, `news_repost`, `news_comment`, `news_reply`, `news_comment_hidden`.

**API changes:** `/api/admin-auth` `list_news_comments` (`newsId?`, `filter` visible/hidden/all, `page`; 50 a page,
with author, story and moderator names) and `moderate_news_comment` (`id`, `decision` hide/restore, `reason` 3–500;
`news` permission). Supabase RPCs above for members and readers.

## Phase 5: Article pages, SEO, AI discoverability (2026-12-06)

Commits on `main`: `53c92c0` (migration, shared SEO model, crawler pages, redirects, previews, sitemap, article page,
admin panel) and this commit (a later-change test, the admin panel showing saved values at once, documentation).

**Done**

- *One address per story* (D5 as built). `/news/<headline-slug>-<id>`. Any other address that names a published story
  (a bare id, an old slug after a headline change) gets a **301** to it, query kept, for crawlers and preview bots; in
  the app the address bar is replaced with the canonical one (query and fragment kept, no extra history entry). An
  unpublished or missing story is **404 + `noindex`** with no redirect, so the slug never reveals a pending headline.
  Every internal link (News list, feed, sidebar, related stories, admin "Open on CareFind") uses the canonical address.
- *Full article pages for crawlers* (B10 fixed). Search engines, AI crawlers and preview bots get the whole story in
  the writer's order: headings (shifted one level, so the headline is the only `h1`), lists, emphasis, links, images
  with their description, caption and size, drawings by their caption; `article`/`header`/`time datetime`, the byline
  with links to public profiles, an "Updated" date when the story changed on a later day, and "More from CareFind
  News" (D20: the same lead writer's stories first, then the newest). Readable without signing in.
- *Article page in the app*. The same structure (`article`, `header`, one `h1`, `time` elements, body headings as
  `h2`+ at the same visual size), the updated date, the main image loaded first, body text at reading size, related
  stories by canonical address, headings for the related list.
- *Search and social metadata* (D19). An editor can set a search title (10–70 characters), description (50–160) and up
  to 10 keywords in a new "Search and social" panel on the review screen, with counters, the rules checked as they
  type, and live previews of the search result and the share card. Anything left empty is generated: the headline;
  the summary or the opening of the story, cut at a word; the main image, else the first image in the story. Only
  what changed is sent; the database normalises and checks it again, audits it, and does not treat it as a content
  change (version, "Updated" date and edit history unchanged). Until the migration is applied the panel says so and
  shows the generated values.
- *Structured data*. `NewsArticle` with headline, description, image (with alt), `datePublished`, `dateModified` (a
  later change only), every author typed correctly (a business is an `Organization`, a person a `Person`, linked only
  when the profile is public), publisher, `mainEntityOfPage`, `articleSection`, `keywords` (only when set),
  `wordCount`, `isAccessibleForFree`; breadcrumbs.
- *Social previews*. Preview bots on `/news/*` get the same page model as crawlers (one source of truth): `og:*`
  article tags with modified time, section and tags, `og:image:alt`, `twitter:card` with image and alt, and the
  story's own canonical address (the old card echoed whatever address was requested).
- *Sitemap*. News entries carry the main image (`image:image`, https only) and `lastmod`; only published stories
  (anon read through RLS), so pending and rejected stories are never listed.
- *Fixes found along the way*: a story posted as a business was typed `Person`; share cards for news advertised the
  requested URL as canonical (an old slug gave a second canonical); body headings rendered as extra `h1`s on the
  article page; generated descriptions kept `#` heading markers and raw link addresses; with no main image, the first
  inline image appeared twice on crawler pages (header and body).

**Migration applied 2026-12-06** (owner: "Approved, apply the migration"): `carefind_20270306_news_seo`, after a
read-only readiness check (no SEO columns yet; the live `news_admin_review` body identical to `20270304`'s). Live
probes (rolled back; nothing remained) confirmed normalisation, the audit row, no version or "Updated" change, every
refusal, and that clients can read the fields on published stories only and cannot write them; results in the
migration header. Before it was applied: crawler pages and the app read
the SEO columns as optional (a missing column is retried without them), the admin panel explains that the fields are
not available yet, and the admin API turns the database's refusal into a plain message.

**Not done / limitations**

- Nothing in this phase reaches readers or crawlers until A48 (deploy `main`). Social previews can only be checked on
  the deployed site (Facebook Sharing Debugger, X, LinkedIn Post Inspector, WhatsApp) after that.
- The main image has no description of its own; the headline is used as its alt text (A89).
- Feed article posts still give crawlers a flattened body (A90). The unused recommendations component has a broken
  news query (A88).
- Keywords have little search value; they are offered because the brief asks, with that said in the form.

**Files** (app paths under `apps/carefind/`): created
`supabase/migrations/carefind_20270306_news_seo.sql`, `src/lib/seo/newsSeo.js`,
`src/modules/news-publishing/articleHtml.js`, `src/modules/admin/tabs/news/NewsSeoPanel.jsx`, and tests
`src/test/news/newsSeo.db.test.js`, `src/lib/seo/newsSeo.test.js`, `articleHtml.test.js`, `ArticleBody.test.jsx`,
`repositories/__tests__/newsRepository.seo.test.js`; modified `src/lib/seo/pages.js`, `render.js`, `sitemap.js`,
`src/lib/openGraph.js` (`buildNewsMeta` removed, plain text without markdown markers), `articleFormat.js` (heading
offset), `ArticleBody.jsx`, `NewsArticle.jsx`, `News.jsx`, `social-feed/Feed.jsx`, `RightSidebar.jsx`,
`repositories/newsRepository.js`, `NewsReviewDetail.jsx`, `api/router.js`, `api/_handlers/seo.js`, `og.js`,
`sitemap.js`, `admin-auth.js`, and their tests (`seoPages.test.js`, `seo.test.js`, `openGraph.test.js`,
`newsArticle.test.jsx`, `NewsTab.test.jsx`, `admin-auth.news.test.js`).

**Database changes (applied 2026-12-06):** columns `news.seo_title`, `seo_description`, `seo_keywords text[]`
(nullable, CHECKs on length, spacing, control characters and keyword shape); helper functions `news_seo_clean`,
`news_seo_keywords_ok`, `news_seo_problem`; column SELECT grant to `anon`/`authenticated` (RLS still limits rows to
published stories), no client INSERT/UPDATE; `news_admin_review` accepts and audits the three fields.

**API changes:** `/api/admin-auth` `update_news`, `approve_news`, `reject_news` accept `seo_title`,
`seo_description` (string or null) and `seo_keywords` (array of strings or null), size-limited before the database
checks them. Crawler routes: 301 to the canonical news address; preview bots on `/news/*` served by the crawler page
handler. Sitemap news entries carry image entries.

## Phase 6: Outstanding items A86–A90 (2026-12-06)

Scope chosen by the owner on 2026-12-06 ("Clear outstanding items"): the items found in Phases 4 and 5. Plan:
[§6 Phase 6](CAREFIND_IMPLEMENTATION_PLAN.md); decisions D21–D23.

**Done**

- *Gifts in a live show* (A86, D21). They always failed (the show's id went to `p_post_id`, a foreign key to `posts`;
  0 of 17 live gifts belong to a show). The audit's suggested fix would also have failed: `gifts.live_session_id`
  points at `live_sessions`, a different table. Migration `20270307` adds `gifts.live_show_id` and a
  `p_live_show_id` argument to `send_gift` (host or guest only, one target, show must exist; the coin ledger path is
  unchanged). The gift panel offers the host and the guest ("Send to"), the notification links to the show, and the
  show's gift totals and gifter list read the new column. Before the migration: totals show none (no gift could reach a
  show before), and a gift attempt says show gifts are not available yet; no coins move.
- *Comment paging* (A87, D22). 20 threads per page, each with all its replies, "Show more comments" (disabled and
  announced while loading), keyset paging so new or removed comments neither repeat nor go missing, a polite status
  ("3 more comments loaded."), and an error with the button kept for a retry.
- *Dead code* (A88). `SmartRecommendations.jsx` and `recommendations.js` deleted (imported by nothing else; the
  news query could only fail).
- *Main image description* (A89, D23). Migration `20270308` adds `news.hero_image_alt` (1–250 characters), required by
  `submit_news`, `update_my_news` and `news_admin_review` when a main image is added or changed or its description
  changes; stories from before keep working while their image is unchanged. The composer asks for it under the image
  (labelled, required, a hint, 250 characters, tidied before sending, checked before anything is uploaded; removing
  the image removes it); the review screen shows it under the image and lets editors change it (a replaced image starts
  with an empty one). The article page uses it as the image's alt text (empty, so decorative, for older stories); the
  crawler page, `og:image:alt`, `twitter:image:alt` and the structured data use it, else the headline. Before the
  migration: saving retries without it (logged), reads drop only that column, the review form neither shows nor sends
  it, and the admin API explains that descriptions are not available yet.
- *Feed article posts for crawlers* (A90). `/post/<slug>-<id>` pages get the structured body (headings, lists, links,
  drawings by caption) like news, the first line left out when it is the title already shown as `h1`; `wordCount` and
  the post's first image as the hero.
- *Found and fixed along the way*: a Phase 5 test ("saved values show at once") was flaky under load: a reload could
  reach the real admin repository in vitest and replace the screen with an error. The test file's admin transport now
  never answers, so a leaked reload stays pending (4 parallel stress runs pass). `isMissingColumn` is shared
  (`src/lib/dbErrors.js`) instead of three local copies. Crawler reads add optional columns in steps
  (`publicData`), so a missing newer column does not drop older ones.

**Not done / limitations**

- **Both migrations are not applied** (owner approval needed). Until then show gifts stay unavailable (as today, but
  with a clear message) and descriptions are not stored (the composer asks for one; it is dropped, with a log line).
- Nothing reaches users until A48 (deploy `main`).
- The database cannot tell whether an old description still fits a replaced image; the forms clear it on replacement.
- `live_gifts` (0 rows, unused) left in place: A91, owner decision.
- The crawler page for feed article posts was checked through tests and the handler, not in a browser (the Vite dev
  server does not run `/api`).

**Files** (app paths under `apps/carefind/`): created `supabase/migrations/carefind_20270307_live_show_gifts.sql`,
`carefind_20270308_news_hero_alt.sql`, `src/lib/dbErrors.js`, `src/modules/live-streaming/showPresenters.js`, and tests
`src/test/live/liveShowGifts.db.test.js`, `src/test/news/newsHeroAlt.db.test.js`, `src/lib/dbErrors.test.js`,
`showPresenters.test.js`, `repositories/__tests__/newsRepository.heroAlt.test.js`; deleted
`src/components/SmartRecommendations.jsx`, `src/lib/recommendations.js`; modified `GiftPanel.jsx`, `LiveShow.jsx`,
`live-streaming/repositories/showRepository.js`, `shop/shopRepository.js` (shared `isMissingColumn`),
`news-publishing/repositories/newsRepository.js`, `NewsComments.jsx`, `NewsComposer.jsx`, `NewsArticle.jsx`,
`articleHtml.js`, `admin/tabs/news/NewsReviewDetail.jsx`, `src/lib/seo/newsSeo.js`, `pages.js`,
`api/_handlers/admin-auth.js`, `api/_handlers/seo.js`, `api/_lib/publicData.js`, and their tests (`GiftPanel.test.jsx`,
`live-streaming/repositories/__tests__/repositories.test.js`, `newsArticle.test.jsx`, `News.test.jsx`,
`newsRepository.engagement.test.js`, `newsRepository.seo.test.js`, `articleHtml.test.js`, `seo.test.js`,
`newsSeo.test.js`, `NewsTab.test.jsx`, `admin-auth.news.test.js`, `seoPages.test.js`).

**Database changes (not applied):** `20270307`: `gifts.live_show_id` (foreign key to `live_shows`, set null on
delete, partial index, SELECT grant like the other gift columns); `send_gift` replaced by the 8-argument version
(execute: `authenticated`, `service_role`). `20270308`: `news.hero_image_alt` (CHECK: null or 1–250 cleaned
characters; SELECT grant to `anon`/`authenticated`, no client write), `news_revisions.hero_image_alt`,
`news_hero_alt_problem` (service role only); `news_guard_write`, `news_record_revision`, `get_my_news_draft`,
`news_admin_review` redefined; `submit_news` and `update_my_news` replaced with versions taking `p_hero_image_alt` last
(default null). Rollback steps in each header.

**API changes:** `/api/admin-auth` `update_news`, `approve_news`, `reject_news` accept `hero_image_alt` (string or
null, size-limited); the database's "cannot be changed here: hero_image_alt" before `20270308` becomes a plain
message. RPC: `send_gift` takes `p_live_show_id`; `submit_news` and `update_my_news` take `p_hero_image_alt`.

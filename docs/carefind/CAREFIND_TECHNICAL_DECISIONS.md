# CareFind News and MED Market: Technical Decisions

Each decision: context, choice, alternatives, consequences. "Proposed" until the owner approves the phase it belongs
to. Plan: [CAREFIND_IMPLEMENTATION_PLAN.md](CAREFIND_IMPLEMENTATION_PLAN.md).

## D1. Build on the existing stack, not MERN (proposed, Phase 0)

**Context:** the brief says MERN; CareFind is React + Supabase (Postgres, RLS) + Vercel serverless.
**Choice:** follow the existing architecture: checked writes as `SECURITY DEFINER` functions and column grants,
privileged actions in `api/_handlers/admin-auth.js`, migrations in `supabase/migrations/` tested on PGlite and applied
with the owner's approval.
**Alternatives:** an Express/Mongo service for News: rejected (a second data store and auth path, duplicated users,
contrary to "respect existing architecture").

## D2. Extend the JSON block body instead of adopting a new editor format (decided and built, Phase 2)

**Context:** inline images must stay where they were inserted through edit, preview, review, admin edit and
publication. `news.body` already stores an ordered JSON array of blocks (text, drawing), read by the editor, the
article page, the publish guard and the crawler page model.
**Choice:** add an `image` block (path, alt, caption, dimensions; no URL, see D10) and additive markers for lists and links; one
parser/validator and one renderer shared by every view and by the crawler.
**Alternatives:** TipTap/ProseMirror JSON: a robust editor, but a new dependency, a migration of stored bodies, a second
format beside feed article posts, and a new server-side renderer for crawlers. Raw HTML with a sanitiser: rejected by
the brief (fragile string manipulation, stored-XSS surface).
**Consequences:** the 6 live articles and feed posts keep working unchanged; the editor stays `contentEditable` with
`execCommand` (deprecated but universally supported, already in use).

## D3. Images: `news-images` bucket hardened like `post-images` (decided and applied 2026-12-04, hotfix)

Authenticated uploads into the uploader's own folder, 5 MB, JPEG/PNG/WebP, resized in the browser (the feed's
`resizeImage`) by one helper, `newsImageUpload.js`. Phase 2's validator will accept only URLs from this bucket under
the author's folder. Fixes S1 (A72).

Three choices made while applying it:

- **A transitional branch for the deployed app's flat name** (`news-<own uid>-<digits>.<ext>`). CareFind production
  does not deploy from `main` (A48), so without it every hero upload from the live app would fail. The name must carry
  the writer's own id, so it does not reopen the hole; remove it once the folder upload is live.
- **Listing restricted to owners** (replacing the public SELECT policy). An upload is `INSERT … RETURNING`, which needs
  a SELECT policy; making it owner-only also stops anyone listing the hero images of pending and rejected submissions.
  Published images are served by public URL, which does not read these policies.
- **An unusable image stops the submission** (type or size, known before saving), while a network or storage failure
  keeps the earlier behaviour (submit without the image, with a warning). The first is the writer's to fix; the second
  is not, and losing the whole submission to it would be worse.

## D4. Revisions as an append-only table (decided and built, Phase 2)

`news_revisions` stores a full snapshot per submission, author edit, admin edit and decision (with contributors from
Phase 3). Simpler to read and prove than diffs; volume is small (6 articles in 5 months).
Written by an AFTER trigger (`news_record_revision`), so no write path can skip it; the acting editor is passed by
`news_admin_review` in a transaction-local setting (`carefind.actor_admin_id`). Readable by the service role only.

## D5. Keep `/news/<headline-slug>-<uuid>` URLs (decided and built, Phase 5)

**Context:** the brief's example is a bare slug. The existing URL already carries a readable slug, is unique by
construction, is in the sitemap, and survives title changes because the id is read from the end.
**Choice:** keep it; redirect any non-current slug to the current canonical path.
**As built:** the slug comes from the headline (`newsPath`), never from the search title, so an SEO edit never moves a
story. Crawlers and preview bots asking for any other address of a published story (an old headline, a bare id,
upper-case id, trailing slash) get a **301** to the canonical URL on the canonical domain, query kept
(`api/_handlers/seo.js`). People get the app, which replaces the address in place (`NewsArticle.jsx`, only when the
canonical URL resolves to the same id, so it can never loop). An unpublished or missing story is a **404 + noindex at
the address asked for, never redirected**: the canonical slug would reveal the headline of a story that is not
public. Two stories with the same headline get different URLs (the id). Notification links (`/news/<id>`) keep working
and land on the canonical URL.
**Alternative:** bare slugs: needs a unique slug column, collision suffixes and a slug-history table for redirects, and
changes URLs that are already shared.

## D6. Share and view counting rules (decided and built, Phase 4)

A share counts only on a known outcome (Web Share resolved, link copied, channel link opened), deduplicated per person
or browser, channel, article and day. A view counts once per signed-in user or browser key per article per day,
excluding the author, without storing IP addresses. Both recorded by definer functions with unique constraints, so
counts cannot be inflated from the browser.
**As built:** `record_news_view` and `record_news_share` (`carefind_20270305`); the lead writer and co-authors are
excluded from views; `news_views` keeps only today and yesterday per story. The browser maps outcomes to channels in
`newsEngagement.js` (`shareChannel`): a completed system share is `native`, a copied link `copy`, an opened channel
its own key (X as `x`). Signed-out readers are keyed by D16.

## D7. Gifts on articles use the existing ledger (decided and built, Phase 4)

`gifts.news_id` and an article target for `send_gift`, still moving coins through `_post_coin_transfer` and writing
`transactions`. No parallel gifting or payment path. Fixes B3.
**As built:** `send_gift` gains `p_news_id` (default null, so every existing caller's call is unchanged). With it,
the recipient must be the lead writer or a credited co-author of a published story, and no post or live session may be
named at the same time (`not_an_author`, `news_not_found`, `invalid_target`). The reader picks the recipient (Q4: lead
writer preselected). The coin-ledger tests run against the new definition.

## D8. MED Market: remove the banner, keep the order and the Products-tab rail (decided 2026-12-04, Phase 1)

**Choice:** remove `ShopHero` entirely (component, test, CSS) rather than hide it, so no dead code remains; keep
`trustPoints.js` and the photo, which the Login page uses. Keep the tabs above the search card, because the tab decides
what the search covers; with the banner gone the search card is the first thing after them. Keep the Products tab's
"Featured promotions" rail (owner question Q1 unanswered; recommendation applied).
**Alternative:** moving the search card above the tabs: the search placeholder and results depend on the tab, so the
tab would then change a search the user had already typed. Rejected.

## D9. Enforce the News workflow in the database, for every write path (decided, Phase 2)

**Context:** the deployed app (A48) inserts into `news` directly and will keep doing so until production deploys from
`main`; the admin API used the service role and spread whatever the browser sent. Rules held only in the new app
would not hold for the live one.
**Choice:** table triggers (`news_guard_write` before insert/update, `news_record_revision` after) carry the
invariants for every path: new stories forced to pending with clean counters, content validated, throttles, version
bumped on content change. Client roles get column-level INSERT and SELECT only (no UPDATE, DELETE or TRUNCATE).
Authors change a story only through `update_my_news`; editors only through `news_admin_review` (service role only,
re-checks the `news` permission, writes the audit row and the author's notification in the same transaction). The
admin API checks the `news` permission too and never writes `news` columns itself.
**Alternatives:** validation in the Vercel API only (the deployed app bypasses it, and authors write through
PostgREST); RLS policies with column checks (cannot express "no counters on insert" or a content validator cleanly).
**Consequences:** the browser checks are a courtesy (same messages); the database is the authority. Tested on PGlite
with the live table shapes, including the deployed app's insert, and mutation-checked.

## D10. Image blocks store a path, never a URL (decided, Phase 2)

An image block holds `<uploader uid>/<ms>-<random>.<jpg|jpeg|png|webp>` in `news-images`. The URL is built from the
configured project (`VITE_SUPABASE_URL` / `SUPABASE_URL`) when rendering, so a body can never point readers at another
site, and a path of the wrong shape renders nothing. The database accepts an image in the author's own folder or an
active admin's (an editor's upload while editing). The hero keeps its stored public URL for compatibility with the
deployed app and existing rows, limited by the database to this bucket and the author's or an admin's folder (plus the
transitional flat name, D3).

## D11. Co-authors: a credits table beside the lead writer (decided, Phase 3)

**Context:** the brief asks for a primary author and co-authors chosen from existing members, preserved through
review, and only the approved list published.
**Choice:** the lead writer stays `news.author_id` (every existing query, policy and notification keeps working);
co-authors are rows in `news_contributors` (story, member, position, name at the time of credit, added by the lead
writer or an editor), foreign keys to `news` and `profiles` with cascade. The byline shows the member's current name
and falls back to the recorded name; the admin screen shows both when they differ. Readers read the credits of
published stories only, and only four columns. Names link to the member's profile in the app; structured data (JSON-LD)
links a person only when their profile is verified, because only verified profiles have crawlable pages.
**Alternatives:** a `uuid[]` column on `news` (no foreign keys, so deleted accounts stay credited and nothing stops a
made-up id); a JSON list of names (attribution to text, not to members).
**Consequences:** the list cannot point at a missing member; credits leave with a deleted account while the history
keeps the name.

## D12. A story and its co-authors are saved in one call (decided, Phase 3)

**Context:** saving the story and then its credits as two requests can leave a story without its co-authors, and the
"submitted" revision would not record them.
**Choice:** `submit_news` (security definer, authenticated only) checks and writes the credits and the story in one
transaction. The credits are written first, with the credits' foreign key deferred for that transaction, so the
revision written by the insert trigger already holds them. A transaction-local flag (`carefind.client_submission`)
makes `news_guard_write` apply exactly the rules it applies to a member's direct insert (pending, clean counters,
validation, throttles, duplicate headline), so the definer function cannot be used to skip them.
**Alternatives:** two client calls (not atomic); an after-insert step for credits (the first revision would miss them).
**Consequences:** the direct client insert stays only for the deployed app (A48) and should be revoked after deploy.

## D13. Consent and attribution history (decided, Phase 3; Q6)

**Choice:** as recommended for Q6, no acceptance step. A credited member is told when the story is published and can
remove their own name at any time (`leave_news_byline`, confirmed in the UI); the lead writer is told. Only an editor
can credit them again. Every revision snapshots the co-author list, and a change to the list alone is a new version, so
the history shows who added or removed whom and the author/editor version check covers attribution. Editor changes are
also audited with the list before and after.
**Alternatives:** an invitation that must be accepted before publication (slower, more states, not asked for).
**Consequences:** a member can be named without being asked; editors review attribution before anything is published.

## D14. Engagement counts live on the story, kept by the database (decided and built, Phase 4)

**Choice:** `like_count`, `comment_count`, `share_count`, `gift_count`, `gift_coins` on `news` (with the existing
`view_count`, `repost_count`), changed only by SECURITY DEFINER triggers on the rows they count, in the same
transaction. Clients may read them and cannot write them (no UPDATE on `news`). `comment_count` counts what readers see
(not hidden, not blanked). Existing rows were counted once by the migration.
**Alternatives:** counting rows on every read (the old article page; a list of 20 stories would need 20 × 6 counts);
a periodic job (counts lag and drift).
**Consequences:** the list shows counts at no extra cost; a count can only move with its row. A row written outside a
trigger (none exists) would drift; the probes compare counts with rows.

## D15. Every write path is guarded and rate-limited in the database (decided and built, Phase 4)

**Choice:** BEFORE INSERT triggers on `news_reactions`, `saved_news`, `news_reposts` and `news_comments` refuse
unpublished stories and apply per-user limits through `news_action_log` (30 likes/bookmarks/reposts a minute; 5
comments a minute and 100 a day; serialised per user with an advisory lock). Comments are trimmed, 1–2,000 characters,
replies one level deep. The functions the app calls (`news_engage`, `add_news_comment`, …) go through the same
triggers.
**Why:** the deployed build (A48) still writes these tables directly, and any client can call PostgREST; a check only
in the functions or the browser would be bypassed. Same principle as D9.
**Consequences:** limits apply whatever the client; messages reach the reader through `engagementErrorMessage`, which
shows database text only for P0001, P0002 and 22023.

## D16. Signed-out readers are counted by a random browser key (decided and built, Phase 4)

**Choice:** `readerKey()` keeps a random UUID in localStorage (in memory when storage is blocked). It is sent only for
signed-out readers; signed-in readers are keyed by their account in the database, which ignores any key they send.
**Alternatives:** IP address (personal data under NDPA, shared by whole networks on mobile carriers); no anonymous
counting (most readers are signed out).
**Consequences:** refreshes and repeat visits count once a day. A script inventing keys can inflate views and shares
(A85, accepted while counts carry no reward).

## D17. A repost is a row in the community feed (decided and built, Phase 4; Q5)

**Choice:** reposting adds a `news_reposts` row and a `posts` row (`post_type 'news_repost'`, `repost_of_news`,
unique per member and story) written only by `news_engage`. Deleting either removes the other (triggers). The feed,
profile grids and search render it as a link card to the story; a repost of a story that is no longer published is
not shown.
**Alternatives:** a separate feed source merged in the browser (two paginations to reconcile).
**Consequences:** reposts follow the feed's existing ordering, paging and visibility. Feed queries fall back to the
older column set when `repost_of_news` is missing, so the app works before and after the migration.

## D18. Comments: blank instead of delete, and moderated by editors (decided and built, Phase 4)

**Choice:** a comment with replies is blanked (`deleted_at`, empty text) instead of deleted, whoever deletes it, so the
replies survive; the blank goes when its last reply goes. Editors hide and restore comments through
`news_admin_comment` (service role, `news` permission, reason 3–500 characters, audited, the commenter notified).
Hiding a comment hides its replies; restoring brings back the ones hidden with it. Hidden comments and moderation
fields are not readable by clients.
**Alternatives:** cascade delete (the old behaviour: one delete erased everyone's replies); hard delete by editors (no
undo, no record).
**Consequences:** "This comment was removed." placeholders in threads; editors can undo a mistaken hide.

## D19. Search and social fields: editor overrides, generated by default (decided and built, Phase 5)

**Choice:** `news.seo_title` (10–70 characters), `seo_description` (50–160) and `seo_keywords` (up to 10, lower case,
no repeats), all nullable; null means the value generated from the story (`src/lib/seo/newsSeo.js`: the headline; the
summary or the opening of the story without markup, cut at a word). Only editors set them, through `news_admin_review`
(`news` permission, audited with values before and after); clients have no column privilege. The database normalises
(spaces, case, repeats) and checks them; CHECK constraints keep the table honest whatever writes to it. SEO edits do
not change `updated_at`, `content_version` or the revision history: `dateModified` and the "Updated" date describe the
story, not its metadata. The share image is the main image, else the first image in the story (built from its
validated storage path); no `og_image_url` column.
**Keywords:** shown as `<meta name="keywords">`, `article:tag` and JSON-LD `keywords` only when an editor set them; none
are invented (search engines give them little weight, and generated keywords tend towards stuffing).
**One model:** the app's head (`useSeoPage`), the crawler page, the share card and the structured data all come from
`newsPage()` in `src/lib/seo/pages.js`, so they cannot disagree. Preview bots on `/news` now use it too; the separate
news card builder (`buildNewsMeta`) is gone.
**Alternatives:** keywords generated from the text (misleading or stuffed); separate OG title/description fields (more
fields, little benefit; the search and share title rarely need to differ).

## D20. Related stories: the same writer's first, then the newest (decided and built, Phase 5)

**Choice:** at the end of a story, up to 5 (crawler page) or 4 (app) other published stories: the lead writer's three
latest first, then the newest, without repeats (`pickRelated`). The same rule in the app and on the crawler page, so
readers and crawlers get the same internal links; links use canonical URLs.
**Alternatives:** topic matching on keywords (keywords are optional and sparse) or engagement ranking (rewards what is
already popular). Revisit when there are enough stories for topics to matter.

## D21. Gifts in a live show: a link of their own, to the host or the guest (decided and built, Phase 6; A86)

**Choice:** `gifts.live_show_id` (foreign key to `live_shows`, set null when a show is deleted, like the other gift
targets) and `send_gift(..., p_live_show_id uuid default null)` as a new last argument, so every earlier call resolves
unchanged. A show gift must go to the show's host or guest (`not_a_host`), the show must exist (`show_not_found`), and
it has no other target (`invalid_target`). The money path is the 20270305 body unchanged (the coin ledger transfer,
the `gifts` row, the two `transactions` rows). The gift panel offers the host and the guest as a choice, like the
authors of a story. Gifts are allowed whatever the show's status: support for a presenter is not tied to air time.
**Why not `p_live_session_id`** (the audit's first suggestion): that column points at `live_sessions`, a different
table (the classroom-style sessions); a show's id would fail there too.
**Before the migration:** the app reads show gift totals from `live_show_id` and treats "column does not exist" as no
gifts (none could reach a show before), and the panel says plainly that show gifts are not available yet (PGRST202);
no coins move in either case.

## D22. Comments are read a page of threads at a time (decided and built, Phase 6; A87)

**Choice:** 20 top-level comments per page, oldest first, each with all its replies (replies are one level deep), so a
thread is never split. Keyset paging on `(created_at, id)`: the next page starts after the last top-level comment
loaded from the server, so comments posted or removed meanwhile neither repeat nor go missing (rows are merged by id).
"Show more comments" announces how many arrived through a polite status line and keeps its place on failure.
**Alternatives:** offset paging (repeats and gaps when comments arrive); a page count over all rows (splits threads).

## D23. The main image has its own description (decided and built, Phase 6; A89)

**Choice:** `news.hero_image_alt` (1–250 characters, cleaned like the SEO text), required by the writer's and the
editor's functions whenever a main image is added or changed or its description is changed; a story whose image is
left alone keeps working without one (every story from before the column). No table rule requires it, because the
production build (A48) still inserts stories directly and would be refused. It counts as content: a change raises the
version, writes a revision and moves the "Updated" date. Removing the image removes its description; replacing it in
the composer or the review form clears the description for the new picture (the database can only check that one is
there, not that it still fits).
**Where it is used:** the article page's main image (`alt`; empty for older stories, which makes it decorative instead
of a second reading of the headline just above it), the crawler page's figure, `og:image:alt`, `twitter:image:alt`
and the structured data image (the headline for older stories, as before).
**Before the migration:** the writer's functions are retried without the description on PGRST202 (logged), reads drop
only the description column (SEO values kept: optional columns are now read in steps), the review form neither shows
nor sends the field, and the admin API explains that descriptions are not available yet.
**Composer is stricter than the database:** when a writer edits an older story, the composer asks for a description of
its image (the database would accept the edit without one). One field, asked once, for an image readers already see.

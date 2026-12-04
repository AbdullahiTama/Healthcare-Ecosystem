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

## D2. Extend the JSON block body instead of adopting a new editor format (proposed, Phase 2)

**Context:** inline images must stay where they were inserted through edit, preview, review, admin edit and
publication. `news.body` already stores an ordered JSON array of blocks (text, drawing), read by the editor, the
article page, the publish guard and the crawler page model.
**Choice:** add an `image` block (path, URL, alt, caption, dimensions) and additive markers for lists and links; one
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

## D4. Revisions as an append-only table (proposed, Phase 2)

`news_revisions` stores a full snapshot per submission, author edit, admin edit and decision (with contributors from
Phase 3). Simpler to read and prove than diffs; volume is small (6 articles in 5 months).

## D5. Keep `/news/<headline-slug>-<uuid>` URLs (proposed, Phase 5)

**Context:** the brief's example is a bare slug. The existing URL already carries a readable slug, is unique by
construction, is in the sitemap, and survives title changes because the id is read from the end.
**Choice:** keep it; redirect any non-current slug to the current canonical path.
**Alternative:** bare slugs: needs a unique slug column, collision suffixes and a slug-history table for redirects, and
changes URLs that are already shared.

## D6. Share and view counting rules (proposed, Phase 4)

A share counts only on a known outcome (Web Share resolved, link copied, channel link opened), deduplicated per person
or browser, channel, article and day. A view counts once per signed-in user or browser key per article per day,
excluding the author, without storing IP addresses. Both recorded by definer functions with unique constraints, so
counts cannot be inflated from the browser.

## D7. Gifts on articles use the existing ledger (proposed, Phase 4)

`gifts.news_id` and an article target for `send_gift`, still moving coins through `_post_coin_transfer` and writing
`transactions`. No parallel gifting or payment path. Fixes B3.

## D8. MED Market: remove the banner, keep the order and the Products-tab rail (decided 2026-12-04, Phase 1)

**Choice:** remove `ShopHero` entirely (component, test, CSS) rather than hide it, so no dead code remains; keep
`trustPoints.js` and the photo, which the Login page uses. Keep the tabs above the search card, because the tab decides
what the search covers; with the banner gone the search card is the first thing after them. Keep the Products tab's
"Featured promotions" rail (owner question Q1 unanswered; recommendation applied).
**Alternative:** moving the search card above the tabs: the search placeholder and results depend on the tab, so the
tab would then change a search the user had already typed. Rejected.

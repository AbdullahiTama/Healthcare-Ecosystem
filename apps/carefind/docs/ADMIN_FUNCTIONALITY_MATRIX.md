# CareFind Admin: Functionality Matrix

Every visible admin feature, traced from the screen to the server action, the permission that action requires, the
data it reads or writes, and the tests that exercise it. Written 2026-12-08 on branch `fix/carefind-admin-security-ux`
from the code on that branch, the live database catalogue (read-only queries) and the automated tests. A feature is
**Working** only when its server action exists, enforces its permission, and an automated test exercises the path
end to end on at least one side (server handler or UI against the real component); rendering a button is not evidence.

## How to read this

**Status**

| Status | Meaning |
|---|---|
| Working | Implemented end to end; covered by automated tests; no known defect. |
| Partially working | Works, with a limitation stated in the row. |
| Broken | Does not do what the screen promises. |
| Not implemented | Asked for, absent. |
| Intentionally unavailable | Deliberately not offered; the reason is given. |
| Requires external verification | Code and tests are in place, but correctness depends on something tests cannot reach (Paystack, Resend, Supabase Storage, or a migration that awaits approval). |

**Permission.** Every privileged call goes to `/api/admin-auth` (or `/api/email-templates`). The server resolves the
caller from the verified Supabase session to an active `admin_users` row, loads the role's permissions from the
database, and checks the action's rule in `ADMIN_ACTIONS` (`src/modules/admin/lib/adminAccess.js`). Unknown actions are
refused before any read (400); a missing permission is refused (403); a failed permission lookup is refused (500), never
treated as "no restriction". `super_admin` holds every section. "SA" marks actions that also require the `super_admin`
role. Nothing the browser sends (role, permission map, localStorage) is trusted; hidden buttons are convenience only.
`admin-auth.inventory.test.js` fails if an implemented action has no rule or a rule has no implementation.

**Tests (abbreviations)**

| Abbrev. | File |
|---|---|
| RBAC | `api/_handlers/admin-auth.rbac.test.js` |
| AUTH | `api/_handlers/admin-auth.test.js` |
| INV | `api/_handlers/admin-auth.inventory.test.js` |
| API-posts / -content / -news / -orders / -feed / -recon / -orderdetail | `api/_handlers/admin-auth.<name>.test.js` |
| API-email | `api/_handlers/email-templates.hardening.test.js`, `email-templates.test.js` |
| DB-feed / DB-content | `src/test/feed/feedRankingAdmin.db.test.js`, `storiesPromotionsHardening.db.test.js` (PGlite, real SQL) |
| UI-panel | `src/modules/admin/AdminPanel.test.jsx` |
| UI-dash / -posts / -content / -feed / -flows | `src/modules/admin/sections/__tests__/<name>.test.jsx` (workflows = flows) |
| UI-news / -orders / -recon / -email | `src/modules/admin/tabs/<Name>Tab.test.jsx` |
| ACCESS | `src/modules/admin/lib/adminAccess.test.js` |

## 1. Shell (all sections)

| Feature | UI entry | Backend | Permission | Data source | Status | Tests | Defects found | Fix applied | Verification |
|---|---|---|---|---|---|---|---|---|---|
| Sign-in and session check | `/admin-panel`, `AdminLogin` | `verify` | session (active `admin_users`) | `admin_users`, `get_admin_permissions` | Working | AUTH, RBAC, UI-panel, `AdminLogin.test.jsx` | Earlier releases kept role data in localStorage | Removed in an earlier change; UI-panel checks old values are deleted | Tests pass |
| Section visibility | Sidebar, command palette | `ADMIN_ACTIONS` + `PERMISSION_KEYS` | per section | verified permission map | Working | UI-panel, ACCESS, `CommandPalette.test.jsx` | None | n/a | Tests pass |
| Attention bell | Top bar | `get_dashboard_summary` | any section; each metric gated by its own section | count queries | Working | UI-panel | None | n/a | Tests pass |
| Sign-out | Account menu | `logout` | session | Supabase Auth | Working | AUTH | None | n/a | Tests pass |
| Section error containment | Content area | `ErrorBoundary` around each section | n/a | n/a | Working | `AdminPanel.sectionError.test.jsx` | A render error in one section replaced the whole console, menu included (found by the browser check) | Each section has its own boundary with Retry; the error is logged and reported to Sentry | Tests pass; browser check |

## 2. Sections

### Overview (`overview`)

| Feature | UI entry | Backend | Permission | Data source | Status | Tests | Defects found | Fix applied | Verification |
|---|---|---|---|---|---|---|---|---|---|
| Needs-attention counts (reports, verifications, claims, news, seller applications, disputed orders, payouts over 24 h, open money findings) | Dashboard cards | `get_dashboard_summary` | any section; each metric only with its section | `reports`, `verification_requests`, `business_claims`, `news`, `ecommerce_applications`, `shop_orders`, `withdrawal_requests`, `reconciliation_findings` | Working | RBAC, UI-dash, UI-panel | None | n/a | Tests pass |
| Platform totals | Dashboard cards | same | `users`, `businesses`, `posts` | `profiles`, `businesses`, `posts` | Working | RBAC, UI-dash | None | n/a | Tests pass |
| Last 7 days (members joined, posts published, businesses added) | "Last 7 days" group | same (`created_at >= now - 7 days`) | `users`, `posts`, `businesses` | same tables | Working | RBAC (filter column and window), UI-dash | No activity figures existed | Added; counts only, no growth rate, because no earlier period is stored | Tests pass |
| Partial-failure notice | Notice above cards | same | n/a | per-metric `{error}` | Working | UI-dash | A failed refresh could read as a quiet day | Notice states how many figures failed and that they are not zero | Tests pass |
| Recent admin activity | "Recent admin activity" panel | `list_audit_logs` (limit 8) | `audit_log` | `admin_audit_log`, `admin_users` | Working | UI-dash | Missing | Added; loads on its own; not requested without `audit_log` | Tests pass |
| Card navigation, refresh | Card click, Refresh | n/a | target section | n/a | Working | UI-dash | None | n/a | Tests pass |
| Historical charts | n/a | n/a | n/a | n/a | Intentionally unavailable | n/a | No reliable time-series source (no snapshots are stored) | Not drawn rather than invented | n/a |
| Time filter for dashboard sources | n/a | n/a | n/a | n/a | Not implemented | n/a | Counts are point-in-time; only the fixed 7-day window exists | Would need dated sources per metric | n/a |

### Moderation queue (`moderation`)

| Feature | UI entry | Backend | Permission | Data source | Status | Tests | Defects found | Fix applied | Verification |
|---|---|---|---|---|---|---|---|---|---|
| Combined queue (reports, verifications) | Moderation section | `list_reports`, `list_verification_requests` | `moderation` or the section | `reports`, `verification_requests` | Working | UI-flows, `priorityScoring.test.js` | None in this pass | n/a | Tests pass |
| Dismiss / remove post / keep post | Row actions | `resolve_report`, `delete_post` (post id) | `reports`; `posts` or `reports` for delete | `reports`, `posts` | Working | UI-flows, RBAC, API-posts | None in this pass | n/a | Tests pass |
| Actions hidden for a moderation-only role | Row | server refuses regardless | n/a | n/a | Working | UI-flows | None | n/a | Tests pass |

### Reports (`reports`)

| Feature | UI entry | Backend | Permission | Data source | Status | Tests | Defects found | Fix applied | Verification |
|---|---|---|---|---|---|---|---|---|---|
| List and filter reports | Reports section | `list_reports` | `reports` / `moderation` | `reports` | Working | UI-flows | None in this pass | n/a | Tests pass |
| Dismiss (by report id), remove post (by post id) | Row actions with confirmation | `resolve_report`, `delete_post` | `reports` | `reports`, `posts` | Working | UI-flows, RBAC ("already handled" → conflict, unknown outcome refused) | None in this pass | n/a | Tests pass |

### Verifications (`verifications`)

| Feature | UI entry | Backend | Permission | Data source | Status | Tests | Defects found | Fix applied | Verification |
|---|---|---|---|---|---|---|---|---|---|
| Review queue | Verifications section | `list_verification_requests` | `verifications` / `moderation` | `verification_requests` | Working | RBAC (permission paths) | None in this pass | n/a | Tests pass |
| View credential document | "View document" | `credential_url` (5-minute signed URL) | `verifications` | private storage bucket | Requires external verification | none UI-level | None found | n/a | Needs a real Storage object |
| Approve / reject / manual verify | Row actions | `approve_verification`, `reject_verification`, `manual_verify` | `verifications` | `verification_requests`, `profiles` | Partially working | RBAC (permission) | Approval is two writes without a transaction (recorded in `ADMIN_PRODUCT_AUDIT.md`) | Not changed in this pass | Tests pass |

### Business claims (`claims`)

| Feature | UI entry | Backend | Permission | Data source | Status | Tests | Defects found | Fix applied | Verification |
|---|---|---|---|---|---|---|---|---|---|
| Claims queue, approve, reject | Claims section | `list_business_claims`, `approve_claim`, `reject_claim` | `claims` | `business_claims`, `businesses` | Partially working | RBAC (permission) | Approval makes the business visible but does not link the claimant as owner (owner decision open) | None; awaiting owner decision | Tests pass |

### Users (`users`)

| Feature | UI entry | Backend | Permission | Data source | Status | Tests | Defects found | Fix applied | Verification |
|---|---|---|---|---|---|---|---|---|---|
| Search members, profile drawer, posts | Users section | `list_user_profiles`, `get_user_profile`, `get_user_posts` | `users` | `profiles`, `posts` | Working | RBAC | None in this pass | n/a | Tests pass |
| Suspend / unsuspend (Auth ban, 1–365 days) | Profile drawer | `suspend_user`, `unsuspend_user` | `users` | Supabase Auth | Working | RBAC, UI-flows | None in this pass | n/a | Tests pass |
| Delete account | Profile drawer | `delete_user` | `users` | Supabase Auth (profile cascades) | Working | RBAC (refuses own, staff and money-history accounts; fails closed) , UI-flows | None in this pass | n/a | Tests pass |

### Posts (`posts`)

| Feature | UI entry | Backend | Permission | Data source | Status | Tests | Defects found | Fix applied | Verification |
|---|---|---|---|---|---|---|---|---|---|
| Server search, type filter, paging | Posts section | `list_posts` | `posts` / `moderation` | `posts`, `profiles` | Working | API-posts, UI-posts | None | n/a | Tests pass |
| Detail drawer (full text, media, author, reports) | Row click | `get_post_detail` | `posts` / `moderation` | `posts`, `profiles`, `reports` | Working | API-posts, UI-posts | Missing | Added (Stage 2) | Tests pass |
| Edit post (text and supported metadata, keep/remove media, preview) | Drawer → Edit | `update_post` | `posts` | `posts`, `admin_audit_log` | Working | API-posts (whitelist, author immutable, invalid id, stale `updated_at` → 409, audit), UI-posts, `postEdit.test.js` | Missing | Added (Stage 2) | Tests pass |
| Remove post | Drawer / row | `delete_post` (post id) | `posts` or `reports` | `posts` | Working | API-posts, UI-flows | None | Confirmation explains visibility and report effects | Tests pass |

### Stories (`stories`)

| Feature | UI entry | Backend | Permission | Data source | Status | Tests | Defects found | Fix applied | Verification |
|---|---|---|---|---|---|---|---|---|---|
| List with live/expired filter | Stories section | `list_stories` | `stories` | `stories` | Working | UI-content, API-content | None | n/a | Tests pass |
| Create with preview; no story when the upload fails | "New story" | `create_story` | `stories` | `stories`, `story-images` bucket | Working (upload itself: Requires external verification) | API-content, UI-content | Long titles were silently cut | Refused with a message | Tests pass |
| Edit title, body, image (keep/replace/remove), background, end time | "Edit" | `update_story` (platform stories only) | `stories` | `stories`, `admin_audit_log` | Working | API-content (conflict, whitelist, own-bucket images, audit), UI-content, `contentRules.test.js` | Missing | Added (Stage 4) | Tests pass |
| End now / delete with confirmation | Editor / card | `update_story`, `delete_story` | `stories` | `stories` | Working | UI-content, API-content | None | n/a | Tests pass |
| Public story integrity | n/a | migration `carefind_20270311_stories_promotions_hardening.sql` | n/a | RLS on `stories` | Requires external verification | DB-content | A100 (High): anyone can rewrite active stories | Fix prepared, **not applied** (needs owner approval) | PGlite reproduces before/after |

### News (`news`)

| Feature | UI entry | Backend | Permission | Data source | Status | Tests | Defects found | Fix applied | Verification |
|---|---|---|---|---|---|---|---|---|---|
| Submission queue, article editor, SEO, approve/reject/delete, comment moderation, revision history | News section (`NewsTab`, `tabs/news/*`) | `list_news`, `get_news`, `update_news`, `approve_news`, `reject_news`, `delete_news`, `list_news_comments`, `moderate_news_comment` | `news` | `news`, comments, audit (database) | Working | API-news, UI-news | Hand-made refresh control | Shared `RefreshButton` (Stage 4); editorial flow unchanged | Tests pass |

### Live broadcasts (`golive`)

| Feature | UI entry | Backend | Permission | Data source | Status | Tests | Defects found | Fix applied | Verification |
|---|---|---|---|---|---|---|---|---|---|
| Schedule, start, cancel, end shows | Live section | `schedule_show`, `start_live_show`, `start_scheduled_show`, `cancel_scheduled_show`, `end_live_show` | `golive` | `live_shows` | Working (streaming provider: Requires external verification) | RBAC | None in this pass | n/a | Tests pass |
| Control room per show (comments, items, stats) | Show → Control room | `get_live_control`, `post_live_item`, `hide_live_comment` | `golive` | per-show tables, `live-media` bucket | Working | RBAC (reads only the requested show; unavailable ≠ 0; media from `live-media` only) | None in this pass | n/a | Tests pass |
| Guest picker | Schedule form | `list_user_profiles` | `golive` | `profiles` | Working | ACCESS | None | n/a | Tests pass |

### Promotions (`promotions`)

| Feature | UI entry | Backend | Permission | Data source | Status | Tests | Defects found | Fix applied | Verification |
|---|---|---|---|---|---|---|---|---|---|
| List with active/expired (and scheduled) filters | Promotions section | `list_promotions` | `promotions` | `promotions` | Working | UI-content, API-content | None | n/a | Tests pass |
| Create / edit (title, image, link, duration or end, preview) | "New promotion", "Edit" | `create_promotion`, `update_promotion` | `promotions` | `promotions`, `promo-images` bucket, `admin_audit_log` | Working | API-content (link validation, conflict, audit), UI-content | Editing missing | Added (Stage 4) | Tests pass |
| Scheduled start | Editor "Starts" | `update_promotion` with `startsAt` | `promotions` | `promotions.starts_at` | Requires external verification | API-content (503 until the column exists), DB-content | No start column | Migration prepared, **not applied** | PGlite |
| Delete with confirmation | Row | `delete_promotion` | `promotions` | `promotions` | Working | UI-content | None | n/a | Tests pass |

### Businesses (`businesses`)

| Feature | UI entry | Backend | Permission | Data source | Status | Tests | Defects found | Fix applied | Verification |
|---|---|---|---|---|---|---|---|---|---|
| Directory search and filters, business detail | Businesses section | `list_businesses`, `get_business_detail` | `businesses` (list also `orders`, `shop`) | `businesses`, claims, products, reviews | Working | ACCESS | None in this pass | n/a | Tests pass |

### Shop (`shop`)

| Feature | UI entry | Backend | Permission | Data source | Status | Tests | Defects found | Fix applied | Verification |
|---|---|---|---|---|---|---|---|---|---|
| Seller applications (approve/reject with reason) | Shop → Seller applications | `list_ecommerce_applications`, `update_ecommerce_application` | `shop` | `ecommerce_applications` | Working | ACCESS | No refresh control | Shared `RefreshButton` (Stage 5) | Tests pass |
| Listing moderation | Shop → Listings | `list_ecommerce_products_admin`, `moderate_ecommerce_product` | `shop` | `ecommerce_products` | Working | ACCESS | Same | Same | Tests pass |
| Shop overview, reports, product views, pickup stations | none | `get_admin_shop_overview`, `get_shop_reports`, `get_shop_product_views`, `list_pickup_stations_admin` | `shop` | shop tables | Intentionally unavailable | INV (rule exists) | Server actions with no caller in the app (read-only, gated) | Left in place; recommend removal in a follow-up | `grep` finds no caller |

### Orders (`orders`)

| Feature | UI entry | Backend | Permission | Data source | Status | Tests | Defects found | Fix applied | Verification |
|---|---|---|---|---|---|---|---|---|---|
| Filtered, paged order list | Orders section | `list_shop_orders_filtered` | `orders` | `shop_orders` | Working | UI-orders, API-orders | Hand-made refresh control | Shared `RefreshButton` (Stage 5) | Tests pass |
| Order detail and fulfilment status change | Order drawer | `get_shop_order_detail`, `admin_update_shop_order_status` | `orders` | `shop_orders`, `update_shop_order_status` | Working | API-orderdetail, RBAC (forward only, paid only, audited), `orderFulfilment.test.js` | None in this pass | n/a | Tests pass |
| Purchase history, customers, vendor summary, fulfilment list, admin order list | none | `get_customer_purchase_history`, `list_shop_customers`, `get_vendor_order_summary`, `get_fulfilment_orders`, `list_shop_orders_admin` | `orders` | shop tables | Intentionally unavailable | INV | No caller in the app | Left in place; recommend removal | `grep` finds no caller |

### Revenue (`revenue`)

| Feature | UI entry | Backend | Permission | Data source | Status | Tests | Defects found | Fix applied | Verification |
|---|---|---|---|---|---|---|---|---|---|
| Latest transactions | Revenue section | `list_transactions` (latest 50) | `revenue` | `transactions` | Partially working | ACCESS | Shows the latest 50 only (labelled so); the kobo reading of `naira_amount` awaits an owner check | Not changed in this pass | Tests pass |

### Withdrawals (`withdrawals`)

| Feature | UI entry | Backend | Permission | Data source | Status | Tests | Defects found | Fix applied | Verification |
|---|---|---|---|---|---|---|---|---|---|
| Payout list (stored payout, reference, age, failure reason) | Withdrawals section | `list_withdrawal_requests` | `withdrawals` | `withdrawal_requests` | Working | UI-flows | None in this pass | n/a | Tests pass |
| Check with Paystack; refund only when Paystack confirms the payout failed | Row → Check, then Refund | `check_withdrawal`, `reject_withdrawal` (`decideAdminReject` → `settle_withdrawal`) | `withdrawals` | Paystack transfer status, `withdrawal_requests`, wallet | Requires external verification | RBAC, UI-flows (no refund until safe; 409 shown) | None in this pass | No manual approval exists or was added: payouts settle automatically through Paystack | Needs a real Paystack transfer |

### Money checks (`reconciliation`)

| Feature | UI entry | Backend | Permission | Data source | Status | Tests | Defects found | Fix applied | Verification |
|---|---|---|---|---|---|---|---|---|---|
| Findings by status, acknowledge, dismiss with note | Money checks | `admin_list_reconciliation`, `admin_update_reconciliation_finding` | `reconciliation` | `reconciliation_findings` | Working | API-recon, UI-recon | Hand-made refresh control | Shared `RefreshButton` (Stage 5) | Tests pass |
| Run checks now | "Run checks now" | `admin_run_reconciliation` | `reconciliation` | books, payment engines, Paystack | Requires external verification | API-recon | None | n/a | Needs Paystack |

### Search insights (`searches`)

| Feature | UI entry | Backend | Permission | Data source | Status | Tests | Defects found | Fix applied | Verification |
|---|---|---|---|---|---|---|---|---|---|
| Search logs and summaries | Search insights | `list_search_logs` | `searches` | `search_logs` | Working | ACCESS | None in this pass | n/a | Tests pass |

### Teams & roles (`teams`)

| Feature | UI entry | Backend | Permission | Data source | Status | Tests | Defects found | Fix applied | Verification |
|---|---|---|---|---|---|---|---|---|---|
| Staff, teams and roles lists | Teams section | `list_staff`, `list_teams`, `list_admin_roles` | `teams` | `admin_users`, `admin_teams`, `admin_roles` | Working | RBAC, UI-flows | None | n/a | Tests pass |
| Add/edit/deactivate staff, assign roles, create teams, create/edit/delete roles | Teams actions | `create_staff`, `update_staff`, `toggle_staff`, `assign_admin_role`, `create_team`, `create_admin_role`, `update_admin_role`, `delete_admin_role` | `teams` + SA | same, Supabase Auth | Working | RBAC (last super admin, self-changes, double confirmation for super admin, unknown keys dropped), AUTH, UI-flows | None | n/a | Tests pass |

### Audit log (`audit_log`)

| Feature | UI entry | Backend | Permission | Data source | Status | Tests | Defects found | Fix applied | Verification |
|---|---|---|---|---|---|---|---|---|---|
| Server-side filters (area, dates, limit), before/after | Audit log | `list_audit_logs` | `audit_log` | `admin_audit_log` | Working | UI-dash (shared wording), `auditFormat.test.js` | Hand-made refresh; "0 matching actions" while loading | Shared `RefreshButton`, loading subtitle, shared action wording (`lib/auditFormat.js`) | Tests pass |

### Email templates (`email_templates`)

| Feature | UI entry | Backend | Permission | Data source | Status | Tests | Defects found | Fix applied | Verification |
|---|---|---|---|---|---|---|---|---|---|
| List custom templates | Email templates | `/api/email-templates` `list` | `email_templates` | `email_templates` | Working | API-email, UI-email | A failed load showed "No email templates yet"; raw DB errors returned | Error with Retry; generic message | Tests pass |
| Create / edit / turn on-off | New, Edit, toggle | `create`, `get`, `update` | `email_templates` | `email_templates`, `admin_audit_log` | Working | API-email (whitelist, ids, stale → 409, no false success, audit), UI-email, `emailTemplateRules.test.js` | **Edit was broken**: it opened with an empty body and no variables and overwrote the real body on save; no audit; no stale check | Edit loads the full template; saves against `expectedUpdatedAt`; audited (A102) | Tests pass |
| Delete with confirmation | Delete | `delete` | `email_templates` | `email_templates` | Working | API-email | Returned success for a missing template | 404; audited | Tests pass |
| Preview (custom and system) | Preview | `preview`, `preview_system` | `email_templates` | renderer in `@care-ecosystem/shared-email` | Working | API-email, UI-email | **Preview ran template HTML unsandboxed in the admin origin** (A102, High); preview of an existing template ignored the draft; callers could inject data into system previews | `sandbox=""`; draft previewed; system previews use their own samples only | Tests pass |
| Send test email | Send test | `send_test`, `send_test_system` | `email_templates` | Resend | Requires external verification | API-email (recipient validation, 502 on failure, audit) | Failed sends returned 200; any address, no audit | Validated, audited, 502 on failure; restricting to the sender's own address is an open owner decision | Needs Resend |

### Feed ranking (`feed_ranking`)

| Feature | UI entry | Backend | Permission | Data source | Status | Tests | Defects found | Fix applied | Verification |
|---|---|---|---|---|---|---|---|---|---|
| Effective weights, diversity, pools (engine names only) | Feed ranking | `get_feed_ranking` | `feed_ranking` | `feed_ranking_config`, `feed_candidate_pools`, versions | Working | API-feed, UI-feed, `feedRankingRules.test.js` (engine behaviour) | Old screen edited keys the engine never reads (A99) | Rebuilt on engine keys; legacy keys flagged | Tests pass |
| Save (validated, atomic, versioned, reason, stale check) | Save bar → reason dialog | `save_feed_ranking` → `admin_save_feed_ranking` | `feed_ranking` (database re-checks `admin_has_permission`) | same + `feed_ranking_config_versions`, `admin_audit_log` | Requires external verification | API-feed, DB-feed (permission, atomicity, rollback on audit failure), UI-feed | Old RPCs checked `profiles.is_admin` (0 holders): nobody could save; partial saves possible | One transaction per save; screen is read-only with a notice until the migration is applied | Migration `carefind_20270310_feed_ranking_admin.sql` **not applied** |
| Restore a previous version | History → Restore | `restore_feed_ranking` | `feed_ranking` | versions | Requires external verification | API-feed, DB-feed, UI-feed | No history | Added | Same migration |
| Experiments: run/stop, rollout, stats, status | Experiments panel | `update_distribution_experiment`, `get_distribution_experiment_stats` | `feed_ranking` | `distribution_experiments`, events | Requires external verification | API-feed, DB-feed, UI-feed | Stats always failed silently (wrong parameter name); unknown keys created experiments | Existing experiments only; stats errors shown; confirmation before starting or widening | Same migration |

## 3. Browser check

Playwright (Chromium) against a production build, with Supabase and the admin APIs answered by the test script, so it
checks layout and behaviour, not live data. All 22 sections at 375, 390, 768, 1024, 1440 and 1920 px (132 page loads):
no horizontal page overflow outside scrollable tables, a page heading present, no page errors. Screens were also
reviewed by eye at 375, 768 and 1440 px for the dashboard, posts, feed ranking, email templates, orders, promotions,
teams and withdrawals.

Found and fixed during the check: email-template cards overlapped their buttons at 375 px; a section that throws took
down the whole console; Feed ranking rendered a blank page when the server's answer lacked its `data` field.

## 4. Tests that need a real environment

| Area | What cannot be proved by the automated tests | How to verify |
|---|---|---|
| Feed ranking save, restore, experiments | The live database functions until `carefind_20270310_feed_ranking_admin.sql` is applied | Apply to a Supabase branch, sign in as a role with `feed_ranking`, save, restore, toggle an experiment |
| Story integrity, promotion scheduling | Live RLS until `carefind_20270311_stories_promotions_hardening.sql` is applied | Apply to a branch; as anon, an UPDATE on `stories` must fail; `increment_story_view` must still count |
| Withdrawals check/refund, Run checks now | Paystack transfer status | A test-mode transfer in each state (pending, success, failed, reversed) |
| Uploads (stories, promotions, live media) | Supabase Storage policies and real files | Upload from the admin console against a branch |
| Credential documents | Signed URLs on the private bucket | Open a document from a pending verification |
| Test emails | Resend delivery | Send a test to a mailbox you control |
| Live broadcasts | Streaming provider | Start and end a show |

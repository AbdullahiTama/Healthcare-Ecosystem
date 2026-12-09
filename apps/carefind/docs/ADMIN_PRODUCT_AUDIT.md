# CareFind Admin: Product and Engineering Audit

- **Date:** 2026-12-08
- **Branch:** `fix/carefind-admin-security-ux` (started at `main` `47cb07b`; the remote branch already pointed at that commit, so no earlier work was on it)
- **Scope:** `apps/carefind/src/modules/admin`, `apps/carefind/api/_handlers/admin-auth.js`, `api/_lib/requireAdmin.js`,
  `api/_handlers/email-templates.js`, the admin hooks in `src/hooks/queries.js`, and the live tables, policies and functions they use.
- **Evidence:** the code at `47cb07b`, plus read-only SQL against the live project `szdybxmgmhndoytqanfb`. Live facts are
  marked *(live)*. Nothing was written to the database.
- **Related:** the approved console design `docs/superpowers/specs/2026-10-05-carefind-admin-console-design.md`. This audit
  follows its information architecture where it still fits.

## 0. Repository and branch state

| Fact | Evidence | Consequence |
|---|---|---|
| `origin/fix/carefind-admin-security-ux` = `origin/main` = `47cb07b` | `git rev-parse` | No earlier work on the branch to keep. The work branches from `main`. |
| `feat/carefind-admin-phase1` … `phase5b` (Oct 2026) implement the routed console from the spec | `git log origin/main..origin/feat/carefind-admin-phase5b` lists 1,054 commits | They share no history with today's `main` (`git merge-base` finds no common ancestor; `main` was re-rooted). None of that work is on `main`. Merging them would undo two months of `main` (News phases 2–6, shop and finance fixes). **Not merged.** Their ideas (settled sources, one navigation registry, server-side staff checks) are reused here where they still apply. |
| Live usage *(live)* | 2 admin users (both `super_admin`), 0 teams, 101 profiles, 39 businesses (33 visible), 83 posts, 0 reports, 3 verification requests (0 pending), 5 claims (1 pending), 17 withdrawals (1 processing, 2 reserved), 13 open reconciliation findings, 55 shop orders, 3 pending news stories, 744 search logs, 1 task with 2 submissions | Restricted roles are not in use yet, so tightening permissions affects no live account today. |

## 1. Architecture as found

- `AdminPanel.jsx` (866 lines, about 80 `useState` calls) owns every screen's state and passes 20–40 props to each tab.
  The active tab is `useState('overview')`: a refresh always returns to the dashboard and no screen can be linked.
- `useAdminData` (in `src/hooks/queries.js`) loads 15 sources in one batch every 30 s. Each source ends in
  `.catch(() => [])`, so **a failed load is shown as an empty list or as 0**.
- Several screens read tables **directly from the browser** with the admin's own Supabase session (`transport.query`):
  businesses, stories, promotions, tasks, live shows and items, product reviews. RLS applies to those reads, and the admin's
  Auth user is not a platform admin, so the reads return **only what any member of the public can see** *(live policies)*.
  For example, hidden businesses never reach the Businesses screen, so its "Unclaimed" filter can never show anything.
- The API is one serverless handler, `admin-auth.js` (1,896 lines, 83 actions). `requireAdmin` checks the bearer token
  and requires an active `admin_users` row.

## 2. Security findings (Phase B priority)

| # | Severity | Finding | Evidence |
|---|---|---|---|
| S1 | **High** | **There are no per-action permissions on the server.** Apart from the News actions and a few super-admin checks, every action only needs an active admin session. A `support_agent` can call `reject_withdrawal`, `delete_user`, `credential_url` (identity documents), `admin_run_reconciliation` or `list_transactions` directly. | `admin-auth.js`: each action calls `verifyToken`, which returns any admin. |
| S2 | **High** | **The client fails open.** The sidebar shows an item unless its key is explicitly `false` (`permissions[item.key] !== false`). The panel renders any tab without checking. The command palette applies the same rule. | `AdminSidebar.jsx`, `AdminPanel.jsx`, `CommandPalette.jsx` |
| S3 | **High** | **A failed permission lookup returns `{}` with 200.** `verify` swallows an RPC error, and combined with S2 every section is then shown. | `admin-auth.js` `verify`: `try { … } catch {}` |
| S4 | **High** | **Custom role permissions are never effective.** `create_admin_role` and `update_admin_role` write `admin_roles.carefind_tabs`, but `get_admin_permissions` reads `admin_role_permissions.permissions`. A custom role therefore gets `{}`, which S2 turns into full visibility. | Live function definition; handler lines 1494–1523 |
| S5 | Medium | Role management is open to misuse: anyone can be given any role id with no check that it exists; the last super admin can be demoted or deactivated; an admin can demote or deactivate themselves; system roles can be edited directly over the API; a role with staff can be deleted (`ON DELETE SET NULL` silently strips their access). | `assign_admin_role`, `toggle_staff`, `update_admin_role`, `delete_admin_role` |
| S6 | Medium | Audit entries are written **by the browser** through `log_audit_action`, after the fact and best-effort. Any admin can therefore write arbitrary audit rows, and a failed audit is silently lost. | `AdminPanel.logAuditAction`, `ModerationQueue.logAudit` |
| S7 | Medium | Approving a verification trusts the browser's `userId` and `profession`. Approving a claim trusts the browser's `businessId`. Neither checks that the request is still pending. | `approve_verification`, `approve_claim` |
| S8 | Medium | `bulk_action` approves a verification by writing `profiles.is_verified` with the **verification request id** as the profile id. Unsupported target and action pairs are reported as successes and audited. No UI calls this action. | handler lines 1610–1667 |
| S9 | Low | Email-template actions need any admin session, with no permission check. | `email-templates.js` |
| S10 | Low | The permission set is cached in `localStorage` (`admin_permissions`) and the notification count reads the role from `localStorage`. | `AdminPanel.jsx`, `queries.js adminRole()` |

## 3. Feature inventory and classification

**Legend.** A = core, retain. B = useful, retain and improve. C = redundant, consolidate. D = unnecessary, remove.

| Screen (key) | Purpose | Backend | Defects found | Class | Decision |
|---|---|---|---|---|---|
| Dashboard (`overview`): `HealthPulse` + `DashboardTab` + `OverviewTab` stacked | Operational overview | Mixed: batch plus browser reads | Three dashboards on one page showing the same KPIs. `stats.users` is always 0, so the header uses the first 100 profiles. "Revenue today" and "Open disputes" duplicate other cards. Failures are shown as 0. "Pending items" counts withdrawals by a status (`pending`) that withdrawals never have. | C | **Merge into one dashboard** fed by one server summary that reports each metric's failure on its own. Every card opens its module. |
| Alerts (`notifications`) | List of pending items | Built from the batch | Duplicates the dashboard. The count is computed from the role name in `localStorage`. The withdrawal and task filters can never match. | C | **Merge** into the dashboard's "Needs attention" list and a bell in the top bar that shows the count. |
| Moderation queue (`moderation`) | One queue across reports, flagged posts and verifications | Single actions in a loop | **A report item's id is its post id**, so "Resolve" updates no report row and still reports success. Reports and posts can collide in the selection. "Reject" on a report does the same as "Approve". Audit entries are written by the browser. Bulk delete has no confirmation. | B | Retain. Fix the ids, use distinct outcomes ("Dismiss report" and "Remove post"), confirm destructive actions, audit on the server. |
| Reports (`reports`) | Reported posts | `list_reports`, `resolve_report`, `delete_post` | The list is capped at 30 with no indication. **Users cannot file reports at all**: `postRepository.reportPost` (used by Feed and the post modal) inserts `entity_type`, `entity_id`, `user_id` and `description`, but the live `reports` table has `reporter_id`, `post_id` and `reason`. Every report from the feed fails. *(live: 0 reports ever)* | A | Retain. Fix the user-side insert. Add pending and resolved filters. |
| Verifications (`verifications`) | Professional credential review | `list_verification_requests`, approve, reject, `credential_url` (5-minute signed URL) | S7. Approval writes the request and then the profile (no transaction; a failure in between leaves the request approved and the profile unverified). Audit comes from the browser. | A | Retain. The server derives the user and profession, checks the request is pending, updates the profile first and then the request, and audits. |
| Business claims (`claims`) | Claim review | approve and reject | S7. Approval only sets `businesses.visible_on_carefind`; it does not link the claimant to the business (owner decision, recorded in §8). | A | Retain. The server derives the business and checks the claim is pending. |
| Users (`users`) | Find and act on accounts | list, profile, posts, suspend, delete, manual verify | **Suspend always fails**: it writes `profiles.suspended_until`, a column that does not exist *(live)*. It also strips `is_verified`. **Delete removes only the profile**: the Auth identity survives, wallets, transactions and withdrawals remain, and the user can still sign in. The self-delete guard compares a profile id with `admin_users.id`, so it never matches. Search covers only the newest 100 users, and the header calls that number the total. | A | Retain. Suspend uses Supabase Auth bans, with an unsuspend. Deletion deprovisions the Auth identity and is **refused** for staff accounts, the admin's own account, and any account with money history (wallet balance, transactions, withdrawals or shop orders); those accounts must be suspended instead. Server search and paging with the real total. Account activity (last sign-in, ban, email) from Auth. |
| Posts (`posts`) | Find and remove posts | `list_posts`, `delete_post` | Only the first 50 posts can be searched (client filter over a fixed batch). | A | Retain. Server search, filters and paging. |
| Stories (`stories`) | Platform stories (24 h) | create and delete through the server; the list is read in the browser | An upload failure is ignored: the story is published without its image. No file type or size check. | B | Retain. Validate the file, stop when an upload fails, list through the server. |
| News (`news`) | Editorial review | Complete (Phase 2–6 work, permission-gated, audited in the database) | None new | A | Retain unchanged. |
| Go Live (`golive`) | Platform live shows and control room | Server writes; browser reads | **One control-room state is shared by every show**: opening show B shows A's comments until it reloads. A failed read is shown as an empty room. Failed image or trailer uploads are ignored and the action continues. Guests can only be picked from the newest 100 users. | B | Retain. Control-room state is kept per show id, read through the server, and failures are shown. Uploads are validated and stop on failure. |
| Promotions (`promotions`) | Banner promotions | create and delete through the server; the list is read in the browser | Same upload problem as Stories. | B | Retain with the same fixes. |
| Businesses (`businesses`), shown in the sidebar as "Companies" | Directory oversight | **Browser read under RLS** | Hidden businesses are invisible (S-level data defect). The State and City filter matches the text against `state` OR `city`, so the two cannot be combined. Search covers name only and runs over the first 100. "Claimed" is actually `visible_on_carefind`. Deleted businesses are not excluded. Reviews and products are read in the browser. | A | Retain. Server list with separate state and city filters, a name or city search, a visibility filter, paging and a count. Details read through the server. Labels say "Visible" or "Hidden". |
| Shop (`shop`) | E-commerce applications and listings | Server | Errors are swallowed into empty lists. | A | Retain with honest errors. |
| Orders (`orders`) | Order oversight | Server, filtered and paged, honest errors | Read-only: order detail and status changes exist only in the unreachable `AdminShop.jsx`. | A | Retain. Add an order drawer with the detail and the status change (DB-enforced transitions, `update_shop_order_status`). |
| `AdminShop.jsx` (1,279 lines) | Older shop console | Server | **Imported nowhere.** It duplicates Shop and Orders. | D | **Remove.** Its order detail and status change move into Orders. |
| Revenue (`revenue`) | Transactions | `list_transactions` (latest 50) | Presented as totals although it covers only the latest 50. The unit of `naira_amount` cannot be confirmed: live top-ups range from 950 to 1,000,000 for 1–50 coins. | B | Retain. Labelled "latest 50 transactions". The `/100` (kobo) reading is kept unchanged (§8, owner check). |
| Withdrawals (`withdrawals`) | Automated Paystack payouts | `reject_withdrawal` asks Paystack first (`decideAdminReject`) and refunds through `settle_withdrawal` | **The amount shown is `coins × 200`, not the stored payout.** Live rows: 10 coins shows ₦2,000 where `payout_kobo` is ₦1,600. Reject runs with no confirmation. No reference, failure reason or age is shown. | A | Retain the engine unchanged. Show `payout_kobo` (or coins when it is not set), the reference, the failure reason and stuck state. Confirm before reject. The server check that blocks a reject while Paystack is still paying is kept. |
| Money checks (`reconciliation`) | Reconciliation findings | Server | Gated only by an admin session (S1). | A | Retain. Gated by `reconciliation`. |
| Teams & Staff (`teams`) | Staff, teams, roles | Server | `list_staff` omits `team_id` and `role_id`, so no team ever shows members. `toggle_staff` ignores update errors and has no UI. No UI changes a staff member's role or team. Creating staff with a custom role stores the name without a `role_id` (no access). S4 and S5. Team creation is offered to non-super admins, who are then refused. | A | Retain. Rebuilt on the fixed actions: staff table with team and role, activate and deactivate with confirmation, role assignment by id, a role editor that writes the store the database reads. |
| Audit log (`audit_log`) | Admin trail | `list_audit_logs` | None blocking | A | Retain, gated. |
| Email templates (`email_templates`) | Transactional email copy | `email-templates.js` | S9 | B | Retain. Gated by `email_templates` on the server. |
| Search insights (`searches`) | What people search for and do not find (744 rows) | `list_search_logs` | Errors are swallowed into an empty list. | B | Retain. Honest errors. |
| Feed ranking + experiments (shown inside the Overview) | Feed weights and rollout switches | DB RPCs that check `profiles.is_admin` | They sit at the bottom of the dashboard. | B | Retain. Moved to their own screen under Administration (key `feed_ranking`). |
| Errors (`errors`) | Client errors | **None.** It calls `list_errors` and `resolve_error`, which the API does not implement (every load answers "Unknown action"), and no errors table exists | Placeholder | D | **Remove.** Sentry already collects client errors (`@sentry/react`). |
| Tasks (`tasks`) | Sponsored tasks for professionals | `create_task`; the list is read in the browser; submissions are listed but cannot be reviewed | Professionals cannot see open tasks: the `tasks` SELECT policy allows only `is_platform_admin()` *(live)*. There is no approval, payout or close path for the advertised compensation. The admin list is read under the same policy (empty). 1 task and 2 submissions *(live)*. | D | **Remove from the admin.** Approving submissions without a payout path would mislead. Tables and data are untouched. Re-introducing it needs an owner decision on payment (§8). |
| Drug Intel (`drugs`) | Reviews for a searched product | Browser reads | Shows only the first matching product, offers no action, and there are 6 product reviews in total *(live)*. It duplicates product pages. | D | **Remove.** |
| AI Copilot (`AdminAiCopilot.jsx`, `adminAiQuery.js`, `analyze_sentiment`, `get_recommendations`, `log_copilot_feedback`) | "AI" suggestions | Regex word lists and hard-coded rules on the server | It is not AI: keyword matching, including a list of slurs used as match terms. It writes noise into the audit log. Its "recommendations" are derived from a history the browser supplies. A floating button overlaps content on phones. | D | **Remove** the UI, the actions and the word lists. |
| Unused code | n/a | n/a | `commandRegistry.js`, `stores/adminMetaStore.js`, `stores/usersStore.js`, `stores/postsStore.js` (imported nowhere); `adminRepository` in `repositories/index.js` (calls actions that do not exist: `list_users`, `get_audit_logs`); `commerceRepository.approveWithdrawal` and `getShopOrders`; actions with no caller: `bulk_action`, `approve_withdrawal`, `get_admin_permissions`, `log_audit_action` (replaced by server audit) | n/a | D | **Remove.** |

## 4. API action inventory (after this change)

Every action is listed in one map, `ADMIN_ACTIONS` in `src/modules/admin/lib/adminAccess.js` (kept in step with the handler by
`api/_handlers/admin-auth.inventory.test.js`), which the server enforces
(`api/_lib/adminAuthorization.js`) and the client reads. An action that is not in the map is refused before any database
read. `superAdmin` actions also need the `super_admin` role.

| Permission | Actions | UI consumer |
|---|---|---|
| session only | `verify`, `logout` | Login, shell |
| any section | `get_dashboard_summary` (each metric, including the 7-day counts, is included only if the admin holds that metric's own section) | Dashboard, top-bar bell |
| `users` | `list_user_profiles`¹, `get_user_profile`², `get_user_posts`, `suspend_user`, `unsuspend_user`, `delete_user` | Users |
| `verifications` | `list_verification_requests`³, `approve_verification`, `reject_verification`, `credential_url`, `manual_verify` | Verifications, Users, Moderation queue |
| `claims` | `list_business_claims`, `approve_claim`, `reject_claim` | Claims |
| `reports` | `list_reports`³, `resolve_report` (outcome `dismissed` or `content_removed`) | Reports, Moderation queue |
| `posts` | `list_posts`³, `get_post_detail`³, `update_post`, `delete_post` (also allowed with `reports`) | Posts, Reports, Moderation queue |
| `stories` | `list_stories`, `create_story`, `update_story`, `delete_story` | Stories |
| `news` | `list_news`, `get_news`, `update_news`, `approve_news`, `reject_news`, `delete_news`, `list_news_comments`, `moderate_news_comment` | News |
| `golive` | `list_live_shows`, `get_live_control`, `schedule_show`, `start_live_show`, `start_scheduled_show`, `cancel_scheduled_show`, `end_live_show`, `post_live_item`, `hide_live_comment` | Live broadcasts |
| `promotions` | `list_promotions`, `create_promotion`, `update_promotion`, `delete_promotion` | Promotions |
| `businesses` | `list_businesses`⁴, `get_business_detail` | Businesses, Orders (vendor filter) |
| `shop` | `list_ecommerce_applications`, `update_ecommerce_application`, `list_ecommerce_products_admin`, `moderate_ecommerce_product`, `get_admin_shop_overview`, `get_shop_reports`, `get_shop_product_views`, `list_pickup_stations_admin` | Shop |
| `orders` | `list_shop_orders_filtered`, `list_shop_orders_admin`, `get_shop_order_detail`, `admin_update_shop_order_status`, `get_customer_purchase_history`, `list_shop_customers`, `get_vendor_order_summary`, `get_fulfilment_orders` | Orders |
| `revenue` | `list_transactions` | Revenue |
| `withdrawals` | `list_withdrawal_requests`, `check_withdrawal`, `reject_withdrawal` | Withdrawals |
| `reconciliation` | `admin_list_reconciliation`, `admin_update_reconciliation_finding`, `admin_run_reconciliation` | Money checks |
| `searches` | `list_search_logs` | Search insights |
| `audit_log` | `list_audit_logs` | Audit log, dashboard recent activity |
| `feed_ranking` | `get_feed_ranking`, `save_feed_ranking`, `restore_feed_ranking`, `update_distribution_experiment`, `get_distribution_experiment_stats` (the database functions re-check `feed_ranking` themselves) | Feed ranking |
| `teams` | `list_staff`, `list_teams`, `list_admin_roles`; **super admin:** `create_staff`, `toggle_staff`, `update_staff`, `create_team`, `create_admin_role`, `update_admin_role`, `delete_admin_role`, `assign_admin_role` | Teams & roles |
| `email_templates` | every action of `email-templates.js` | Email templates |

¹ Also allowed with `golive` (guest picker). ² Also allowed with `posts` (author of a post). ³ Also allowed with
`moderation` (the combined queue). ⁴ Also allowed with `orders` and `shop` (vendor names).

**Removed actions:** `analyze_sentiment`, `get_recommendations`, `log_copilot_feedback`, `log_audit_action`,
`bulk_action`, `approve_withdrawal`, `get_admin_permissions`, `create_task`, `list_task_submissions`.

**Request validation:** ids are checked as UUIDs before they reach a query; statuses and outcomes come from allow-lists;
suspension length is limited to 1–365 days; role permission maps are reduced to known keys with the value `true`.

**Audit:** sensitive mutations write `admin_audit_log` on the server, with the actor taken from the verified session.

## 5. Permission model (after this change)

```
Supabase Auth user ──(admin_users.auth_user_id, is_active)──► admin identity      requireAdmin (401/403)
admin identity.role = 'super_admin' ──────────────────────────► every key true    explicit full access
otherwise get_admin_permissions(admin.id) ──► admin_role_permissions.permissions  role_id → custom or system role
                     │ RPC error, null, array or non-object ──► 500, nothing allowed (fail closed)
                     ▼
normalise: only known keys with the value === true ───────────► effective permissions
action ──ADMIN_ACTIONS──► required key(s) [+ superAdmin] ─────► allowed or 403, checked before any read or write
```

- A missing key means **no**. New keys (`moderation`, `orders`, `reconciliation`, `audit_log`, `email_templates`,
  `feed_ranking`) are not granted to any existing restricted role. Only super admins hold them until a super admin
  grants them in the role editor. *(Live impact: none; both admins are super admins.)*
- The client renders only sections whose key is `true` in the server's `verify` answer, held in memory. If `verify`
  cannot load permissions, the panel shows an error with Retry and Sign out and no navigation.
- Super-admin protections: the last active super admin cannot be demoted or deactivated; an admin cannot change their own
  role or deactivate themselves; `super_admin` is granted only by `assign_admin_role` with an explicit confirmation flag,
  never through the staff form; system roles cannot be edited or deleted; a role that still has staff cannot be deleted.

## 6. Navigation (after this change)

| Group | Items (permission key) |
|---|---|
| Overview | Dashboard (`overview`) |
| Trust & Safety | Moderation queue (`moderation`), Reports (`reports`), Verifications (`verifications`), Business claims (`claims`), Users (`users`) |
| Content | Posts (`posts`), Stories (`stories`), News (`news`), Live broadcasts (`golive`), Promotions (`promotions`) |
| Business & Commerce | Businesses (`businesses`), Shop (`shop`), Orders (`orders`) |
| Finance | Revenue (`revenue`), Withdrawals (`withdrawals`), Money checks (`reconciliation`) |
| Insights | Search insights (`searches`) |
| Administration | Teams & roles (`teams`), Audit log (`audit_log`), Email templates (`email_templates`), Feed ranking (`feed_ranking`) |

One registry, `src/modules/admin/navigation.js`, feeds the sidebar, the command palette and the role editor. The active
section is kept in the URL (`/admin-panel?section=users`), so a view survives a refresh and can be linked. A section the
admin may not open shows a "no access" state, and a group with no permitted item is hidden.

## 7. Implementation sequence

1. **Security foundation:** shared action map and keys; server authorisation (fail closed, deny unknown actions);
   `verify` returns errors honestly; role and staff fixes; server audit; tests for each role case.
2. **Shell and navigation:** registry, sidebar (collapsible, mobile drawer with Escape and focus return, `aria-current`),
   top bar (title, attention bell, profile, sign out), wide content area, URL-kept section, palette parity.
3. **Data honesty:** per-source queries that report their own failure; dashboard summary from the server.
4. **Workflows:** users, verifications, claims, moderation, businesses, teams, live, uploads, withdrawals, orders, and the
   user-side report insert.
5. **Pruning:** the removals in §3.
6. **QA:** unit and API tests, full suite, lint, build, browser check at 375, 390, 768, 1024, 1440 and 1920 px.

## 8. Risks, dependencies and owner decisions

| Item | Risk | Handling |
|---|---|---|
| Account deletion | Cascading delete of an Auth user removes wallets, transactions, withdrawals and orders (`ON DELETE CASCADE` on `auth.users`, *live*). | Deletion is refused when money history exists; suspension is offered instead. A retention policy for financial records is an **owner decision**. |
| Suspension by Auth ban | A ban stops sign-in and token refresh; an access token already issued stays valid until it expires (at most 1 h). | Documented. No schema change needed. |
| Revenue units | `transactions.naira_amount` mixes magnitudes *(live)*. | Display unchanged; **owner check** of the unit in the top-up handler. |
| Claim approval | Approval makes the business visible but does not grant the claimant ownership. | Behaviour kept; **owner decision** whether approval should link the claimant. |
| Sponsored Tasks | Professionals cannot read open tasks (RLS), and there is no payout path. | Removed from the admin; data kept; **owner decision** to rebuild with payment. |
| Shared `admin_roles` | The table also holds CareHub roles (`admin`, `viewer`, with CareHub `permissions`). | CareFind writes only `admin_role_permissions` and `carefind_tabs`, never `admin_roles.permissions`. |
| Database migrations | The admin work itself needs none. One storage-hardening migration was written (next row). | Applied 2026-12-08 with owner approval; nothing else was written to the live database. |
| Public media buckets *(live)* | `story-images`, `promo-images` and `live-media` accept INSERT from the `public` role, which includes signed-out visitors; `story-images` and `promo-images` have no size or type limit. Anyone with the public anon key can upload files to CareFind's storage. | Migration `supabase/migrations/carefind_20270309_media_bucket_upload_hardening.sql`, **applied 2026-12-08** with owner approval and probed: uploads need a signed-in user; `story-images` takes images only (no SVG) up to 25 MB, wide enough for phone photos because the member story upload ignores upload errors (CODE_AUDIT A98); `promo-images` images up to 10 MB; `live-media` image, video and audio up to 100 MB. |
| Order refunds and cancellations | The admin Orders drawer moves only fulfilment states (`update_shop_order_status`, transitions enforced in the database). Payment, refund, cancellation and dispute states belong to the payment flows and are not settable from the admin. | Kept as is. **Owner decision** whether admins need a refund or cancel action, which would have to go through the payment provider, not a status change. |
| Feed ranking permission | The feed-ranking and experiment RPCs checked `profiles.is_admin`, not the admin console's `feed_ranking` permission (0 profiles hold it, so nobody could save), and the screen edited weight and pool names the feed engine never reads. | **Resolved in code 2026-12-08** (CODE_AUDIT A99): the screen edits the engine's real weights, diversity and pools through `/api/admin-auth` with the `feed_ranking` permission; service-role database functions re-check the role, validate, save atomically, keep a restorable version history and audit. The old RPCs lose member EXECUTE. Migration `carefind_20270310_feed_ranking_admin` **applied 2026-12-09** with the owner's approval and probed on the live database. |
| Production | CareFind production deploys were frozen at 2026-10-21 (CODE_AUDIT A48). | Deploys resumed; this work went to production on 2026-12-09 (`a08d4b5a`). |

## 9. Outcome

Implemented on `fix/carefind-admin-security-ux` (2026-12-08) and fast-forwarded into `main`. Deployed to CareFind production 2026-12-09 (`a08d4b5a`). Live
database changes, each applied with owner approval: the media-bucket migration in §8, and on 2026-12-09
`carefind_20270311_stories_promotions_hardening` (A100, A101) and `carefind_20270310_feed_ranking_admin` (A99).

### 9.1 Security

- **Server (S1, S3, S4, S5, S7, S8, S9):** every action is checked against `ADMIN_ACTIONS` before any read
  (`api/_lib/adminAuthorization.js`); unknown actions are refused; a failed permission lookup is a 500 with nothing
  allowed; role and staff changes are super-admin only, with the protections in §5; verification and claim approvals
  derive their subject on the server and require a pending request; `bulk_action` and the other actions in §4 are gone;
  email-template endpoints need `email_templates`.
- **Client (S2, S10):** sections, the sidebar, the command palette and the dashboard cards show only keys that are `true`
  in the server's `verify` answer, kept in memory (`AdminContext`). A section opened by URL without permission shows a
  "no access" state. Nothing about the admin is stored in the browser any more: `admin_user`, `admin_permissions` and the
  old base64 `admin_token` are removed on sign-in and on load, and `Login.jsx` no longer writes them.
- **Audit (S6):** sensitive mutations are audited by the server; the browser no longer writes audit rows.
- **Database errors are no longer sent to the browser.** 23 handlers returned the raw database message (constraint
  names, column names) with a 400. They now log the action, code and message on the server and answer a generic 500.
  A duplicate staff email answers 409 "An account with that email already exists." The withdrawal settlement path was
  left unchanged on purpose (financial path).
- **Uploaded media:** URLs saved by stories, promotions, show trailers and live posts must point at the expected public
  bucket of this project (`isOwnMediaUrl`); a URL to another bucket, another host or containing `..` is refused before
  any write. Files are type- and size-checked in the browser and named `<prefix>-<uuid>.<ext>` (never the original file
  name); a failed upload stops the action and says nothing was saved.
- **CSV exports** prefix cells that start with `=`, `+`, `-`, `@`, tab or carriage return, so a spreadsheet does not run
  them as formulas.
- **Withdrawals:** no approve and no manual workflow. A refund is offered only after "Check payout" has asked Paystack and
  the server's existing check (`decideAdminReject`) allows it; a payout still completing cannot be refunded, and a 409
  from that check is shown to the admin.

### 9.2 Product

- One dashboard from `get_dashboard_summary`: each metric is shown, or marked **Unavailable** when its source failed;
  never 0 on failure. Cards open their section only if the admin may open it. The top-bar bell says when some counts are
  unavailable.
- Shell: collapsible sidebar grouped as in §6, phone drawer, breadcrumb top bar, command palette with the same
  permissions, section kept in the URL, focus moved to the section after navigation. All controls are at least 44 px tall.
- Each section is its own module under `src/modules/admin/sections/` with loading, error (with Retry) and empty states,
  confirmations that state the consequence, and server paging where lists can grow (users, posts, businesses).
- Workflow fixes: the feed's **Report post** now inserts the columns the `reports` table has (members could not report
  anything before); moderation items carry real report and verification ids (grouped by post), with "Keep post" and
  "Remove post" outcomes; suspension uses Auth bans with an unsuspend; deletion is refused for staff, oneself and accounts
  with money history; verification approval lets the reviewer correct the profession; businesses filter by state and city
  independently and show hidden ones; Go Live keeps each show's control room separate; Teams edits roles in the store the
  database reads; Withdrawals shows the stored payout, not `coins × 200`.
- Shared `Modal` (design system, used by both apps): Escape now closes only the top modal when two are open, and each
  modal has its own title id.

### 9.3 Removed

The Errors, Tasks, Drug Intel and Alerts screens, the AI Copilot and its word lists, `HealthPulse`, the three stacked
dashboards, `AdminShop.jsx`, the old tab components replaced by sections, the stores, `commandRegistry.js`, the unused
admin repositories and hooks, `BulkActionBar`, `RowActions` and `useRealtimeChannel`. Each was checked for importers
before removal, and a final search finds no file in `src/modules/admin` that nothing imports. Tables and data are
untouched.

### 9.4 Verification

| Check | Result |
|---|---|
| CareFind full suite (`npx vitest run`) | 341 files passed, 10 skipped; 4,654 tests passed, 72 skipped, 0 failed |
| Admin and account tests after the final UI edits | 26 files, 345 tests, all passed |
| Admin API tests (part of the full suite) | 53 files, 624 tests, all passed, including RBAC, media-bucket and database-error cases |
| CareHub tests that render `Modal` or `ConfirmDialog` | 10 files, 81 tests, all passed |
| `npm run lint` (CareFind) | 0 errors; 296 warnings, none in the admin module or the files changed here |
| `npm run lint:undef` | clean |
| `npx vite build` | passes |
| Browser check (Playwright, Chromium) | Dashboard, Moderation queue, Reports, Users, Withdrawals and Teams at 375, 390, 768, 1024, 1440 and 1920 px: no page errors, no console errors, no horizontal page overflow, no control under 44 px except the shared skip link (38 px, shown only on keyboard focus). It found and this change fixes a white wordmark on the white sidebar, 36 px sidebar group headers, a focus outline drawn around the whole section after navigation, and card hints that read "Open Users". |

**Not verified:** the browser check ran against the real app with Supabase and `/api/admin-auth` replaced by fixtures in
the test script, so it shows layout and behaviour, not live data. No live admin session was used, and no upload was sent
to real storage. Screen-reader output was not checked with a screen reader; the accessibility names and roles are covered
by the component tests.

### 9.5 Owner decisions still open

See §8: account deletion and financial retention, the unit of `transactions.naira_amount`, whether claim approval should
grant ownership, Sponsored Tasks, and an admin refund or cancel action for orders. Applied 2026-12-09:
`carefind_20270311_stories_promotions_hardening` (A100, A101) and `carefind_20270310_feed_ranking_admin` (A99); a role
other than super_admin needs `feed_ranking` granted in Teams & Roles before it can change the feed. Also open: whether email test sends should be limited to the sending admin's own address (A102), and removing nine
read-only shop and order actions that nothing calls (listed in `ADMIN_FUNCTIONALITY_MATRIX.md`).

## 10. Follow-up overhaul (Stages 1–6, 2026-12-08)

Done on `fix/carefind-admin-security-ux` in six reviewable commits. Every visible feature is traced to its server action,
permission, data source and tests in **`docs/ADMIN_FUNCTIONALITY_MATRIX.md`**.

| Stage | What changed |
|---|---|
| 1 | Shared `RefreshButton`, `QueryError`, `DetailList` and `Notice` used across sections. |
| 2 | Posts: detail drawer and editor; `get_post_detail`, `update_post` (field whitelist, author immutable, `updated_at` conflict check, audit). |
| 3 | Feed ranking on admin roles (`feed_ranking`), controls on the keys the engine reads, pools, experiments, one-transaction versioned saves and restore (A99; migration applied 2026-12-09). |
| 4 | Stories and promotions editing with preview, image keep/replace/remove, conflict checks and audit (A101); story UPDATE exposure found and fixed in a migration (A100, applied 2026-12-09). |
| 5 | Dashboard: 7-day counts, partial-failure notice, recent admin activity from the audit log. Email templates: sandboxed previews, validated and audited endpoint, working edit (A102). Shared refresh on the remaining screens; action inventory test. |
| 6 | Each section renders inside its own error boundary (a crash no longer replaces the whole console); email-template cards wrap on phones; Feed ranking reports an incomplete answer instead of a blank page; browser check of all 22 sections at six widths; this matrix. |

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

Every action is listed in one map, `ADMIN_ACTIONS` in `src/modules/admin/lib/adminAccess.js`, which the server enforces
(`api/_lib/adminAuthorization.js`) and the client reads. An action that is not in the map is refused before any database
read. `superAdmin` actions also need the `super_admin` role.

| Permission | Actions | UI consumer |
|---|---|---|
| session only | `verify`, `logout` | Login, shell |
| `overview` | `get_dashboard_summary` (each metric is included only if the admin also holds that metric's permission) | Dashboard, top-bar bell |
| `users` | `list_user_profiles`¹, `get_user_profile`², `get_user_posts`, `suspend_user`, `unsuspend_user`, `delete_user` | Users |
| `verifications` | `list_verification_requests`³, `approve_verification`, `reject_verification`, `credential_url`, `manual_verify` | Verifications, Users, Moderation queue |
| `claims` | `list_business_claims`, `approve_claim`, `reject_claim` | Claims |
| `reports` | `list_reports`³, `resolve_report` (outcome `dismissed` or `content_removed`) | Reports, Moderation queue |
| `posts` | `list_posts`³, `delete_post` (also allowed with `reports`) | Posts, Reports, Moderation queue |
| `stories` | `list_stories`, `create_story`, `delete_story` | Stories |
| `news` | `list_news`, `get_news`, `update_news`, `approve_news`, `reject_news`, `delete_news`, `list_news_comments`, `moderate_news_comment` | News |
| `golive` | `list_live_shows`, `get_live_control`, `schedule_show`, `start_live_show`, `start_scheduled_show`, `cancel_scheduled_show`, `end_live_show`, `post_live_item`, `hide_live_comment` | Live broadcasts |
| `promotions` | `list_promotions`, `create_promotion`, `delete_promotion` | Promotions |
| `businesses` | `list_businesses`⁴, `get_business_detail` | Businesses, Orders (vendor filter) |
| `shop` | `list_ecommerce_applications`, `update_ecommerce_application`, `list_ecommerce_products_admin`, `moderate_ecommerce_product`, `get_admin_shop_overview`, `get_shop_reports`, `get_shop_product_views`, `list_pickup_stations_admin` | Shop |
| `orders` | `list_shop_orders_filtered`, `list_shop_orders_admin`, `get_shop_order_detail`, `admin_update_shop_order_status`, `get_customer_purchase_history`, `list_shop_customers`, `get_vendor_order_summary`, `get_fulfilment_orders` | Orders |
| `revenue` | `list_transactions` | Revenue |
| `withdrawals` | `list_withdrawal_requests`, `reject_withdrawal` | Withdrawals |
| `reconciliation` | `admin_list_reconciliation`, `admin_update_reconciliation_finding`, `admin_run_reconciliation` | Money checks |
| `searches` | `list_search_logs` | Search insights |
| `audit_log` | `list_audit_logs` | Audit log |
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
| Database migrations | None are required by this change. | No migration was written or applied. |
| Production | CareFind production deploys are frozen at 2026-10-21 (CODE_AUDIT A48). | This work reaches users only after A48 is resolved. |

## 9. Outcome

The results (what changed, the tests and the browser checks) are in §10, which is appended when the implementation is
complete.

# Launch checklist: CareFindHub (CareHub and CareFind), 2026-12-10

What has to be true before launch, who does it, and how to check it. Written 2026-12-09 from the code on `main` and the
live Supabase project `szdybxmgmhndoytqanfb`, read-only. The deploy runbook, rollback and monitoring detail are in
[architecture/Production-Readiness.md](../architecture/Production-Readiness.md); open defects are in
[planning/CODE_AUDIT.md](../../planning/CODE_AUDIT.md). This page lists only what matters for this launch.

## 1. Where things stand (checked 2026-12-09, about 07:15 UTC)

| Check | Result |
|---|---|
| CareHub production deploys from `main` | Yes: `Production – carehub` on every push |
| CareFind production deploys from `main` | **Only when promoted by hand** (A48, open): Production exists for `6991a3a` and `a08d4b5` only; other pushes, including `976c225`, built a Preview only. Production on 2026-12-09 ran `a08d4b5` (its daily run started `recon_fees` and `job_seo_indexnow`) |
| Daily Vercel crons (finance, reconciliation, SEO) | Ran 2026-12-09 02:59 UTC, all 15 steps started (`job_slots`) |
| Every-minute database scheduler (email outbox, finance steps) | **Broken** (A49): 1,440 of 1,440 runs failed in 24 h, all `job startup timeout`; `vault.secrets` empty |
| Subscription-expiry reminders | **Never delivered** (A105): 77 parked in the outbox since 2026-10-31. Fixed in code 2026-12-09 |
| Last email actually sent | CareHub 2026-11-25, CareFind 2026-11-26 |
| Security advisor | Only the findings already accepted in [Security-Advisor-Baseline.md](../architecture/Security-Advisor-Baseline.md); leaked-password protection still off |
| Message attachments bucket | **Open to the internet** (A104): listable, downloadable and writable signed out. Fix written, not applied |
| CareFind tests / build (with the 2026-12-09 changes) | 5,034 tests pass (360 files), 805 API tests pass, build succeeds, lint 0 errors |

## 2. Before launch: must do

| # | Item | Who | How to check |
|---|---|---|---|
| 1 | **Turn on the every-minute scheduler (A49).** (a) Create the three Vault secrets with the SQL in CODE_AUDIT §A49 (production URLs and the `CRON_SECRET` both Vercel projects share; the values never go into the repository or a chat). (b) Ask Supabase support, or use project settings, to turn on `cron.use_background_workers`: without it the jobs still fail with `job startup timeout` | Owner | Two minutes later: `select status, count(*) from cron.job_run_details where start_time > now() - interval '5 minutes' group by 1` shows only `succeeded`; `select status_code, count(*) from net._http_response group by 1` shows 200s (401 = secret mismatch) |
| 2 | **Turn on leaked-password protection.** Supabase dashboard, Authentication, attack protection | Owner | The security advisor no longer lists `auth_leaked_password_protection` |
| 3 | **Confirm backups and point-in-time recovery** (Production-Readiness §1.3). Database, Backups in the dashboard. Note the retention | Owner | PITR on; latest backup time noted here: ______ |
| 4 | **Put the launch commit on CareFind production (A48).** Vercel, project `healthcare-ecosystem`, Deployments: the latest `main` Preview, Promote to Production. Then check Settings, Environments (or Git) that production follows `main` automatically and is not set to manual promotion | Owner | GitHub shows `Production – healthcare-ecosystem` for the `main` head commit |
| 4b | **CI green on the commit you launch.** Both "Test & build" jobs and the financial suite | Engineering | GitHub checks on the `main` head commit are all success |
| 5 | **Smoke test production** (section 4) | Engineering + owner (real payment) | Every row in section 4 ticked |
| 6 | **Freeze `main`** from the smoke test until 24 hours after launch: no feature commits, no migrations, except a fix for a launch-blocking defect | Everyone | The commit you smoke-tested is the commit that is live |

If item 1 cannot be done by launch, launch anyway but know that email, payment reconciliation, refunds, withdrawals,
vendor release and shop order expiry then run **once a day**, at about 02:00 to 03:00 UTC. Tell whoever answers support.

## 3. Before launch: owner decisions

| Item | Recommendation |
|---|---|
| **A104, message attachments bucket:** apply `supabase/migrations/carehub_20270306_message_files_bucket_hardening.sql` | **Apply before launch.** It only narrows access (signed-in uploads, no listing, 25 MB) and breaks no feature; rollback SQL is in its header. Live risk is small today (1 file) but grows with every attachment |
| **A63, who reads staff messages:** every member of a business can read, edit and delete every mailbox message and send one under another name | Accept for launch (1 message exists). Decide whether the Owner reads all staff correspondence; the participant-only fix follows that decision (CODE_AUDIT §A63) |
| **A105, the 77 parked expiry reminders** | Leave them parked: they describe stages that have passed. From the first daily run after deploy (about 08:00 UTC) owners get the reminder for the stage they are in |
| **A93, pharmacy recovery:** restored products need a recount in Stock Validation, 7 need prices, 5 re-registered copies need a decision; 2 other businesses that merged before the fix have not been asked | Contact the pharmacy and the two businesses this week; not a launch blocker |

## 4. Smoke test (production, after the final deploy)

Use a real account on each live site. Tick each row; a failure stops the launch until understood.

| # | App | Flow | Expect |
|---|---|---|---|
| 1 | CareFind | Open the home page, MED Market and a business profile signed out | Pages load; MED Market lists products without asking to sign in |
| 2 | CareFind | Search a medicine with location allowed | Nearest in-stock results first |
| 3 | CareFind | Sign up a new account; confirm the email | The confirmation email arrives within minutes |
| 4 | CareFind | Post a story with a photo, then try a file over 25 MB or a PDF | The first posts with its photo; the second is refused with a message and nothing is posted (A98) |
| 5 | CareFind | Buy one cheap shop item with a real card (Paystack live) | Order paid, buyer email arrives, vendor credit held; then refund it and see the refund complete |
| 6 | CareFind | Wallet withdrawal of a small amount | OTP email arrives; Paystack payout completes or the admin can check it |
| 7 | CareHub | Sign in as an owner and as a cashier | Each sees only what their role allows |
| 8 | CareHub | POS sale by search and by barcode scan; a credit sale with a customer name | Stock falls, the debt appears under Debts |
| 9 | CareHub | Renew or start a plan with a real payment | Plan dates update; receipt email arrives |
| 10 | CareHub | Send a message with an attachment, open the attachment | It opens (and still opens after A104 is applied) |
| 11 | Both admin consoles | Sign in as platform staff | Sections load; no raw database errors |

## 5. Launch day: what to watch

Run these every hour or two on launch day (queries from Production-Readiness §4):

| Signal | Query | Healthy |
|---|---|---|
| Scheduler | `select status, count(*) from cron.job_run_details where start_time > now() - interval '1 hour' group by 1` | only `succeeded` (after item 1) |
| Email backlog | `select status, count(*) from public.email_outbox where created_at > now() - interval '1 day' group by 1` | `sent` rises; `pending` does not grow |
| Parked email | `select template_key, count(*) from public.email_outbox where quarantine_reason is not null and created_at > now() - interval '1 day' group by 1` | none (any row here is an email that will never be sent) |
| Reconciliation | `select severity, count(*) from public.reconciliation_findings where status = 'open' group by 1` | no `critical` |
| Stuck payments | `select count(*) from public.payment_intents where status = 'pending' and created_at < now() - interval '1 hour'` | 0 |
| App errors | Vercel logs for `carehub` and `healthcare-ecosystem`; Sentry if configured | no new error spikes |

## 6. If something goes wrong

- **App defect:** Vercel, the project, Deployments: promote the previous production deployment (one click per app).
  Database migrations are backward compatible with the previous app build.
- **Bad migration:** each migration's header has its rollback SQL; otherwise a corrective migration. Data loss: PITR (item 3).
- **Money defect:** there is no kill switch (Production-Readiness §5.1). Stopping money means rolling back the app or
  revoking function privileges by hand; decide in advance who is allowed to do that.
- **Scheduler misbehaving after item 1:** rename or delete the three Vault secrets; the jobs go back to failing loudly
  and the daily Vercel crons carry on.

## 7. Changes made for this launch (2026-12-09)

| Change | Where | Status |
|---|---|---|
| A98: a failed or refused story photo stops the post and says why | `apps/carefind/src/lib/mediaUpload.js`, `Stories.jsx`, `Profile.jsx` | In code; live once CareFind production is promoted (A48) |
| A105: subscription-expiry reminders no longer parked | `apps/carefind/api/cron/check-subscription-expiry.js` | In code; first effect at the daily run after deploy |
| A104: attachments bucket hardening | `supabase/migrations/carehub_20270306_message_files_bucket_hardening.sql` | Written, **not applied** (owner) |
| A48 corrected (still open: CareFind production needs a manual promotion); A49, A63 updated with today's evidence | `planning/CODE_AUDIT.md` | Done |

## 8. Accepted for launch (known, low risk)

A82 (avatar CSS from stored text), A83 (no member blocking), A85 (signed-out news view counts can be inflated), A91 (unused
`live_gifts` table), A3 and A9 (process and lint debt). Each is described in CODE_AUDIT with why it can wait.

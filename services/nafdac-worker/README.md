# NAFDAC worker

Takes adverse drug reaction reports from the queue in CareFindHub's database and submits them on NAFDAC's e-Reporting form, one at a time, with a
browser. **As delivered it submits nothing.** It watches the queue, answers health checks and says why it is not submitting.

The whole workflow, the admin screens and the outstanding checks are in
[docs/carehub/NAFDAC_EREPORTING.md](../../docs/carehub/NAFDAC_EREPORTING.md). This page is for whoever runs the worker.

## What must be true before it submits

Every lock is separate, and all must be open:

| Lock | Where | Opened by |
|---|---|---|
| Every item of the checklist verified, NAFDAC's written permission included | `packages/shared-pharmacovigilance/src/nafdac/checklist.js` | a reviewed code change |
| The form's pages inspected and described, `verified: true`. Only its fields and options are known so far, not its pages | `src/formDefinition.js`, `src/form.js` | a reviewed code change |
| The mapping made for that form | `NAFDAC_FORM_VERSION` equals the definition's `version` | a reviewed code change |
| `NAFDAC_SUBMISSION_MODE=live` and the official `NAFDAC_FORM_URL` | the worker's host | whoever runs it |
| `nafdac_automated_submission_enabled` on | the database's `feature_flags` | a platform administrator |

Then a platform administrator still has to queue each report.

## Run it

It needs a host that stays on: a container service or a small server. Not Vercel, and not GitHub Actions: CI only tests it. One instance is enough; the
database keeps two from taking the same report.

Apply `carehub_20270459` and `carehub_20270460` first, with the owner's approval. Settings are in `.env.example`. The service-role key opens the whole database:
keep it in the host's secret store, and nowhere else.

```bash
docker build -f services/nafdac-worker/Dockerfile -t nafdac-worker .
```

```bash
docker run -d --name nafdac-worker --restart unless-stopped --stop-timeout 300 --init --ipc=host -p 127.0.0.1:8080:8080 --env-file nafdac-worker.env nafdac-worker
```

Without Docker, from this folder: `npm ci`, `npx playwright install --with-deps chromium`, then `npm start`. `npm run check` reads the settings, the queue and the
locks, and changes nothing.

## Watch it

- `GET /healthz`: 200 while the queue is being read, 503 when it is not. It gives counts and the closed locks, no case. Keep it on a private network.
- Logs are JSON lines: attempt id, report number, outcome, category. No answers, no browser messages.
- `ALERT_WEBHOOK_URL` gets a line when submissions fail, need a person or are unconfirmed, when one waits over an hour, and when the queue cannot be read.
- No screenshot, trace, video or download is made: each would hold a patient's report.

## Stop, restart, recover

A stop signal lets the report in hand finish, so give it five minutes. If it is cut off, the database settles it when the claim runs out after ten
minutes: back in the queue if Submit was not pressed, **unconfirmed** if it may have been. An unconfirmed report is never sent again until a person has checked with NAFDAC.

## When the form changes

The worker stops before Submit and marks the report "Requires attention" (`form_changed`). Turn the database switch off, inspect the form, update `src/formDefinition.js` and, if an
option changed, the mapping's options and `NAFDAC_FORM_VERSION`; test; then turn the switch on. A CAPTCHA, a sign-in or a refusal by the site is never worked
around: use the manual workflow and ask NAFDAC.

## Test

`npm test` runs against a made-up form in `test/fixture`, in a real Chromium. No test opens NAFDAC's site, and none may.

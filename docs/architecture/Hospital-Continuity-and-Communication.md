# Hospital Model: Continuity of Care and Communication

**Status:** applied to production 2026-12-01 (versions 20261201074215 … 20261201075325, parts 1–6). All 79 functions were verified by hash; the 5-minute job is scheduled and its first run succeeded; a rolled-back live probe covered booking, the guard, consent, check-in, tasks, messages, handover, queues and the job (see the migration header). Migration `carehub_20270219_hospital_continuity`.

This note covers appointments, patient communication, staff messages, tasks, work queues, handover and the background
job that drives them. It builds on encounters (`register_hospital_visit`), follow-ups (`follow_ups`), the email outbox
(`email_outbox`, `enqueue_business_email_event`), CareFind notifications, hospital roles (`hospital_can`), unit scope
(`hospital_visit_in_scope`), configuration versions and the hospital audit trail.

## 0. Owner decisions (2026-12-01)

| Question | Decision |
|---|---|
| SMS provider | **None for now.** The SMS channel is modelled (preferences, consent, attempts). Every SMS attempt is recorded as *skipped: SMS not configured*, and delivery falls through to the patient's next allowed channel. Adding a provider later means adding an adapter, not changing the model. |
| Consent | **Opt-in per channel.** Nothing is sent by SMS, email or in-app message until reception records the patient's consent for that channel: who recorded it, when, how (in person, by phone, in writing, through the portal). Withdrawal takes effect at the next send, including for messages already scheduled. |
| Scheduler | **Database job now, A49 separately.** A pg_cron job runs `hospital_continuity_tick()` every 5 minutes, entirely inside the database. Email still leaves through the shared outbox. That outbox is drained daily by the Vercel cron until A49 (Vault secrets for the every-minute dispatcher) is fixed by the owner. |

## 1. What existed

- **`appointments`:** shared by every business type, with CareFind booking and the payment escrow (`trg_appointments_release`, `guard_appointment_payment_columns`).
  - Status is free text (`pending`, `confirmed`, `completed`, `cancelled`). Date and time are text columns.
  - The Appointments module is not offered to hospitals (`RETAIL_TYPES`).
  - One live hospital appointment exists.
- **`follow_ups`:** written by the doctor's consultation, with a date and an optional clinic and reason. Nothing booked them.
- **`internal_messages`:** the business mailbox, readable by **every member of the business**. It is not suitable for anything about a patient (audit **A63**).
- **`patient_messages`:** the per-visit department thread. It stays non-clinical coordination.
- **`tasks`:** the professionals marketplace (compensation, specialty). It is unrelated, so hospital tasks get their own table.
- **Scheduling:**
  - pg_cron is installed. Its two every-minute outbox dispatchers fail every run: Vault secrets are unset (A49), and since 2026-11-02 some runs also fail with "job startup timeout".
  - Vercel Hobby allows two daily crons per app, and all four are in use.
- **SMS:** no provider anywhere. **Patient app account:** none on `clients`; a CareFind booking carries `appointments.patient_user_id`.

## 2. Appointments (extending `appointments`)

New columns: `starts_at` (timestamptz), `duration_minutes`, `unit_id`, `clinician_staff_id`, `visit_type`
(outpatient, specialist, follow_up, review), `previous_encounter_id`, `follow_up_id`, `encounter_id`, `arrived_at`,
`checked_in_at`, `missed_at`, `reschedule_count`, `cancel_reason`, `rebooked_from_id`, `booked_by_id`, `booked_by_name`.
At a hospital, `date` and `time` are kept in step with `starts_at` (Africa/Lagos), so existing lists still read them.

```
pending (online request) ──confirm──▶ confirmed ──arrive──▶ arrived ──check in──▶ checked_in ──visit closes──▶ completed
        └──cancel──▶ cancelled        │  ▲  └──check in──────────────────────────────▲
                                      │  └─reschedule (stays confirmed; count + trail)
                                      ├──cancel (reason)──▶ cancelled
                                      └──no arrival after grace (job or reception)──▶ missed ──rebook──▶ new confirmed (rebooked_from)
```

| Function | Who | Notes |
|---|---|---|
| `hospital_book_appointment` | reception, doctor | Needs a patient (client), a start in the future and an active unit or clinician of the hospital. Optional follow-up link (`follow_up_id`, `previous_encounter_id`). Double-booking the same clinician at the same start is refused |
| `hospital_confirm_appointment` | reception | An online request becomes a booking; it must be linked to a patient record |
| `hospital_reschedule_appointment` | reception, doctor | Only before arrival; needs a reason; counts and records the old and new times |
| `hospital_cancel_appointment` | reception, doctor | Needs a reason. A paid CareFind booking keeps its own refund path (unchanged) |
| `hospital_mark_arrived` | reception | Confirmed only |
| `hospital_check_in_appointment` | reception | Opens the visit through `register_hospital_visit` (source `appointment`, or `follow_up` with the earlier visit), links `encounter_id` |
| `hospital_mark_missed` | reception (and the job) | Only after the start time plus the grace period |
| *(trigger)* | visit closes | A checked-in appointment becomes `completed` when its encounter leaves the open statuses |

A guard trigger refuses any other write of a hospital appointment's lifecycle columns, including direct API updates. Other business types are untouched. Every change is written to `appointment_events` and audited.

## 3. Patient communication

### Consent and preferences
- `hospital_contact_consents`: append-only history per patient and channel (`sms`, `email`, `in_app`), granted or withdrawn, with who, when and how. The latest row per channel is the current consent.
- `hospital_contact_preferences`: preferred channel order, *do not contact*, and the patient's CareFind account (`portal_user_id`). The account is linked only from a CareFind booking of that patient at that hospital, never typed in.
- Recorded by reception (`record_contact_consent`, `set_contact_preferences`); read by reception, nursing and doctors.

### Messages (`hospital_communications`) and attempts (`hospital_communication_attempts`)
- **Purposes:** `appointment_booked`, `appointment_changed`, `appointment_reminder`, `missed_outreach`, `post_consultation`, `post_discharge`, `review_reminder`.
- **Idempotency:** each message has an idempotency key unique per hospital. For example, `reminder:<appointment>:<starts_at>`, so a rescheduled appointment gets a new reminder and a repeat run gets none.
- **Status:** `scheduled → sent → delivered`, with `retry_wait` between failed attempts. It ends `failed` after the last attempt; `cancelled` if the appointment changed or was cancelled; `skipped` if no channel was allowed (the reason is kept).
- **Sending:** the job decides the channel at send time from the patient's preference order (default in-app, email, SMS), keeping only channels with current consent and a usable contact:
  - **in_app:** a CareFind notification (`type = 'hospital_message'`), delivered at once.
  - **email:** `enqueue_business_email_event('carehub', 'hospital_patient_message', …)`, with the outbox's own idempotency. The message is *sent* when queued and *delivered* when the outbox reports it sent. An outbox failure or dead letter fails the attempt.
  - **sms:** skipped, "SMS not configured" (owner decision).
- **Retries:** a failed attempt waits `retry_minutes × 2^(n-1)` (default 15) and tries again, up to `max_attempts` (default 3). Reception can retry a failed message by hand or cancel a scheduled one. Every attempt is a row.
- **What needs attention:** failed messages, retries, and messages not sent for a reason other than missing consent. A patient who agreed to no channel is expected not to be messaged: those messages stay in the patient's history and the counts, not in reception's attention list or the follow-up queue.

### No sensitive content
- No function accepts free text for a patient message. Every body comes from a fixed wording per purpose (`hospital_comm_body`).
- The only values filled in are the hospital's name and phone, and the appointment's date and time.
- No department, clinician, diagnosis, result, medicine or reason ever goes into an SMS, email or in-app message. A test checks this with a diagnosis on the visit.

### Generated by the job (the hospital's `workflow/continuity` configuration)
| Purpose | When | Default |
|---|---|---|
| appointment_reminder | `reminder_hours_before` before the start (0 = off) | 24 |
| missed_outreach | when the job marks an appointment missed (`missed_grace_minutes` after start) | 30 min grace, on |
| post_consultation | `post_consultation_hours` after an outpatient visit closes with disposition discharge (0 = off) | off |
| post_discharge | `post_discharge_hours` after an inpatient/admitted visit closes (0 = off) | 24 |
| review_reminder | `review_reminder_days_before` before a follow-up's date that has no appointment yet (0 = off) | 1 |
| booked / changed | at booking, rescheduling and cancellation | on |

## 4. Staff communication (`hospital_care_messages`)

- A separate table from the business mailbox, because a message may name a patient.
- **Who reads:** the sender and the named recipients only, all clinical members of the same hospital. With a patient attached, each recipient must have that visit in scope.
- **Who sends:** any clinical member, to one to ten clinical colleagues. A patient link is optional.
- **Not part of the record:** messages are short (2,000 characters), cannot be edited or deleted, and never appear in the clinical record. The screen says so above every patient-linked message and offers "Write a clinical note" instead.
- **Audit:** patient-linked messages are audited (metadata only).
- **Tasks:** a message can be turned into a task.

## 5. Tasks (`hospital_tasks`, `hospital_task_events`)

- **Fields:** title, detail, `owner_staff_id` (a clinical member), priority (low, normal, high, urgent), `due_at`, and status (open, in_progress, completed, cancelled). Also `escalation_level`, `escalated_at`, a completion note (required to complete), a cancel reason, and optionally a patient and visit (in scope for creator and owner).
- **Who acts:**
  - the owner starts and completes;
  - the creator or a configurer reassigns or cancels;
  - the owner can hand back to the creator.
- **Overdue escalation (job):** due time passed and the task is still open or in progress.
  - Level 1 notifies the owner.
  - Level 2, `task_escalate_after_minutes` later (default 60), notifies the unit leads, or the Owner if none.
  - One notification per level, never repeated.
- Every change is an event and audited.

## 6. Work queues (`hospital_work_queues`)

One call returns counts and the first items of each queue the caller's modules allow:

| Queue | Source | Roles |
|---|---|---|
| Pending consultations | visits `at_doctor` in scope | doctor |
| Unreviewed results | `hospital_results_inbox` | doctor |
| Unsigned notes | `clinical_documents` in draft (own; all for configurers) | doctor, triage |
| Outstanding orders | lab lines not released, imaging not released, prescriptions not dispensed | doctor, lab, imaging, rx_inbox |
| Follow-up actions | booked follow-ups without an appointment, missed appointments not rebooked, failed patient messages, overdue tasks | reception, doctor, triage |

## 7. Handover (`hospital_handovers`, `hospital_handover_items`)

- **Structure, not chat:** a handover is for a unit (optional) and a shift (date plus `morning`, `afternoon` or `night`). It is given by one clinician to a named receiver.
- **Items:** one per patient, in SBAR form (situation, background, assessment, recommendation; each limited), with a risk flag (routine, watch, high) and optional tasks created for the receiver.
- **Lifecycle:**
  - **draft:** the author edits the items.
  - **given:** content frozen.
  - **acknowledged:** by the receiver only, with an optional note.
  - The item list must not be empty to give.
- Readable by triage and doctors with the patients in scope; audited.

## 8. Background job

- **What runs:** `hospital_continuity_tick()`, scheduled by pg_cron as `hospital-continuity` every 5 minutes, all in SQL. It takes a transaction-level advisory lock, so an overlapping run exits.
- **Steps, each in its own sub-block** (a failing step is recorded and the others still run):
  1. mark missed appointments;
  2. generate reminders, follow-ups and review reminders;
  3. dispatch due messages;
  4. sync email outcomes from the outbox;
  5. escalate overdue tasks.
- **Monitoring:**
  - every run is a `hospital_job_runs` row (started, finished, counts per step, errors);
  - `hospital_continuity_health(p_business_id)` gives the last run, failures in the last 24 hours, dead and failed messages, and overdue tasks;
  - the Care Coordination screen shows it.
- **Catch-up:** every step selects by "due at or before now", so a missed run is caught up by the next one, with no duplicates (idempotency keys and per-level escalation).
- **Manual trigger:** a configurer can run it now (`run_hospital_continuity`) for their hospital only.

## 9. Security

- New tables have RLS on, no client write grants, and only SECURITY DEFINER functions write.
- **Reads:**
  - communications and consent: reception, triage, doctor;
  - tasks: the owner, the creator, configurers, and members with the patient in scope;
  - staff messages: participants only;
  - handover: triage, doctor with scope.
- The tick and its helpers are not callable by signed-in users.
- Patient messages carry no clinical content (§3). In-app delivery needs a CareFind account linked through that patient's own booking.
- **A63 (found here):** `internal_messages` is readable by every member of the business (policy by membership). It is unchanged, but documented; patient-linked messages never use it.

## 10. The app

Care Coordination (`modules/hospital/care/`, nav `care`, any hospital clinical role) has six tabs, each shown only
where the member's modules allow:
- **Today:** the work queues and the member's own tasks; for reception and configurers, also the reminders job's
  health (configurers can run it now).
- **Appointments:** the day's book and online requests; booking (patient search, time, clinician or department, kind);
  each appointment's actions (confirm, arrived, check in, move with a reason, cancel with a reason, mark missed, book
  again), its trail and the messages it caused.
- **Tasks:** mine, created by me, and all (configurers); new task; start, complete (with a note), pass on (with a
  note), cancel (with a reason); overdue and escalation shown.
- **Handover:** start one (shift, date, receiver, department); add SBAR entries per patient with risk and an optional
  task; give; the receiver acknowledges.
- **Messages:** conversations, unread counts, new message to colleagues (optionally about a patient's visit, with the
  "not the clinical record" notice), replies.
- **Patient contact:**
  - consent per channel (who, when, how), the preferred order, and do-not-contact;
  - the patient's messages with each attempt (try again, or stop with a reason);
  - the messages that need attention, and the job's health.

The settings live in **Hospital Setup › Clinical forms › Appointments, reminders and follow-up** (workflow/continuity).
CareFind shows the in-app channel as "Message from your hospital" (`notificationPresentation.js`). The email template is
`hospital_patient_message` (`packages/shared-email`): the hospital's name and the fixed sentence only.

Services `services/continuity.js`; repository `repositories/index.js` (continuity section).

## 11. Tests

| What | Where | Count |
|---|---|---|
| Appointments: who books; past, missing clinician and clash refused; no lifecycle write through the API (a direct online request still works; other business types untouched); confirming a request needs a patient record; moving needs a reason and replaces the notices; arrival only on the day; check-in opens the visit (source appointment, attending clinician); no cancelling after check-in; completed when the visit closes; missed only after the grace period, with outreach, cancelled by booking again; the job marks missed; follow-up appointments, once | `apps/carefind/src/test/hospital/hospitalContinuity.db.test.js` | 6 |
| Patient messages: nothing without consent; only reception records consent (with how), consent history immutable; email with fixed wording only (no diagnosis, service, clinician or department) and all bodies within 320 characters with no placeholders left; no function signed-in users can call takes message text; duplicates (repeat job runs, same key, no second email); preference order with SMS skipped as not configured; in-app delivery to the account linked by the patient's own booking; withdrawal applies to scheduled messages; do-not-contact cancels; enqueue failure retried with backoff, failed after the last attempt, one more attempt by reception; outbox delivered and dead letters; review reminder and post-discharge once, post-consultation only when on; reception's attention list and stop | same | 12 |
| Staff messages: participants only (reading, replying), audit for patient-linked messages; refused for non-clinical senders and recipients, other businesses, yourself, a patient out of scope, recipients without the patient's department, over 2,000 characters; never edited or deleted | same | 3 |
| Tasks: who creates, who owns, due time; owner starts and completes with a note; creator cancels; private without a patient; reassigning needs a note; administrators see all; overdue: owner told once, then the Owner, never repeated | same | 4 |
| Work queues per role; handover (who gives, to whom, entries required, frozen once given, tasks to the receiver, acknowledged once by the receiver only, who lists); settings checked; every run recorded, a failing step reported while others run, health for reception and administrators only; run by hand by configurers only; job functions not callable | same | 6 |
| Services: actions per role, form checks, consent rows and reachability, channel order, attempts, job health, task actions, queues, handover and message checks, tabs | `services/continuity.test.js` | 13 |
| Repository: every call and its parameters | `repositories/continuity.test.js` | 2 |
| Screens: tabs by role; queues with error and retry; job health; booking; appointment actions (front desk for reception only); task completion note; message with the record notice; consent with how; retry; handover given and acknowledged | `care/CareCoordination.test.jsx` | 9 |
| Settings check (workflow/continuity) | `services/results.test.js` | 1 |
| Email template: content, escaping, CareHub only | `packages/shared-email/src/__tests__/carehubTemplates.test.js` | 3 |
| CareFind: the hospital message notification | `modules/account/notificationPresentation.test.js` | 1 |

Suites at commit:
- hospital database tests: 15 files, 226 tests;
- CareHub: 4258 tests;
- CareFind: 3727 passed, 72 skipped;
- shared-email: 474 tests;
- lint 0 errors; build OK.

**Manual check after deploy:**
1. As reception, record a patient's email consent.
2. Book an appointment within 24 hours, then check Patient contact: the booking notice is sent within 5 minutes,
   provided the job runs.
3. Move it: the earlier notice is stopped and a new one goes.
4. Mark arrived and check in: the visit opens at triage.
5. As a doctor, create a task for a nurse due in a few minutes. After the due time, the nurse is notified; an hour
   later, the Owner is.
6. As a nurse, give a handover to a doctor; as the doctor, acknowledge it.
7. In Today, the job shows "Running normally".

**Release:**
1. Drift-check the re-created functions.
2. Apply.
3. Verify every function hash and that the cron job exists.
4. Run a rolled-back probe as the real roles.
5. Push.

## 12. Remaining

- **A49:** the owner sets the Vault secrets so email leaves within minutes, not daily.
- An SMS provider adapter (Termii or Africa's Talking) when the owner chooses one.
- Appointment slots and clinician rosters (today: free start times with a clash check per clinician).
- Patient self-service reschedule and cancel in CareFind.
- Fixing `internal_messages` scoping (A63) for all business types.

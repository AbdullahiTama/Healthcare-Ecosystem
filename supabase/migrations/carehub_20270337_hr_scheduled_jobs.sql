-- carehub_20270337_hr_scheduled_jobs.sql
-- Status: APPLIED 2026-12-17 (version 20261217083812), owner's go-ahead ("Schedule the HR cron jobs"). Applied text md5
--   0395f6bf1e053a5f3e5783f9c1e81e18 (this file before this status line changed): sent inline and checked by md5 in
--   the database before running, after a dry run (rolled back). Before applying, the live bodies of
--   hr_apply_due_assignments and hr_send_due_reminders matched carehub_20270328/31 (md5 a00b90e6..., fca16f88...),
--   pg_cron 1.6.4 ran on GMT with three jobs, and no HR records existed, so the first runs send nothing. After: jobs 6
--   (hr-apply-due-assignments, 5 * * * *) and 7 (hr-send-due-reminders, 0 6 * * *), active, as postgres; the three
--   existing jobs unchanged; both commands ran cleanly in a rolled-back probe (0 and 0). The first scheduled run,
--   hr-apply-due-assignments at 09:05:03 UTC, succeeded (cron.job_run_details).
--   Other databases: apply after carehub_20270331_hr_advanced.
--
-- WHAT
--   Schedules the two HR jobs with pg_cron, inside the database (no secret, no outbound call), as
--   docs/architecture/HR-and-Attendance.md §10 step 2 asks:
--   * hr-apply-due-assignments: SELECT public.hr_apply_due_assignments(), every hour at minute 5 (GMT).
--   * hr-send-due-reminders:    SELECT public.hr_send_due_reminders(),    every day at 06:00 GMT (07:00 Lagos).
--
-- WHY THESE TIMES
--   hr_apply_due_assignments applies a transfer or other change once its effective date has arrived in the business's
--   own time zone (hr_today(business)). pg_cron runs on GMT here (cron.timezone). Run hourly, a change applies within
--   about an hour after midnight wherever the business is: 00:05 in Lagos (UTC+1), where every business is today. A
--   once-a-day run at Lagos midnight would leave a business in another time zone up to a day late. Each run picks up
--   only changes not yet applied or cancelled, so running it again changes nothing; a change that cannot apply keeps
--   its error for HR to see and stays pending, as before.
--   hr_send_due_reminders sends each reminder once (hr_reminder_log: kind, item, due date), so the daily time only
--   decides when people see them: the start of the Lagos working day.
--
-- SECURITY
--   Both functions are SECURITY DEFINER and executable only by their owner and service_role (carehub_20270328/31);
--   this migration grants nothing. pg_cron runs the jobs as the user who scheduled them (postgres, the owner, as for
--   the existing jobs). The jobs write only what the functions already write: employee_assignments and the records an
--   applied change updates, hr_reminder_log, and personal staff_notifications rows. cron.job_run_details records every
--   run and its error, if any.
--
-- ROLLBACK
--   SELECT cron.unschedule('hr-apply-due-assignments'); SELECT cron.unschedule('hr-send-due-reminders');
--   Nothing else changes, so nothing else needs undoing.
--
-- Where pg_cron is not installed (local and test databases) nothing is scheduled, as in carehub_20270219.

DO $schedule$
BEGIN
  IF to_regprocedure('public.hr_apply_due_assignments()') IS NULL OR to_regprocedure('public.hr_send_due_reminders()') IS NULL THEN
    RAISE EXCEPTION 'Apply carehub_20270328_hr_employees and carehub_20270331_hr_advanced first';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'hr-apply-due-assignments') THEN
      PERFORM cron.unschedule('hr-apply-due-assignments');
    END IF;
    PERFORM cron.schedule('hr-apply-due-assignments', '5 * * * *', 'SELECT public.hr_apply_due_assignments()');
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'hr-send-due-reminders') THEN
      PERFORM cron.unschedule('hr-send-due-reminders');
    END IF;
    PERFORM cron.schedule('hr-send-due-reminders', '0 6 * * *', 'SELECT public.hr_send_due_reminders()');
  END IF;
END
$schedule$;

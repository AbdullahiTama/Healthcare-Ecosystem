-- ─────────────────────────────────────────────────────────────────────────────
-- Manual plan payments: "not in the future" is judged by the day in Lagos. 2027-01-01.
-- Docs: docs/architecture/Referral-Attribution-and-Payment-Settlement.md, section 5
-- Status: APPLIED to production 2027-01-01 with the owner's approval. Tested on PGlite (apps/carefind/src/test/affiliate/manualPaymentDay.db.test.js).
-- Apply after carehub_20270402_manual_plan_payments_and_reversals.
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHY     current_date is the UTC day. From 00:00 to 01:00 in Lagos it is still yesterday, so a transfer dated today was refused
--         by submit_manual_payment_notice (the Owner) and confirm_manual_plan_payment (the administrator).
-- WHAT    That one line in each function. The limits stay: not after today, not more than 180 and 366 days ago.
-- SECURITY  Who may call either function, and every other check, is unchanged: CREATE OR REPLACE keeps the grants, and the block
--         below refuses to finish if they differ. No row is read or changed.
-- ROLLBACK  Re-create both functions from carehub_20270402.
-- Safe to run again. A function that is not the version this was written against stops the migration.
-- ─────────────────────────────────────────────────────────────────────────────

DO $$
DECLARE
  v_today constant text := '(now() at time zone ''Africa/Lagos'')::date';
  r record;
  v_def text;
  v_old text;
  v_acl aclitem[];
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('public.submit_manual_payment_notice(uuid,integer,integer,text,date,text,text)'::regprocedure, 180),
      ('public.confirm_manual_plan_payment(uuid,text,uuid,uuid,integer,integer,integer,text,date,text,text,uuid)'::regprocedure, 366)) AS t(fn, days) LOOP
    v_def := replace(pg_get_functiondef(r.fn), E'\r', '');
    CONTINUE WHEN position(format('p_paid_on > %s or p_paid_on < %s - %s then', v_today, v_today, r.days) IN v_def) > 0;
    v_old := format('p_paid_on > current_date or p_paid_on < current_date - %s then', r.days);
    IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
      RAISE EXCEPTION '% is not the version this migration expects', r.fn;
    END IF;
    SELECT proacl INTO v_acl FROM pg_proc WHERE oid = r.fn;
    EXECUTE replace(v_def, v_old, format('p_paid_on > %s or p_paid_on < %s - %s then', v_today, v_today, r.days));
    IF (SELECT proacl FROM pg_proc WHERE oid = r.fn) IS DISTINCT FROM v_acl THEN RAISE EXCEPTION 'the grants of % changed', r.fn; END IF;
  END LOOP;
  IF has_function_privilege('anon', 'public.submit_manual_payment_notice(uuid,integer,integer,text,date,text,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.confirm_manual_plan_payment(uuid,text,uuid,uuid,integer,integer,integer,text,date,text,text,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'manual payment grants are wrong';
  END IF;
END $$;

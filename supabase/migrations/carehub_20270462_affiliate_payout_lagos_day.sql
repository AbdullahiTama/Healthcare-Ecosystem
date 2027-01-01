-- ─────────────────────────────────────────────────────────────────────────────
-- Affiliate payouts: "not in the future" is judged by the day in Lagos. 2027-01-01.
-- Docs: docs/architecture/Affiliate-Marketing-and-Commission-System.md, section 6
-- Status: APPLIED to production 2027-01-01 with the owner's approval. Tested on PGlite (apps/carefind/src/test/affiliate/manualPaymentDay.db.test.js).
-- Apply after carehub_20270401_affiliate_programme.
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHY     As carehub_20270461 for manual plan payments: current_date is the UTC day, so from 00:00 to 01:00 in Lagos
--         admin_affiliate_mark_payout_paid refused a payout sent today.
-- WHAT    That one line. The limits stay: not after today, not more than 366 days ago.
-- SECURITY  Only a platform administrator can use it, as before (_affiliate_require_admin is in the body, which is otherwise
--         untouched), and the grants must come out the same or nothing is saved. No row is read or changed.
-- ROLLBACK  Re-create the function from carehub_20270401.
-- Safe to run again. A function that is not the version this was written against stops the migration.
-- ─────────────────────────────────────────────────────────────────────────────

DO $$
DECLARE
  c_fn constant regprocedure := 'public.admin_affiliate_mark_payout_paid(uuid,text,text,date,text)';
  c_old constant text := 'p_paid_on > current_date or p_paid_on < current_date - 366 then';
  c_new constant text := 'p_paid_on > (now() at time zone ''Africa/Lagos'')::date or p_paid_on < (now() at time zone ''Africa/Lagos'')::date - 366 then';
  v_def text := replace(pg_get_functiondef(c_fn), E'\r', '');
  v_acl aclitem[] := (SELECT proacl FROM pg_proc WHERE oid = c_fn);
BEGIN
  IF position(c_new IN v_def) > 0 THEN RETURN; END IF;
  IF (length(v_def) - length(replace(v_def, c_old, ''))) / length(c_old) <> 1 THEN
    RAISE EXCEPTION '% is not the version this migration expects', c_fn;
  END IF;
  EXECUTE replace(v_def, c_old, c_new);
  IF (SELECT proacl FROM pg_proc WHERE oid = c_fn) IS DISTINCT FROM v_acl OR has_function_privilege('anon', c_fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'the grants of % are wrong', c_fn;
  END IF;
END $$;

-- =============================================================================================
-- carehub_20270434_conflicts_are_not_retried
--
-- WHY: "someone changed this since you opened it" refusals were raised with SQLSTATE 40001 (serialization_failure).
-- PostgREST takes that code to mean "the database asks for this transaction to be run again" and runs it again at once,
-- with no limit. The conflict is still there on every run, so one stale save never ends. In production two stale
-- save_website_draft calls looped from 2026-12-25 to 2026-12-27 02:06 UTC (millions of runs); the database became too
-- slow to serve sign-ins at the same time. CODE_AUDIT A174.
--
-- WHAT: in every function of schema public that raises USING ERRCODE = '40001', that code becomes 'PT409', which
-- PostgREST answers once, as HTTP 409, with the same message. The rest of each body is unchanged. On 2026-12-27 the
-- repository has seven: save_website_draft, publish_website, save_purchase_order, change_treatment_programme,
-- change_medication, change_chronic_condition, switch_operating_model. They are found by content rather than by that
-- list, so a live function the repository does not know is repaired too. Safe to run twice.
--
-- SECURITY: none changed. CREATE OR REPLACE from pg_get_functiondef keeps the owner, grants, SECURITY DEFINER and
-- search_path. DATA: none changed.
-- REFUSES (changing nothing) if a function still raises 40001 or 40P01 by hand afterwards.
-- ROLLBACK: not advised (it restores the endless retry). Re-create the functions from their own migrations.
-- TESTS: apps/carefind/src/test/migrations/conflictErrcodes.db.test.js
-- STATUS: APPLIED to production 2026-12-27 (version 20261227063720), after a restart ended the outage. Beforehand exactly
--   the seven functions above raised 40001. Afterwards each body equalled the old one with only the code replaced, with
--   the same owner, grants, SECURITY DEFINER and search_path, and a stale website save (rolled back) gave PT409.
--   The apps work with or without it: they recognise these refusals by their message.
-- =============================================================================================
begin;
set local lock_timeout = '5s';

do $migration$
declare
  -- 40001 / 40P01 as an error code this function raises itself (a handler, WHEN SQLSTATE '40001', does not match)
  raises constant text := '(errcode\s*=\s*)''40001''';
  still  constant text := 'errcode\s*=\s*''(40001|40P01|serialization_failure|deadlock_detected)''';
  f record;
  left_over text;
begin
  for f in
    select p.oid, p.oid::regprocedure::text as name
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.prokind in ('f', 'p')
       and p.prosrc ~* raises
     order by 2
  loop
    execute regexp_replace(pg_get_functiondef(f.oid), raises, '\1''PT409''', 'gi');
    raise notice 'conflict code replaced in %', f.name;
  end loop;

  select string_agg(p.oid::regprocedure::text, ', ') into left_over
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.prokind in ('f', 'p')
     and p.prosrc ~* still;
  if left_over is not null then
    raise exception 'Still raising a code PostgREST retries for ever: %', left_over;
  end if;
end
$migration$;

commit;

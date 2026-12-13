-- Rolled-back live probe for carehub_20270310_pharmacy_treatment_programmes (Pharmacy Clinical Care, phase A3).
-- Paste into the Supabase SQL Editor (carehub project) AFTER the migration is applied. It works on "Test Pharmacy — QA"
-- as its owner, and ENDS WITH AN ERROR ('PROBE_RESULT ...') ON PURPOSE: the error undoes everything (the temporary
-- patient, programmes, sessions, changes, notes, follow-up, profile and audit rows). Read the results from that error
-- message. Nothing persists. See docs/architecture/Pharmacy-Clinical-Care.md §10.
--
-- Staff cannot be added to the QA pharmacy (its plan has expired), and the probe does not bypass that guard: the
-- attending staff member is an existing active staff member of the QA pharmacy when it has one, else its owner (by
-- the business's owner name); 00 says which. The outsider checks run as an account that belongs to no business.
--
-- Run 2026-12-13 on the live database, right after the migration was applied (version 20261213201550): every result
-- below came back as expected (00 staff: the QA pharmacy's active staff member attended; 19 and 20 as 42501:
-- authenticated holds no UPDATE or DELETE on the tables, and the guard triggers stand behind that); audit actions
-- treatment.created, .discontinued, .extended, .modified, .session_completed, .session_missed, .session_note with no
-- clinical text. Afterwards: no probe patient, 0 programmes, 0 sessions, 2 follow-ups, 0 treatment audit rows.
-- Dry-run before on PGlite (the harness pharmacy and owner in place of the QA ones): the same results.
--
-- Expected:
--   00 attending: staff or owner (and the name it was recorded under came from that row)
--   01 created {sessions 5, expected end = start + 4, replayed false, created_by stamped}  02 replay → replayed true
--   03 same id, other title → TREATMENT_CONFLICT  04 total 1001 → TREATMENT_INVALID  05 interval 0 → TREATMENT_INVALID
--   06 completed without the confirmation → TREATMENT_UNCONFIRMED  07 completed with a made-up name only → TREATMENT_ATTENDING
--   08 completed {status completed, attending name from the row, recorded_by stamped}  09 replay → replayed true
--   10 record it again otherwise → TREATMENT_SESSION_CLOSED  11 missed before due → TREATMENT_NOT_DUE
--   12 missed with a make-up {replacement planned on the date}  13 delayed without a date → TREATMENT_INVALID
--   14 stale revision → TREATMENT_STALE  15 modify the schedule {revision 2, planned cancelled with the reason, recorded kept}
--   16 extend by 2 {total 7}  17 note on a planned session → TREATMENT_INVALID  18 correction added {kind correction}
--   19 UPDATE a session → 42501  20 DELETE a change → 42501  21 ongoing programme plans its first session: 1
--   22 follow-up in a programme of this patient {programme_id}  23 discontinued {planned cancelled, recorded kept}
--   24 record a session that was planned, after discontinuing → TREATMENT_SESSION_CLOSED (it was cancelled)  25 delete_clients keeps the patient {deleted 0, reasons include clinical}
--   26 audit actions (sorted) and no clinical text in their metadata
--   27 outsider starts a programme → CLINICAL_PATIENT  28 outsider sees programmes 0, sessions 0
--   29/30 anon reads programmes, sessions → 42501   31 anon starts a programme → 42501

do $probe$
declare
  v_biz        constant uuid := 'd8663307-bec2-4881-a623-8df32eece770';   -- Test Pharmacy — QA
  v_owner_uid  constant uuid := 'e55ebea8-2175-4655-b73d-be2545359429';   -- its owner's account
  v_owner_mail text;
  v_client     constant uuid := gen_random_uuid();                         -- a temporary patient (fixture)
  v_prog       constant uuid := gen_random_uuid();
  v_ongoing    constant uuid := gen_random_uuid();
  v_makeup     constant uuid := gen_random_uuid();
  v_note       constant uuid := gen_random_uuid();
  v_fu         constant uuid := gen_random_uuid();
  v_course     jsonb := jsonb_build_object('title', 'Probe injection', 'medication', 'Probe drug', 'dose', '1 g', 'route', 'IM',
                          'interval_days', 1, 'times', jsonb_build_array('09:00'), 'start_date', current_date, 'total_sessions', 5);
  v_staff      uuid;
  v_staff_name text;
  v_attending  jsonb;
  v_expected_name text;
  v_s1 uuid; v_s2 uuid; v_s4 uuid;
  v_planned    uuid;                                                       -- a session still planned after the change
  r     jsonb;
  n     integer;
  res   jsonb := '{}';
begin
  select email into v_owner_mail from public.businesses where id = v_biz;
  insert into public.clients (id, business_id, full_name) values (v_client, v_biz, 'Probe Patient');
  select s.id, s.full_name into v_staff, v_staff_name from public.staff s
   where s.business_id = v_biz and s.status = 'active' and coalesce(btrim(s.full_name), '') <> '' order by s.created_at limit 1;
  if v_staff is not null then
    v_attending := jsonb_build_object('staff_id', v_staff);
    v_expected_name := btrim(v_staff_name);
  else
    v_attending := '{"owner": true}';
    select btrim(owner_name) into v_expected_name from public.businesses where id = v_biz;
  end if;
  res := res || jsonb_build_object('00_attending', case when v_staff is null then 'owner' else 'staff' end);

  set local role authenticated;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_owner_uid, 'email', v_owner_mail, 'role', 'authenticated')::text, true);

  -- ── Starting a programme ──
  r := public.create_treatment_programme(v_prog, v_client, v_course);
  res := res || jsonb_build_object('01_created', jsonb_build_object('sessions', jsonb_array_length(r -> 'sessions'),
    'end_ok', (r ->> 'expected_end_date')::date = current_date + 4, 'replayed', r -> 'replayed',
    'created_by_stamped', (r ->> 'created_by_user_id')::uuid = v_owner_uid));
  r := public.create_treatment_programme(v_prog, v_client, v_course);
  res := res || jsonb_build_object('02_replay', r -> 'replayed');
  begin
    r := public.create_treatment_programme(v_prog, v_client, v_course || '{"title": "Other"}');
    res := res || jsonb_build_object('03_conflict', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('03_conflict', split_part(sqlerrm, ':', 1));
  end;
  begin
    r := public.create_treatment_programme(gen_random_uuid(), v_client, v_course || '{"total_sessions": 1001}');
    res := res || jsonb_build_object('04_too_many', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('04_too_many', split_part(sqlerrm, ':', 1));
  end;
  begin
    r := public.create_treatment_programme(gen_random_uuid(), v_client, v_course || '{"interval_days": 0}');
    res := res || jsonb_build_object('05_interval_0', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('05_interval_0', split_part(sqlerrm, ':', 1));
  end;
  select id into v_s1 from public.pharmacy_treatment_sessions where programme_id = v_prog and sequence = 1;
  select id into v_s2 from public.pharmacy_treatment_sessions where programme_id = v_prog and sequence = 2;
  select id into v_s4 from public.pharmacy_treatment_sessions where programme_id = v_prog and sequence = 4;

  -- ── Recording a session ──
  begin
    r := public.record_treatment_session(v_s1, 'completed', jsonb_build_object('performed_at', now(), 'treatment_performed', 'Probe drug 1 g IM', 'attending', v_attending));
    res := res || jsonb_build_object('06_unconfirmed', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('06_unconfirmed', split_part(sqlerrm, ':', 1));
  end;
  begin
    r := public.record_treatment_session(v_s1, 'completed', jsonb_build_object('confirmed_performed', true, 'performed_at', now(), 'treatment_performed', 'x', 'attending', '{"name": "Anyone"}'::jsonb));
    res := res || jsonb_build_object('07_made_up_name', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('07_made_up_name', split_part(sqlerrm, ':', 1));
  end;
  r := public.record_treatment_session(v_s1, 'completed', jsonb_build_object('confirmed_performed', true, 'performed_at', date_trunc('second', now()),
    'treatment_performed', 'Probe drug 1 g IM', 'attending', v_attending, 'site', 'Probe site'));
  res := res || jsonb_build_object('08_completed', jsonb_build_object('status', r #>> '{session,status}',
    'name_from_row', r #>> '{session,attending_name}' = v_expected_name, 'recorded_by_stamped', (r #>> '{session,recorded_by_user_id}')::uuid = v_owner_uid));
  r := public.record_treatment_session(v_s1, 'completed', jsonb_build_object('confirmed_performed', true, 'performed_at', r #>> '{session,performed_at}',
    'treatment_performed', 'Probe drug 1 g IM', 'attending', v_attending, 'site', 'Probe site'));
  res := res || jsonb_build_object('09_replay', r -> 'replayed');
  begin
    r := public.record_treatment_session(v_s1, 'cancelled', '{"reason": "Probe"}');
    res := res || jsonb_build_object('10_recorded_again', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('10_recorded_again', split_part(sqlerrm, ':', 1));
  end;
  begin
    r := public.record_treatment_session(v_s4, 'missed', '{"reason": "Probe"}');
    res := res || jsonb_build_object('11_missed_before_due', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('11_missed_before_due', split_part(sqlerrm, ':', 1));
  end;
  r := public.record_treatment_session(v_s2, 'missed', jsonb_build_object('reason', 'Probe: did not come', 'new_date', current_date + 6, 'replacement_id', v_makeup));
  select to_jsonb(origin = 'replacement' and replaces_session_id = v_s2 and planned_date = current_date + 6 and status = 'scheduled') into r
    from public.pharmacy_treatment_sessions where id = v_makeup;
  res := res || jsonb_build_object('12_make_up', coalesce(r, 'false'::jsonb));
  begin
    r := public.record_treatment_session(v_s4, 'delayed', '{"reason": "Probe"}');
    res := res || jsonb_build_object('13_delay_without_date', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('13_delay_without_date', split_part(sqlerrm, ':', 1));
  end;

  -- ── Reviewing the programme ──
  begin
    r := public.change_treatment_programme(v_prog, 7, 'modify', '{"dose": "2 g"}', 'Probe');
    res := res || jsonb_build_object('14_stale', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('14_stale', split_part(sqlerrm, ':', 1));
  end;
  r := public.change_treatment_programme(v_prog, 1, 'modify', jsonb_build_object('interval_days', 2, 'from_date', current_date + 1), 'Probe: every other day');
  res := res || jsonb_build_object('15_modified', jsonb_build_object('revision', r -> 'revision',
    'replaced', (select count(*) from public.pharmacy_treatment_sessions where programme_id = v_prog and reason = 'Replaced by a programme change'),
    'completed_kept', (select status = 'completed' and site = 'Probe site' from public.pharmacy_treatment_sessions where id = v_s1),
    'planned', (select count(*) from public.pharmacy_treatment_sessions where programme_id = v_prog and status = 'scheduled')));
  r := public.change_treatment_programme(v_prog, 2, 'extend', '{"add_sessions": 2}', 'Probe: slow response');
  res := res || jsonb_build_object('16_extended', jsonb_build_object('total', r -> 'total_sessions'));
  select id into v_planned from public.pharmacy_treatment_sessions where programme_id = v_prog and status = 'scheduled' order by sequence limit 1;
  begin
    r := public.add_treatment_session_note(gen_random_uuid(), v_planned, 'addendum', 'Probe', '');
    res := res || jsonb_build_object('17_note_on_planned', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('17_note_on_planned', split_part(sqlerrm, ':', 1));
  end;
  r := public.add_treatment_session_note(v_note, v_s1, 'correction', 'Probe: site was the other side', 'Probe: wrong side');
  res := res || jsonb_build_object('18_correction', r -> 'kind');
  begin
    update public.pharmacy_treatment_sessions set site = 'x' where id = v_s1;
    res := res || jsonb_build_object('19_update_session', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('19_update_session', sqlstate);
  end;
  begin
    delete from public.pharmacy_treatment_programme_changes where programme_id = v_prog;
    res := res || jsonb_build_object('20_delete_change', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('20_delete_change', sqlstate);
  end;
  r := public.create_treatment_programme(v_ongoing, v_client, '{"title": "Probe dressing", "interval_days": 3, "ongoing": true}'::jsonb || jsonb_build_object('start_date', current_date));
  res := res || jsonb_build_object('21_ongoing_sessions', jsonb_array_length(r -> 'sessions'));
  r := public.schedule_pharmacy_follow_up(v_fu, v_client, jsonb_build_object('due_date', current_date + 14, 'reason', 'Probe review', 'programme_id', v_prog));
  res := res || jsonb_build_object('22_follow_up_programme', (r ->> 'programme_id')::uuid = v_prog);
  r := public.change_treatment_programme(v_prog, 3, 'discontinue', '{}', 'Probe: reaction');
  res := res || jsonb_build_object('23_discontinued', jsonb_build_object('status', r -> 'status',
    'planned_left', (select count(*) from public.pharmacy_treatment_sessions where programme_id = v_prog and status = 'scheduled'),
    'completed_kept', (select count(*) from public.pharmacy_treatment_sessions where programme_id = v_prog and status = 'completed')));
  begin
    r := public.record_treatment_session(v_planned, 'completed', jsonb_build_object('confirmed_performed', true, 'performed_at', now(), 'treatment_performed', 'x', 'attending', v_attending));
    res := res || jsonb_build_object('24_after_discontinue', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('24_after_discontinue', split_part(sqlerrm, ':', 1));
  end;

  r := public.delete_clients(v_biz, array[v_client]);
  res := res || jsonb_build_object('25_delete_patient', jsonb_build_object('deleted', r -> 'deleted', 'kept_reasons', r #> '{kept,0,reasons}'));

  reset role;
  select jsonb_build_object(
    'actions', (select jsonb_agg(a order by a) from (select distinct action a from public.audit_log where branch_id = v_biz and created_at >= now() - interval '1 minute' and action like 'treatment.%') t),
    'clinical_text_in_metadata', exists (select 1 from public.audit_log where branch_id = v_biz and created_at >= now() - interval '1 minute'
      and action like 'treatment.%' and metadata::text ~* 'probe'))
    into r;
  res := res || jsonb_build_object('26_audit', r);

  -- ── An account that belongs to no business ──
  set local role authenticated;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', gen_random_uuid(), 'email', 'probe-outsider@invalid.example', 'role', 'authenticated')::text, true);
  begin
    r := public.create_treatment_programme(gen_random_uuid(), v_client, v_course);
    res := res || jsonb_build_object('27_outsider_starts', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('27_outsider_starts', split_part(sqlerrm, ':', 1));
  end;
  select jsonb_build_object('programmes', (select count(*) from public.pharmacy_treatment_programmes where client_id = v_client),
                            'sessions', (select count(*) from public.pharmacy_treatment_sessions where client_id = v_client)) into r;
  res := res || jsonb_build_object('28_outsider_sees', r);

  -- ── Signed out ──
  perform set_config('request.jwt.claims', '', true);
  set local role anon;
  begin
    select count(*) into n from public.pharmacy_treatment_programmes;
    res := res || jsonb_build_object('29_anon_reads_programmes', n);
  exception when others then res := res || jsonb_build_object('29_anon_reads_programmes', sqlstate);
  end;
  begin
    select count(*) into n from public.pharmacy_treatment_sessions;
    res := res || jsonb_build_object('30_anon_reads_sessions', n);
  exception when others then res := res || jsonb_build_object('30_anon_reads_sessions', sqlstate);
  end;
  begin
    r := public.create_treatment_programme(gen_random_uuid(), v_client, v_course);
    res := res || jsonb_build_object('31_anon_starts', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('31_anon_starts', sqlstate);
  end;

  reset role;
  raise exception 'PROBE_RESULT %', res;
end
$probe$;

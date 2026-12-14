-- Rolled-back live probe for carehub_20270312_pharmacy_chronic_care (Pharmacy Clinical Care, phase A4.2).
-- Paste into the Supabase SQL Editor (carehub project) AFTER the migration is applied. It works on "Test Pharmacy — QA"
-- as its owner, and ENDS WITH AN ERROR ('PROBE_RESULT ...') ON PURPOSE: the error undoes everything (the temporary
-- patients, conditions, changes, reviews, notes, vital signs, medication record, profiles and audit rows). Read the
-- results from that error message. Nothing persists. See docs/architecture/Pharmacy-Clinical-Care.md §11.
--
-- The outsider checks run as an account that belongs to no business.
--
-- Run 2026-12-14 on the live database, right after the migration was applied (version 20261214100037): every result
-- below came back as expected; audit actions chronic.condition_recorded, .plan_changed, .review_note, .review_recorded,
-- .status_changed with no clinical text. Afterwards: no probe patient, 0 conditions, reviews and chronic audit rows.
-- Dry-run before on PGlite (the harness pharmacy and owner in place of the QA ones): the same results.
--
-- Expected:
--   01 recorded {revision 1, status active, created_by stamped, baseline readings saved as source 'reading',
--      profile names 'High Blood Pressure'}  02 replay → replayed true  03 same id, other goals → CHRONIC_CONFLICT
--   04 same id, other baseline readings → CHRONIC_CONFLICT  05 a second open hypertension record → CHRONIC_DUPLICATE
--   06 review interval 400 days → CHRONIC_INVALID  07 a systolic target without the diastolic → CHRONIC_INVALID
--   08 stale revision → CHRONIC_STALE  09 plan changed {revision 2, changed keys [review_interval_days, targets]}
--   10 nothing changed → CHRONIC_INVALID  11 review {control partly, condition's next review moved, readings saved}
--   12 review replay → replayed true  13 review linking another patient's medication record → CHRONIC_LINK
--   14 back-dated review leaves the latest in charge {last_review_date today, last_control partly}
--   15 correction note {kind correction}  16 resolved {status resolved, revision 3}
--   17 review of a resolved condition → CHRONIC_RESOLVED  18 plan change of a resolved condition → CHRONIC_RESOLVED
--   19 UPDATE a condition directly → 42501  20 DELETE a review → 42501
--   21 delete_clients keeps the patient {deleted 0, reasons include clinical}
--   22 audit actions (sorted) and no clinical text in their metadata
--   23 outsider records a condition → CLINICAL_PATIENT  24 outsider sees conditions 0, reviews 0
--   25/26 anon reads conditions, reviews → 42501   27 anon records a condition → 42501

do $probe$
declare
  v_biz        constant uuid := 'd8663307-bec2-4881-a623-8df32eece770';   -- Test Pharmacy — QA
  v_owner_uid  constant uuid := 'e55ebea8-2175-4655-b73d-be2545359429';   -- its owner's account
  v_owner_mail text;
  v_client     constant uuid := gen_random_uuid();                         -- a temporary patient (fixture)
  v_client2    constant uuid := gen_random_uuid();                         -- another temporary patient (fixture)
  v_cond       constant uuid := gen_random_uuid();
  v_session    constant uuid := gen_random_uuid();
  v_rev        constant uuid := gen_random_uuid();
  v_rev_s      constant uuid := gen_random_uuid();
  v_rev2       constant uuid := gen_random_uuid();
  v_note       constant uuid := gen_random_uuid();
  v_med        constant uuid := gen_random_uuid();
  v_entry2     constant uuid := gen_random_uuid();
  v_htn        jsonb;
  v_review     jsonb;
  r     jsonb;
  n     integer;
  res   jsonb := '{}';
begin
  select email into v_owner_mail from public.businesses where id = v_biz;
  insert into public.clients (id, business_id, full_name) values (v_client, v_biz, 'Probe Patient'), (v_client2, v_biz, 'Probe Patient Two');
  v_htn := jsonb_build_object('condition', 'hypertension', 'diagnosed_date', current_date - 400, 'diagnosed_by', 'Probe clinic',
    'baseline_notes', 'Probe baseline', 'readings', jsonb_build_array(jsonb_build_object('measure', 'blood_pressure', 'value', 162, 'value2', 98)),
    'vital_session_id', v_session, 'targets', jsonb_build_object('bp_systolic_max', 140, 'bp_diastolic_max', 90),
    'monitoring', 'Probe monitoring', 'review_interval_days', 30, 'goals', 'Probe goals');
  v_review := jsonb_build_object('control', 'partly', 'adherence', 'Sometimes Misses', 'education', 'Probe education',
    'readings', jsonb_build_array(jsonb_build_object('measure', 'blood_pressure', 'value', 148, 'value2', 92)), 'vital_session_id', v_rev_s,
    'next_review_date', current_date + 14);

  set local role authenticated;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_owner_uid, 'email', v_owner_mail, 'role', 'authenticated')::text, true);

  -- ── Recording a condition ──
  r := public.record_chronic_condition(v_cond, v_client, v_htn);
  res := res || jsonb_build_object('01_recorded', jsonb_build_object('revision', r -> 'revision', 'status', r -> 'status',
    'created_by_stamped', (r ->> 'created_by_user_id')::uuid = v_owner_uid,
    'baseline_source', (select source from public.pharmacy_vital_sessions where id = v_session),
    'profile_names_it', (select 'High Blood Pressure' = any (medical_conditions) from public.pharmacy_patient_profiles where client_id = v_client)));
  r := public.record_chronic_condition(v_cond, v_client, v_htn);
  res := res || jsonb_build_object('02_replay', r -> 'replayed');
  begin
    r := public.record_chronic_condition(v_cond, v_client, v_htn || '{"goals": "Probe other goals"}');
    res := res || jsonb_build_object('03_conflict', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('03_conflict', split_part(sqlerrm, ':', 1));
  end;
  begin
    r := public.record_chronic_condition(v_cond, v_client, v_htn || jsonb_build_object('readings',
      jsonb_build_array(jsonb_build_object('measure', 'blood_pressure', 'value', 170, 'value2', 98))));
    res := res || jsonb_build_object('04_other_readings', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('04_other_readings', split_part(sqlerrm, ':', 1));
  end;
  begin
    r := public.record_chronic_condition(gen_random_uuid(), v_client, (v_htn - 'readings') - 'vital_session_id');
    res := res || jsonb_build_object('05_duplicate', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('05_duplicate', split_part(sqlerrm, ':', 1));
  end;
  begin
    r := public.record_chronic_condition(gen_random_uuid(), v_client2, '{"condition": "diabetes", "review_interval_days": 400}');
    res := res || jsonb_build_object('06_interval', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('06_interval', split_part(sqlerrm, ':', 1));
  end;
  begin
    r := public.record_chronic_condition(gen_random_uuid(), v_client2, '{"condition": "diabetes", "review_interval_days": 90, "targets": {"bp_systolic_max": 140}}');
    res := res || jsonb_build_object('07_target', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('07_target', split_part(sqlerrm, ':', 1));
  end;

  -- ── The plan ──
  begin
    r := public.change_chronic_condition(v_cond, 0, 'plan', '{"goals": "x"}', 'Probe reason');
    res := res || jsonb_build_object('08_stale', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('08_stale', split_part(sqlerrm, ':', 1));
  end;
  r := public.change_chronic_condition(v_cond, 1, 'plan', '{"review_interval_days": 14, "targets": {"bp_systolic_max": 130, "bp_diastolic_max": 80}}', 'Probe reason');
  res := res || jsonb_build_object('09_plan_changed', jsonb_build_object('revision', r -> 'revision',
    'changed', (select jsonb_agg(k order by k) from public.pharmacy_chronic_condition_changes x, jsonb_object_keys(x.after) k where x.condition_id = v_cond and x.revision = 2)));
  begin
    r := public.change_chronic_condition(v_cond, 2, 'plan', '{"review_interval_days": 14}', 'Probe reason');
    res := res || jsonb_build_object('10_nothing_changed', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('10_nothing_changed', split_part(sqlerrm, ':', 1));
  end;

  -- ── Reviews ──
  r := public.record_chronic_review(v_rev, v_cond, v_review);
  res := res || jsonb_build_object('11_review', jsonb_build_object('control', r -> 'control',
    'next_review_moved', (select next_review_date = current_date + 14 from public.pharmacy_chronic_conditions where id = v_cond),
    'readings_saved', exists (select 1 from public.pharmacy_vital_readings where session_id = v_rev_s)));
  r := public.record_chronic_review(v_rev, v_cond, v_review);
  res := res || jsonb_build_object('12_review_replay', r -> 'replayed');
  perform public.start_medication(v_med, v_client2, jsonb_build_object('drug_name', 'Probe drug', 'start_date', current_date - 10));
  perform public.record_medication_entry(v_entry2, v_client2, 'adherence', '{"summary": "Probe", "rating": "Always"}');
  begin
    r := public.record_chronic_review(gen_random_uuid(), v_cond, jsonb_build_object('control', 'well', 'medication_entry_ids', jsonb_build_array(v_entry2)));
    res := res || jsonb_build_object('13_foreign_link', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('13_foreign_link', split_part(sqlerrm, ':', 1));
  end;
  r := public.record_chronic_review(v_rev2, v_cond, jsonb_build_object('control', 'poorly', 'review_date', current_date - 10, 'next_review_date', current_date + 5));
  res := res || jsonb_build_object('14_backdated', (select jsonb_build_object('last_review_today', last_review_date = current_date, 'last_control', last_control)
    from public.pharmacy_chronic_conditions where id = v_cond));
  r := public.add_chronic_review_note(v_note, v_rev, 'correction', 'Probe correction', 'Probe reason');
  res := res || jsonb_build_object('15_note', r -> 'kind');

  -- ── Status ──
  r := public.change_chronic_condition(v_cond, 2, 'status', '{"status": "resolved"}', 'Probe reason');
  res := res || jsonb_build_object('16_resolved', jsonb_build_object('status', r -> 'status', 'revision', r -> 'revision'));
  begin
    r := public.record_chronic_review(gen_random_uuid(), v_cond, '{"control": "well"}');
    res := res || jsonb_build_object('17_review_resolved', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('17_review_resolved', split_part(sqlerrm, ':', 1));
  end;
  begin
    r := public.change_chronic_condition(v_cond, 3, 'plan', '{"goals": "x"}', 'Probe reason');
    res := res || jsonb_build_object('18_plan_resolved', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('18_plan_resolved', split_part(sqlerrm, ':', 1));
  end;

  -- ── Direct writes ──
  begin
    update public.pharmacy_chronic_conditions set goals = 'x' where id = v_cond;
    res := res || jsonb_build_object('19_update_condition', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('19_update_condition', sqlstate);
  end;
  begin
    delete from public.pharmacy_chronic_reviews where id = v_rev;
    res := res || jsonb_build_object('20_delete_review', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('20_delete_review', sqlstate);
  end;

  r := public.delete_clients(v_biz, array[v_client]);
  res := res || jsonb_build_object('21_delete_patient', jsonb_build_object('deleted', r -> 'deleted', 'kept_reasons', r #> '{kept,0,reasons}'));

  reset role;
  select jsonb_build_object(
    'actions', (select jsonb_agg(a order by a) from (select distinct action a from public.audit_log where branch_id = v_biz and created_at >= now() - interval '1 minute' and action like 'chronic.%') t),
    'clinical_text_in_metadata', exists (select 1 from public.audit_log where branch_id = v_biz and created_at >= now() - interval '1 minute'
      and action like 'chronic.%' and metadata::text ~* 'probe'))
    into r;
  res := res || jsonb_build_object('22_audit', r);

  -- ── An account that belongs to no business ──
  set local role authenticated;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', gen_random_uuid(), 'email', 'probe-outsider@invalid.example', 'role', 'authenticated')::text, true);
  begin
    r := public.record_chronic_condition(gen_random_uuid(), v_client, '{"condition": "asthma", "review_interval_days": 30}');
    res := res || jsonb_build_object('23_outsider_records', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('23_outsider_records', split_part(sqlerrm, ':', 1));
  end;
  select jsonb_build_object('conditions', (select count(*) from public.pharmacy_chronic_conditions where client_id = v_client),
                            'reviews', (select count(*) from public.pharmacy_chronic_reviews where client_id = v_client)) into r;
  res := res || jsonb_build_object('24_outsider_sees', r);

  -- ── Signed out ──
  perform set_config('request.jwt.claims', '', true);
  set local role anon;
  begin
    select count(*) into n from public.pharmacy_chronic_conditions;
    res := res || jsonb_build_object('25_anon_reads_conditions', n);
  exception when others then res := res || jsonb_build_object('25_anon_reads_conditions', sqlstate);
  end;
  begin
    select count(*) into n from public.pharmacy_chronic_reviews;
    res := res || jsonb_build_object('26_anon_reads_reviews', n);
  exception when others then res := res || jsonb_build_object('26_anon_reads_reviews', sqlstate);
  end;
  begin
    r := public.record_chronic_condition(gen_random_uuid(), v_client, '{"condition": "asthma", "review_interval_days": 30}');
    res := res || jsonb_build_object('27_anon_records', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('27_anon_records', sqlstate);
  end;

  reset role;
  raise exception 'PROBE_RESULT %', res;
end
$probe$;

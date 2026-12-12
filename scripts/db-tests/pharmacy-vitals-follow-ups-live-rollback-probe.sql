-- Rolled-back live probe for carehub_20270309_pharmacy_vitals_follow_ups (Pharmacy Clinical Care, phase A2).
-- Paste into the Supabase SQL Editor (carehub project) AFTER the migration is applied. It works on "Test Pharmacy — QA"
-- as its owner, and ENDS WITH AN ERROR ('PROBE_RESULT ...') ON PURPOSE: the error undoes everything (the temporary
-- patient, readings, follow-ups, consultation, profile and audit rows). Read the results from that error message.
-- Nothing persists. See docs/architecture/Pharmacy-Clinical-Care.md §9.
--
-- Staff cannot be added to the QA pharmacy (its plan has expired), and the probe does not bypass that guard: the
-- member checks run as the owner, the outsider checks as an account that belongs to no business.
--
-- Run 2026-12-12 on the live database, right after the migration was applied (version 20261212074012): every
-- result below came back as expected (07, 08 and 22 as 42501: authenticated holds no UPDATE or DELETE on the tables,
-- and the guard triggers stand behind that); audit actions follow_up.attended, follow_up.rescheduled,
-- follow_up.scheduled, vitals.recorded, vitals.voided with no clinical text. Afterwards: no probe patient, and the
-- table counts unchanged (2 sessions, 5 readings, 2 follow-ups, 0 profiles, 8 consultations, 0 audit rows).
--
-- Expected:
--   01 recorded {readings 2, replayed false, staff stamped}  02 replay → replayed true  03 same id, other values → VITALS_CONFLICT
--   04 pulse 760 → VITALS_INVALID  05 future time → VITALS_INVALID  06 80/120 → VITALS_INVALID
--   07 UPDATE a reading → 42501  08 DELETE a session → 42501  09 void without reason → VITALS_REASON
--   10 voided {reason kept, name stamped}  11 void again → VITALS_VOIDED  12 profile ensured with a Patient ID: true
--   13 scheduled {status scheduled}  14 replay → same row  15 same id, other date → FOLLOWUP_CONFLICT
--   16 missed before due → FOLLOWUP_NOT_DUE  17 rescheduled → count 1  18 attended {next scheduled, session source follow_up}
--   19 next continues it: true  20 missed after attended → FOLLOWUP_CLOSED  21 cancel after attended → FOLLOWUP_CLOSED
--   22 UPDATE a follow-up → 42501  23 sign with pulse 760 → CONSULT_INVALID: vital signs: ...
--   24 follow-up yes without date → CONSULT_INCOMPLETE: follow-up date  25 signed {vital session, follow-up}
--   26 the consultation's session holds BP 128/84 and source consultation: true  27 its follow-up is linked: true
--   28 delete_clients keeps the patient {deleted 0, reasons include clinical}
--   29 audit actions (sorted) and no clinical text in their metadata
--   30 outsider records → CLINICAL_PATIENT (or CLINICAL_AUTH)  31 outsider sees sessions 0, follow-ups 0
--   32/33/34 anon reads sessions, readings, follow-ups → 42501   35 anon records → 42501

do $probe$
declare
  v_biz        constant uuid := 'd8663307-bec2-4881-a623-8df32eece770';   -- Test Pharmacy — QA
  v_owner_uid  constant uuid := 'e55ebea8-2175-4655-b73d-be2545359429';   -- its owner's account
  v_owner_mail text;
  v_client     constant uuid := gen_random_uuid();                         -- a temporary patient (fixture)
  v_session    constant uuid := gen_random_uuid();
  v_fu         constant uuid := gen_random_uuid();
  v_next       constant uuid := gen_random_uuid();
  v_fu_session constant uuid := gen_random_uuid();
  v_draft      constant uuid := gen_random_uuid();
  v_readings   constant jsonb := '[{"measure":"blood_pressure","value":"150","value2":"95"},{"measure":"pulse","value":"72"}]';
  v_complete   jsonb;
  v_reading    uuid;
  r     jsonb;
  n     integer;
  res   jsonb := '{}';
begin
  select email into v_owner_mail from public.businesses where id = v_biz;
  insert into public.clients (id, business_id, full_name) values (v_client, v_biz, 'Probe Patient');

  set local role authenticated;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_owner_uid, 'email', v_owner_mail, 'role', 'authenticated')::text, true);

  -- ── Vital signs ──
  r := public.record_vital_signs(v_session, v_client, now() - interval '5 minutes', v_readings, 'probe');
  res := res || jsonb_build_object('01_recorded', jsonb_build_object('readings', jsonb_array_length(r -> 'readings'), 'replayed', r -> 'replayed',
    'staff_stamped', coalesce(r ->> 'recorded_by_name', '') <> '' and (r ->> 'recorded_by_user_id')::uuid = v_owner_uid));
  r := public.record_vital_signs(v_session, v_client, (r ->> 'measured_at')::timestamptz, v_readings, 'probe');
  res := res || jsonb_build_object('02_replay', r -> 'replayed');
  begin
    r := public.record_vital_signs(v_session, v_client, now(), '[{"measure":"pulse","value":"80"}]', '');
    res := res || jsonb_build_object('03_conflict', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('03_conflict', split_part(sqlerrm, ':', 1));
  end;
  begin
    r := public.record_vital_signs(gen_random_uuid(), v_client, now(), '[{"measure":"pulse","value":"760"}]', '');
    res := res || jsonb_build_object('04_impossible_pulse', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('04_impossible_pulse', split_part(sqlerrm, ':', 1));
  end;
  begin
    r := public.record_vital_signs(gen_random_uuid(), v_client, now() + interval '1 day', '[{"measure":"pulse","value":"72"}]', '');
    res := res || jsonb_build_object('05_future_time', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('05_future_time', split_part(sqlerrm, ':', 1));
  end;
  begin
    r := public.record_vital_signs(gen_random_uuid(), v_client, now(), '[{"measure":"blood_pressure","value":"80","value2":"120"}]', '');
    res := res || jsonb_build_object('06_systolic_below_diastolic', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('06_systolic_below_diastolic', split_part(sqlerrm, ':', 1));
  end;
  select id into v_reading from public.pharmacy_vital_readings where session_id = v_session and measure = 'pulse';
  begin
    update public.pharmacy_vital_readings set value = 60 where id = v_reading;
    res := res || jsonb_build_object('07_update_reading', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('07_update_reading', sqlstate);
  end;
  begin
    delete from public.pharmacy_vital_sessions where id = v_session;
    res := res || jsonb_build_object('08_delete_session', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('08_delete_session', sqlstate);
  end;
  begin
    r := public.void_vital_reading(v_reading, '  ');
    res := res || jsonb_build_object('09_void_no_reason', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('09_void_no_reason', split_part(sqlerrm, ':', 1));
  end;
  r := public.void_vital_reading(v_reading, 'Probe: typing error');
  res := res || jsonb_build_object('10_voided', jsonb_build_object('reason', r -> 'void_reason', 'name_stamped', coalesce(r ->> 'voided_by_name', '') <> ''));
  begin
    r := public.void_vital_reading(v_reading, 'again');
    res := res || jsonb_build_object('11_void_again', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('11_void_again', split_part(sqlerrm, ':', 1));
  end;
  select to_jsonb(coalesce(patient_no, '') <> '') into r from public.pharmacy_patient_profiles where client_id = v_client;
  res := res || jsonb_build_object('12_profile_ensured', coalesce(r, 'false'::jsonb));

  -- ── Follow-ups ──
  r := public.schedule_pharmacy_follow_up(v_fu, v_client, jsonb_build_object('due_date', current_date + 7, 'reason', 'Probe: recheck BP', 'condition', 'Hypertension'));
  res := res || jsonb_build_object('13_scheduled', jsonb_build_object('status', r -> 'status'));
  r := public.schedule_pharmacy_follow_up(v_fu, v_client, jsonb_build_object('due_date', current_date + 7, 'reason', 'Probe: recheck BP', 'condition', 'Hypertension'));
  res := res || jsonb_build_object('14_replay_same_row', (r ->> 'id')::uuid = v_fu);
  begin
    r := public.schedule_pharmacy_follow_up(v_fu, v_client, jsonb_build_object('due_date', current_date + 8, 'reason', 'Probe: recheck BP'));
    res := res || jsonb_build_object('15_conflict', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('15_conflict', split_part(sqlerrm, ':', 1));
  end;
  begin
    r := public.record_pharmacy_follow_up_outcome(v_fu, 'missed', '{}', null, null, null);
    res := res || jsonb_build_object('16_missed_before_due', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('16_missed_before_due', split_part(sqlerrm, ':', 1));
  end;
  r := public.reschedule_pharmacy_follow_up(v_fu, current_date + 3, '09:30');
  res := res || jsonb_build_object('17_rescheduled_count', r -> 'reschedule_count');
  r := public.record_pharmacy_follow_up_outcome(v_fu, 'attended', '{"findings":"Probe findings","progress":"improved","outcome":"Probe outcome"}',
    v_fu_session, '[{"measure":"pulse","value":"70"}]', jsonb_build_object('id', v_next, 'due_date', current_date + 90, 'reason', 'Probe: quarterly review'));
  res := res || jsonb_build_object('18_attended', jsonb_build_object('status', r -> 'status', 'next', (r ->> 'next_follow_up_id')::uuid = v_next,
    'session_source', (select source from public.pharmacy_vital_sessions where id = v_fu_session)));
  select to_jsonb(previous_follow_up_id = v_fu and status = 'scheduled') into r from public.pharmacy_follow_ups where id = v_next;
  res := res || jsonb_build_object('19_next_continues_it', r);
  begin
    r := public.record_pharmacy_follow_up_outcome(v_fu, 'missed', '{}', null, null, null);
    res := res || jsonb_build_object('20_missed_after_attended', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('20_missed_after_attended', split_part(sqlerrm, ':', 1));
  end;
  begin
    r := public.cancel_pharmacy_follow_up(v_fu, 'Probe');
    res := res || jsonb_build_object('21_cancel_after_attended', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('21_cancel_after_attended', split_part(sqlerrm, ':', 1));
  end;
  begin
    update public.pharmacy_follow_ups set reason = 'changed' where id = v_next;
    res := res || jsonb_build_object('22_update_follow_up', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('22_update_follow_up', sqlstate);
  end;

  -- ── A consultation: its vital signs and follow-up join the record when signed ──
  v_complete := jsonb_build_object(
    'type_of_consultation', jsonb_build_object('selected', jsonb_build_array('chronic_review')),
    'pharmacist', jsonb_build_object('name', 'Probe Pharmacist', 'license', 'PCN-PROBE-1'),
    'consent', jsonb_build_object('agreed', true),
    'client_info', jsonb_build_object('weight', '80', 'height', '175'),
    'vitals', jsonb_build_object('bp_systolic', '128', 'bp_diastolic', '84', 'pulse', '760'),
    'assessment', jsonb_build_object('followup_yesno', 'yes', 'followup_date', (current_date + 14)::text, 'followup_plan', 'Probe: recheck BP'));
  r := public.save_consultation_draft(v_draft, v_biz, v_client, current_date, 'pharmacy', 'Probe Pharmacist', '[]', v_complete, null);
  begin
    r := public.sign_consultation_form(v_draft, 1, null);
    res := res || jsonb_build_object('23_sign_impossible_pulse', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('23_sign_impossible_pulse', sqlerrm);
  end;
  v_complete := jsonb_set(jsonb_set(v_complete, '{vitals,pulse}', '"76"'), '{assessment,followup_date}', '""');
  r := public.save_consultation_draft(v_draft, v_biz, v_client, current_date, 'pharmacy', 'Probe Pharmacist', '[]', v_complete, 1);
  begin
    r := public.sign_consultation_form(v_draft, 2, null);
    res := res || jsonb_build_object('24_follow_up_without_date', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('24_follow_up_without_date', sqlerrm);
  end;
  v_complete := jsonb_set(v_complete, '{assessment,followup_date}', to_jsonb((current_date + 14)::text));
  r := public.save_consultation_draft(v_draft, v_biz, v_client, current_date, 'pharmacy', 'Probe Pharmacist', '[]', v_complete, 2);
  r := public.sign_consultation_form(v_draft, 3, null);
  res := res || jsonb_build_object('25_signed', jsonb_build_object('status', r -> 'status', 'vital_session', r ? 'vital_session_id' and r ->> 'vital_session_id' is not null,
    'follow_up', r ? 'follow_up_id' and r ->> 'follow_up_id' is not null));
  select to_jsonb(s.source = 'consultation' and exists (select 1 from public.pharmacy_vital_readings x where x.session_id = s.id and x.measure = 'blood_pressure' and x.value = 128 and x.value2 = 84))
    into r from public.pharmacy_vital_sessions s where s.consultation_id = v_draft;
  res := res || jsonb_build_object('26_consultation_session', coalesce(r, 'false'::jsonb));
  select to_jsonb(due_date = current_date + 14 and reason = 'Probe: recheck BP' and status = 'scheduled') into r from public.pharmacy_follow_ups where consultation_id = v_draft;
  res := res || jsonb_build_object('27_consultation_follow_up', coalesce(r, 'false'::jsonb));

  r := public.delete_clients(v_biz, array[v_client]);
  res := res || jsonb_build_object('28_delete_patient', jsonb_build_object('deleted', r -> 'deleted', 'kept_reasons', r #> '{kept,0,reasons}'));

  reset role;
  select jsonb_build_object(
    'actions', (select jsonb_agg(a order by a) from (select distinct action a from public.audit_log where branch_id = v_biz and created_at >= now() - interval '1 minute' and (action like 'vitals.%' or action like 'follow_up.%')) t),
    'clinical_text_in_metadata', exists (select 1 from public.audit_log where branch_id = v_biz and created_at >= now() - interval '1 minute'
      and (action like 'vitals.%' or action like 'follow_up.%') and metadata::text ~* 'probe (findings|outcome)|typing error|recheck'))
    into r;
  res := res || jsonb_build_object('29_audit', r);

  -- ── An account that belongs to no business ──
  set local role authenticated;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', gen_random_uuid(), 'email', 'probe-outsider@invalid.example', 'role', 'authenticated')::text, true);
  begin
    r := public.record_vital_signs(gen_random_uuid(), v_client, now(), '[{"measure":"pulse","value":"72"}]', '');
    res := res || jsonb_build_object('30_outsider_records', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('30_outsider_records', split_part(sqlerrm, ':', 1));
  end;
  select jsonb_build_object('sessions', (select count(*) from public.pharmacy_vital_sessions where client_id = v_client),
                            'follow_ups', (select count(*) from public.pharmacy_follow_ups where client_id = v_client)) into r;
  res := res || jsonb_build_object('31_outsider_sees', r);

  -- ── Signed out ──
  perform set_config('request.jwt.claims', '', true);
  set local role anon;
  begin
    select count(*) into n from public.pharmacy_vital_sessions;
    res := res || jsonb_build_object('32_anon_reads_sessions', n);
  exception when others then res := res || jsonb_build_object('32_anon_reads_sessions', sqlstate);
  end;
  begin
    select count(*) into n from public.pharmacy_vital_readings;
    res := res || jsonb_build_object('33_anon_reads_readings', n);
  exception when others then res := res || jsonb_build_object('33_anon_reads_readings', sqlstate);
  end;
  begin
    select count(*) into n from public.pharmacy_follow_ups;
    res := res || jsonb_build_object('34_anon_reads_follow_ups', n);
  exception when others then res := res || jsonb_build_object('34_anon_reads_follow_ups', sqlstate);
  end;
  begin
    r := public.record_vital_signs(gen_random_uuid(), v_client, now(), '[{"measure":"pulse","value":"72"}]', '');
    res := res || jsonb_build_object('35_anon_records', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('35_anon_records', sqlstate);
  end;

  reset role;
  raise exception 'PROBE_RESULT %', res;
end
$probe$;

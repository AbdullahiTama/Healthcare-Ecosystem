-- Rolled-back live probe for carehub_20270313_pharmacy_clinical_reports (Pharmacy Clinical Care, phase A5.1).
-- Paste into the Supabase SQL Editor (carehub project) AFTER the migration is applied. It works on "Test Pharmacy — QA"
-- as its owner, and ENDS WITH AN ERROR ('PROBE_RESULT ...') ON PURPOSE: the error undoes everything (the temporary
-- patients, the consultation and its draft, the profile and every audit row). Read the results from that error
-- message. Nothing persists. See docs/architecture/Pharmacy-Clinical-Care.md §12.
--
-- The signed consultation is made the way the app makes one (save_consultation_draft, then sign_consultation_form, as
-- the owner); no guard is bypassed. The outsider checks run as an account that belongs to no business.
--
-- Run 2026-12-14 on the live database, right after the migration was applied (version 20261214103317): all 21 results
-- below came back as expected (6 audit rows, no clinical text). Afterwards: no probe patient or consultation, and 0
-- clinical_report audit rows.
-- Dry-run 2026-12-14 on PGlite (the harness pharmacy and owner in place of the QA ones, audit_log granted SELECT only to
-- authenticated as live): every result below as expected, and nothing kept (0 probe patients, consultations, audit rows).
--
-- Expected:
--   01 a patient report is recorded {logged true, action generated}
--   02 its audit row {actor the owner, actor_type owner, target patient, the scope with records; no clinical text}
--   03 sections given twice and out of order are stored once each, in the report's order [profile, vitals]
--   04 saved, printed and shared are recorded as clinical_report.saved / .printed / .shared
--   05 action 'emailed' → REPORT_INVALID   06 an unknown key → REPORT_INVALID   07 an unknown section → REPORT_INVALID
--   08 no sections → REPORT_INVALID   09 start after end → REPORT_INVALID   10 a date that is not one → REPORT_INVALID
--   11 records -1 → REPORT_INVALID   12 records 1.5 → REPORT_INVALID
--   13 a consultation report of the signed consultation → logged, its id in the audit row
--   14 a consultation report of a draft → REPORT_NOT_FOUND
--   15 the signed consultation named for another patient → REPORT_NOT_FOUND
--   16 a consultation id on a patient report → REPORT_INVALID
--   17 writing audit_log directly → 42501
--   18 audit {actions generated, printed, saved, shared; 6 rows; the consultation named; no clinical text in metadata}
--   19 outsider logs a report → CLINICAL_PATIENT   20 outsider sees the probe patient's audit rows: 0
--   21 anon logs a report → 42501

do $probe$
declare
  v_biz        constant uuid := 'd8663307-bec2-4881-a623-8df32eece770';   -- Test Pharmacy — QA
  v_owner_uid  constant uuid := 'e55ebea8-2175-4655-b73d-be2545359429';   -- its owner's account
  v_owner_mail text;
  v_client     constant uuid := gen_random_uuid();                         -- a temporary patient (fixture)
  v_client2    constant uuid := gen_random_uuid();                         -- another temporary patient (fixture)
  v_signed     constant uuid := gen_random_uuid();
  v_draft      constant uuid := gen_random_uuid();
  v_complete   constant jsonb := '{"type_of_consultation":{"selected":["Minor ailment"]},
                                   "pharmacist":{"name":"Probe Pharmacist","license":"PCN-PROBE-1"},
                                   "consent":{"agreed":true},
                                   "assessment":{"problem":"Probe problem"}}';
  v_scope      constant jsonb := jsonb_build_object('kind', 'patient', 'sections', jsonb_build_array('profile', 'consultations', 'vitals'),
                                   'from', '2026-01-01', 'to', '2026-12-31', 'records', 3);
  r     jsonb;
  n     integer;
  res   jsonb := '{}';
begin
  select email into v_owner_mail from public.businesses where id = v_biz;
  insert into public.clients (id, business_id, full_name) values (v_client, v_biz, 'Probe Patient'), (v_client2, v_biz, 'Probe Patient Two');

  set local role authenticated;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_owner_uid, 'email', v_owner_mail, 'role', 'authenticated')::text, true);

  -- Fixture: one signed consultation and one draft of the probe patient, made as the app makes them.
  r := public.save_consultation_draft(v_signed, v_biz, v_client, current_date, 'pharmacy', 'Probe Pharmacist', '[]', v_complete, null);
  r := public.sign_consultation_form(v_signed, (r ->> 'revision')::integer, null);
  r := public.save_consultation_draft(v_draft, v_biz, v_client, current_date, 'pharmacy', '', '[]', '{"note":"Probe draft"}', null);

  -- ── A patient report ──
  r := public.log_clinical_report(v_client, 'generated', v_scope);
  res := res || jsonb_build_object('01_generated', r);
  reset role;
  select jsonb_build_object('actor_is_owner', actor_id = v_owner_uid, 'actor_type', actor_type, 'target', target_type,
           'target_is_patient', target_id = v_client, 'metadata_is_scope', metadata = v_scope)
    into r from public.audit_log where target_id = v_client and action = 'clinical_report.generated' order by created_at desc limit 1;
  res := res || jsonb_build_object('02_audit_row', r);
  set local role authenticated;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_owner_uid, 'email', v_owner_mail, 'role', 'authenticated')::text, true);

  perform public.log_clinical_report(v_client2, 'generated', '{"kind":"patient","sections":["vitals","profile","vitals"]}');
  reset role;
  select metadata -> 'sections' into r from public.audit_log where target_id = v_client2 and action = 'clinical_report.generated' limit 1;
  res := res || jsonb_build_object('03_sections_once_in_order', r);
  set local role authenticated;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_owner_uid, 'email', v_owner_mail, 'role', 'authenticated')::text, true);

  perform public.log_clinical_report(v_client, 'saved', v_scope - 'records');
  perform public.log_clinical_report(v_client, 'printed', v_scope - 'records');
  r := public.log_clinical_report(v_client, 'shared', v_scope - 'records');
  res := res || jsonb_build_object('04_steps', r -> 'logged');

  -- ── Refused before anything is written ──
  begin
    r := public.log_clinical_report(v_client, 'emailed', v_scope);
    res := res || jsonb_build_object('05_action', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('05_action', split_part(sqlerrm, ':', 1));
  end;
  begin
    r := public.log_clinical_report(v_client, 'generated', v_scope || '{"note":"Probe text"}');
    res := res || jsonb_build_object('06_unknown_key', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('06_unknown_key', split_part(sqlerrm, ':', 1));
  end;
  begin
    r := public.log_clinical_report(v_client, 'generated', '{"kind":"patient","sections":["billing"]}');
    res := res || jsonb_build_object('07_unknown_section', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('07_unknown_section', split_part(sqlerrm, ':', 1));
  end;
  begin
    r := public.log_clinical_report(v_client, 'generated', '{"kind":"patient","sections":[]}');
    res := res || jsonb_build_object('08_no_sections', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('08_no_sections', split_part(sqlerrm, ':', 1));
  end;
  begin
    r := public.log_clinical_report(v_client, 'generated', v_scope || '{"from":"2026-12-31","to":"2026-01-01"}');
    res := res || jsonb_build_object('09_dates_reversed', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('09_dates_reversed', split_part(sqlerrm, ':', 1));
  end;
  begin
    r := public.log_clinical_report(v_client, 'generated', v_scope || '{"from":"2026-02-30"}');
    res := res || jsonb_build_object('10_bad_date', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('10_bad_date', split_part(sqlerrm, ':', 1));
  end;
  begin
    r := public.log_clinical_report(v_client, 'generated', v_scope || '{"records":-1}');
    res := res || jsonb_build_object('11_records_negative', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('11_records_negative', split_part(sqlerrm, ':', 1));
  end;
  begin
    r := public.log_clinical_report(v_client, 'generated', v_scope || '{"records":1.5}');
    res := res || jsonb_build_object('12_records_fraction', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('12_records_fraction', split_part(sqlerrm, ':', 1));
  end;

  -- ── One consultation ──
  r := public.log_clinical_report(v_client, 'generated', jsonb_build_object('kind', 'consultation', 'sections', jsonb_build_array('consultations'), 'consultation_id', v_signed));
  res := res || jsonb_build_object('13_consultation', r -> 'logged');
  begin
    r := public.log_clinical_report(v_client, 'generated', jsonb_build_object('kind', 'consultation', 'sections', jsonb_build_array('consultations'), 'consultation_id', v_draft));
    res := res || jsonb_build_object('14_draft', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('14_draft', split_part(sqlerrm, ':', 1));
  end;
  begin
    r := public.log_clinical_report(v_client2, 'generated', jsonb_build_object('kind', 'consultation', 'sections', jsonb_build_array('consultations'), 'consultation_id', v_signed));
    res := res || jsonb_build_object('15_other_patient', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('15_other_patient', split_part(sqlerrm, ':', 1));
  end;
  begin
    r := public.log_clinical_report(v_client, 'generated', v_scope || jsonb_build_object('consultation_id', v_signed));
    res := res || jsonb_build_object('16_id_on_patient_report', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('16_id_on_patient_report', split_part(sqlerrm, ':', 1));
  end;

  -- ── Direct writes ──
  begin
    insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
    values (v_owner_uid, 'owner', v_biz, 'clinical_report.generated', 'patient', v_client, '{}');
    res := res || jsonb_build_object('17_direct_audit_insert', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('17_direct_audit_insert', sqlstate);
  end;

  reset role;
  select jsonb_build_object(
    'actions', (select jsonb_agg(a order by a) from (select distinct action a from public.audit_log where target_id in (v_client, v_client2) and action like 'clinical_report.%') t),
    'rows', (select count(*) from public.audit_log where target_id in (v_client, v_client2) and action like 'clinical_report.%'),
    'consultation_named', exists (select 1 from public.audit_log where target_id = v_client and metadata ->> 'consultation_id' = v_signed::text),
    'clinical_text_in_metadata', exists (select 1 from public.audit_log where target_id in (v_client, v_client2)
      and action like 'clinical_report.%' and metadata::text ~* 'probe'))
    into r;
  res := res || jsonb_build_object('18_audit', r);

  -- ── An account that belongs to no business ──
  set local role authenticated;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', gen_random_uuid(), 'email', 'probe-outsider@invalid.example', 'role', 'authenticated')::text, true);
  begin
    r := public.log_clinical_report(v_client, 'generated', v_scope);
    res := res || jsonb_build_object('19_outsider_logs', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('19_outsider_logs', split_part(sqlerrm, ':', 1));
  end;
  select count(*) into n from public.audit_log where target_id = v_client;
  res := res || jsonb_build_object('20_outsider_sees', n);

  -- ── Signed out ──
  perform set_config('request.jwt.claims', '', true);
  set local role anon;
  begin
    r := public.log_clinical_report(v_client, 'generated', v_scope);
    res := res || jsonb_build_object('21_anon_logs', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('21_anon_logs', sqlstate);
  end;

  reset role;
  raise exception 'PROBE_RESULT %', res;
end
$probe$;

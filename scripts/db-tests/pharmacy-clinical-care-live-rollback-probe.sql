-- Rolled-back live probe for carehub_20270307_pharmacy_clinical_care (Pharmacy Clinical Care, phase A1).
-- Paste into the Supabase SQL Editor (carehub project) AFTER the migration is applied. It works on "Test Pharmacy — QA"
-- as two members, and ENDS WITH AN ERROR ('PROBE_RESULT ...') ON PURPOSE: the error undoes everything (the temporary
-- patient, drafts, profile, amendment and audit rows). Read the results from that error message. Nothing persists.
-- See docs/architecture/Pharmacy-Clinical-Care.md §7.
--
-- A and B are two user ids of members of the business. Drafts are private by user id, which is what A/B checks. Staff
-- cannot be added to the QA pharmacy (its plan has expired), and the probe does not bypass that guard.
--
-- Run 2026-12-11 (migration version 20261211194205); every check as expected:
--   01 create {status draft, created true, revision 1}   02 save base 1 → 2   03 replay, same content, base 1 → 2
--   04 other tab, base 1 → DRAFT_CONFLICT                 05 content kept "second"
--   06 B sees A's draft: 0   07 B saves it: CONSULT_NOT_FOUND   08 B signs it: CONSULT_NOT_FOUND   09 B updates: 0 rows
--   10 sign with nothing filled: CONSULT_INCOMPLETE: type of consultation, pharmacist name, licence number, patient consent
--   11 save complete → 3   12 sign revision 2: DRAFT_CONFLICT   13 signed {revision 4, PT-00001, signer stamped}
--   14/15 A updates/deletes the signed row: 0 rows   16 correction without reason: CONSULT_REASON
--   17 correction with reason kept, author stamped     18 amendment UPDATE: 42501
--   19 B sees the signed record: 1   20 profile {PT-00001, Penicillin, O+, [Hypertension], nka false}
--   21 B updates the signed row: 0 rows   22 "no known allergies" beside an allergy: CONSULT_INVALID
--   23 the deployed app's plain insert: {signed, signer and author = the caller, signed_at set}
--   24 delete_clients: {deleted 0, kept for [consultations, clinical]}
--   25/26/27 anon reads forms, reads profiles, saves: 42501   28 signed content unchanged: true
-- Afterwards (re-read): 8 consultations, 0 profiles, 0 amendments, no probe patient, no new audit rows.

do $probe$
declare
  v_biz        constant uuid := 'd8663307-bec2-4881-a623-8df32eece770';   -- Test Pharmacy — QA
  v_owner_uid  constant uuid := 'e55ebea8-2175-4655-b73d-be2545359429';   -- its owner's account
  v_owner_mail text;
  v_a_uid      constant uuid := gen_random_uuid();                         -- A's user id (B is the owner's own)
  v_a_mail     text;                                                      -- A: a second session of a member
  v_client     constant uuid := gen_random_uuid();                         -- a temporary patient (fixture)
  v_draft      constant uuid := gen_random_uuid();
  v_plain      constant uuid := gen_random_uuid();
  v_complete   constant jsonb := '{"type_of_consultation":{"selected":["Minor ailment"]},
                                   "pharmacist":{"name":"Probe Pharmacist","license":"PCN-PROBE-1"},
                                   "consent":{"agreed":true},
                                   "allergies":{"drug_allergies":"Penicillin"},
                                   "client_info":{"blood_group":"O+"},
                                   "medical_history":{"selected":["Hypertension"]}}';
  r     jsonb;
  n     integer;
  res   jsonb := '{}';
  v_md5 text;
begin
  select email into v_owner_mail from public.businesses where id = v_biz;
  -- A and B are two different user ids of members of the business (staff cannot be added: the QA plan has expired,
  -- and its guard is not bypassed). Drafts are private by user id, which is what this checks.
  v_a_mail := v_owner_mail;

  -- Fixture, as the migration owner.
  insert into public.clients (id, business_id, full_name) values (v_client, v_biz, 'Probe Patient');

  -- ── As A (author) ──
  set local role authenticated;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_a_uid, 'email', v_a_mail, 'role', 'authenticated')::text, true);

  r := public.save_consultation_draft(v_draft, v_biz, v_client, current_date, 'pharmacy', '', '[]', '{"note":"first"}', null);
  res := res || jsonb_build_object('01_create', jsonb_build_object('revision', r -> 'revision', 'created', r -> 'created', 'status', r -> 'status'));
  r := public.save_consultation_draft(v_draft, v_biz, v_client, current_date, 'pharmacy', '', '[]', '{"note":"second"}', 1);
  res := res || jsonb_build_object('02_save_base1', r -> 'revision');
  r := public.save_consultation_draft(v_draft, v_biz, v_client, current_date, 'pharmacy', '', '[]', '{"note":"second"}', 1);
  res := res || jsonb_build_object('03_replay_same_content_base1', r -> 'revision');
  begin
    r := public.save_consultation_draft(v_draft, v_biz, v_client, current_date, 'pharmacy', '', '[]', '{"note":"other tab"}', 1);
    res := res || jsonb_build_object('04_other_tab_base1', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('04_other_tab_base1', split_part(sqlerrm, ':', 1));
  end;
  select data -> 'note' into r from public.consultation_forms where id = v_draft;
  res := res || jsonb_build_object('05_content_kept', r);

  -- ── As the owner (B): another member of the business ──
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_owner_uid, 'email', v_owner_mail, 'role', 'authenticated')::text, true);
  select count(*) into n from public.consultation_forms where id = v_draft;
  res := res || jsonb_build_object('06_owner_sees_draft', n);
  begin
    r := public.save_consultation_draft(v_draft, v_biz, v_client, current_date, 'pharmacy', '', '[]', '{"note":"owner"}', null);
    res := res || jsonb_build_object('07_owner_saves_draft', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('07_owner_saves_draft', split_part(sqlerrm, ':', 1));
  end;
  begin
    r := public.sign_consultation_form(v_draft, 2, null);
    res := res || jsonb_build_object('08_owner_signs_draft', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('08_owner_signs_draft', split_part(sqlerrm, ':', 1));
  end;
  update public.consultation_forms set data = '{"note":"owner"}' where id = v_draft;
  get diagnostics n = row_count;
  res := res || jsonb_build_object('09_owner_update_rows', n);

  -- ── Back to A: signing ──
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_a_uid, 'email', v_a_mail, 'role', 'authenticated')::text, true);
  begin
    r := public.sign_consultation_form(v_draft, 2, null);
    res := res || jsonb_build_object('10_sign_incomplete', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('10_sign_incomplete', sqlerrm);
  end;
  r := public.save_consultation_draft(v_draft, v_biz, v_client, current_date, 'pharmacy', 'Probe Pharmacist', '[]', v_complete, 2);
  res := res || jsonb_build_object('11_save_complete', r -> 'revision');
  begin
    r := public.sign_consultation_form(v_draft, 2, null);
    res := res || jsonb_build_object('12_sign_stale_revision', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('12_sign_stale_revision', split_part(sqlerrm, ':', 1));
  end;
  r := public.sign_consultation_form(v_draft, 3, null);
  res := res || jsonb_build_object('13_signed', jsonb_build_object('status', r -> 'status', 'signer_stamped', coalesce(r ->> 'signed_by_name', '') <> '', 'patient_no', r -> 'patient_no', 'revision', r -> 'revision'));
  select md5(data::text) into v_md5 from public.consultation_forms where id = v_draft;

  update public.consultation_forms set data = '{}' where id = v_draft;
  get diagnostics n = row_count;
  res := res || jsonb_build_object('14_author_update_signed_rows', n);
  delete from public.consultation_forms where id = v_draft;
  get diagnostics n = row_count;
  res := res || jsonb_build_object('15_author_delete_signed_rows', n);

  begin
    r := public.amend_consultation_form(v_draft, 'correction', 'Allergy is amoxicillin, not penicillin.', '');
    res := res || jsonb_build_object('16_correction_no_reason', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('16_correction_no_reason', split_part(sqlerrm, ':', 1));
  end;
  r := public.amend_consultation_form(v_draft, 'correction', 'Allergy is amoxicillin, not penicillin.', 'Patient clarified at pickup.');
  res := res || jsonb_build_object('17_correction_with_reason', jsonb_build_object('kind', r -> 'kind', 'author_stamped', coalesce(r ->> 'author_name', '') <> ''));
  begin
    update public.consultation_form_amendments set body = 'changed' where consultation_id = v_draft;
    res := res || jsonb_build_object('18_amendment_update', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('18_amendment_update', sqlstate);
  end;

  -- ── B again: the signed record and the profile are shared; still unchangeable ──
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_owner_uid, 'email', v_owner_mail, 'role', 'authenticated')::text, true);
  select count(*) into n from public.consultation_forms where id = v_draft and status = 'signed';
  res := res || jsonb_build_object('19_owner_sees_signed', n);
  select jsonb_build_object('patient_no', patient_no, 'drug_allergies', drug_allergies, 'blood_group', blood_group,
                            'conditions', medical_conditions, 'nka', no_known_allergies)
    into r from public.pharmacy_patient_profiles where client_id = v_client;
  res := res || jsonb_build_object('20_profile_seen_by_owner', r);
  update public.consultation_forms set data = '{}' where id = v_draft;
  get diagnostics n = row_count;
  res := res || jsonb_build_object('21_owner_update_signed_rows', n);
  begin
    r := public.update_pharmacy_patient_profile(v_client, '{"no_known_allergies": true}');
    res := res || jsonb_build_object('22_nka_beside_allergy', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('22_nka_beside_allergy', split_part(sqlerrm, ':', 1));
  end;

  -- The deployed app's plain insert (no status): a completed form, stamped by the database.
  insert into public.consultation_forms (id, business_id, client_id, client_name, consultation_type, data, provider_name)
  values (v_plain, v_biz, v_client, 'Probe Patient', 'skincare', '{}', 'spoofed name');
  select jsonb_build_object('status', status, 'signed_by_is_caller', signed_by_user_id = v_owner_uid,
                            'created_by_is_caller', created_by_user_id = v_owner_uid, 'signed_at_set', signed_at is not null)
    into r from public.consultation_forms where id = v_plain;
  res := res || jsonb_build_object('23_plain_insert', r);

  r := public.delete_clients(v_biz, array[v_client]);
  res := res || jsonb_build_object('24_delete_patient', jsonb_build_object('deleted', r -> 'deleted', 'kept_reasons', r #> '{kept,0,reasons}'));

  -- ── Signed out ──
  perform set_config('request.jwt.claims', '', true);
  set local role anon;
  begin
    select count(*) into n from public.consultation_forms;
    res := res || jsonb_build_object('25_anon_reads_forms', n);
  exception when others then res := res || jsonb_build_object('25_anon_reads_forms', sqlstate);
  end;
  begin
    select count(*) into n from public.pharmacy_patient_profiles;
    res := res || jsonb_build_object('26_anon_reads_profiles', n);
  exception when others then res := res || jsonb_build_object('26_anon_reads_profiles', sqlstate);
  end;
  begin
    r := public.save_consultation_draft(gen_random_uuid(), v_biz, v_client, current_date, 'pharmacy', '', '[]', '{}', null);
    res := res || jsonb_build_object('27_anon_saves', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('27_anon_saves', sqlstate);
  end;

  reset role;
  select to_jsonb(md5(data::text) = v_md5) into r from public.consultation_forms where id = v_draft;
  res := res || jsonb_build_object('28_signed_content_unchanged', r);

  raise exception 'PROBE_RESULT %', res;
end
$probe$;

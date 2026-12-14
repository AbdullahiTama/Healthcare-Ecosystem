-- Rolled-back live probe for carehub_20270311_pharmacy_medications (Pharmacy Clinical Care, phase A4.1).
-- Paste into the Supabase SQL Editor (carehub project) AFTER the migration is applied. It works on "Test Pharmacy — QA"
-- as its owner, and ENDS WITH AN ERROR ('PROBE_RESULT ...') ON PURPOSE: the error undoes everything (the temporary
-- patient, medicines, changes, records, notes, programme, profile and audit rows). Read the results from that error
-- message. Nothing persists. See docs/architecture/Pharmacy-Clinical-Care.md §11.
--
-- The consultation-row link is not probed live (it needs a signed consultation of the temporary patient, which the
-- probe does not fabricate); the PGlite tests cover it (pharmacyMedications.db.test.js). The Pharmacovigilance link is
-- probed against a report of another business when one exists (13 says 'none' otherwise). The outsider checks run as
-- an account that belongs to no business.
--
-- Run 2026-12-14 on the live database, right after the migration was applied (version 20261214021455): every result
-- below came back as expected (13 MEDICATION_LINK: a report of another business existed and was refused); audit
-- actions medication.entry_adr, .entry_closed, .entry_drp, .entry_note, .modified, .started, .stopped with no clinical
-- text. Afterwards: no probe patient, 0 medicines, changes, records, notes, programmes and medication audit rows.
-- Dry-run before on PGlite (the harness pharmacy and owner in place of the QA ones): the same results.
--
-- Expected:
--   01 started {revision 1, status active, created_by stamped, 1 change 'started'}  02 replay → replayed true
--   03 same id, other dose → MEDICATION_CONFLICT  04 start tomorrow+1 → MEDICATION_INVALID  05 no drug → MEDICATION_INVALID
--   06 programme of this patient linked {programme_id}  07 stale revision → MEDICATION_STALE
--   08 modified {revision 2, before 1 tablet, after 2 tablets, reason kept}  09 nothing changed → MEDICATION_INVALID
--   10 stopped {status stopped, stop_date, revision 3}  11 change after stopping → MEDICATION_STOPPED
--   12 reconciliation with a stopped medicine → MEDICATION_LINK  13 ADR linked to another business's report → MEDICATION_LINK (or none)
--   14 ADR recorded {status recorded}  15 DRP recorded {status open}  16 outcome {closed, resolved, outcome_by stamped}
--   17 outcome again, other → MEDICATION_ENTRY_CLOSED  18 correction note {kind correction}
--   19 UPDATE a medicine directly → 42501  20 DELETE a change → 42501  21 UPDATE an entry's summary → 42501
--   22 delete_clients keeps the patient {deleted 0, reasons include clinical}
--   23 audit actions (sorted) and no clinical text in their metadata
--   24 outsider starts a medicine → CLINICAL_PATIENT  25 outsider sees medicines 0, records 0
--   26/27 anon reads medicines, records → 42501   28 anon starts a medicine → 42501

do $probe$
declare
  v_biz        constant uuid := 'd8663307-bec2-4881-a623-8df32eece770';   -- Test Pharmacy — QA
  v_owner_uid  constant uuid := 'e55ebea8-2175-4655-b73d-be2545359429';   -- its owner's account
  v_owner_mail text;
  v_client     constant uuid := gen_random_uuid();                         -- a temporary patient (fixture)
  v_med        constant uuid := gen_random_uuid();
  v_med2       constant uuid := gen_random_uuid();
  v_prog       constant uuid := gen_random_uuid();
  v_adr        constant uuid := gen_random_uuid();
  v_drp        constant uuid := gen_random_uuid();
  v_note       constant uuid := gen_random_uuid();
  v_foreign_adr uuid;
  v_amlo       jsonb := jsonb_build_object('drug_name', 'Probe amlodipine', 'strength', '5 mg', 'dose', '1 tablet', 'frequency', 'Once daily',
                          'route', 'Oral', 'indication', 'Probe indication', 'start_date', current_date - 30, 'source', 'reported');
  r     jsonb;
  n     integer;
  res   jsonb := '{}';
begin
  select email into v_owner_mail from public.businesses where id = v_biz;
  select report_id into v_foreign_adr from public.adr_reports where business_id is distinct from v_biz limit 1;
  insert into public.clients (id, business_id, full_name) values (v_client, v_biz, 'Probe Patient');

  set local role authenticated;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_owner_uid, 'email', v_owner_mail, 'role', 'authenticated')::text, true);

  -- ── The medication list ──
  r := public.start_medication(v_med, v_client, v_amlo);
  res := res || jsonb_build_object('01_started', jsonb_build_object('revision', r -> 'revision', 'status', r -> 'status',
    'created_by_stamped', (r ->> 'created_by_user_id')::uuid = v_owner_uid,
    'changes', (select jsonb_agg(action) from public.pharmacy_medication_changes where medication_id = v_med)));
  r := public.start_medication(v_med, v_client, v_amlo);
  res := res || jsonb_build_object('02_replay', r -> 'replayed');
  begin
    r := public.start_medication(v_med, v_client, v_amlo || '{"dose": "2 tablets"}');
    res := res || jsonb_build_object('03_conflict', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('03_conflict', split_part(sqlerrm, ':', 1));
  end;
  begin
    r := public.start_medication(gen_random_uuid(), v_client, v_amlo || jsonb_build_object('start_date', current_date + 2));
    res := res || jsonb_build_object('04_future_start', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('04_future_start', split_part(sqlerrm, ':', 1));
  end;
  begin
    r := public.start_medication(gen_random_uuid(), v_client, v_amlo - 'drug_name');
    res := res || jsonb_build_object('05_no_drug', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('05_no_drug', split_part(sqlerrm, ':', 1));
  end;
  r := public.create_treatment_programme(v_prog, v_client, jsonb_build_object('title', 'Probe course', 'interval_days', 1, 'start_date', current_date, 'total_sessions', 1));
  r := public.start_medication(v_med2, v_client, jsonb_build_object('drug_name', 'Probe ceftriaxone', 'start_date', current_date, 'source', 'other', 'programme_id', v_prog));
  res := res || jsonb_build_object('06_programme_linked', (r ->> 'programme_id')::uuid = v_prog);

  begin
    r := public.change_medication(v_med, 5, 'modify', '{"dose": "2 tablets"}', 'Probe');
    res := res || jsonb_build_object('07_stale', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('07_stale', split_part(sqlerrm, ':', 1));
  end;
  r := public.change_medication(v_med, 1, 'modify', jsonb_build_object('dose', '2 tablets', 'effective_date', current_date), 'Probe: not controlled');
  res := res || jsonb_build_object('08_modified', (select jsonb_build_object('revision', m.revision, 'before', c.before ->> 'dose', 'after', c.after ->> 'dose', 'reason_kept', c.reason = 'Probe: not controlled')
    from public.pharmacy_medications m join public.pharmacy_medication_changes c on c.medication_id = m.id and c.revision = 2 where m.id = v_med));
  begin
    r := public.change_medication(v_med, 2, 'modify', '{"dose": "2 tablets"}', 'Probe');
    res := res || jsonb_build_object('09_nothing_changed', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('09_nothing_changed', split_part(sqlerrm, ':', 1));
  end;
  r := public.change_medication(v_med, 2, 'stop', jsonb_build_object('stop_date', current_date), 'Probe: ankle swelling');
  res := res || jsonb_build_object('10_stopped', jsonb_build_object('status', r -> 'status', 'stop_date_ok', (r ->> 'stop_date')::date = current_date, 'revision', r -> 'revision'));
  begin
    r := public.change_medication(v_med, 3, 'modify', '{"dose": "1 tablet"}', 'Probe');
    res := res || jsonb_build_object('11_after_stop', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('11_after_stop', split_part(sqlerrm, ':', 1));
  end;

  -- ── Clinical medication records ──
  begin
    r := public.record_medication_entry(gen_random_uuid(), v_client, 'reconciliation', jsonb_build_object('summary', 'Probe', 'sources', jsonb_build_array('patient'),
      'items', jsonb_build_array(jsonb_build_object('medication_id', v_med, 'status', 'confirmed'))));
    res := res || jsonb_build_object('12_reconcile_stopped', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('12_reconcile_stopped', split_part(sqlerrm, ':', 1));
  end;
  if v_foreign_adr is null then
    res := res || jsonb_build_object('13_foreign_adr_report', 'none');
  else
    begin
      r := public.record_medication_entry(gen_random_uuid(), v_client, 'adr', jsonb_build_object('summary', 'Probe', 'medication_ids', jsonb_build_array(v_med),
        'reaction', 'Probe reaction', 'severity', 'mild', 'action', 'stopped', 'adr_report_id', v_foreign_adr));
      res := res || jsonb_build_object('13_foreign_adr_report', 'NOT REFUSED');
    exception when others then res := res || jsonb_build_object('13_foreign_adr_report', split_part(sqlerrm, ':', 1));
    end;
  end if;
  r := public.record_medication_entry(v_adr, v_client, 'adr', jsonb_build_object('summary', 'Probe: swelling', 'medication_ids', jsonb_build_array(v_med),
    'reaction', 'Probe reaction', 'severity', 'moderate', 'action', 'stopped'));
  res := res || jsonb_build_object('14_adr', r -> 'status');
  r := public.record_medication_entry(v_drp, v_client, 'drp', jsonb_build_object('summary', 'Probe: dose too high', 'medication_ids', jsonb_build_array(v_med2), 'category', 'safety'));
  res := res || jsonb_build_object('15_drp', r -> 'status');
  r := public.close_medication_entry(v_drp, 'resolved', 'Probe: dose reduced');
  res := res || jsonb_build_object('16_outcome', jsonb_build_object('status', r -> 'status', 'outcome', r -> 'outcome', 'by_stamped', (r ->> 'outcome_by_user_id')::uuid = v_owner_uid));
  begin
    r := public.close_medication_entry(v_drp, 'not_resolved', '');
    res := res || jsonb_build_object('17_outcome_again', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('17_outcome_again', split_part(sqlerrm, ':', 1));
  end;
  r := public.add_medication_entry_note(v_note, v_adr, 'correction', 'Probe: onset was earlier', 'Probe: wrong date');
  res := res || jsonb_build_object('18_correction', r -> 'kind');

  begin
    update public.pharmacy_medications set dose = 'x' where id = v_med2;
    res := res || jsonb_build_object('19_update_medicine', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('19_update_medicine', sqlstate);
  end;
  begin
    delete from public.pharmacy_medication_changes where medication_id = v_med;
    res := res || jsonb_build_object('20_delete_change', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('20_delete_change', sqlstate);
  end;
  begin
    update public.pharmacy_medication_entries set summary = 'x' where id = v_adr;
    res := res || jsonb_build_object('21_update_entry', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('21_update_entry', sqlstate);
  end;

  r := public.delete_clients(v_biz, array[v_client]);
  res := res || jsonb_build_object('22_delete_patient', jsonb_build_object('deleted', r -> 'deleted', 'kept_reasons', r #> '{kept,0,reasons}'));

  reset role;
  select jsonb_build_object(
    'actions', (select jsonb_agg(a order by a) from (select distinct action a from public.audit_log where branch_id = v_biz and created_at >= now() - interval '1 minute' and action like 'medication.%') t),
    'clinical_text_in_metadata', exists (select 1 from public.audit_log where branch_id = v_biz and created_at >= now() - interval '1 minute'
      and action like 'medication.%' and metadata::text ~* 'probe'))
    into r;
  res := res || jsonb_build_object('23_audit', r);

  -- ── An account that belongs to no business ──
  set local role authenticated;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', gen_random_uuid(), 'email', 'probe-outsider@invalid.example', 'role', 'authenticated')::text, true);
  begin
    r := public.start_medication(gen_random_uuid(), v_client, v_amlo);
    res := res || jsonb_build_object('24_outsider_starts', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('24_outsider_starts', split_part(sqlerrm, ':', 1));
  end;
  select jsonb_build_object('medicines', (select count(*) from public.pharmacy_medications where client_id = v_client),
                            'records', (select count(*) from public.pharmacy_medication_entries where client_id = v_client)) into r;
  res := res || jsonb_build_object('25_outsider_sees', r);

  -- ── Signed out ──
  perform set_config('request.jwt.claims', '', true);
  set local role anon;
  begin
    select count(*) into n from public.pharmacy_medications;
    res := res || jsonb_build_object('26_anon_reads_medicines', n);
  exception when others then res := res || jsonb_build_object('26_anon_reads_medicines', sqlstate);
  end;
  begin
    select count(*) into n from public.pharmacy_medication_entries;
    res := res || jsonb_build_object('27_anon_reads_records', n);
  exception when others then res := res || jsonb_build_object('27_anon_reads_records', sqlstate);
  end;
  begin
    r := public.start_medication(gen_random_uuid(), v_client, v_amlo);
    res := res || jsonb_build_object('28_anon_starts', 'NOT REFUSED');
  exception when others then res := res || jsonb_build_object('28_anon_starts', sqlstate);
  end;

  reset role;
  raise exception 'PROBE_RESULT %', res;
end
$probe$;

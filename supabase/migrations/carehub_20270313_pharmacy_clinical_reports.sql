-- ─────────────────────────────────────────────────────────────────────────────
-- carehub_20270313_pharmacy_clinical_reports
-- Pharmacy Clinical Care, phase A5.1: patient clinical reports. The report itself is assembled in the app from what
-- the member can already read (A1 to A4.2, RLS unchanged); this migration records who produced which report of
-- which patient and what they did with it (saved as PDF, printed, shared), so every export of a clinical record
-- leaves an audit trail.
-- Request: Platform Development Update, Part A, item 10 (Clinical Reports and PDF Export) and Part D (Save, Print,
--   Share), and §15 ("appropriate validation, permissions, error handling and audit trails").
-- Docs:  docs/architecture/Pharmacy-Clinical-Care.md §12
-- Tests: apps/carefind/src/test/clinical-care/pharmacyClinicalReports.db.test.js (PGlite, on top of carehub_20270307,
--   carehub_20270309, carehub_20270310, carehub_20270311 and carehub_20270312)
-- Needs: carehub_20270307 (version 20261211194205) and carehub_20270309 (version 20261212074012) for
--   pharmacy_clinical_member_client and consultation_forms.status.
--
-- Status: APPLIED 2026-12-14 as version 20261214103317 with the owner's go-ahead, before the app that uses it (its
--   report screens call the function created here, and produce no report when the audit row cannot be written).
--
-- Written against the live catalog read 2026-12-14 (read-only):
-- * audit_log: authenticated holds SELECT only (inserts are by SECURITY DEFINER functions and the service role);
--   columns actor_id, actor_type, branch_id, action, target_type, target_id, metadata, created_at.
-- * No clinical_report.* audit action exists yet; nothing here redefines an existing function.
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHY
-- * A patient's whole clinical history can now leave the pharmacy as a file. Reading it on screen was already limited
--   to members and audited per write; producing and sending a copy was not recorded anywhere.
--
-- WHAT
-- 1. log_clinical_report(p_client_id, p_action, p_scope): one audit_log row, action clinical_report.<p_action>
--    (generated | saved | printed | shared), target the patient, metadata the report's scope only:
--      kind     'patient' (the patient's record, whole or in part) | 'consultation' (one signed consultation)
--      sections the parts included (profile, consultations, vitals, follow_ups, treatments, medications, chronic)
--      from, to the date range (either may be absent: the whole history)
--      consultation_id (kind consultation: a signed consultation of this patient)
--      records  how many records the report held (a number, 0 to 100000)
--    Never any clinical text. Returns { logged: true, action }.
-- The app writes 'generated' before it shows the preview (no audit row, no report) and the action after the user
-- chooses it.
--
-- SECURITY
-- * SECURITY DEFINER, search_path public, pg_temp. A signed-in member of the patient's business only
--   (pharmacy_clinical_member_client: merged-away patients and other businesses' patients are not found). The actor
--   is taken from the account, never from the caller. Unknown keys, sections and actions are refused (REPORT_INVALID).
-- * Execute for authenticated (and service_role); nothing for anon or public.
-- * Who may read clinical records, and so produce a report, is unchanged (every member; CODE_AUDIT A106 is the open
--   decision). A report holds nothing the member cannot already read.
--
-- ROLLBACK (the app must be rolled back first: its report screens call this function)
--   drop function if exists public.log_clinical_report(uuid, text, jsonb);
--   Data: the audit rows stay (they are the record of what was exported).
--
-- PROBE (after applying; one DO block on the QA test pharmacy that raises at the end so nothing is kept):
--   scripts/db-tests/pharmacy-clinical-reports-live-rollback-probe.sql
-- ─────────────────────────────────────────────────────────────────────────────

create or replace function public.log_clinical_report(p_client_id uuid, p_action text, p_scope jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_business uuid := public.pharmacy_clinical_member_client(p_client_id);
  s jsonb := coalesce(p_scope, '{}'::jsonb);
  v_allowed constant text[] := array['kind', 'sections', 'from', 'to', 'consultation_id', 'records'];
  v_known constant text[] := array['profile', 'consultations', 'vitals', 'follow_ups', 'treatments', 'medications', 'chronic'];
  v_kind text := coalesce(s ->> 'kind', '');
  v_sections text[];
  v_from date;
  v_to date;
  v_consultation uuid;
  v_records integer;
  v_meta jsonb;
begin
  if p_action is null or p_action not in ('generated', 'saved', 'printed', 'shared') then
    raise exception 'REPORT_INVALID: the action is generated, saved, printed or shared' using errcode = '22023';
  end if;
  if jsonb_typeof(s) <> 'object' or exists (select 1 from jsonb_object_keys(s) k where k <> all (v_allowed)) then
    raise exception 'REPORT_INVALID: only % can be given', array_to_string(v_allowed, ', ') using errcode = '22023';
  end if;
  if v_kind not in ('patient', 'consultation') then
    raise exception 'REPORT_INVALID: the report is of the patient or of one consultation' using errcode = '22023';
  end if;

  if coalesce(jsonb_typeof(s -> 'sections'), 'null') <> 'array' or jsonb_array_length(s -> 'sections') = 0 then
    raise exception 'REPORT_INVALID: choose what the report includes' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(s -> 'sections') e
              where jsonb_typeof(e) <> 'string' or (e #>> '{}') <> all (v_known)) then
    raise exception 'REPORT_INVALID: unknown section' using errcode = '22023';
  end if;
  select array_agg(x order by array_position(v_known, x)) into v_sections
    from (select distinct e #>> '{}' x from jsonb_array_elements(s -> 'sections') e) t;

  begin
    v_from := nullif(s ->> 'from', '')::date;
    v_to := nullif(s ->> 'to', '')::date;
  exception when others then
    raise exception 'REPORT_INVALID: the dates are YYYY-MM-DD' using errcode = '22023';
  end;
  if v_from is not null and v_to is not null and v_from > v_to then
    raise exception 'REPORT_INVALID: the start date is after the end date' using errcode = '22023';
  end if;

  if s ? 'records' then
    if jsonb_typeof(s -> 'records') <> 'number' or (s ->> 'records')::numeric <> trunc((s ->> 'records')::numeric)
       or (s ->> 'records')::numeric < 0 or (s ->> 'records')::numeric > 100000 then
      raise exception 'REPORT_INVALID: records is a whole number' using errcode = '22023';
    end if;
    v_records := (s ->> 'records')::integer;
  end if;

  if v_kind = 'consultation' then
    begin
      v_consultation := (s ->> 'consultation_id')::uuid;
    exception when others then
      raise exception 'REPORT_INVALID: the consultation id is not valid' using errcode = '22023';
    end;
    if v_consultation is null or not exists (select 1 from public.consultation_forms f where f.id = v_consultation
         and f.client_id = p_client_id and f.business_id = v_business and f.status = 'signed') then
      raise exception 'REPORT_NOT_FOUND: that consultation was not found' using errcode = 'P0002';
    end if;
  elsif s ? 'consultation_id' then
    raise exception 'REPORT_INVALID: a consultation is given only for a consultation report' using errcode = '22023';
  end if;

  v_meta := jsonb_strip_nulls(jsonb_build_object('kind', v_kind, 'sections', to_jsonb(v_sections), 'from', v_from, 'to', v_to,
    'consultation_id', v_consultation, 'records', v_records));
  insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  values (auth.uid(), case when public.is_business_owner(v_business) then 'owner' else 'staff' end, v_business,
          'clinical_report.' || p_action, 'patient', p_client_id, v_meta);
  return jsonb_build_object('logged', true, 'action', p_action);
end $$;
revoke all on function public.log_clinical_report(uuid, text, jsonb) from public, anon;
grant execute on function public.log_clinical_report(uuid, text, jsonb) to authenticated, service_role;

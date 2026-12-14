-- ─────────────────────────────────────────────────────────────────────────────
-- carehub_20270311_pharmacy_medications
-- Pharmacy Clinical Care, phase A4.1: Medication Management. The patient's medication list (current and previous,
-- with every start, modification and stop kept with its date and reason) and the clinical medication records:
-- reconciliation, adherence assessment, adverse drug reaction (linked to a Pharmacovigilance report by choice),
-- drug-related problem, potential interaction, pharmacist intervention and therapy review.
-- Request: Platform Development Update, Part A, item 9 (Medication Management).
-- Docs:  docs/architecture/Pharmacy-Clinical-Care.md §11
-- Tests: apps/carefind/src/test/clinical-care/pharmacyMedications.db.test.js (PGlite, on top of carehub_20270307,
--   carehub_20270309 and carehub_20270310)
-- Needs: carehub_20270307 (version 20261211194205), carehub_20270309 (version 20261212074012) and carehub_20270310
--   (version 20261213201550).
--
-- Status: APPLIED 2026-12-14 as version 20261214021455 with the owner's go-ahead, before the app that uses it.
--   Verified after applying: md5(prosrc) of all 13 functions identical to PGlite; execute for authenticated only on
--   the five public functions (none for anon); four tables with RLS, one SELECT policy each, SELECT only for
--   authenticated, nothing for anon; the four guard triggers. The rolled-back live probe: all 28 checks as expected,
--   nothing kept. Advisors: only the known authenticated_security_definer_function_executable WARN names them.
--
-- Written against the live catalog read 2026-12-13 (read-only):
-- * None of the tables or functions created here exist. adr_reports(report_id) belongs to a business (business_id).
-- * Current medicines are only inside consultations (data.med_review.rows: id, drug, dose, frequency, prescriber,
--   indication, start_date, adherence); 1 of the 8 signed consultations has rows.
-- * No existing function is redefined. delete_clients already keeps a patient with a clinical profile ('clinical'),
--   and every write below ensures the profile first, so a patient with medication records is kept.
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHY
-- * What a patient takes now, what they stopped and why, and the pharmacist's medication work (reconciliation,
--   problems found, interventions and their outcome, reactions) had no record outside free text in each consultation.
--
-- WHAT
-- 1. pharmacy_medications: one row per medicine of a patient: drug name, strength, dose, frequency, route, duration,
--    prescriber, indication, start date, source, and optional links to one of the patient's signed consultations (and
--    the medication row in it, added once) and treatment programmes. status active | stopped; revision.
-- 2. pharmacy_medication_changes: started, modified (effective date, before and after of what changed), stopped (stop
--    date). Every change needs a reason (but the start) and the revision the screen showed (MEDICATION_STALE).
-- 3. pharmacy_medication_entries: the clinical records, one kind each (reconciliation, adherence, adr, drp,
--    interaction, intervention, therapy_review), with the medicines they concern, optional consultation, programme and
--    (for an ADR) Pharmacovigilance report links, a summary and the kind's own validated details. A drug-related
--    problem or an intervention is open until its outcome is recorded, once.
-- 4. pharmacy_medication_entry_notes: addenda and corrections (with the reason) beside a recorded entry.
-- 5. Functions: start_medication, change_medication (modify | stop), record_medication_entry,
--    close_medication_entry, add_medication_entry_note. Idempotent on the ids the app chooses.
-- Every write audits (audit_log) with ids, kinds, statuses and dates only, never clinical text.
--
-- SECURITY
-- * New tables: RLS on; members of the patient's business SELECT; nothing else for authenticated; nothing for anon.
--   Writes only through SECURITY DEFINER functions (search_path public, pg_temp) that require a signed-in member of the
--   patient's business (pharmacy_clinical_member_client), refuse merged-away patients, read another business's record
--   as not found, and stamp who and when from the account.
-- * Every linked record must be the same patient's (medicines, consultation, programme) or the same business's (ADR
--   report); the link stores the id only, so reading an ADR report still follows the ADR module's own rules.
-- * Guard triggers: a medicine is never deleted and never changes patient; a stopped medicine is final; every change is
--   a new revision. Changes and notes refuse UPDATE and DELETE; an entry only gains its outcome once. For every role.
-- * Who may read and record is unchanged from A1 to A3 (every member; CODE_AUDIT A106 is the open decision).
--
-- ROLLBACK (the app must be rolled back first: its screens call these functions)
--   drop function if exists public.start_medication(uuid, uuid, jsonb);
--   drop function if exists public.change_medication(uuid, integer, text, jsonb, text);
--   drop function if exists public.record_medication_entry(uuid, uuid, text, jsonb);
--   drop function if exists public.close_medication_entry(uuid, text, text);
--   drop function if exists public.add_medication_entry_note(uuid, uuid, text, text, text);
--   drop function if exists public.pharmacy_medication_json(uuid);
--   drop function if exists public.pharmacy_medication_for_update(uuid);
--   drop function if exists public.pharmacy_medication_links(uuid, uuid, jsonb, text);
--   drop function if exists public.pharmacy_clinical_text(jsonb, text, integer, boolean, text);
--   drop function if exists public.pharmacy_clinical_date(jsonb, text, boolean, text);
--   Data: keep the four tables (clinical records).
--
-- PROBE (after applying; one DO block on the QA test pharmacy that raises at the end so nothing is kept):
--   scripts/db-tests/pharmacy-medications-live-rollback-probe.sql
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1. Small helpers ───────────────────────────────────────────────────────────
-- A trimmed text field of p, at most p_max characters; '' when absent; p_required raises when empty. p_code names the
-- error ('MEDICATION_INVALID', ...). The same rule as pharmacy_treatment_text, with the caller's error code.
create or replace function public.pharmacy_clinical_text(p jsonb, p_key text, p_max integer, p_required boolean, p_code text)
returns text language plpgsql immutable set search_path = public, pg_temp as $$
declare
  v text;
begin
  if p ? p_key and jsonb_typeof(p -> p_key) not in ('string', 'null') then
    raise exception '%: % must be text', p_code, replace(p_key, '_', ' ') using errcode = '22023';
  end if;
  v := coalesce(btrim(p ->> p_key), '');
  if p_required and v = '' then
    raise exception '%: % is required', p_code, replace(p_key, '_', ' ') using errcode = '22023';
  end if;
  if length(v) > p_max then
    raise exception '%: % is limited to % characters', p_code, replace(p_key, '_', ' '), p_max using errcode = '22023';
  end if;
  return v;
end $$;
revoke all on function public.pharmacy_clinical_text(jsonb, text, integer, boolean, text) from public, anon, authenticated;

-- A 'YYYY-MM-DD' date field of p; null when absent or empty; p_required raises when empty.
create or replace function public.pharmacy_clinical_date(p jsonb, p_key text, p_required boolean, p_code text)
returns date language plpgsql immutable set search_path = public, pg_temp as $$
declare
  v text := coalesce(btrim(p ->> p_key), '');
begin
  if v = '' then
    if p_required then
      raise exception '%: % is required', p_code, replace(p_key, '_', ' ') using errcode = '22023';
    end if;
    return null;
  end if;
  if v !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    raise exception '%: % must be a date', p_code, replace(p_key, '_', ' ') using errcode = '22023';
  end if;
  begin
    return v::date;
  exception when others then
    raise exception '%: that % does not exist', p_code, replace(p_key, '_', ' ') using errcode = '22023';
  end;
end $$;
revoke all on function public.pharmacy_clinical_date(jsonb, text, boolean, text) from public, anon, authenticated;

-- ── 2. Tables ──────────────────────────────────────────────────────────────────
create table if not exists public.pharmacy_medications (
  id uuid primary key,
  business_id uuid not null references public.businesses(id),
  client_id uuid not null references public.clients(id),
  drug_name text not null,
  strength text not null default '',
  dose text not null default '',
  frequency text not null default '',
  route text not null default '',
  duration text not null default '',
  prescriber text not null default '',
  indication text not null default '',
  start_date date not null,
  source text not null default 'reported',
  consultation_id uuid references public.consultation_forms(id),
  consultation_row_id text,
  programme_id uuid references public.pharmacy_treatment_programmes(id),
  status text not null default 'active',
  stop_date date,
  stop_reason text not null default '',
  revision integer not null default 1,
  stopped_by_user_id uuid,
  stopped_by_name text not null default '',
  created_by_user_id uuid,
  created_by_name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint pharmacy_medications_source check (source in ('reported', 'dispensed', 'prescription', 'discharge', 'consultation', 'other')),
  constraint pharmacy_medications_status check (status in ('active', 'stopped')),
  constraint pharmacy_medications_stopped check ((status = 'stopped') = (stop_date is not null)
    and (status = 'active' or length(btrim(stop_reason)) > 0) and (stop_date is null or stop_date >= start_date)),
  constraint pharmacy_medications_row check (consultation_row_id is null or consultation_id is not null),
  constraint pharmacy_medications_lengths check (length(btrim(drug_name)) between 1 and 200 and length(strength) <= 100
    and length(dose) <= 100 and length(frequency) <= 100 and length(route) <= 60 and length(duration) <= 100
    and length(prescriber) <= 120 and length(indication) <= 200 and length(stop_reason) <= 1000
    and length(coalesce(consultation_row_id, '')) <= 100),
  constraint pharmacy_medications_revision check (revision >= 1)
);
create index if not exists pharmacy_medications_client_idx on public.pharmacy_medications (client_id, status, start_date desc);
create index if not exists pharmacy_medications_business_idx on public.pharmacy_medications (business_id, status);
create unique index if not exists pharmacy_medications_consultation_row_idx on public.pharmacy_medications (consultation_id, consultation_row_id)
  where consultation_row_id is not null;

create table if not exists public.pharmacy_medication_changes (
  id uuid primary key default gen_random_uuid(),
  medication_id uuid not null references public.pharmacy_medications(id),
  business_id uuid not null references public.businesses(id),
  action text not null,
  revision integer not null,
  effective_date date not null,
  before jsonb not null default '{}'::jsonb,
  after jsonb not null default '{}'::jsonb,
  reason text not null default '',
  author_user_id uuid,
  author_name text not null default '',
  created_at timestamptz not null default now(),
  constraint pharmacy_medication_changes_action check (action in ('started', 'modified', 'stopped')),
  constraint pharmacy_medication_changes_reason check (length(reason) <= 1000 and (action = 'started' or length(btrim(reason)) > 0)),
  constraint pharmacy_medication_changes_revision unique (medication_id, revision)
);

create table if not exists public.pharmacy_medication_entries (
  id uuid primary key,
  business_id uuid not null references public.businesses(id),
  client_id uuid not null references public.clients(id),
  kind text not null,
  entry_date date not null,
  medication_ids uuid[] not null default '{}',
  consultation_id uuid references public.consultation_forms(id),
  programme_id uuid references public.pharmacy_treatment_programmes(id),
  adr_report_id uuid references public.adr_reports(report_id),
  summary text not null,
  details jsonb not null default '{}'::jsonb,
  status text not null default 'recorded',
  outcome text not null default '',
  outcome_detail text not null default '',
  outcome_at timestamptz,
  outcome_by_user_id uuid,
  outcome_by_name text not null default '',
  author_user_id uuid,
  author_name text not null default '',
  created_at timestamptz not null default now(),
  constraint pharmacy_medication_entries_kind check (kind in ('reconciliation', 'adherence', 'adr', 'drp', 'interaction', 'intervention', 'therapy_review')),
  constraint pharmacy_medication_entries_status check (status in ('recorded', 'open', 'closed')
    and ((status = 'recorded') = (kind not in ('drp', 'intervention')))
    and ((status = 'closed') = (outcome_at is not null)) and ((status = 'closed') = (outcome <> ''))),
  constraint pharmacy_medication_entries_adr check (adr_report_id is null or kind = 'adr'),
  constraint pharmacy_medication_entries_lengths check (length(btrim(summary)) between 1 and 4000 and length(outcome_detail) <= 2000
    and cardinality(medication_ids) <= 50 and jsonb_typeof(details) = 'object')
);
create index if not exists pharmacy_medication_entries_client_idx on public.pharmacy_medication_entries (client_id, entry_date desc);
create index if not exists pharmacy_medication_entries_open_idx on public.pharmacy_medication_entries (business_id, created_at) where status = 'open';

create table if not exists public.pharmacy_medication_entry_notes (
  id uuid primary key,
  entry_id uuid not null references public.pharmacy_medication_entries(id),
  business_id uuid not null references public.businesses(id),
  kind text not null default 'addendum',
  body text not null,
  reason text not null default '',
  author_user_id uuid,
  author_name text not null default '',
  created_at timestamptz not null default now(),
  constraint pharmacy_medication_entry_notes_kind check (kind in ('addendum', 'correction')),
  constraint pharmacy_medication_entry_notes_body check (length(btrim(body)) between 1 and 4000 and length(reason) <= 500
    and (kind = 'addendum' or length(btrim(reason)) > 0))
);
create index if not exists pharmacy_medication_entry_notes_entry_idx on public.pharmacy_medication_entry_notes (entry_id, created_at);

alter table public.pharmacy_medications enable row level security;
alter table public.pharmacy_medication_changes enable row level security;
alter table public.pharmacy_medication_entries enable row level security;
alter table public.pharmacy_medication_entry_notes enable row level security;
drop policy if exists "pharmacy medications of own business" on public.pharmacy_medications;
create policy "pharmacy medications of own business" on public.pharmacy_medications
  for select to authenticated using (business_id in (select public.current_business_ids()));
drop policy if exists "pharmacy medication changes of own business" on public.pharmacy_medication_changes;
create policy "pharmacy medication changes of own business" on public.pharmacy_medication_changes
  for select to authenticated using (business_id in (select public.current_business_ids()));
drop policy if exists "pharmacy medication entries of own business" on public.pharmacy_medication_entries;
create policy "pharmacy medication entries of own business" on public.pharmacy_medication_entries
  for select to authenticated using (business_id in (select public.current_business_ids()));
drop policy if exists "pharmacy medication entry notes of own business" on public.pharmacy_medication_entry_notes;
create policy "pharmacy medication entry notes of own business" on public.pharmacy_medication_entry_notes
  for select to authenticated using (business_id in (select public.current_business_ids()));
revoke all on table public.pharmacy_medications, public.pharmacy_medication_changes,
  public.pharmacy_medication_entries, public.pharmacy_medication_entry_notes from anon, authenticated;
grant select on table public.pharmacy_medications, public.pharmacy_medication_changes,
  public.pharmacy_medication_entries, public.pharmacy_medication_entry_notes to authenticated;

-- ── 3. Guards (every role: the functions below are the only writers) ──────────
create or replace function public.guard_pharmacy_medication()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'MEDICATION_FIXED: medication records are part of the clinical record and cannot be deleted' using errcode = '55000';
  end if;
  if (new.id, new.business_id, new.client_id, new.start_date, new.source, new.consultation_id, new.consultation_row_id,
      new.created_by_user_id, new.created_by_name, new.created_at)
     is distinct from (old.id, old.business_id, old.client_id, old.start_date, old.source, old.consultation_id,
      old.consultation_row_id, old.created_by_user_id, old.created_by_name, old.created_at) then
    raise exception 'MEDICATION_FIXED: whose medicine it is, when it started and where it came from cannot be changed' using errcode = '55000';
  end if;
  if old.status <> 'active' then
    raise exception 'MEDICATION_STOPPED: this medicine was stopped; start it again as a new record' using errcode = '55000';
  end if;
  if new.revision <> old.revision + 1 then
    raise exception 'MEDICATION_FIXED: every change to a medicine is a new revision' using errcode = '55000';
  end if;
  return new;
end $$;
revoke all on function public.guard_pharmacy_medication() from public, anon, authenticated;
drop trigger if exists guard_pharmacy_medication on public.pharmacy_medications;
create trigger guard_pharmacy_medication before update or delete on public.pharmacy_medications
  for each row execute function public.guard_pharmacy_medication();

-- An entry is fixed once recorded; an open problem or intervention gains its outcome once, and nothing else changes.
create or replace function public.guard_pharmacy_medication_entry()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'MEDICATION_FIXED: medication records are part of the clinical record and cannot be deleted' using errcode = '55000';
  end if;
  if old.status <> 'open' or new.status <> 'closed'
     or (to_jsonb(new) - array['status', 'outcome', 'outcome_detail', 'outcome_at', 'outcome_by_user_id', 'outcome_by_name'])
        is distinct from (to_jsonb(old) - array['status', 'outcome', 'outcome_detail', 'outcome_at', 'outcome_by_user_id', 'outcome_by_name']) then
    raise exception 'MEDICATION_ENTRY_CLOSED: a recorded entry cannot be changed; add a note beside it' using errcode = '55000';
  end if;
  return new;
end $$;
revoke all on function public.guard_pharmacy_medication_entry() from public, anon, authenticated;
drop trigger if exists guard_pharmacy_medication_entry on public.pharmacy_medication_entries;
create trigger guard_pharmacy_medication_entry before update or delete on public.pharmacy_medication_entries
  for each row execute function public.guard_pharmacy_medication_entry();

create or replace function public.guard_pharmacy_medication_history()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  raise exception 'MEDICATION_FIXED: medication changes and notes are part of the clinical record and cannot be changed or deleted' using errcode = '55000';
end $$;
revoke all on function public.guard_pharmacy_medication_history() from public, anon, authenticated;
drop trigger if exists guard_pharmacy_medication_change on public.pharmacy_medication_changes;
create trigger guard_pharmacy_medication_change before update or delete on public.pharmacy_medication_changes
  for each row execute function public.guard_pharmacy_medication_history();
drop trigger if exists guard_pharmacy_medication_entry_note on public.pharmacy_medication_entry_notes;
create trigger guard_pharmacy_medication_entry_note before update or delete on public.pharmacy_medication_entry_notes
  for each row execute function public.guard_pharmacy_medication_history();

-- ── 4. Internal: reading, locking, links ───────────────────────────────────────
-- A medicine as the app reads it: the row and its changes in order.
create or replace function public.pharmacy_medication_json(p_id uuid)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select to_jsonb(m) || jsonb_build_object(
    'changes', coalesce((select jsonb_agg(to_jsonb(c) order by c.revision) from public.pharmacy_medication_changes c where c.medication_id = m.id), '[]'::jsonb))
  from public.pharmacy_medications m where m.id = p_id
$$;
revoke all on function public.pharmacy_medication_json(uuid) from public, anon, authenticated;

-- A medicine of a business the caller belongs to, locked, whose patient is not merged away; else not found.
create or replace function public.pharmacy_medication_for_update(p_id uuid)
returns public.pharmacy_medications language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v public.pharmacy_medications;
begin
  if auth.uid() is null then
    raise exception 'CLINICAL_AUTH: sign in first' using errcode = '42501';
  end if;
  select * into v from public.pharmacy_medications where id = p_id for update;
  if not found or v.business_id not in (select public.current_business_ids()) then
    raise exception 'MEDICATION_NOT_FOUND: that medicine was not found' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.clients c where c.id = v.client_id and c.merged_into_client_id is null) then
    raise exception 'CLINICAL_PATIENT: that patient was not found' using errcode = 'P0002';
  end if;
  return v;
end $$;
revoke all on function public.pharmacy_medication_for_update(uuid) from public, anon, authenticated;

-- The optional links of p (consultation_id, programme_id, and for p_kind 'adr' adr_report_id), each checked to be the
-- patient's (or, for the report, the business's). Returns {consultation_id, programme_id, adr_report_id} as ids or null.
create or replace function public.pharmacy_medication_links(p_business_id uuid, p_client_id uuid, p jsonb, p_kind text)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_consultation uuid;
  v_programme uuid;
  v_report uuid;
begin
  begin
    v_consultation := nullif(btrim(coalesce(p ->> 'consultation_id', '')), '')::uuid;
    v_programme := nullif(btrim(coalesce(p ->> 'programme_id', '')), '')::uuid;
    v_report := nullif(btrim(coalesce(p ->> 'adr_report_id', '')), '')::uuid;
  exception when others then
    raise exception 'MEDICATION_INVALID: a linked record id is not valid' using errcode = '22023';
  end;
  if v_consultation is not null and not exists (select 1 from public.consultation_forms f where f.id = v_consultation
       and f.client_id = p_client_id and f.business_id = p_business_id and f.status = 'signed') then
    raise exception 'MEDICATION_LINK: that consultation is not a completed consultation of this patient' using errcode = 'P0002';
  end if;
  if v_programme is not null and not exists (select 1 from public.pharmacy_treatment_programmes t where t.id = v_programme
       and t.client_id = p_client_id and t.business_id = p_business_id) then
    raise exception 'MEDICATION_LINK: that treatment programme is not one of this patient''s' using errcode = 'P0002';
  end if;
  if v_report is not null then
    if p_kind is distinct from 'adr' then
      raise exception 'MEDICATION_INVALID: only an adverse drug reaction links to a Pharmacovigilance report' using errcode = '22023';
    end if;
    if not exists (select 1 from public.adr_reports r where r.report_id = v_report and r.business_id = p_business_id) then
      raise exception 'MEDICATION_LINK: that Pharmacovigilance report is not one of this business''s' using errcode = 'P0002';
    end if;
  end if;
  return jsonb_build_object('consultation_id', v_consultation, 'programme_id', v_programme, 'adr_report_id', v_report);
end $$;
revoke all on function public.pharmacy_medication_links(uuid, uuid, jsonb, text) from public, anon, authenticated;

-- ── 5. Starting a medicine ─────────────────────────────────────────────────────
-- p_details: drug_name (required), strength, dose, frequency, route, duration, prescriber, indication, start_date
-- (required; a past date, or today), source (reported | dispensed | prescription |
-- discharge | consultation | other), consultation_id, consultation_row_id (a medication row of that consultation,
-- added once), programme_id.
create or replace function public.start_medication(p_id uuid, p_client_id uuid, p_details jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_business uuid := public.pharmacy_clinical_member_client(p_client_id);
  d jsonb := coalesce(p_details, '{}'::jsonb);
  v_allowed constant text[] := array['drug_name', 'strength', 'dose', 'frequency', 'route', 'duration', 'prescriber',
    'indication', 'start_date', 'source', 'consultation_id', 'consultation_row_id', 'programme_id'];
  v_source text := coalesce(nullif(btrim(d ->> 'source'), ''), 'reported');
  v_start date;
  v_links jsonb;
  v_row text;
  v_drug text;
  v_existing public.pharmacy_medications;
  v_name text;
  v public.pharmacy_medications;
begin
  if p_id is null then
    raise exception 'MEDICATION_INVALID: the medicine needs an id' using errcode = '22023';
  end if;
  if jsonb_typeof(d) <> 'object' or exists (select 1 from jsonb_object_keys(d) k where k <> all (v_allowed)) then
    raise exception 'MEDICATION_INVALID: only % can be given', array_to_string(v_allowed, ', ') using errcode = '22023';
  end if;
  if v_source not in ('reported', 'dispensed', 'prescription', 'discharge', 'consultation', 'other') then
    raise exception 'MEDICATION_INVALID: the source is reported, dispensed, prescription, discharge, consultation or other' using errcode = '22023';
  end if;
  v_drug := public.pharmacy_clinical_text(d, 'drug_name', 200, true, 'MEDICATION_INVALID');
  v_start := public.pharmacy_clinical_date(d, 'start_date', true, 'MEDICATION_INVALID');
  if v_start < date '1900-01-01' or v_start > current_date + 1 then
    raise exception 'MEDICATION_INVALID: the start date cannot be in the future' using errcode = '22023';
  end if;
  v_links := public.pharmacy_medication_links(v_business, p_client_id, d, null);
  v_row := nullif(public.pharmacy_clinical_text(d, 'consultation_row_id', 100, false, 'MEDICATION_INVALID'), '');
  if v_row is not null then
    if v_links ->> 'consultation_id' is null then
      raise exception 'MEDICATION_INVALID: a consultation medication row needs its consultation' using errcode = '22023';
    end if;
    if not exists (select 1 from public.consultation_forms f, jsonb_array_elements(coalesce(f.data #> '{med_review,rows}', '[]'::jsonb)) r
                    where f.id = (v_links ->> 'consultation_id')::uuid and r ->> 'id' = v_row) then
      raise exception 'MEDICATION_LINK: that medication row is not in the consultation' using errcode = 'P0002';
    end if;
  end if;

  -- A replayed start whose first reply was lost is answered as it stands. It must carry the same details as the first
  -- start: compared with the 'started' change (which never changes), not the medicine, so a replay that arrives after
  -- a Modify is still recognised, and a different dose, source or link under the same id is a conflict.
  select * into v_existing from public.pharmacy_medications where id = p_id;
  if found then
    if v_existing.business_id = v_business and v_existing.client_id = p_client_id and v_existing.created_by_user_id = auth.uid()
       and v_existing.start_date = v_start and v_existing.source = v_source
       and v_existing.consultation_id is not distinct from (v_links ->> 'consultation_id')::uuid
       and v_existing.consultation_row_id is not distinct from v_row
       and v_existing.programme_id is not distinct from (v_links ->> 'programme_id')::uuid
       and (select c.after from public.pharmacy_medication_changes c where c.medication_id = p_id and c.revision = 1)
           = jsonb_build_object('drug_name', v_drug,
               'strength', public.pharmacy_clinical_text(d, 'strength', 100, false, 'MEDICATION_INVALID'),
               'dose', public.pharmacy_clinical_text(d, 'dose', 100, false, 'MEDICATION_INVALID'),
               'frequency', public.pharmacy_clinical_text(d, 'frequency', 100, false, 'MEDICATION_INVALID'),
               'route', public.pharmacy_clinical_text(d, 'route', 60, false, 'MEDICATION_INVALID'),
               'duration', public.pharmacy_clinical_text(d, 'duration', 100, false, 'MEDICATION_INVALID'),
               'prescriber', public.pharmacy_clinical_text(d, 'prescriber', 120, false, 'MEDICATION_INVALID'),
               'indication', public.pharmacy_clinical_text(d, 'indication', 200, false, 'MEDICATION_INVALID')) then
      return public.pharmacy_medication_json(p_id) || jsonb_build_object('replayed', true);
    end if;
    raise exception 'MEDICATION_CONFLICT: this medicine was already recorded with other details' using errcode = '55000';
  end if;
  if v_row is not null and exists (select 1 from public.pharmacy_medications m
       where m.consultation_id = (v_links ->> 'consultation_id')::uuid and m.consultation_row_id = v_row) then
    raise exception 'MEDICATION_CONFLICT: that consultation medicine is already on the list' using errcode = '55000';
  end if;

  perform public.pharmacy_profile_ensure(v_business, p_client_id);
  v_name := coalesce(public.consultation_actor_name(v_business), '');
  insert into public.pharmacy_medications (id, business_id, client_id, drug_name, strength, dose, frequency, route, duration,
    prescriber, indication, start_date, source, consultation_id, consultation_row_id, programme_id, created_by_user_id, created_by_name)
  values (p_id, v_business, p_client_id, v_drug,
    public.pharmacy_clinical_text(d, 'strength', 100, false, 'MEDICATION_INVALID'),
    public.pharmacy_clinical_text(d, 'dose', 100, false, 'MEDICATION_INVALID'),
    public.pharmacy_clinical_text(d, 'frequency', 100, false, 'MEDICATION_INVALID'),
    public.pharmacy_clinical_text(d, 'route', 60, false, 'MEDICATION_INVALID'),
    public.pharmacy_clinical_text(d, 'duration', 100, false, 'MEDICATION_INVALID'),
    public.pharmacy_clinical_text(d, 'prescriber', 120, false, 'MEDICATION_INVALID'),
    public.pharmacy_clinical_text(d, 'indication', 200, false, 'MEDICATION_INVALID'),
    v_start, v_source, (v_links ->> 'consultation_id')::uuid, v_row, (v_links ->> 'programme_id')::uuid, auth.uid(), v_name)
  returning * into v;
  insert into public.pharmacy_medication_changes (medication_id, business_id, action, revision, effective_date, after, author_user_id, author_name)
  values (v.id, v.business_id, 'started', 1, v.start_date,
    jsonb_build_object('drug_name', v.drug_name, 'strength', v.strength, 'dose', v.dose, 'frequency', v.frequency, 'route', v.route,
      'duration', v.duration, 'prescriber', v.prescriber, 'indication', v.indication),
    auth.uid(), v_name);
  insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  values (auth.uid(), case when public.is_business_owner(v_business) then 'owner' else 'staff' end, v_business,
          'medication.started', 'medication', v.id,
          jsonb_build_object('client_id', p_client_id, 'source', v.source, 'start_date', v.start_date,
            'consultation_id', v.consultation_id, 'programme_id', v.programme_id));
  return public.pharmacy_medication_json(v.id) || jsonb_build_object('replayed', false);
end $$;
revoke all on function public.start_medication(uuid, uuid, jsonb) from public, anon;
grant execute on function public.start_medication(uuid, uuid, jsonb) to authenticated, service_role;

-- ── 6. Modifying or stopping a medicine ────────────────────────────────────────
-- p_revision is the revision the caller read; a medicine changed since is refused (MEDICATION_STALE), never overwritten.
--   modify: strength, dose, frequency, route, duration, prescriber, indication, effective_date (default today).
--   stop:   stop_date (default today).
-- Both need p_reason. The change row keeps only what changed (before and after).
create or replace function public.change_medication(p_id uuid, p_revision integer, p_action text, p_details jsonb default '{}'::jsonb,
  p_reason text default '')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v public.pharmacy_medications := public.pharmacy_medication_for_update(p_id);
  n public.pharmacy_medications;
  d jsonb := coalesce(p_details, '{}'::jsonb);
  v_reason text := coalesce(btrim(p_reason), '');
  v_name text := coalesce(public.consultation_actor_name(v.business_id), '');
  v_allowed text[];
  v_date date;
  v_before jsonb;
  v_after jsonb;
begin
  if p_action is null or p_action not in ('modify', 'stop') then
    raise exception 'MEDICATION_INVALID: the change is modify or stop' using errcode = '22023';
  end if;
  if v.status <> 'active' then
    raise exception 'MEDICATION_STOPPED: this medicine was stopped; start it again as a new record' using errcode = '55000';
  end if;
  if p_revision is distinct from v.revision then
    raise exception 'MEDICATION_STALE: this medicine was changed since you opened it; reload it and try again' using errcode = '40001';
  end if;
  if length(v_reason) = 0 or length(v_reason) > 1000 then
    raise exception 'MEDICATION_INVALID: give the reason for the change (up to 1,000 characters)' using errcode = '22023';
  end if;
  v_allowed := case p_action
    when 'modify' then array['strength', 'dose', 'frequency', 'route', 'duration', 'prescriber', 'indication', 'effective_date']
    else array['stop_date'] end;
  if jsonb_typeof(d) <> 'object' or exists (select 1 from jsonb_object_keys(d) k where k <> all (v_allowed)) then
    raise exception 'MEDICATION_INVALID: only % can be given', array_to_string(v_allowed, ', ') using errcode = '22023';
  end if;
  v_date := coalesce(public.pharmacy_clinical_date(d, case p_action when 'modify' then 'effective_date' else 'stop_date' end,
    false, 'MEDICATION_INVALID'), current_date);
  if v_date < v.start_date or v_date > current_date + 1 then
    raise exception 'MEDICATION_INVALID: the date must be from the start of the medicine up to today' using errcode = '22023';
  end if;
  n := v;
  n.revision := v.revision + 1;
  n.updated_at := now();

  if p_action = 'modify' then
    if d ? 'strength' then n.strength := public.pharmacy_clinical_text(d, 'strength', 100, false, 'MEDICATION_INVALID'); end if;
    if d ? 'dose' then n.dose := public.pharmacy_clinical_text(d, 'dose', 100, false, 'MEDICATION_INVALID'); end if;
    if d ? 'frequency' then n.frequency := public.pharmacy_clinical_text(d, 'frequency', 100, false, 'MEDICATION_INVALID'); end if;
    if d ? 'route' then n.route := public.pharmacy_clinical_text(d, 'route', 60, false, 'MEDICATION_INVALID'); end if;
    if d ? 'duration' then n.duration := public.pharmacy_clinical_text(d, 'duration', 100, false, 'MEDICATION_INVALID'); end if;
    if d ? 'prescriber' then n.prescriber := public.pharmacy_clinical_text(d, 'prescriber', 120, false, 'MEDICATION_INVALID'); end if;
    if d ? 'indication' then n.indication := public.pharmacy_clinical_text(d, 'indication', 200, false, 'MEDICATION_INVALID'); end if;
    v_before := jsonb_build_object('strength', v.strength, 'dose', v.dose, 'frequency', v.frequency, 'route', v.route,
      'duration', v.duration, 'prescriber', v.prescriber, 'indication', v.indication);
    v_after := jsonb_build_object('strength', n.strength, 'dose', n.dose, 'frequency', n.frequency, 'route', n.route,
      'duration', n.duration, 'prescriber', n.prescriber, 'indication', n.indication);
    if v_before = v_after then
      raise exception 'MEDICATION_INVALID: nothing was changed' using errcode = '22023';
    end if;
    -- Only what changed is kept in the history.
    select coalesce(jsonb_object_agg(b.key, b.value), '{}'::jsonb), coalesce(jsonb_object_agg(b.key, v_after -> b.key), '{}'::jsonb)
      into v_before, v_after
      from jsonb_each(v_before) b where b.value is distinct from v_after -> b.key;
  else
    n.status := 'stopped';
    n.stop_date := v_date;
    n.stop_reason := v_reason;
    n.stopped_by_user_id := auth.uid();
    n.stopped_by_name := v_name;
    v_before := jsonb_build_object('status', 'active');
    v_after := jsonb_build_object('status', 'stopped', 'stop_date', v_date);
  end if;

  update public.pharmacy_medications set strength = n.strength, dose = n.dose, frequency = n.frequency, route = n.route,
    duration = n.duration, prescriber = n.prescriber, indication = n.indication, status = n.status, stop_date = n.stop_date,
    stop_reason = n.stop_reason, stopped_by_user_id = n.stopped_by_user_id, stopped_by_name = n.stopped_by_name,
    revision = n.revision, updated_at = n.updated_at
  where id = v.id returning * into n;
  insert into public.pharmacy_medication_changes (medication_id, business_id, action, revision, effective_date, before, after,
    reason, author_user_id, author_name)
  values (n.id, n.business_id, case p_action when 'modify' then 'modified' else 'stopped' end, n.revision, v_date,
    v_before, v_after, v_reason, auth.uid(), v_name);
  insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  values (auth.uid(), case when public.is_business_owner(n.business_id) then 'owner' else 'staff' end, n.business_id,
          'medication.' || case p_action when 'modify' then 'modified' else 'stopped' end, 'medication', n.id,
          jsonb_build_object('client_id', n.client_id, 'revision', n.revision, 'effective_date', v_date,
            'fields', (select jsonb_agg(k) from jsonb_object_keys(v_after) k)));
  return public.pharmacy_medication_json(n.id);
end $$;
revoke all on function public.change_medication(uuid, integer, text, jsonb, text) from public, anon;
grant execute on function public.change_medication(uuid, integer, text, jsonb, text) to authenticated, service_role;

-- ── 7. Clinical medication records ─────────────────────────────────────────────
-- p_kind and p_details (summary is required for every kind; entry_date defaults to today; medication_ids are the
-- patient's medicines it concerns; consultation_id and programme_id are optional links):
--   reconciliation: sources (patient | carer | prescription | discharge | other_pharmacy | records, at least one),
--                   items ([{medication_id, status: confirmed | discrepancy, note}], the patient's active medicines; a
--                   discrepancy needs its note).
--   adherence:      rating (Always | Sometimes Misses | Often Misses), barriers, plan.
--   adr:            reaction (required), onset_date, severity (mild | moderate | severe | life_threatening), action
--                   (none | dose_reduced | stopped | treated | other), reaction_outcome (recovered | recovering |
--                   not_recovered | unknown | fatal | ''), suspected_drug (when not on the list); a medicine or a
--                   suspected drug is required; adr_report_id links the business's Pharmacovigilance report.
--   drp:            category (indication | effectiveness | safety | adherence | interaction | other), recommendation.
--                   Open until close_medication_entry.
--   interaction:    severity (minor | moderate | major), other_drug, management; two drugs at least (medicines and
--                   other_drug together).
--   intervention:   type (counselling | dose_change | stop_advised | start_advised | referral | prescriber_contact |
--                   other), recipient (patient | carer | prescriber | other). Open until close_medication_entry.
--   therapy_review: findings, recommendations, next_review_date.
create or replace function public.record_medication_entry(p_id uuid, p_client_id uuid, p_kind text, p_details jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_business uuid := public.pharmacy_clinical_member_client(p_client_id);
  d jsonb := coalesce(p_details, '{}'::jsonb);
  v_common constant text[] := array['summary', 'entry_date', 'medication_ids', 'consultation_id', 'programme_id'];
  v_allowed text[];
  v_summary text;
  v_date date;
  v_meds uuid[] := '{}';
  v_links jsonb;
  v_details jsonb := '{}'::jsonb;
  v_existing public.pharmacy_medication_entries;
  v public.pharmacy_medication_entries;
  v_name text;
  e jsonb;
  v_items jsonb := '[]'::jsonb;
begin
  if p_id is null then
    raise exception 'MEDICATION_INVALID: the record needs an id' using errcode = '22023';
  end if;
  if p_kind is null or p_kind not in ('reconciliation', 'adherence', 'adr', 'drp', 'interaction', 'intervention', 'therapy_review') then
    raise exception 'MEDICATION_INVALID: unknown kind of medication record' using errcode = '22023';
  end if;
  v_allowed := v_common || case p_kind
    when 'reconciliation' then array['sources', 'items']
    when 'adherence' then array['rating', 'barriers', 'plan']
    when 'adr' then array['reaction', 'onset_date', 'severity', 'action', 'reaction_outcome', 'suspected_drug', 'adr_report_id']
    when 'drp' then array['category', 'recommendation']
    when 'interaction' then array['severity', 'other_drug', 'management']
    when 'intervention' then array['type', 'recipient']
    else array['findings', 'recommendations', 'next_review_date'] end;
  if jsonb_typeof(d) <> 'object' or exists (select 1 from jsonb_object_keys(d) k where k <> all (v_allowed)) then
    raise exception 'MEDICATION_INVALID: only % can be given', array_to_string(v_allowed, ', ') using errcode = '22023';
  end if;
  v_summary := public.pharmacy_clinical_text(d, 'summary', 4000, true, 'MEDICATION_INVALID');
  v_date := coalesce(public.pharmacy_clinical_date(d, 'entry_date', false, 'MEDICATION_INVALID'), current_date);
  if v_date < current_date - 3660 or v_date > current_date + 1 then
    raise exception 'MEDICATION_INVALID: the date cannot be in the future' using errcode = '22023';
  end if;
  if d ? 'medication_ids' and jsonb_typeof(d -> 'medication_ids') not in ('array', 'null') then
    raise exception 'MEDICATION_INVALID: medication_ids must be a list' using errcode = '22023';
  end if;
  begin
    select coalesce(array_agg(distinct x::uuid), '{}') into v_meds from jsonb_array_elements_text(coalesce(d -> 'medication_ids', '[]'::jsonb)) x;
  exception when others then
    raise exception 'MEDICATION_INVALID: a medicine id is not valid' using errcode = '22023';
  end;
  if cardinality(v_meds) > 50 then
    raise exception 'MEDICATION_INVALID: at most 50 medicines in one record' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(v_meds) m where not exists (select 1 from public.pharmacy_medications pm
               where pm.id = m and pm.client_id = p_client_id and pm.business_id = v_business)) then
    raise exception 'MEDICATION_LINK: a medicine named is not on this patient''s list' using errcode = 'P0002';
  end if;
  v_links := public.pharmacy_medication_links(v_business, p_client_id, d, p_kind);

  if p_kind = 'reconciliation' then
    if jsonb_typeof(coalesce(d -> 'sources', 'null'::jsonb)) <> 'array' or jsonb_array_length(d -> 'sources') = 0
       or exists (select 1 from jsonb_array_elements(d -> 'sources') s where jsonb_typeof(s) <> 'string'
                   or (s #>> '{}') not in ('patient', 'carer', 'prescription', 'discharge', 'other_pharmacy', 'records')) then
      raise exception 'MEDICATION_INVALID: choose the sources checked (patient, carer, prescription, discharge, other pharmacy, records)' using errcode = '22023';
    end if;
    if jsonb_typeof(coalesce(d -> 'items', '[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(d -> 'items', '[]'::jsonb)) > 50 then
      raise exception 'MEDICATION_INVALID: items must be a list of at most 50 medicines' using errcode = '22023';
    end if;
    for e in select * from jsonb_array_elements(coalesce(d -> 'items', '[]'::jsonb)) loop
      if jsonb_typeof(e) <> 'object' or coalesce(e ->> 'status', '') not in ('confirmed', 'discrepancy')
         or exists (select 1 from jsonb_object_keys(e) k where k not in ('medication_id', 'status', 'note')) then
        raise exception 'MEDICATION_INVALID: each item is a medicine marked confirmed or discrepancy' using errcode = '22023';
      end if;
      if not exists (select 1 from public.pharmacy_medications pm where pm.id::text = e ->> 'medication_id'
                      and pm.client_id = p_client_id and pm.business_id = v_business and pm.status = 'active') then
        raise exception 'MEDICATION_LINK: a reconciled medicine is not on this patient''s current list' using errcode = 'P0002';
      end if;
      if e ->> 'status' = 'discrepancy' and public.pharmacy_clinical_text(e, 'note', 500, true, 'MEDICATION_INVALID') = '' then
        raise exception 'MEDICATION_INVALID: describe the discrepancy' using errcode = '22023';
      end if;
      v_items := v_items || jsonb_build_array(jsonb_build_object('medication_id', e ->> 'medication_id', 'status', e ->> 'status',
        'note', public.pharmacy_clinical_text(e, 'note', 500, false, 'MEDICATION_INVALID')));
    end loop;
    if (select count(distinct x ->> 'medication_id') from jsonb_array_elements(v_items) x) <> jsonb_array_length(v_items) then
      raise exception 'MEDICATION_INVALID: a medicine is reconciled once' using errcode = '22023';
    end if;
    select coalesce(array_agg(distinct x::uuid), '{}') into v_meds
      from (select unnest(v_meds)::text x union select i ->> 'medication_id' from jsonb_array_elements(v_items) i) u;
    v_details := jsonb_build_object('sources', (select jsonb_agg(distinct s) from jsonb_array_elements(d -> 'sources') s), 'items', v_items);
  elsif p_kind = 'adherence' then
    if coalesce(d ->> 'rating', '') not in ('Always', 'Sometimes Misses', 'Often Misses') then
      raise exception 'MEDICATION_INVALID: the adherence is Always, Sometimes Misses or Often Misses' using errcode = '22023';
    end if;
    v_details := jsonb_build_object('rating', d ->> 'rating',
      'barriers', public.pharmacy_clinical_text(d, 'barriers', 2000, false, 'MEDICATION_INVALID'),
      'plan', public.pharmacy_clinical_text(d, 'plan', 2000, false, 'MEDICATION_INVALID'));
  elsif p_kind = 'adr' then
    if coalesce(d ->> 'severity', '') not in ('mild', 'moderate', 'severe', 'life_threatening') then
      raise exception 'MEDICATION_INVALID: the severity is mild, moderate, severe or life-threatening' using errcode = '22023';
    end if;
    if coalesce(d ->> 'action', '') not in ('none', 'dose_reduced', 'stopped', 'treated', 'other') then
      raise exception 'MEDICATION_INVALID: choose the action taken' using errcode = '22023';
    end if;
    if coalesce(d ->> 'reaction_outcome', '') not in ('', 'recovered', 'recovering', 'not_recovered', 'unknown', 'fatal') then
      raise exception 'MEDICATION_INVALID: the outcome is recovered, recovering, not recovered, unknown or fatal' using errcode = '22023';
    end if;
    if cardinality(v_meds) = 0 and public.pharmacy_clinical_text(d, 'suspected_drug', 200, false, 'MEDICATION_INVALID') = '' then
      raise exception 'MEDICATION_INVALID: name the suspected medicine' using errcode = '22023';
    end if;
    v_details := jsonb_build_object('reaction', public.pharmacy_clinical_text(d, 'reaction', 500, true, 'MEDICATION_INVALID'),
      'onset_date', public.pharmacy_clinical_date(d, 'onset_date', false, 'MEDICATION_INVALID'),
      'severity', d ->> 'severity', 'action', d ->> 'action', 'reaction_outcome', coalesce(d ->> 'reaction_outcome', ''),
      'suspected_drug', public.pharmacy_clinical_text(d, 'suspected_drug', 200, false, 'MEDICATION_INVALID'));
    if (v_details ->> 'onset_date')::date > current_date + 1 then
      raise exception 'MEDICATION_INVALID: the onset date cannot be in the future' using errcode = '22023';
    end if;
  elsif p_kind = 'drp' then
    if coalesce(d ->> 'category', '') not in ('indication', 'effectiveness', 'safety', 'adherence', 'interaction', 'other') then
      raise exception 'MEDICATION_INVALID: the category is indication, effectiveness, safety, adherence, interaction or other' using errcode = '22023';
    end if;
    v_details := jsonb_build_object('category', d ->> 'category',
      'recommendation', public.pharmacy_clinical_text(d, 'recommendation', 2000, false, 'MEDICATION_INVALID'));
  elsif p_kind = 'interaction' then
    if coalesce(d ->> 'severity', '') not in ('minor', 'moderate', 'major') then
      raise exception 'MEDICATION_INVALID: the severity is minor, moderate or major' using errcode = '22023';
    end if;
    if cardinality(v_meds) + (public.pharmacy_clinical_text(d, 'other_drug', 200, false, 'MEDICATION_INVALID') <> '')::integer < 2 then
      raise exception 'MEDICATION_INVALID: an interaction is between two medicines at least' using errcode = '22023';
    end if;
    v_details := jsonb_build_object('severity', d ->> 'severity',
      'other_drug', public.pharmacy_clinical_text(d, 'other_drug', 200, false, 'MEDICATION_INVALID'),
      'management', public.pharmacy_clinical_text(d, 'management', 2000, false, 'MEDICATION_INVALID'));
  elsif p_kind = 'intervention' then
    if coalesce(d ->> 'type', '') not in ('counselling', 'dose_change', 'stop_advised', 'start_advised', 'referral', 'prescriber_contact', 'other') then
      raise exception 'MEDICATION_INVALID: choose what the intervention was' using errcode = '22023';
    end if;
    if coalesce(d ->> 'recipient', '') not in ('patient', 'carer', 'prescriber', 'other') then
      raise exception 'MEDICATION_INVALID: the intervention is made to the patient, a carer, the prescriber or other' using errcode = '22023';
    end if;
    v_details := jsonb_build_object('type', d ->> 'type', 'recipient', d ->> 'recipient');
  else
    v_details := jsonb_build_object('findings', public.pharmacy_clinical_text(d, 'findings', 4000, false, 'MEDICATION_INVALID'),
      'recommendations', public.pharmacy_clinical_text(d, 'recommendations', 4000, false, 'MEDICATION_INVALID'),
      'next_review_date', public.pharmacy_clinical_date(d, 'next_review_date', false, 'MEDICATION_INVALID'));
    if (v_details ->> 'next_review_date')::date < current_date then
      raise exception 'MEDICATION_INVALID: the next review is from today on' using errcode = '22023';
    end if;
  end if;

  -- A replayed record whose first reply was lost is answered as it stands; it must carry the same details (a record
  -- never changes, but for an outcome), else the same id with other details is a conflict.
  select * into v_existing from public.pharmacy_medication_entries where id = p_id;
  if found then
    if v_existing.business_id = v_business and v_existing.client_id = p_client_id and v_existing.kind = p_kind
       and v_existing.author_user_id = auth.uid() and v_existing.summary = v_summary and v_existing.entry_date = v_date
       and v_existing.medication_ids = v_meds and v_existing.details = v_details
       and v_existing.consultation_id is not distinct from (v_links ->> 'consultation_id')::uuid
       and v_existing.programme_id is not distinct from (v_links ->> 'programme_id')::uuid
       and v_existing.adr_report_id is not distinct from (v_links ->> 'adr_report_id')::uuid then
      return to_jsonb(v_existing) || jsonb_build_object('replayed', true);
    end if;
    raise exception 'MEDICATION_CONFLICT: this record was already made with other details' using errcode = '55000';
  end if;

  perform public.pharmacy_profile_ensure(v_business, p_client_id);
  v_name := coalesce(public.consultation_actor_name(v_business), '');
  insert into public.pharmacy_medication_entries (id, business_id, client_id, kind, entry_date, medication_ids, consultation_id,
    programme_id, adr_report_id, summary, details, status, author_user_id, author_name)
  values (p_id, v_business, p_client_id, p_kind, v_date, v_meds, (v_links ->> 'consultation_id')::uuid,
    (v_links ->> 'programme_id')::uuid, (v_links ->> 'adr_report_id')::uuid, v_summary, v_details,
    case when p_kind in ('drp', 'intervention') then 'open' else 'recorded' end, auth.uid(), v_name)
  returning * into v;
  insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  values (auth.uid(), case when public.is_business_owner(v_business) then 'owner' else 'staff' end, v_business,
          'medication.entry_' || p_kind, 'medication_entry', v.id,
          jsonb_build_object('client_id', p_client_id, 'entry_date', v.entry_date, 'medications', cardinality(v.medication_ids),
            'consultation_id', v.consultation_id, 'programme_id', v.programme_id, 'adr_report_id', v.adr_report_id));
  return to_jsonb(v) || jsonb_build_object('replayed', false);
end $$;
revoke all on function public.record_medication_entry(uuid, uuid, text, jsonb) from public, anon;
grant execute on function public.record_medication_entry(uuid, uuid, text, jsonb) to authenticated, service_role;

-- ── 8. The outcome of a drug-related problem or an intervention (once) ─────────
--   drp:          resolved | partly_resolved | not_resolved | not_accepted
--   intervention: accepted | declined | no_response
create or replace function public.close_medication_entry(p_entry_id uuid, p_outcome text, p_detail text default '')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v public.pharmacy_medication_entries;
  v_detail text := coalesce(btrim(p_detail), '');
begin
  if auth.uid() is null then
    raise exception 'CLINICAL_AUTH: sign in first' using errcode = '42501';
  end if;
  select * into v from public.pharmacy_medication_entries where id = p_entry_id for update;
  if not found or v.business_id not in (select public.current_business_ids())
     or not exists (select 1 from public.clients c where c.id = v.client_id and c.merged_into_client_id is null) then
    raise exception 'MEDICATION_NOT_FOUND: that record was not found' using errcode = 'P0002';
  end if;
  if v.kind not in ('drp', 'intervention') then
    raise exception 'MEDICATION_INVALID: only a drug-related problem or an intervention has an outcome to record' using errcode = '22023';
  end if;
  if p_outcome is null or (v.kind = 'drp' and p_outcome not in ('resolved', 'partly_resolved', 'not_resolved', 'not_accepted'))
     or (v.kind = 'intervention' and p_outcome not in ('accepted', 'declined', 'no_response')) then
    raise exception 'MEDICATION_INVALID: that is not an outcome of this record' using errcode = '22023';
  end if;
  if length(v_detail) > 2000 then
    raise exception 'MEDICATION_INVALID: the outcome detail is limited to 2,000 characters' using errcode = '22023';
  end if;
  if v.status = 'closed' then
    if v.outcome = p_outcome and v.outcome_detail = v_detail and v.outcome_by_user_id = auth.uid() then
      return to_jsonb(v) || jsonb_build_object('replayed', true);
    end if;
    raise exception 'MEDICATION_ENTRY_CLOSED: its outcome is already recorded; add a note beside it' using errcode = '55000';
  end if;
  update public.pharmacy_medication_entries set status = 'closed', outcome = p_outcome, outcome_detail = v_detail,
    outcome_at = now(), outcome_by_user_id = auth.uid(), outcome_by_name = coalesce(public.consultation_actor_name(v.business_id), '')
  where id = v.id returning * into v;
  insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  values (auth.uid(), case when public.is_business_owner(v.business_id) then 'owner' else 'staff' end, v.business_id,
          'medication.entry_closed', 'medication_entry', v.id,
          jsonb_build_object('client_id', v.client_id, 'kind', v.kind, 'outcome', v.outcome));
  return to_jsonb(v) || jsonb_build_object('replayed', false);
end $$;
revoke all on function public.close_medication_entry(uuid, text, text) from public, anon;
grant execute on function public.close_medication_entry(uuid, text, text) to authenticated, service_role;

-- ── 9. Notes beside a recorded entry ───────────────────────────────────────────
create or replace function public.add_medication_entry_note(p_id uuid, p_entry_id uuid, p_kind text, p_text text, p_reason text default '')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  e public.pharmacy_medication_entries;
  v_kind text := coalesce(nullif(btrim(p_kind), ''), 'addendum');
  v_body text := coalesce(btrim(p_text), '');
  v_reason text := coalesce(btrim(p_reason), '');
  v_existing public.pharmacy_medication_entry_notes;
  v public.pharmacy_medication_entry_notes;
begin
  if auth.uid() is null then
    raise exception 'CLINICAL_AUTH: sign in first' using errcode = '42501';
  end if;
  select * into e from public.pharmacy_medication_entries where id = p_entry_id;
  if not found or e.business_id not in (select public.current_business_ids())
     or not exists (select 1 from public.clients c where c.id = e.client_id and c.merged_into_client_id is null) then
    raise exception 'MEDICATION_NOT_FOUND: that record was not found' using errcode = 'P0002';
  end if;
  if p_id is null then
    raise exception 'MEDICATION_INVALID: the note needs an id' using errcode = '22023';
  end if;
  if v_kind not in ('addendum', 'correction') then
    raise exception 'MEDICATION_INVALID: a note is an addendum or a correction' using errcode = '22023';
  end if;
  if length(v_body) = 0 or length(v_body) > 4000 then
    raise exception 'MEDICATION_INVALID: write the note (up to 4,000 characters)' using errcode = '22023';
  end if;
  if length(v_reason) > 500 or (v_kind = 'correction' and v_reason = '') then
    raise exception 'MEDICATION_INVALID: a correction needs the reason (up to 500 characters)' using errcode = '22023';
  end if;
  select * into v_existing from public.pharmacy_medication_entry_notes where id = p_id;
  if found then
    if v_existing.entry_id = e.id and v_existing.kind = v_kind and v_existing.body = v_body and v_existing.reason = v_reason
       and v_existing.author_user_id = auth.uid() then
      return to_jsonb(v_existing) || jsonb_build_object('replayed', true);
    end if;
    raise exception 'MEDICATION_CONFLICT: this note was already added with other words' using errcode = '55000';
  end if;
  insert into public.pharmacy_medication_entry_notes (id, entry_id, business_id, kind, body, reason, author_user_id, author_name)
  values (p_id, e.id, e.business_id, v_kind, v_body, v_reason, auth.uid(), coalesce(public.consultation_actor_name(e.business_id), ''))
  returning * into v;
  insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  values (auth.uid(), case when public.is_business_owner(e.business_id) then 'owner' else 'staff' end, e.business_id,
          'medication.entry_note', 'medication_entry', e.id,
          jsonb_build_object('client_id', e.client_id, 'note_id', v.id, 'kind', v.kind));
  return to_jsonb(v) || jsonb_build_object('replayed', false);
end $$;
revoke all on function public.add_medication_entry_note(uuid, uuid, text, text, text) from public, anon;
grant execute on function public.add_medication_entry_note(uuid, uuid, text, text, text) to authenticated, service_role;

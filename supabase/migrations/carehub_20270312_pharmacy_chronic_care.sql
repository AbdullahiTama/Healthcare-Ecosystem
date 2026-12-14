-- ─────────────────────────────────────────────────────────────────────────────
-- carehub_20270312_pharmacy_chronic_care
-- Pharmacy Clinical Care, phase A4.2: Chronic Disease Management. One record per diagnosed chronic condition of a
-- patient (hypertension, diabetes, asthma, heart disease and others) with its baseline and its care and monitoring
-- plan (targets, what is monitored, the review interval, the patient's goals), and the reviews of it over time
-- (readings saved as vital signs, control, adherence, symptoms, lifestyle, education and counselling, interventions,
-- referral, outcome, next review).
-- Request: Platform Development Update, Part A, item 8 (Chronic Disease Management).
-- Docs:  docs/architecture/Pharmacy-Clinical-Care.md §11
-- Tests: apps/carefind/src/test/clinical-care/pharmacyChronicCare.db.test.js (PGlite, on top of carehub_20270307,
--   carehub_20270309, carehub_20270310 and carehub_20270311)
-- Needs: carehub_20270307 (version 20261211194205), carehub_20270309 (version 20261212074012), carehub_20270310
--   (version 20261213201550) and carehub_20270311 (version 20261214021455).
--
-- Status: APPLIED 2026-12-14 as version 20261214100037 with the owner's go-ahead, before the app that uses it (its
--   Chronic Disease Management screens call the functions created here).
--
-- Written against the live catalog read 2026-12-14 (read-only):
-- * None of the tables or functions created here exist.
-- * The only chronic record is the profile's medical_conditions (a list of names the consultation also sets, e.g.
--   'High Blood Pressure'); a consultation's chronic review is free text.
-- * No existing function is redefined. Readings go through pharmacy_vitals_insert (carehub_20270309) unchanged, as
--   source 'reading', so they are vital signs like any other. delete_clients already keeps a patient with a clinical
--   profile, and every write below ensures the profile first.
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHY
-- * A patient's long-term conditions had no record of their own: no plan, no targets, no review schedule, and no
--   way to follow control over time beside the readings.
--
-- WHAT
-- 1. pharmacy_chronic_conditions: one row per condition of a patient: condition, detail, diagnosed date and by whom,
--    baseline (notes and readings, fixed once recorded), status active | in_remission | resolved, the plan (targets,
--    monitoring, review interval, next review, goals), the last review's date and control, revision.
--    One open (not resolved) record per patient, condition and detail.
-- 2. pharmacy_chronic_condition_changes: created, plan_changed and status_changed with before and after of what
--    changed and the reason; each needs the revision the screen showed (CHRONIC_STALE).
-- 3. pharmacy_chronic_reviews: one row per review: date, readings (a vital signs session), control, adherence,
--    symptoms, lifestyle, education and counselling, interventions (text and links to the patient's medication
--    records), referral, outcome, next review. A review moves the condition's next review (no revision: it is not a
--    plan change, so an open plan edit is not made stale by it).
-- 4. pharmacy_chronic_review_notes: addenda and corrections (with the reason) beside a review.
-- 5. Functions: record_chronic_condition, change_chronic_condition (plan | status), record_chronic_review,
--    add_chronic_review_note. Idempotent on the ids the app chooses; the same id with any other detail is refused
--    (CHRONIC_CONFLICT).
-- Recording a condition adds its name to the profile's medical_conditions when it is not there (the consultation's
-- names), so the profile and the condition list agree. Every write audits (audit_log) with ids, statuses and dates
-- only, never clinical text.
--
-- SECURITY
-- * New tables: RLS on; members of the patient's business SELECT; nothing else for authenticated; nothing for anon.
--   Writes only through SECURITY DEFINER functions (search_path public, pg_temp) that require a signed-in member of the
--   patient's business (pharmacy_clinical_member_client), refuse merged-away patients, read another business's record
--   as not found, and stamp who and when from the account.
-- * Linked medication records must be the same patient's; readings are written through the A2 insert with the same
--   business and patient.
-- * Guard triggers: a condition is never deleted and never changes patient, condition or baseline; every plan or
--   status change is a new revision; without one only the review dates and control may move. Changes, reviews and
--   notes refuse UPDATE and DELETE. For every role.
-- * Who may read and record is unchanged from A1 to A4.1 (every member; CODE_AUDIT A106 is the open decision).
--
-- ROLLBACK (the app must be rolled back first: its screens call these functions)
--   drop function if exists public.record_chronic_condition(uuid, uuid, jsonb);
--   drop function if exists public.change_chronic_condition(uuid, integer, text, jsonb, text);
--   drop function if exists public.record_chronic_review(uuid, uuid, jsonb);
--   drop function if exists public.add_chronic_review_note(uuid, uuid, text, text, text);
--   drop function if exists public.pharmacy_chronic_condition_json(uuid);
--   drop function if exists public.pharmacy_chronic_for_update(uuid);
--   drop function if exists public.pharmacy_chronic_plan(jsonb, jsonb);
--   drop function if exists public.pharmacy_chronic_readings(uuid, uuid, jsonb, timestamptz, text);
--   drop function if exists public.pharmacy_chronic_readings_match(uuid, uuid, uuid, jsonb);
--   Data: keep the four tables (clinical records). The profile names added stay (they are true).
--
-- PROBE (after applying; one DO block on the QA test pharmacy that raises at the end so nothing is kept):
--   scripts/db-tests/pharmacy-chronic-care-live-rollback-probe.sql
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1. Tables ──────────────────────────────────────────────────────────────────
create table if not exists public.pharmacy_chronic_conditions (
  id uuid primary key,
  business_id uuid not null references public.businesses(id),
  client_id uuid not null references public.clients(id),
  condition text not null,
  condition_label text not null default '',
  diagnosed_date date,
  diagnosed_by text not null default '',
  baseline_notes text not null default '',
  baseline_session_id uuid references public.pharmacy_vital_sessions(id),
  status text not null default 'active',
  targets jsonb not null default '{}'::jsonb,
  monitoring text not null default '',
  review_interval_days integer not null,
  next_review_date date not null,
  goals text not null default '',
  last_review_date date,
  last_control text not null default '',
  revision integer not null default 1,
  created_by_user_id uuid,
  created_by_name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint pharmacy_chronic_conditions_condition check (condition in ('hypertension', 'diabetes', 'asthma', 'heart_disease',
    'sickle_cell', 'epilepsy', 'thyroid', 'kidney', 'other')),
  constraint pharmacy_chronic_conditions_other check (condition <> 'other' or length(btrim(condition_label)) > 0),
  constraint pharmacy_chronic_conditions_status check (status in ('active', 'in_remission', 'resolved')),
  constraint pharmacy_chronic_conditions_control check (last_control in ('', 'well', 'partly', 'poorly', 'not_assessed')),
  constraint pharmacy_chronic_conditions_interval check (review_interval_days between 7 and 365),
  constraint pharmacy_chronic_conditions_lengths check (length(condition_label) <= 100 and length(diagnosed_by) <= 120
    and length(baseline_notes) <= 2000 and length(monitoring) <= 2000 and length(goals) <= 2000 and jsonb_typeof(targets) = 'object'),
  constraint pharmacy_chronic_conditions_revision check (revision >= 1)
);
create unique index if not exists pharmacy_chronic_conditions_open_idx on public.pharmacy_chronic_conditions
  (client_id, condition, lower(condition_label)) where status <> 'resolved';
create index if not exists pharmacy_chronic_conditions_due_idx on public.pharmacy_chronic_conditions (business_id, next_review_date)
  where status <> 'resolved';
create index if not exists pharmacy_chronic_conditions_client_idx on public.pharmacy_chronic_conditions (client_id);

create table if not exists public.pharmacy_chronic_condition_changes (
  id uuid primary key default gen_random_uuid(),
  condition_id uuid not null references public.pharmacy_chronic_conditions(id),
  business_id uuid not null references public.businesses(id),
  action text not null,
  revision integer not null,
  before jsonb not null default '{}'::jsonb,
  after jsonb not null default '{}'::jsonb,
  reason text not null default '',
  author_user_id uuid,
  author_name text not null default '',
  created_at timestamptz not null default now(),
  constraint pharmacy_chronic_condition_changes_action check (action in ('created', 'plan_changed', 'status_changed')),
  constraint pharmacy_chronic_condition_changes_reason check (length(reason) <= 1000 and (action = 'created' or length(btrim(reason)) > 0)),
  constraint pharmacy_chronic_condition_changes_revision unique (condition_id, revision)
);

create table if not exists public.pharmacy_chronic_reviews (
  id uuid primary key,
  condition_id uuid not null references public.pharmacy_chronic_conditions(id),
  business_id uuid not null references public.businesses(id),
  client_id uuid not null references public.clients(id),
  review_date date not null,
  vital_session_id uuid references public.pharmacy_vital_sessions(id),
  control text not null,
  adherence text not null default '',
  symptoms text not null default '',
  lifestyle text not null default '',
  education text not null default '',
  interventions text not null default '',
  medication_entry_ids uuid[] not null default '{}',
  referral_to text not null default '',
  referral_reason text not null default '',
  outcome text not null default '',
  next_review_date date not null,
  author_user_id uuid,
  author_name text not null default '',
  created_at timestamptz not null default now(),
  constraint pharmacy_chronic_reviews_control check (control in ('well', 'partly', 'poorly', 'not_assessed')),
  constraint pharmacy_chronic_reviews_adherence check (adherence in ('', 'Always', 'Sometimes Misses', 'Often Misses')),
  constraint pharmacy_chronic_reviews_next check (next_review_date > review_date),
  constraint pharmacy_chronic_reviews_referral check ((referral_to = '') = (referral_reason = '')),
  constraint pharmacy_chronic_reviews_lengths check (length(symptoms) <= 2000 and length(lifestyle) <= 2000 and length(education) <= 2000
    and length(interventions) <= 2000 and length(referral_to) <= 200 and length(referral_reason) <= 1000 and length(outcome) <= 2000
    and cardinality(medication_entry_ids) <= 20)
);
create index if not exists pharmacy_chronic_reviews_condition_idx on public.pharmacy_chronic_reviews (condition_id, review_date desc);
create index if not exists pharmacy_chronic_reviews_client_idx on public.pharmacy_chronic_reviews (client_id);

create table if not exists public.pharmacy_chronic_review_notes (
  id uuid primary key,
  review_id uuid not null references public.pharmacy_chronic_reviews(id),
  business_id uuid not null references public.businesses(id),
  kind text not null default 'addendum',
  body text not null,
  reason text not null default '',
  author_user_id uuid,
  author_name text not null default '',
  created_at timestamptz not null default now(),
  constraint pharmacy_chronic_review_notes_kind check (kind in ('addendum', 'correction')),
  constraint pharmacy_chronic_review_notes_body check (length(btrim(body)) between 1 and 4000 and length(reason) <= 500
    and (kind = 'addendum' or length(btrim(reason)) > 0))
);
create index if not exists pharmacy_chronic_review_notes_review_idx on public.pharmacy_chronic_review_notes (review_id, created_at);

alter table public.pharmacy_chronic_conditions enable row level security;
alter table public.pharmacy_chronic_condition_changes enable row level security;
alter table public.pharmacy_chronic_reviews enable row level security;
alter table public.pharmacy_chronic_review_notes enable row level security;
drop policy if exists "pharmacy chronic conditions of own business" on public.pharmacy_chronic_conditions;
create policy "pharmacy chronic conditions of own business" on public.pharmacy_chronic_conditions
  for select to authenticated using (business_id in (select public.current_business_ids()));
drop policy if exists "pharmacy chronic condition changes of own business" on public.pharmacy_chronic_condition_changes;
create policy "pharmacy chronic condition changes of own business" on public.pharmacy_chronic_condition_changes
  for select to authenticated using (business_id in (select public.current_business_ids()));
drop policy if exists "pharmacy chronic reviews of own business" on public.pharmacy_chronic_reviews;
create policy "pharmacy chronic reviews of own business" on public.pharmacy_chronic_reviews
  for select to authenticated using (business_id in (select public.current_business_ids()));
drop policy if exists "pharmacy chronic review notes of own business" on public.pharmacy_chronic_review_notes;
create policy "pharmacy chronic review notes of own business" on public.pharmacy_chronic_review_notes
  for select to authenticated using (business_id in (select public.current_business_ids()));
revoke all on table public.pharmacy_chronic_conditions, public.pharmacy_chronic_condition_changes,
  public.pharmacy_chronic_reviews, public.pharmacy_chronic_review_notes from anon, authenticated;
grant select on table public.pharmacy_chronic_conditions, public.pharmacy_chronic_condition_changes,
  public.pharmacy_chronic_reviews, public.pharmacy_chronic_review_notes to authenticated;

-- ── 2. Guards (every role: the functions below are the only writers) ──────────
create or replace function public.guard_pharmacy_chronic_condition()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'CHRONIC_FIXED: chronic condition records are part of the clinical record and cannot be deleted' using errcode = '55000';
  end if;
  if (new.id, new.business_id, new.client_id, new.condition, new.baseline_notes, new.baseline_session_id,
      new.created_by_user_id, new.created_by_name, new.created_at)
     is distinct from (old.id, old.business_id, old.client_id, old.condition, old.baseline_notes, old.baseline_session_id,
      old.created_by_user_id, old.created_by_name, old.created_at) then
    raise exception 'CHRONIC_FIXED: whose condition it is, which condition and its baseline cannot be changed' using errcode = '55000';
  end if;
  if new.revision = old.revision then
    -- A review moves only the review dates and control.
    if (to_jsonb(new) - array['next_review_date', 'last_review_date', 'last_control', 'updated_at'])
       is distinct from (to_jsonb(old) - array['next_review_date', 'last_review_date', 'last_control', 'updated_at']) then
      raise exception 'CHRONIC_FIXED: every change to the plan or status is a new revision' using errcode = '55000';
    end if;
  elsif new.revision <> old.revision + 1 then
    raise exception 'CHRONIC_FIXED: every change to the plan or status is a new revision' using errcode = '55000';
  end if;
  return new;
end $$;
revoke all on function public.guard_pharmacy_chronic_condition() from public, anon, authenticated;
drop trigger if exists guard_pharmacy_chronic_condition on public.pharmacy_chronic_conditions;
create trigger guard_pharmacy_chronic_condition before update or delete on public.pharmacy_chronic_conditions
  for each row execute function public.guard_pharmacy_chronic_condition();

create or replace function public.guard_pharmacy_chronic_history()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  raise exception 'CHRONIC_FIXED: chronic care changes, reviews and notes are part of the clinical record and cannot be changed or deleted' using errcode = '55000';
end $$;
revoke all on function public.guard_pharmacy_chronic_history() from public, anon, authenticated;
drop trigger if exists guard_pharmacy_chronic_change on public.pharmacy_chronic_condition_changes;
create trigger guard_pharmacy_chronic_change before update or delete on public.pharmacy_chronic_condition_changes
  for each row execute function public.guard_pharmacy_chronic_history();
drop trigger if exists guard_pharmacy_chronic_review on public.pharmacy_chronic_reviews;
create trigger guard_pharmacy_chronic_review before update or delete on public.pharmacy_chronic_reviews
  for each row execute function public.guard_pharmacy_chronic_history();
drop trigger if exists guard_pharmacy_chronic_review_note on public.pharmacy_chronic_review_notes;
create trigger guard_pharmacy_chronic_review_note before update or delete on public.pharmacy_chronic_review_notes
  for each row execute function public.guard_pharmacy_chronic_history();

-- ── 3. Internal: reading, locking, the plan, readings ──────────────────────────
-- A condition as the app reads it: the row, its changes and its reviews (each with its notes) in order.
create or replace function public.pharmacy_chronic_condition_json(p_id uuid)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select to_jsonb(c) || jsonb_build_object(
    'changes', coalesce((select jsonb_agg(to_jsonb(x) order by x.revision) from public.pharmacy_chronic_condition_changes x where x.condition_id = c.id), '[]'::jsonb),
    'reviews', coalesce((select jsonb_agg(to_jsonb(r) || jsonb_build_object('notes',
        coalesce((select jsonb_agg(to_jsonb(n) order by n.created_at) from public.pharmacy_chronic_review_notes n where n.review_id = r.id), '[]'::jsonb))
      order by r.review_date desc, r.created_at desc) from public.pharmacy_chronic_reviews r where r.condition_id = c.id), '[]'::jsonb))
  from public.pharmacy_chronic_conditions c where c.id = p_id
$$;
revoke all on function public.pharmacy_chronic_condition_json(uuid) from public, anon, authenticated;

-- A condition of a business the caller belongs to, locked, whose patient is not merged away; else not found.
create or replace function public.pharmacy_chronic_for_update(p_id uuid)
returns public.pharmacy_chronic_conditions language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v public.pharmacy_chronic_conditions;
begin
  if auth.uid() is null then
    raise exception 'CLINICAL_AUTH: sign in first' using errcode = '42501';
  end if;
  select * into v from public.pharmacy_chronic_conditions where id = p_id for update;
  if not found or v.business_id not in (select public.current_business_ids()) then
    raise exception 'CHRONIC_NOT_FOUND: that condition was not found' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.clients c where c.id = v.client_id and c.merged_into_client_id is null) then
    raise exception 'CLINICAL_PATIENT: that patient was not found' using errcode = 'P0002';
  end if;
  return v;
end $$;
revoke all on function public.pharmacy_chronic_for_update(uuid) from public, anon, authenticated;

-- The plan fields of p, validated, over p_base (the current plan, or the defaults). Returns
-- {condition_label, diagnosed_date, diagnosed_by, targets, monitoring, review_interval_days, goals}; only the keys
-- present in p change. Targets: bp_systolic_max (80-250), bp_diastolic_max (40-150), glucose_fasting_max (3-20 mmol/L),
-- glucose_random_max (3-30 mmol/L), hba1c_max (4-14 %), weight_kg (20-300), peak_flow_min (50-900 L/min), other (text).
create or replace function public.pharmacy_chronic_plan(p jsonb, p_base jsonb)
returns jsonb language plpgsql stable set search_path = public, pg_temp as $$
declare
  v jsonb := p_base;
  t jsonb;
  v_targets jsonb := '{}'::jsonb;
  k text;
  n numeric;
  v_ranges constant jsonb := '{"bp_systolic_max": [80, 250, true], "bp_diastolic_max": [40, 150, true],
    "glucose_fasting_max": [3, 20, false], "glucose_random_max": [3, 30, false], "hba1c_max": [4, 14, false],
    "weight_kg": [20, 300, false], "peak_flow_min": [50, 900, true]}';
  v_interval integer;
  v_date date;
begin
  if p ? 'condition_label' then
    v := v || jsonb_build_object('condition_label', public.pharmacy_clinical_text(p, 'condition_label', 100, false, 'CHRONIC_INVALID'));
  end if;
  if p ? 'diagnosed_date' then
    v_date := public.pharmacy_clinical_date(p, 'diagnosed_date', false, 'CHRONIC_INVALID');
    if v_date > current_date + 1 or v_date < date '1900-01-01' then
      raise exception 'CHRONIC_INVALID: the diagnosis date cannot be in the future' using errcode = '22023';
    end if;
    v := v || jsonb_build_object('diagnosed_date', v_date);
  end if;
  if p ? 'diagnosed_by' then
    v := v || jsonb_build_object('diagnosed_by', public.pharmacy_clinical_text(p, 'diagnosed_by', 120, false, 'CHRONIC_INVALID'));
  end if;
  if p ? 'monitoring' then
    v := v || jsonb_build_object('monitoring', public.pharmacy_clinical_text(p, 'monitoring', 2000, false, 'CHRONIC_INVALID'));
  end if;
  if p ? 'goals' then
    v := v || jsonb_build_object('goals', public.pharmacy_clinical_text(p, 'goals', 2000, false, 'CHRONIC_INVALID'));
  end if;
  if p ? 'review_interval_days' then
    begin
      v_interval := (p ->> 'review_interval_days')::integer;
    exception when others then
      raise exception 'CHRONIC_INVALID: the review interval is a number of days' using errcode = '22023';
    end;
    if v_interval is null or v_interval < 7 or v_interval > 365 or jsonb_typeof(p -> 'review_interval_days') <> 'number' then
      raise exception 'CHRONIC_INVALID: reviews are every 7 to 365 days' using errcode = '22023';
    end if;
    v := v || jsonb_build_object('review_interval_days', v_interval);
  end if;
  if p ? 'targets' then
    t := p -> 'targets';
    if jsonb_typeof(t) <> 'object' then
      raise exception 'CHRONIC_INVALID: targets must be an object' using errcode = '22023';
    end if;
    for k in select jsonb_object_keys(t) loop
      if k = 'other' then
        if public.pharmacy_clinical_text(t, 'other', 500, false, 'CHRONIC_INVALID') <> '' then
          v_targets := v_targets || jsonb_build_object('other', public.pharmacy_clinical_text(t, 'other', 500, false, 'CHRONIC_INVALID'));
        end if;
      elsif v_ranges ? k then
        if jsonb_typeof(t -> k) = 'null' then continue; end if;
        if jsonb_typeof(t -> k) <> 'number' then
          raise exception 'CHRONIC_INVALID: the target % is a number', replace(k, '_', ' ') using errcode = '22023';
        end if;
        n := (t ->> k)::numeric;
        if n < (v_ranges #>> array[k, '0'])::numeric or n > (v_ranges #>> array[k, '1'])::numeric
           or ((v_ranges #>> array[k, '2'])::boolean and n <> trunc(n)) then
          raise exception 'CHRONIC_INVALID: the target % must be % between % and %', replace(k, '_', ' '),
            case when (v_ranges #>> array[k, '2'])::boolean then 'a whole number' else 'a number' end,
            v_ranges #>> array[k, '0'], v_ranges #>> array[k, '1'] using errcode = '22023';
        end if;
        v_targets := v_targets || jsonb_build_object(k, case when (v_ranges #>> array[k, '2'])::boolean then trunc(n) else round(n, 1) end);
      else
        raise exception 'CHRONIC_INVALID: unknown target "%"', left(k, 40) using errcode = '22023';
      end if;
    end loop;
    if (v_targets ? 'bp_systolic_max') <> (v_targets ? 'bp_diastolic_max') then
      raise exception 'CHRONIC_INVALID: a blood pressure target needs both the systolic and the diastolic' using errcode = '22023';
    end if;
    if (v_targets ->> 'bp_diastolic_max')::numeric >= (v_targets ->> 'bp_systolic_max')::numeric then
      raise exception 'CHRONIC_INVALID: the systolic target must be higher than the diastolic' using errcode = '22023';
    end if;
    v := v || jsonb_build_object('targets', v_targets);
  end if;
  return v;
end $$;
revoke all on function public.pharmacy_chronic_plan(jsonb, jsonb) from public, anon, authenticated;

-- Readings taken with a condition (at enrolment or a review) as a vital signs session of the patient, through the A2
-- insert (validated and normalised there). Returns the session id, or null when no readings were given.
create or replace function public.pharmacy_chronic_readings(p_business_id uuid, p_client_id uuid, p jsonb, p_measured_at timestamptz,
  p_name text)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_session uuid;
begin
  if coalesce(jsonb_typeof(p -> 'readings'), 'null') = 'null' or (jsonb_typeof(p -> 'readings') = 'array' and jsonb_array_length(p -> 'readings') = 0) then
    if p ? 'vital_session_id' and nullif(p ->> 'vital_session_id', '') is not null then
      raise exception 'CHRONIC_INVALID: a readings id was given without readings' using errcode = '22023';
    end if;
    return null;
  end if;
  begin
    v_session := (p ->> 'vital_session_id')::uuid;
  exception when others then
    raise exception 'CHRONIC_INVALID: the readings need a valid id' using errcode = '22023';
  end;
  if v_session is null then
    raise exception 'CHRONIC_INVALID: the readings need an id' using errcode = '22023';
  end if;
  if exists (select 1 from public.pharmacy_vital_sessions s where s.id = v_session) then
    raise exception 'CHRONIC_CONFLICT: those readings were already recorded' using errcode = '55000';
  end if;
  perform public.pharmacy_vitals_insert(p_business_id, p_client_id, v_session, p_measured_at, p -> 'readings',
    'Recorded at a chronic care visit', 'reading', null, null, auth.uid(), p_name);
  return v_session;
end $$;
revoke all on function public.pharmacy_chronic_readings(uuid, uuid, jsonb, timestamptz, text) from public, anon, authenticated;

-- On a replay: whether p carries the same readings as the session recorded the first time (none when there was none).
-- The A2 insert answers a matching replay with false and refuses any other values; it writes nothing either way.
create or replace function public.pharmacy_chronic_readings_match(p_business_id uuid, p_client_id uuid, p_session_id uuid, p jsonb)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s public.pharmacy_vital_sessions;
begin
  if p_session_id is null then
    return coalesce(jsonb_typeof(p -> 'readings'), 'null') = 'null'
      or (jsonb_typeof(p -> 'readings') = 'array' and jsonb_array_length(p -> 'readings') = 0);
  end if;
  select * into s from public.pharmacy_vital_sessions where id = p_session_id;
  if not found then
    return false;
  end if;
  begin
    return not public.pharmacy_vitals_insert(p_business_id, p_client_id, p_session_id, s.measured_at, p -> 'readings',
      'Recorded at a chronic care visit', 'reading', null, null, s.recorded_by_user_id, s.recorded_by_name);
  exception when sqlstate '55000' or sqlstate '22023' then
    return false;
  end;
end $$;
revoke all on function public.pharmacy_chronic_readings_match(uuid, uuid, uuid, jsonb) from public, anon, authenticated;

-- ── 4. Recording a condition ───────────────────────────────────────────────────
-- p_details: condition (hypertension | diabetes | asthma | heart_disease | sickle_cell | epilepsy | thyroid | kidney |
-- other), condition_label (detail; required for other), diagnosed_date, diagnosed_by, baseline_notes, readings (the
-- baseline readings, as record_vital_signs takes them) with vital_session_id, targets, monitoring,
-- review_interval_days (required), next_review_date (default today + interval), goals.
create or replace function public.record_chronic_condition(p_id uuid, p_client_id uuid, p_details jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_business uuid := public.pharmacy_clinical_member_client(p_client_id);
  d jsonb := coalesce(p_details, '{}'::jsonb);
  v_allowed constant text[] := array['condition', 'condition_label', 'diagnosed_date', 'diagnosed_by', 'baseline_notes',
    'readings', 'vital_session_id', 'targets', 'monitoring', 'review_interval_days', 'next_review_date', 'goals'];
  v_condition text := coalesce(d ->> 'condition', '');
  v_plan jsonb;
  v_baseline text;
  v_next date;
  v_snapshot jsonb;
  v_existing public.pharmacy_chronic_conditions;
  v_session uuid;
  v_name text;
  v_profile_name text;
  v public.pharmacy_chronic_conditions;
begin
  if p_id is null then
    raise exception 'CHRONIC_INVALID: the condition needs an id' using errcode = '22023';
  end if;
  if jsonb_typeof(d) <> 'object' or exists (select 1 from jsonb_object_keys(d) k where k <> all (v_allowed)) then
    raise exception 'CHRONIC_INVALID: only % can be given', array_to_string(v_allowed, ', ') using errcode = '22023';
  end if;
  if v_condition not in ('hypertension', 'diabetes', 'asthma', 'heart_disease', 'sickle_cell', 'epilepsy', 'thyroid', 'kidney', 'other') then
    raise exception 'CHRONIC_INVALID: choose the condition' using errcode = '22023';
  end if;
  if not d ? 'review_interval_days' then
    raise exception 'CHRONIC_INVALID: choose how often it is reviewed' using errcode = '22023';
  end if;
  v_plan := public.pharmacy_chronic_plan(d, jsonb_build_object('condition_label', '', 'diagnosed_date', null, 'diagnosed_by', '',
    'targets', '{}'::jsonb, 'monitoring', '', 'goals', ''));
  if v_condition = 'other' and v_plan ->> 'condition_label' = '' then
    raise exception 'CHRONIC_INVALID: name the condition' using errcode = '22023';
  end if;
  v_baseline := public.pharmacy_clinical_text(d, 'baseline_notes', 2000, false, 'CHRONIC_INVALID');
  v_next := coalesce(public.pharmacy_clinical_date(d, 'next_review_date', false, 'CHRONIC_INVALID'),
    current_date + (v_plan ->> 'review_interval_days')::integer);
  if v_next < current_date or v_next > current_date + 366 then
    raise exception 'CHRONIC_INVALID: the next review is from today, within a year' using errcode = '22023';
  end if;
  v_snapshot := jsonb_build_object('condition', v_condition, 'baseline_notes', v_baseline, 'next_review_date', v_next,
    'vital_session_id', nullif(d ->> 'vital_session_id', '')) || v_plan;

  -- A replayed record whose first reply was lost is answered as it stands; it must carry the same details (compared
  -- with the 'created' change, which never changes), else the same id is a conflict.
  select * into v_existing from public.pharmacy_chronic_conditions where id = p_id;
  if found then
    if v_existing.business_id = v_business and v_existing.client_id = p_client_id and v_existing.created_by_user_id = auth.uid()
       and (select x.after from public.pharmacy_chronic_condition_changes x where x.condition_id = p_id and x.revision = 1)
           = v_snapshot
       and public.pharmacy_chronic_readings_match(v_business, p_client_id, v_existing.baseline_session_id, d) then
      return public.pharmacy_chronic_condition_json(p_id) || jsonb_build_object('replayed', true);
    end if;
    raise exception 'CHRONIC_CONFLICT: this condition was already recorded with other details' using errcode = '55000';
  end if;
  if exists (select 1 from public.pharmacy_chronic_conditions c where c.client_id = p_client_id and c.condition = v_condition
              and lower(c.condition_label) = lower(v_plan ->> 'condition_label') and c.status <> 'resolved') then
    raise exception 'CHRONIC_DUPLICATE: this condition is already on the patient''s list; review or change it there' using errcode = '23505';
  end if;

  perform public.pharmacy_profile_ensure(v_business, p_client_id);
  v_name := coalesce(public.consultation_actor_name(v_business), '');
  v_session := public.pharmacy_chronic_readings(v_business, p_client_id, d, now(), v_name);
  insert into public.pharmacy_chronic_conditions (id, business_id, client_id, condition, condition_label, diagnosed_date, diagnosed_by,
    baseline_notes, baseline_session_id, targets, monitoring, review_interval_days, next_review_date, goals, created_by_user_id, created_by_name)
  values (p_id, v_business, p_client_id, v_condition, v_plan ->> 'condition_label', (v_plan ->> 'diagnosed_date')::date,
    v_plan ->> 'diagnosed_by', v_baseline, v_session, v_plan -> 'targets', v_plan ->> 'monitoring',
    (v_plan ->> 'review_interval_days')::integer, v_next, v_plan ->> 'goals', auth.uid(), v_name)
  returning * into v;
  insert into public.pharmacy_chronic_condition_changes (condition_id, business_id, action, revision, after, author_user_id, author_name)
  values (v.id, v.business_id, 'created', 1, v_snapshot, auth.uid(), v_name);

  -- The profile names the condition as the consultation does, so the two lists agree.
  v_profile_name := case v_condition when 'hypertension' then 'High Blood Pressure' when 'diabetes' then 'Diabetes'
    when 'asthma' then 'Asthma' when 'heart_disease' then 'Heart Disease' when 'sickle_cell' then 'Sickle Cell Disease'
    when 'epilepsy' then 'Epilepsy' when 'thyroid' then 'Thyroid Disorder' when 'kidney' then 'Kidney Disease' else 'Other' end;
  update public.pharmacy_patient_profiles p
     set medical_conditions = array_append(array_remove(p.medical_conditions, 'None'), v_profile_name),
         updated_at = now(), updated_by_user_id = auth.uid(), updated_by_name = v_name
   where p.client_id = p_client_id and not (v_profile_name = any (p.medical_conditions));

  insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  values (auth.uid(), case when public.is_business_owner(v_business) then 'owner' else 'staff' end, v_business,
          'chronic.condition_recorded', 'chronic_condition', v.id,
          jsonb_build_object('client_id', p_client_id, 'next_review_date', v.next_review_date,
            'review_interval_days', v.review_interval_days, 'vital_session_id', v_session));
  return public.pharmacy_chronic_condition_json(v.id) || jsonb_build_object('replayed', false);
end $$;
revoke all on function public.record_chronic_condition(uuid, uuid, jsonb) from public, anon;
grant execute on function public.record_chronic_condition(uuid, uuid, jsonb) to authenticated, service_role;

-- ── 5. Changing the plan or the status ─────────────────────────────────────────
-- p_revision is the revision the caller read; a condition changed since is refused (CHRONIC_STALE), never overwritten.
--   plan:   condition_label, diagnosed_date, diagnosed_by, targets (replaced whole), monitoring, review_interval_days,
--           next_review_date, goals.
--   status: status (active | in_remission | resolved).
-- Both need p_reason. The change row keeps only what changed (before and after).
create or replace function public.change_chronic_condition(p_id uuid, p_revision integer, p_action text, p_details jsonb default '{}'::jsonb,
  p_reason text default '')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v public.pharmacy_chronic_conditions := public.pharmacy_chronic_for_update(p_id);
  n public.pharmacy_chronic_conditions;
  d jsonb := coalesce(p_details, '{}'::jsonb);
  v_reason text := coalesce(btrim(p_reason), '');
  v_name text := coalesce(public.consultation_actor_name(v.business_id), '');
  v_allowed text[];
  v_cur jsonb;
  v_new jsonb;
  v_before jsonb;
  v_after jsonb;
  v_status text;
begin
  if p_action is null or p_action not in ('plan', 'status') then
    raise exception 'CHRONIC_INVALID: the change is plan or status' using errcode = '22023';
  end if;
  if p_revision is distinct from v.revision then
    raise exception 'CHRONIC_STALE: this condition was changed since you opened it; reload it and try again' using errcode = '40001';
  end if;
  if length(v_reason) = 0 or length(v_reason) > 1000 then
    raise exception 'CHRONIC_INVALID: give the reason for the change (up to 1,000 characters)' using errcode = '22023';
  end if;
  v_allowed := case p_action
    when 'plan' then array['condition_label', 'diagnosed_date', 'diagnosed_by', 'targets', 'monitoring', 'review_interval_days', 'next_review_date', 'goals']
    else array['status'] end;
  if jsonb_typeof(d) <> 'object' or exists (select 1 from jsonb_object_keys(d) k where k <> all (v_allowed)) then
    raise exception 'CHRONIC_INVALID: only % can be given', array_to_string(v_allowed, ', ') using errcode = '22023';
  end if;
  n := v;
  n.revision := v.revision + 1;
  n.updated_at := now();

  if p_action = 'plan' then
    if v.status = 'resolved' then
      raise exception 'CHRONIC_RESOLVED: this condition is resolved; make it active again to change its plan' using errcode = '55000';
    end if;
    v_cur := jsonb_build_object('condition_label', v.condition_label, 'diagnosed_date', v.diagnosed_date, 'diagnosed_by', v.diagnosed_by,
      'targets', v.targets, 'monitoring', v.monitoring, 'review_interval_days', v.review_interval_days, 'goals', v.goals,
      'next_review_date', v.next_review_date);
    v_new := public.pharmacy_chronic_plan(d, v_cur);
    if d ? 'next_review_date' then
      v_new := v_new || jsonb_build_object('next_review_date', public.pharmacy_clinical_date(d, 'next_review_date', true, 'CHRONIC_INVALID'));
      if (v_new ->> 'next_review_date')::date < current_date or (v_new ->> 'next_review_date')::date > current_date + 366 then
        raise exception 'CHRONIC_INVALID: the next review is from today, within a year' using errcode = '22023';
      end if;
    end if;
    if v.condition = 'other' and v_new ->> 'condition_label' = '' then
      raise exception 'CHRONIC_INVALID: name the condition' using errcode = '22023';
    end if;
    if v_cur = v_new then
      raise exception 'CHRONIC_INVALID: nothing was changed' using errcode = '22023';
    end if;
    select coalesce(jsonb_object_agg(b.key, b.value), '{}'::jsonb), coalesce(jsonb_object_agg(b.key, v_new -> b.key), '{}'::jsonb)
      into v_before, v_after
      from jsonb_each(v_cur) b where b.value is distinct from v_new -> b.key;
    n.condition_label := v_new ->> 'condition_label';
    n.diagnosed_date := (v_new ->> 'diagnosed_date')::date;
    n.diagnosed_by := v_new ->> 'diagnosed_by';
    n.targets := v_new -> 'targets';
    n.monitoring := v_new ->> 'monitoring';
    n.review_interval_days := (v_new ->> 'review_interval_days')::integer;
    n.goals := v_new ->> 'goals';
    n.next_review_date := (v_new ->> 'next_review_date')::date;
  else
    v_status := coalesce(d ->> 'status', '');
    if v_status not in ('active', 'in_remission', 'resolved') then
      raise exception 'CHRONIC_INVALID: the status is active, in remission or resolved' using errcode = '22023';
    end if;
    if v_status = v.status then
      raise exception 'CHRONIC_INVALID: nothing was changed' using errcode = '22023';
    end if;
    n.status := v_status;
    -- Made active again: the next review is from today on.
    if v.status = 'resolved' and n.next_review_date < current_date then
      n.next_review_date := current_date;
    end if;
    v_before := jsonb_build_object('status', v.status);
    v_after := jsonb_build_object('status', n.status);
  end if;

  begin
    update public.pharmacy_chronic_conditions set condition_label = n.condition_label, diagnosed_date = n.diagnosed_date,
      diagnosed_by = n.diagnosed_by, targets = n.targets, monitoring = n.monitoring, review_interval_days = n.review_interval_days,
      goals = n.goals, next_review_date = n.next_review_date, status = n.status, revision = n.revision, updated_at = n.updated_at
    where id = v.id returning * into n;
  exception when unique_violation then
    raise exception 'CHRONIC_DUPLICATE: this condition is already open on the patient''s list' using errcode = '23505';
  end;
  insert into public.pharmacy_chronic_condition_changes (condition_id, business_id, action, revision, before, after, reason, author_user_id, author_name)
  values (n.id, n.business_id, case p_action when 'plan' then 'plan_changed' else 'status_changed' end, n.revision,
    v_before, v_after, v_reason, auth.uid(), v_name);
  insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  values (auth.uid(), case when public.is_business_owner(n.business_id) then 'owner' else 'staff' end, n.business_id,
          'chronic.' || case p_action when 'plan' then 'plan_changed' else 'status_changed' end, 'chronic_condition', n.id,
          jsonb_build_object('client_id', n.client_id, 'revision', n.revision, 'status', n.status,
            'fields', (select jsonb_agg(k) from jsonb_object_keys(v_after) k)));
  return public.pharmacy_chronic_condition_json(n.id);
end $$;
revoke all on function public.change_chronic_condition(uuid, integer, text, jsonb, text) from public, anon;
grant execute on function public.change_chronic_condition(uuid, integer, text, jsonb, text) to authenticated, service_role;

-- ── 6. Reviews ─────────────────────────────────────────────────────────────────
-- p_details: review_date (default today; within the last year), readings with vital_session_id (saved as vital
-- signs), control (well | partly | poorly | not_assessed, required), adherence ('' | Always | Sometimes Misses |
-- Often Misses), symptoms, lifestyle, education, interventions, medication_entry_ids (the patient's medication
-- records), referral_to with referral_reason (both or neither), outcome, next_review_date (default review date +
-- the plan's interval; after the review and from today on). A review of a resolved condition is refused. The
-- condition's next review, last review date and control follow the latest review (a back-dated one does not move
-- them).
create or replace function public.record_chronic_review(p_id uuid, p_condition_id uuid, p_details jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c public.pharmacy_chronic_conditions := public.pharmacy_chronic_for_update(p_condition_id);
  d jsonb := coalesce(p_details, '{}'::jsonb);
  v_allowed constant text[] := array['review_date', 'readings', 'vital_session_id', 'control', 'adherence', 'symptoms', 'lifestyle',
    'education', 'interventions', 'medication_entry_ids', 'referral_to', 'referral_reason', 'outcome', 'next_review_date'];
  v_date date;
  v_next date;
  v_control text := coalesce(d ->> 'control', '');
  v_adherence text := coalesce(d ->> 'adherence', '');
  v_entries uuid[] := '{}';
  v_row jsonb;
  v_existing public.pharmacy_chronic_reviews;
  v_session uuid;
  v_name text;
  v public.pharmacy_chronic_reviews;
begin
  if p_id is null then
    raise exception 'CHRONIC_INVALID: the review needs an id' using errcode = '22023';
  end if;
  if jsonb_typeof(d) <> 'object' or exists (select 1 from jsonb_object_keys(d) k where k <> all (v_allowed)) then
    raise exception 'CHRONIC_INVALID: only % can be given', array_to_string(v_allowed, ', ') using errcode = '22023';
  end if;
  v_date := coalesce(public.pharmacy_clinical_date(d, 'review_date', false, 'CHRONIC_INVALID'), current_date);
  if v_date > current_date + 1 or v_date < current_date - 366 then
    raise exception 'CHRONIC_INVALID: the review date is within the last year, up to today' using errcode = '22023';
  end if;
  if v_control not in ('well', 'partly', 'poorly', 'not_assessed') then
    raise exception 'CHRONIC_INVALID: choose how well the condition is controlled' using errcode = '22023';
  end if;
  if v_adherence not in ('', 'Always', 'Sometimes Misses', 'Often Misses') then
    raise exception 'CHRONIC_INVALID: the adherence is Always, Sometimes Misses or Often Misses' using errcode = '22023';
  end if;
  v_next := coalesce(public.pharmacy_clinical_date(d, 'next_review_date', false, 'CHRONIC_INVALID'), v_date + c.review_interval_days);
  if v_next <= v_date or v_next < current_date or v_next > current_date + 366 then
    raise exception 'CHRONIC_INVALID: the next review is after this one, from today, within a year' using errcode = '22023';
  end if;
  if d ? 'medication_entry_ids' and jsonb_typeof(d -> 'medication_entry_ids') not in ('array', 'null') then
    raise exception 'CHRONIC_INVALID: medication_entry_ids must be a list' using errcode = '22023';
  end if;
  begin
    select coalesce(array_agg(distinct x::uuid order by x::uuid), '{}') into v_entries
      from jsonb_array_elements_text(coalesce(d -> 'medication_entry_ids', '[]'::jsonb)) x;
  exception when others then
    raise exception 'CHRONIC_INVALID: a medication record id is not valid' using errcode = '22023';
  end;
  if cardinality(v_entries) > 20 then
    raise exception 'CHRONIC_INVALID: at most 20 linked medication records' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(v_entries) e where not exists (select 1 from public.pharmacy_medication_entries m
               where m.id = e and m.client_id = c.client_id and m.business_id = c.business_id)) then
    raise exception 'CHRONIC_LINK: a linked medication record is not this patient''s' using errcode = 'P0002';
  end if;
  v_row := jsonb_build_object(
    'symptoms', public.pharmacy_clinical_text(d, 'symptoms', 2000, false, 'CHRONIC_INVALID'),
    'lifestyle', public.pharmacy_clinical_text(d, 'lifestyle', 2000, false, 'CHRONIC_INVALID'),
    'education', public.pharmacy_clinical_text(d, 'education', 2000, false, 'CHRONIC_INVALID'),
    'interventions', public.pharmacy_clinical_text(d, 'interventions', 2000, false, 'CHRONIC_INVALID'),
    'referral_to', public.pharmacy_clinical_text(d, 'referral_to', 200, false, 'CHRONIC_INVALID'),
    'referral_reason', public.pharmacy_clinical_text(d, 'referral_reason', 1000, false, 'CHRONIC_INVALID'),
    'outcome', public.pharmacy_clinical_text(d, 'outcome', 2000, false, 'CHRONIC_INVALID'));
  if (v_row ->> 'referral_to' = '') <> (v_row ->> 'referral_reason' = '') then
    raise exception 'CHRONIC_INVALID: a referral needs both to whom and why' using errcode = '22023';
  end if;

  -- A replayed review whose first reply was lost is answered as it stands; the same id with other details is a conflict.
  select * into v_existing from public.pharmacy_chronic_reviews where id = p_id;
  if found then
    if v_existing.condition_id = c.id and v_existing.author_user_id = auth.uid() and v_existing.review_date = v_date
       and v_existing.control = v_control and v_existing.adherence = v_adherence and v_existing.next_review_date = v_next
       and v_existing.medication_entry_ids = v_entries
       and v_existing.vital_session_id is not distinct from nullif(d ->> 'vital_session_id', '')::uuid
       and public.pharmacy_chronic_readings_match(c.business_id, c.client_id, v_existing.vital_session_id, d)
       and jsonb_build_object('symptoms', v_existing.symptoms, 'lifestyle', v_existing.lifestyle, 'education', v_existing.education,
             'interventions', v_existing.interventions, 'referral_to', v_existing.referral_to, 'referral_reason', v_existing.referral_reason,
             'outcome', v_existing.outcome) = v_row then
      return to_jsonb(v_existing) || jsonb_build_object('notes', '[]'::jsonb, 'replayed', true);
    end if;
    raise exception 'CHRONIC_CONFLICT: this review was already recorded with other details' using errcode = '55000';
  end if;
  if c.status = 'resolved' then
    raise exception 'CHRONIC_RESOLVED: this condition is resolved; make it active again to review it' using errcode = '55000';
  end if;

  perform public.pharmacy_profile_ensure(c.business_id, c.client_id);
  v_name := coalesce(public.consultation_actor_name(c.business_id), '');
  -- Readings taken today are timed now; on a back-dated review, at midday of that day.
  v_session := public.pharmacy_chronic_readings(c.business_id, c.client_id, d,
    case when v_date >= current_date then now() else (v_date + time '12:00') at time zone 'UTC' end, v_name);
  insert into public.pharmacy_chronic_reviews (id, condition_id, business_id, client_id, review_date, vital_session_id, control, adherence,
    symptoms, lifestyle, education, interventions, medication_entry_ids, referral_to, referral_reason, outcome, next_review_date,
    author_user_id, author_name)
  values (p_id, c.id, c.business_id, c.client_id, v_date, v_session, v_control, v_adherence,
    v_row ->> 'symptoms', v_row ->> 'lifestyle', v_row ->> 'education', v_row ->> 'interventions', v_entries,
    v_row ->> 'referral_to', v_row ->> 'referral_reason', v_row ->> 'outcome', v_next, auth.uid(), v_name)
  returning * into v;
  if c.last_review_date is null or v_date >= c.last_review_date then
    update public.pharmacy_chronic_conditions set last_review_date = v_date, last_control = v_control, next_review_date = v_next,
      updated_at = now()
    where id = c.id;
  end if;
  insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  values (auth.uid(), case when public.is_business_owner(c.business_id) then 'owner' else 'staff' end, c.business_id,
          'chronic.review_recorded', 'chronic_condition', c.id,
          jsonb_build_object('client_id', c.client_id, 'review_id', v.id, 'review_date', v.review_date, 'control', v.control,
            'next_review_date', v.next_review_date, 'vital_session_id', v_session, 'referral', v.referral_to <> ''));
  return to_jsonb(v) || jsonb_build_object('notes', '[]'::jsonb, 'replayed', false);
end $$;
revoke all on function public.record_chronic_review(uuid, uuid, jsonb) from public, anon;
grant execute on function public.record_chronic_review(uuid, uuid, jsonb) to authenticated, service_role;

-- ── 7. Notes beside a review ───────────────────────────────────────────────────
create or replace function public.add_chronic_review_note(p_id uuid, p_review_id uuid, p_kind text, p_text text, p_reason text default '')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r public.pharmacy_chronic_reviews;
  v_kind text := coalesce(nullif(btrim(p_kind), ''), 'addendum');
  v_body text := coalesce(btrim(p_text), '');
  v_reason text := coalesce(btrim(p_reason), '');
  v_existing public.pharmacy_chronic_review_notes;
  v public.pharmacy_chronic_review_notes;
begin
  if auth.uid() is null then
    raise exception 'CLINICAL_AUTH: sign in first' using errcode = '42501';
  end if;
  select * into r from public.pharmacy_chronic_reviews where id = p_review_id;
  if not found or r.business_id not in (select public.current_business_ids())
     or not exists (select 1 from public.clients c where c.id = r.client_id and c.merged_into_client_id is null) then
    raise exception 'CHRONIC_NOT_FOUND: that review was not found' using errcode = 'P0002';
  end if;
  if p_id is null then
    raise exception 'CHRONIC_INVALID: the note needs an id' using errcode = '22023';
  end if;
  if v_kind not in ('addendum', 'correction') then
    raise exception 'CHRONIC_INVALID: a note is an addendum or a correction' using errcode = '22023';
  end if;
  if length(v_body) = 0 or length(v_body) > 4000 then
    raise exception 'CHRONIC_INVALID: write the note (up to 4,000 characters)' using errcode = '22023';
  end if;
  if length(v_reason) > 500 or (v_kind = 'correction' and v_reason = '') then
    raise exception 'CHRONIC_INVALID: a correction needs the reason (up to 500 characters)' using errcode = '22023';
  end if;
  select * into v_existing from public.pharmacy_chronic_review_notes where id = p_id;
  if found then
    if v_existing.review_id = r.id and v_existing.kind = v_kind and v_existing.body = v_body and v_existing.reason = v_reason
       and v_existing.author_user_id = auth.uid() then
      return to_jsonb(v_existing) || jsonb_build_object('replayed', true);
    end if;
    raise exception 'CHRONIC_CONFLICT: this note was already added with other words' using errcode = '55000';
  end if;
  insert into public.pharmacy_chronic_review_notes (id, review_id, business_id, kind, body, reason, author_user_id, author_name)
  values (p_id, r.id, r.business_id, v_kind, v_body, v_reason, auth.uid(), coalesce(public.consultation_actor_name(r.business_id), ''))
  returning * into v;
  insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  values (auth.uid(), case when public.is_business_owner(r.business_id) then 'owner' else 'staff' end, r.business_id,
          'chronic.review_note', 'chronic_condition', r.condition_id,
          jsonb_build_object('client_id', r.client_id, 'review_id', r.id, 'note_id', v.id, 'kind', v.kind));
  return to_jsonb(v) || jsonb_build_object('replayed', false);
end $$;
revoke all on function public.add_chronic_review_note(uuid, uuid, text, text, text) from public, anon;
grant execute on function public.add_chronic_review_note(uuid, uuid, text, text, text) to authenticated, service_role;

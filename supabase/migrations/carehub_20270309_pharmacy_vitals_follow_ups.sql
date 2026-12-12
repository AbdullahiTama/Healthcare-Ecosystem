-- ─────────────────────────────────────────────────────────────────────────────
-- carehub_20270309_pharmacy_vitals_follow_ups
-- Pharmacy Clinical Care, phase A2: vital signs recorded as numbers over time (stand-alone monitoring visits, the
-- vitals of a consultation, and those taken at a follow-up), and follow-ups with attendance and outcomes.
-- Request: Platform Development Update, Part A, items 5 (Vital Signs Monitoring) and 6 (Follow-ups and Appointments).
-- Docs:  docs/architecture/Pharmacy-Clinical-Care.md §9
-- Tests: apps/carefind/src/test/clinical-care/pharmacyVitalsFollowUps.db.test.js (PGlite, on top of carehub_20270307)
-- Needs: carehub_20270307_pharmacy_clinical_care (applied 2026-12-11 as version 20261211194205).
--
-- Status: APPLIED 2026-12-12 as version 20261212074012 with the owner's go-ahead, before the app that uses it (the
--   app's Vital Signs and Follow-ups screens call the functions created here, and its consultation form sends the new
--   vital-sign fields). Read-only pre-flight first: both md5s below unchanged, none of the new objects present.
--   Verified after applying: all 23 function bodies identical to this file (md5 of prosrc, compared with PGlite);
--   execute rights, policies, triggers and RLS as written; backfill made 2 follow-ups (due 2026-12-05 and 2026-12-09)
--   and 2 consultation sessions (5 readings), no Patient ID, no audit rows. Probed live the same day, rolled back:
--   35 checks, every one as expected, nothing kept (results in the probe script's header).
--
-- Written against the live catalog read 2026-12-11 (read-only):
-- * None of the tables or functions created here exist.
-- * consultation_forms: 8 rows (3 signed pharmacy consultations, 5 skincare), no drafts; pharmacy_patient_profiles:
--   0 rows. Two of the signed pharmacy consultations set a follow-up (2026-12-05 and 2026-12-09); their vital signs
--   are free text ("108/62", "36.4", "92", "RBS: 84", "First: Before Quantum: 193/109").
-- * sign_consultation_form(uuid, integer, uuid): pg_get_functiondef md5 a898564697e87c6a30b0644407dade0f (the
--   carehub_20270307 text). Redefined below: the A1 text with the additions marked "A2".
-- * delete_clients(uuid, uuid[]): pg_get_functiondef md5 b12eb6db0d2e0a0f350a7b100243e2ce (the carehub_20270307
--   text). Redefined below with one changed line: 'clinical' also covers vital signs and follow-ups.
-- * The hospital's follow_ups and triage_observations hang off encounters and are read through hospital_can; they
--   are not used or changed here. appointments is not used or changed here (see CODE_AUDIT A108).
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHY
-- * Vital signs were free text inside each consultation: nothing could be trended or flagged, and a patient who
--   came only to have their blood pressure checked had nowhere to be recorded without a full consultation.
-- * The follow-up a consultation set was a date inside the consultation: nobody was reminded, and attendance and
--   outcome could not be recorded.
--
-- WHAT
-- 1. pharmacy_vital_reading_normalise(jsonb): the measure catalogue. Checks one reading and returns it normalised:
--    measure, value (and value2, the diastolic pressure), unit, glucose context, label (for "other"). Refuses
--    values that cannot be real (VITALS_INVALID, 22023). The app's services/vitals.js holds the same catalogue;
--    the database test checks both agree at every boundary.
-- 2. pharmacy_vital_sessions (a monitoring visit, or the vitals part of a consultation or follow-up: patient, when
--    measured, who recorded, notes, source and link) and pharmacy_vital_readings (one row per measure). Both are
--    part of the clinical record: never changed or deleted, by anyone. The only change allowed is marking one
--    reading "entered in error" with a reason (void_vital_reading); it then leaves trends but stays in the record.
-- 3. record_vital_signs(session_id, client_id, measured_at, readings, notes): the app chooses the session id when
--    the form opens; a replayed save is answered as success, the same id with other values is VITALS_CONFLICT.
--    Measured time may not be in the future (10 minutes of clock skew allowed) or before 2000.
-- 4. pharmacy_follow_ups: due date, optional time, reason, linked consultation, condition, the follow-up it
--    continues; status scheduled | attended | missed | cancelled; attendance time, findings, progress, outcome or
--    the note; who scheduled and who closed it. Written only through:
--    schedule_pharmacy_follow_up, reschedule_pharmacy_follow_up (while scheduled), record_pharmacy_follow_up_outcome
--    (attended, with optional readings and the next follow-up in the same transaction; or missed, which a future
--    follow-up cannot be; a missed one may still become attended), cancel_pharmacy_follow_up (reason needed).
--    Attended and cancelled are final.
-- 5. sign_consultation_form: a pharmacy consultation with "Follow-up: yes" needs the date (CONSULT_INCOMPLETE) on or
--    after the consultation date (CONSULT_INVALID); its vital signs in the new numeric fields must be valid
--    (CONSULT_INVALID). Signing then records them as a session linked to the consultation and creates the
--    follow-up, in the same transaction. Text in the old blood pressure and glucose fields is left as written.
-- 6. delete_clients: 'clinical' also keeps a patient with vital signs or follow-ups.
-- 7. Backfill (idempotent): the follow-ups the signed pharmacy consultations set; and their vital signs where the
--    whole field is an unambiguous number (blood pressure exactly "108/62"; glucose without a unit is not taken).
--    No Patient ID is assigned by the backfill (A1's rule: on first signing, saving or assigning).
-- Every write function audits (audit_log) with ids, dates, statuses and measure names only, never clinical values
-- or text: the audit trail is readable more widely than clinical values should be.
--
-- SECURITY
-- * New tables: RLS on; members of the patient's business SELECT; nothing else for authenticated; nothing at all for
--   anon. Platform admins are not given read access (as with pharmacy_patient_profiles). Writes only through the
--   SECURITY DEFINER functions (search_path public, pg_temp), which require a signed-in caller who is a member of
--   the patient's business, refuse merged-away patients, read a record of another business as not found, and stamp
--   who and when from the account (consultation_actor_name), never from the request.
-- * Who may read and record is unchanged from A1 (every member of the business; CODE_AUDIT A106 is the open
--   decision on clinical roles). Any member may mark a reading entered in error; it is stamped, audited and shown.
-- * Guard triggers refuse UPDATE and DELETE on sessions, readings other than the void, and closed follow-ups, for
--   every role including the table owner and service_role.
-- * Internal helpers (normalise, inserts, consultation mapping, JSON shapes) are not executable by API roles.
--
-- ROLLBACK (the app must be rolled back first: its screens call these functions)
--   Restore sign_consultation_form and delete_clients from carehub_20270307 (sections 4 and 6, unchanged text).
--   drop function if exists public.record_vital_signs(uuid, uuid, timestamptz, jsonb, text);
--   drop function if exists public.void_vital_reading(uuid, text);
--   drop function if exists public.schedule_pharmacy_follow_up(uuid, uuid, jsonb);
--   drop function if exists public.reschedule_pharmacy_follow_up(uuid, date, text);
--   drop function if exists public.record_pharmacy_follow_up_outcome(uuid, text, jsonb, uuid, jsonb, jsonb);
--   drop function if exists public.cancel_pharmacy_follow_up(uuid, text);
--   drop function if exists public.pharmacy_vitals_insert(uuid, uuid, uuid, timestamptz, jsonb, text, text, uuid, uuid, uuid, text);
--   drop function if exists public.pharmacy_follow_up_insert(uuid, uuid, uuid, jsonb, uuid, text, timestamptz, boolean);
--   drop function if exists public.pharmacy_vitals_from_consultation(jsonb, boolean);
--   drop function if exists public.pharmacy_consultation_measured_at(date, timestamptz);
--   drop function if exists public.pharmacy_follow_up_reason(jsonb, date);
--   drop function if exists public.pharmacy_follow_up_for_update(uuid);
--   drop function if exists public.pharmacy_vital_session_json(uuid);
--   drop function if exists public.pharmacy_vital_reading_normalise(jsonb);
--   drop function if exists public.pharmacy_vital_number(jsonb);
--   drop function if exists public.pharmacy_clinical_member_client(uuid);
--   Data: keep pharmacy_vital_sessions, pharmacy_vital_readings and pharmacy_follow_ups (they hold clinical
--   records); drop their guard triggers only if the tables are being dropped deliberately.
--
-- PROBE (after applying; one DO block on the QA test pharmacy that raises at the end so nothing is kept):
--   as a member: record_vital_signs records a session; a replay answers the same; the same id with other values is
--   VITALS_CONFLICT; an impossible value, a future time and a patient of another business are refused; a direct
--   update or delete of a reading changes nothing; void needs a reason; schedule, reschedule, attended with readings
--   and next, missed refused for a future date, cancel needs a reason, closed is final; signing a consultation with
--   follow-up and vitals creates both; anon reads nothing. Script: scripts/db-tests/pharmacy-vitals-follow-ups-live-rollback-probe.sql
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 0. Membership: the patient's business, if the caller is a member and the patient is not merged away ───────────
create or replace function public.pharmacy_clinical_member_client(p_client_id uuid)
returns uuid language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_business uuid;
begin
  if auth.uid() is null then
    raise exception 'CLINICAL_AUTH: sign in first' using errcode = '42501';
  end if;
  select c.business_id into v_business from public.clients c
   where c.id = p_client_id and c.merged_into_client_id is null
     and c.business_id in (select public.current_business_ids());
  if v_business is null then
    raise exception 'CLINICAL_PATIENT: that patient was not found' using errcode = 'P0002';
  end if;
  return v_business;
end $$;
revoke all on function public.pharmacy_clinical_member_client(uuid) from public, anon, authenticated;

-- ── 1. The measure catalogue ───────────────────────────────────────────────────
-- A JSON number, or a string holding only a decimal number; else null.
create or replace function public.pharmacy_vital_number(p jsonb)
returns numeric language sql immutable set search_path = public, pg_temp as $$
  select case jsonb_typeof(p)
    when 'number' then (p #>> '{}')::numeric
    when 'string' then case when btrim(p #>> '{}') ~ '^-?[0-9]{1,7}(\.[0-9]{1,3})?$' then btrim(p #>> '{}')::numeric end
  end
$$;
revoke all on function public.pharmacy_vital_number(jsonb) from public, anon, authenticated;

-- Plausible ranges: what a real measurement can be, not what is normal (flags are the app's job). Keep in step with
-- MEASURES in apps/carehub/src/modules/clinical-care/services/vitals.js; the database test compares the two.
create or replace function public.pharmacy_vital_reading_normalise(p jsonb)
returns jsonb language plpgsql immutable set search_path = public, pg_temp as $$
declare
  v_measure text;
  v_value numeric;
  v_value2 numeric;
  v_unit text;
  v_context text := '';
  v_label text := '';
  v_name text;
  v_min numeric;
  v_max numeric;
  v_whole boolean := false;
begin
  if p is null or jsonb_typeof(p) <> 'object' then
    raise exception 'VITALS_INVALID: a reading must be an object' using errcode = '22023';
  end if;
  v_measure := coalesce(p ->> 'measure', '');
  v_unit := coalesce(btrim(p ->> 'unit'), '');
  v_value := public.pharmacy_vital_number(p -> 'value');
  case v_measure
    when 'blood_pressure' then v_name := 'Blood pressure'; v_unit := 'mmHg'; v_min := 40; v_max := 300; v_whole := true;
    when 'blood_glucose' then
      v_name := 'Blood glucose';
      if v_unit = 'mmol/L' then v_min := 0.5; v_max := 60;
      elsif v_unit = 'mg/dL' then v_min := 9; v_max := 1100;
      else raise exception 'VITALS_INVALID: %: choose mmol/L or mg/dL', v_name using errcode = '22023';
      end if;
      v_context := coalesce(btrim(p ->> 'context'), '');
      if v_context not in ('fasting', 'random', 'post_meal') then
        raise exception 'VITALS_INVALID: %: choose fasting, random or 2 hours after a meal', v_name using errcode = '22023';
      end if;
    when 'weight' then v_name := 'Weight'; v_unit := 'kg'; v_min := 0.5; v_max := 350;
    when 'height' then v_name := 'Height'; v_unit := 'cm'; v_min := 30; v_max := 250;
    when 'pulse' then v_name := 'Pulse'; v_unit := 'bpm'; v_min := 20; v_max := 250; v_whole := true;
    when 'temperature' then v_name := 'Temperature'; v_unit := '°C'; v_min := 30; v_max := 45;
    when 'respiratory_rate' then v_name := 'Respiratory rate'; v_unit := '/min'; v_min := 4; v_max := 80; v_whole := true;
    when 'oxygen_saturation' then v_name := 'Oxygen saturation'; v_unit := '%'; v_min := 50; v_max := 100; v_whole := true;
    when 'waist' then v_name := 'Waist circumference'; v_unit := 'cm'; v_min := 30; v_max := 250;
    when 'hba1c' then v_name := 'HbA1c'; v_unit := '%'; v_min := 3; v_max := 20;
    when 'cholesterol_total' then
      v_name := 'Total cholesterol';
      if v_unit = 'mmol/L' then v_min := 1; v_max := 20;
      elsif v_unit = 'mg/dL' then v_min := 39; v_max := 775;
      else raise exception 'VITALS_INVALID: %: choose mmol/L or mg/dL', v_name using errcode = '22023';
      end if;
    when 'other' then
      v_label := coalesce(btrim(p ->> 'label'), '');
      if length(v_label) = 0 or length(v_label) > 60 then
        raise exception 'VITALS_INVALID: Other measurement: name it (up to 60 characters)' using errcode = '22023';
      end if;
      if length(v_unit) > 20 then
        raise exception 'VITALS_INVALID: %: the unit is too long', v_label using errcode = '22023';
      end if;
      v_name := v_label; v_min := -1000000; v_max := 1000000;
    else
      raise exception 'VITALS_INVALID: unknown measurement "%"', left(v_measure, 40) using errcode = '22023';
  end case;
  if v_value is null then
    raise exception 'VITALS_INVALID: %: enter a number', v_name using errcode = '22023';
  end if;
  if v_value < v_min or v_value > v_max then
    raise exception 'VITALS_INVALID: %: must be between % and % %', v_name, v_min, v_max, v_unit using errcode = '22023';
  end if;
  if v_whole and v_value <> trunc(v_value) then
    raise exception 'VITALS_INVALID: %: enter a whole number', v_name using errcode = '22023';
  end if;
  if v_measure = 'blood_pressure' then
    v_value2 := public.pharmacy_vital_number(p -> 'value2');
    if v_value2 is null then
      raise exception 'VITALS_INVALID: Blood pressure: enter the diastolic pressure' using errcode = '22023';
    end if;
    if v_value2 < 20 or v_value2 > 200 or v_value2 <> trunc(v_value2) then
      raise exception 'VITALS_INVALID: Blood pressure: the diastolic must be a whole number between 20 and 200 mmHg' using errcode = '22023';
    end if;
    if v_value2 >= v_value then
      raise exception 'VITALS_INVALID: Blood pressure: the systolic must be higher than the diastolic' using errcode = '22023';
    end if;
  end if;
  return jsonb_build_object('measure', v_measure, 'label', v_label, 'value', round(v_value, 2),
    'value2', case when v_value2 is null then null else round(v_value2, 2) end, 'unit', v_unit, 'context', v_context);
end $$;
revoke all on function public.pharmacy_vital_reading_normalise(jsonb) from public, anon, authenticated;

-- ── 2. Follow-ups (created before the sessions, which may link to one) ──────────
create table if not exists public.pharmacy_follow_ups (
  id uuid primary key,
  business_id uuid not null references public.businesses(id),
  client_id uuid not null references public.clients(id),
  consultation_id uuid references public.consultation_forms(id),
  previous_follow_up_id uuid references public.pharmacy_follow_ups(id),
  condition text not null default '',
  reason text not null,
  due_date date not null,
  due_time time,
  status text not null default 'scheduled',
  reschedule_count integer not null default 0,
  attended_at timestamptz,
  missed_at timestamptz,
  cancelled_at timestamptz,
  findings text not null default '',
  progress text not null default '',
  outcome text not null default '',
  note text not null default '',
  closed_by_user_id uuid,
  closed_by_name text not null default '',
  created_by_user_id uuid,
  created_by_name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint pharmacy_follow_ups_status check (status in ('scheduled', 'attended', 'missed', 'cancelled')),
  constraint pharmacy_follow_ups_progress check (progress in ('', 'improved', 'stable', 'worse', 'resolved')),
  constraint pharmacy_follow_ups_reason check (length(btrim(reason)) between 1 and 500),
  constraint pharmacy_follow_ups_lengths check (length(condition) <= 120 and length(findings) <= 4000
    and length(outcome) <= 4000 and length(note) <= 500),
  constraint pharmacy_follow_ups_not_self check (previous_follow_up_id is distinct from id),
  constraint pharmacy_follow_ups_reschedules check (reschedule_count >= 0),
  constraint pharmacy_follow_ups_stamps check (
    (status = 'scheduled' and attended_at is null and missed_at is null and cancelled_at is null)
    or (status = 'attended' and attended_at is not null and cancelled_at is null)
    or (status = 'missed' and missed_at is not null and attended_at is null and cancelled_at is null)
    or (status = 'cancelled' and cancelled_at is not null and attended_at is null and length(btrim(note)) > 0))
);
create index if not exists pharmacy_follow_ups_business_due_idx on public.pharmacy_follow_ups (business_id, status, due_date);
create index if not exists pharmacy_follow_ups_client_idx on public.pharmacy_follow_ups (client_id, due_date);
create index if not exists pharmacy_follow_ups_consultation_idx on public.pharmacy_follow_ups (consultation_id) where consultation_id is not null;

alter table public.pharmacy_follow_ups enable row level security;
drop policy if exists "pharmacy follow-ups of own business" on public.pharmacy_follow_ups;
create policy "pharmacy follow-ups of own business" on public.pharmacy_follow_ups
  for select to authenticated using (business_id in (select public.current_business_ids()));
revoke all on table public.pharmacy_follow_ups from anon, authenticated;
grant select on table public.pharmacy_follow_ups to authenticated;

-- What was scheduled never moves to another patient or business, and a closed follow-up (attended or cancelled)
-- is final. For every role: the functions below are the only writers, and they never need either.
create or replace function public.guard_pharmacy_follow_up()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'FOLLOWUP_FIXED: follow-ups are part of the clinical record and cannot be deleted' using errcode = '55000';
  end if;
  if old.status in ('attended', 'cancelled') then
    raise exception 'FOLLOWUP_CLOSED: this follow-up is closed and cannot be changed' using errcode = '55000';
  end if;
  if (new.id, new.business_id, new.client_id, new.consultation_id, new.previous_follow_up_id, new.created_by_user_id,
      new.created_by_name, new.created_at)
     is distinct from
     (old.id, old.business_id, old.client_id, old.consultation_id, old.previous_follow_up_id, old.created_by_user_id,
      old.created_by_name, old.created_at) then
    raise exception 'FOLLOWUP_FIXED: who and what a follow-up is for cannot be changed' using errcode = '55000';
  end if;
  return new;
end $$;
revoke all on function public.guard_pharmacy_follow_up() from public, anon, authenticated;
drop trigger if exists guard_pharmacy_follow_up on public.pharmacy_follow_ups;
create trigger guard_pharmacy_follow_up before update or delete on public.pharmacy_follow_ups
  for each row execute function public.guard_pharmacy_follow_up();

-- ── 3. Vital-sign sessions and readings ────────────────────────────────────────
create table if not exists public.pharmacy_vital_sessions (
  id uuid primary key,
  business_id uuid not null references public.businesses(id),
  client_id uuid not null references public.clients(id),
  measured_at timestamptz not null,
  source text not null default 'reading',
  consultation_id uuid references public.consultation_forms(id),
  follow_up_id uuid references public.pharmacy_follow_ups(id),
  notes text not null default '',
  recorded_by_user_id uuid,
  recorded_by_name text not null default '',
  created_at timestamptz not null default now(),
  constraint pharmacy_vital_sessions_source check (source in ('reading', 'consultation', 'follow_up')),
  constraint pharmacy_vital_sessions_links check ((source = 'consultation') = (consultation_id is not null)
    and (source = 'follow_up') = (follow_up_id is not null)),
  constraint pharmacy_vital_sessions_notes check (length(notes) <= 2000)
);
create unique index if not exists pharmacy_vital_sessions_consultation_uniq on public.pharmacy_vital_sessions (consultation_id) where consultation_id is not null;
create unique index if not exists pharmacy_vital_sessions_follow_up_uniq on public.pharmacy_vital_sessions (follow_up_id) where follow_up_id is not null;
create index if not exists pharmacy_vital_sessions_client_idx on public.pharmacy_vital_sessions (client_id, measured_at desc);
create index if not exists pharmacy_vital_sessions_business_idx on public.pharmacy_vital_sessions (business_id, created_at desc);

create table if not exists public.pharmacy_vital_readings (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.pharmacy_vital_sessions(id),
  business_id uuid not null references public.businesses(id),
  client_id uuid not null references public.clients(id),
  measured_at timestamptz not null,
  measure text not null,
  label text not null default '',
  value numeric not null,
  value2 numeric,
  unit text not null default '',
  context text not null default '',
  voided_at timestamptz,
  voided_by_user_id uuid,
  voided_by_name text not null default '',
  void_reason text not null default '',
  created_at timestamptz not null default now(),
  constraint pharmacy_vital_readings_measure check (measure in ('blood_pressure', 'blood_glucose', 'weight', 'height',
    'pulse', 'temperature', 'respiratory_rate', 'oxygen_saturation', 'waist', 'hba1c', 'cholesterol_total', 'other')),
  constraint pharmacy_vital_readings_pair check ((measure = 'blood_pressure') = (value2 is not null)),
  constraint pharmacy_vital_readings_label check ((measure = 'other') = (label <> '')),
  constraint pharmacy_vital_readings_context check ((measure = 'blood_glucose') = (context <> '')),
  constraint pharmacy_vital_readings_void check (voided_at is null or length(btrim(void_reason)) between 1 and 500)
);
create unique index if not exists pharmacy_vital_readings_one_per_measure on public.pharmacy_vital_readings (session_id, measure, lower(label));
create index if not exists pharmacy_vital_readings_trend_idx on public.pharmacy_vital_readings (client_id, measure, measured_at);
create index if not exists pharmacy_vital_readings_business_idx on public.pharmacy_vital_readings (business_id);

alter table public.pharmacy_vital_sessions enable row level security;
alter table public.pharmacy_vital_readings enable row level security;
drop policy if exists "pharmacy vital sessions of own business" on public.pharmacy_vital_sessions;
create policy "pharmacy vital sessions of own business" on public.pharmacy_vital_sessions
  for select to authenticated using (business_id in (select public.current_business_ids()));
drop policy if exists "pharmacy vital readings of own business" on public.pharmacy_vital_readings;
create policy "pharmacy vital readings of own business" on public.pharmacy_vital_readings
  for select to authenticated using (business_id in (select public.current_business_ids()));
revoke all on table public.pharmacy_vital_sessions, public.pharmacy_vital_readings from anon, authenticated;
grant select on table public.pharmacy_vital_sessions, public.pharmacy_vital_readings to authenticated;

create or replace function public.guard_pharmacy_vital_session()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  raise exception 'VITALS_FIXED: vital signs are part of the clinical record and cannot be changed or deleted' using errcode = '55000';
end $$;
revoke all on function public.guard_pharmacy_vital_session() from public, anon, authenticated;
drop trigger if exists guard_pharmacy_vital_session on public.pharmacy_vital_sessions;
create trigger guard_pharmacy_vital_session before update or delete on public.pharmacy_vital_sessions
  for each row execute function public.guard_pharmacy_vital_session();

-- The one change a reading can take: being marked entered in error, once, with a reason.
create or replace function public.guard_pharmacy_vital_reading()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'UPDATE' and old.voided_at is null and new.voided_at is not null
     and (to_jsonb(new) - array['voided_at', 'voided_by_user_id', 'voided_by_name', 'void_reason'])
       = (to_jsonb(old) - array['voided_at', 'voided_by_user_id', 'voided_by_name', 'void_reason']) then
    return new;
  end if;
  raise exception 'VITALS_FIXED: vital signs are part of the clinical record and cannot be changed or deleted' using errcode = '55000';
end $$;
revoke all on function public.guard_pharmacy_vital_reading() from public, anon, authenticated;
drop trigger if exists guard_pharmacy_vital_reading on public.pharmacy_vital_readings;
create trigger guard_pharmacy_vital_reading before update or delete on public.pharmacy_vital_readings
  for each row execute function public.guard_pharmacy_vital_reading();

-- A session and its readings, as the app reads them.
create or replace function public.pharmacy_vital_session_json(p_id uuid)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select to_jsonb(s) || jsonb_build_object('readings', coalesce((
    select jsonb_agg(to_jsonb(r) order by r.measure, lower(r.label)) from public.pharmacy_vital_readings r where r.session_id = s.id), '[]'::jsonb))
  from public.pharmacy_vital_sessions s where s.id = p_id
$$;
revoke all on function public.pharmacy_vital_session_json(uuid) from public, anon, authenticated;

-- Internal: records one session. The caller has checked access (and ensures the profile where that applies).
-- Returns true when recorded, false when this exact session was already recorded (a replayed save).
create or replace function public.pharmacy_vitals_insert(p_business_id uuid, p_client_id uuid, p_session_id uuid,
  p_measured_at timestamptz, p_readings jsonb, p_notes text, p_source text, p_consultation_id uuid, p_follow_up_id uuid,
  p_user_id uuid, p_user_name text)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_norm jsonb := '[]'::jsonb;
  v_one jsonb;
  r jsonb;
  v_existing public.pharmacy_vital_sessions;
  v_stored jsonb;
  v_notes text := coalesce(btrim(p_notes), '');
begin
  if p_session_id is null then
    raise exception 'VITALS_INVALID: the session needs an id' using errcode = '22023';
  end if;
  if p_readings is null or jsonb_typeof(p_readings) <> 'array' or jsonb_array_length(p_readings) = 0 then
    raise exception 'VITALS_INVALID: record at least one measurement' using errcode = '22023';
  end if;
  if jsonb_array_length(p_readings) > 30 then
    raise exception 'VITALS_INVALID: at most 30 measurements at a time' using errcode = '22023';
  end if;
  if length(v_notes) > 2000 then
    raise exception 'VITALS_INVALID: notes are limited to 2,000 characters' using errcode = '22023';
  end if;
  for r in select value from jsonb_array_elements(p_readings) loop
    v_one := public.pharmacy_vital_reading_normalise(r);
    if exists (select 1 from jsonb_array_elements(v_norm) e
                where e ->> 'measure' = v_one ->> 'measure' and lower(e ->> 'label') = lower(v_one ->> 'label')) then
      raise exception 'VITALS_INVALID: % is recorded twice', coalesce(nullif(v_one ->> 'label', ''), v_one ->> 'measure') using errcode = '22023';
    end if;
    v_norm := v_norm || jsonb_build_array(v_one);
  end loop;
  select coalesce(jsonb_agg(e order by e ->> 'measure', lower(e ->> 'label')), '[]'::jsonb) into v_norm from jsonb_array_elements(v_norm) e;

  select * into v_existing from public.pharmacy_vital_sessions where id = p_session_id;
  if found then
    select coalesce(jsonb_agg(jsonb_build_object('measure', r2.measure, 'label', r2.label, 'value', r2.value, 'value2', r2.value2,
             'unit', r2.unit, 'context', r2.context) order by r2.measure, lower(r2.label)), '[]'::jsonb)
      into v_stored from public.pharmacy_vital_readings r2 where r2.session_id = p_session_id;
    if v_existing.business_id = p_business_id and v_existing.client_id = p_client_id and v_existing.measured_at = p_measured_at
       and v_existing.notes = v_notes and v_existing.source = p_source and v_stored = v_norm
       and v_existing.consultation_id is not distinct from p_consultation_id and v_existing.follow_up_id is not distinct from p_follow_up_id then
      return false;
    end if;
    raise exception 'VITALS_CONFLICT: these readings were already recorded with other values' using errcode = '55000';
  end if;

  insert into public.pharmacy_vital_sessions (id, business_id, client_id, measured_at, source, consultation_id, follow_up_id,
    notes, recorded_by_user_id, recorded_by_name)
  values (p_session_id, p_business_id, p_client_id, p_measured_at, p_source, p_consultation_id, p_follow_up_id,
    v_notes, p_user_id, coalesce(p_user_name, ''));
  insert into public.pharmacy_vital_readings (session_id, business_id, client_id, measured_at, measure, label, value, value2, unit, context)
  select p_session_id, p_business_id, p_client_id, p_measured_at, e ->> 'measure', e ->> 'label', (e ->> 'value')::numeric,
         (e ->> 'value2')::numeric, e ->> 'unit', e ->> 'context'
    from jsonb_array_elements(v_norm) e;
  return true;
end $$;
revoke all on function public.pharmacy_vitals_insert(uuid, uuid, uuid, timestamptz, jsonb, text, text, uuid, uuid, uuid, text) from public, anon, authenticated;

-- ── 4. Recording and correcting vital signs ────────────────────────────────────
create or replace function public.record_vital_signs(p_session_id uuid, p_client_id uuid, p_measured_at timestamptz,
  p_readings jsonb, p_notes text default '')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_business uuid := public.pharmacy_clinical_member_client(p_client_id);
  v_recorded boolean;
begin
  if p_measured_at is null or p_measured_at > now() + interval '10 minutes' or p_measured_at < timestamptz '2000-01-01 00:00+00' then
    raise exception 'VITALS_INVALID: the time measured cannot be in the future' using errcode = '22023';
  end if;
  if exists (select 1 from public.pharmacy_vital_sessions s where s.id = p_session_id and s.business_id is distinct from v_business) then
    raise exception 'VITALS_CONFLICT: these readings were already recorded with other values' using errcode = '55000';
  end if;
  perform public.pharmacy_profile_ensure(v_business, p_client_id);
  v_recorded := public.pharmacy_vitals_insert(v_business, p_client_id, p_session_id, p_measured_at, p_readings, p_notes,
    'reading', null, null, auth.uid(), public.consultation_actor_name(v_business));
  if v_recorded then
    insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
    values (auth.uid(), case when public.is_business_owner(v_business) then 'owner' else 'staff' end, v_business,
            'vitals.recorded', 'client', p_client_id,
            jsonb_build_object('session_id', p_session_id, 'measures',
              (select jsonb_agg(distinct r.measure) from public.pharmacy_vital_readings r where r.session_id = p_session_id)));
  end if;
  return public.pharmacy_vital_session_json(p_session_id) || jsonb_build_object('replayed', not v_recorded);
end $$;
revoke all on function public.record_vital_signs(uuid, uuid, timestamptz, jsonb, text) from public, anon;
grant execute on function public.record_vital_signs(uuid, uuid, timestamptz, jsonb, text) to authenticated, service_role;

create or replace function public.void_vital_reading(p_reading_id uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v public.pharmacy_vital_readings;
begin
  if auth.uid() is null then
    raise exception 'CLINICAL_AUTH: sign in first' using errcode = '42501';
  end if;
  select * into v from public.pharmacy_vital_readings where id = p_reading_id for update;
  if not found or v.business_id not in (select public.current_business_ids()) then
    raise exception 'VITALS_NOT_FOUND: that reading was not found' using errcode = 'P0002';
  end if;
  if v.voided_at is not null then
    raise exception 'VITALS_VOIDED: this reading is already marked as entered in error' using errcode = '55000';
  end if;
  if coalesce(btrim(p_reason), '') = '' or length(btrim(p_reason)) > 500 then
    raise exception 'VITALS_REASON: say why the reading is wrong (up to 500 characters)' using errcode = '22023';
  end if;
  update public.pharmacy_vital_readings set voided_at = now(), voided_by_user_id = auth.uid(),
    voided_by_name = coalesce(public.consultation_actor_name(v.business_id), ''), void_reason = btrim(p_reason)
  where id = p_reading_id
  returning * into v;
  insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  values (auth.uid(), case when public.is_business_owner(v.business_id) then 'owner' else 'staff' end, v.business_id,
          'vitals.voided', 'vital_reading', v.id, jsonb_build_object('session_id', v.session_id, 'measure', v.measure, 'client_id', v.client_id));
  return to_jsonb(v);
end $$;
revoke all on function public.void_vital_reading(uuid, text) from public, anon;
grant execute on function public.void_vital_reading(uuid, text) to authenticated, service_role;

-- ── 5. A consultation's vital signs as readings ────────────────────────────────
-- The new numeric fields (bp_systolic and bp_diastolic; glucose with glucose_unit and glucose_context, taken when both
-- the value and the unit are given (a unit chosen with no value is nothing entered); temp, pulse,
-- resp_rate, spo2; client_info weight and height). p_strict (signing): a value in them that is not valid raises
-- CONSULT_INVALID. Not strict (the backfill): invalid values are skipped. The old free-text blood pressure is taken
-- only when it is exactly "<systolic>/<diastolic>", never strictly; old glucose text has no unit and is not taken.
create or replace function public.pharmacy_vitals_from_consultation(p_data jsonb, p_strict boolean)
returns jsonb language plpgsql immutable set search_path = public, pg_temp as $$
declare
  v jsonb := coalesce(p_data -> 'vitals', '{}'::jsonb);
  ci jsonb := coalesce(p_data -> 'client_info', '{}'::jsonb);
  v_out jsonb := '[]'::jsonb;
  v_candidates jsonb := '[]'::jsonb;
  c jsonb;
  m text[];
  f text;
  blank constant text := '^\s*$';
begin
  if jsonb_typeof(v) <> 'object' then v := '{}'::jsonb; end if;
  if jsonb_typeof(ci) <> 'object' then ci := '{}'::jsonb; end if;
  if coalesce(v ->> 'bp_systolic', '') !~ blank or coalesce(v ->> 'bp_diastolic', '') !~ blank then
    v_candidates := v_candidates || jsonb_build_array(jsonb_build_object('measure', 'blood_pressure', 'value', v -> 'bp_systolic', 'value2', v -> 'bp_diastolic'));
  elsif jsonb_typeof(v -> 'bp') = 'string' then
    m := regexp_match(v ->> 'bp', '^\s*([0-9]{2,3})\s*/\s*([0-9]{2,3})\s*$');
    if m is not null then
      begin
        v_out := v_out || jsonb_build_array(public.pharmacy_vital_reading_normalise(
          jsonb_build_object('measure', 'blood_pressure', 'value', m[1], 'value2', m[2])));
      exception when sqlstate '22023' then null; -- an impossible old value is left as written
      end;
    end if;
  end if;
  if coalesce(v ->> 'glucose_unit', '') !~ blank and coalesce(v ->> 'glucose', '') !~ blank then
    v_candidates := v_candidates || jsonb_build_array(jsonb_build_object('measure', 'blood_glucose', 'value', v -> 'glucose',
      'unit', v -> 'glucose_unit', 'context', v -> 'glucose_context'));
  end if;
  foreach f in array array['temp:temperature', 'pulse:pulse', 'resp_rate:respiratory_rate', 'spo2:oxygen_saturation'] loop
    if coalesce(v ->> split_part(f, ':', 1), '') !~ blank then
      v_candidates := v_candidates || jsonb_build_array(jsonb_build_object('measure', split_part(f, ':', 2), 'value', v -> split_part(f, ':', 1)));
    end if;
  end loop;
  foreach f in array array['weight', 'height'] loop
    if coalesce(ci ->> f, '') !~ blank then
      v_candidates := v_candidates || jsonb_build_array(jsonb_build_object('measure', f, 'value', ci -> f));
    end if;
  end loop;
  for c in select value from jsonb_array_elements(v_candidates) loop
    begin
      v_out := v_out || jsonb_build_array(public.pharmacy_vital_reading_normalise(c));
    exception when sqlstate '22023' then
      if p_strict then
        raise exception 'CONSULT_INVALID: vital signs: %', regexp_replace(sqlerrm, '^VITALS_INVALID: ', '') using errcode = '22023';
      end if;
    end;
  end loop;
  return v_out;
end $$;
revoke all on function public.pharmacy_vitals_from_consultation(jsonb, boolean) from public, anon, authenticated;

-- When a consultation's readings were taken: while the draft was open (it is opened when the patient is chosen), or
-- midday UTC of the consultation date when the consultation was written up later.
create or replace function public.pharmacy_consultation_measured_at(p_consultation_date date, p_created_at timestamptz)
returns timestamptz language sql immutable set search_path = public, pg_temp as $$
  select case when abs((p_created_at at time zone 'UTC')::date - p_consultation_date) <= 1 then p_created_at
              else (p_consultation_date + time '12:00') at time zone 'UTC' end
$$;
revoke all on function public.pharmacy_consultation_measured_at(date, timestamptz) from public, anon, authenticated;

-- ── 6. Follow-ups: scheduling and closing ──────────────────────────────────────
-- Internal: checks and inserts one follow-up. The caller has checked access to p_client_id in p_business_id.
-- p_details: due_date (YYYY-MM-DD), due_time (HH:MM, optional), reason, condition, consultation_id,
-- previous_follow_up_id. p_window: a new follow-up is for today or later (one day of grace for time zones), at most
-- five years ahead; signing and the backfill keep the date the consultation set (checked by signing itself).
-- Returns true when inserted, false for a replay of the same follow-up.
create or replace function public.pharmacy_follow_up_insert(p_business_id uuid, p_client_id uuid, p_id uuid, p_details jsonb,
  p_user_id uuid, p_user_name text, p_created_at timestamptz, p_window boolean)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare
  d jsonb := coalesce(p_details, '{}'::jsonb);
  v_due date;
  v_time time;
  v_reason text := coalesce(btrim(d ->> 'reason'), '');
  v_condition text := coalesce(btrim(d ->> 'condition'), '');
  v_consultation uuid;
  v_previous uuid;
  v_existing public.pharmacy_follow_ups;
  v_allowed constant text[] := array['due_date', 'due_time', 'reason', 'condition', 'consultation_id', 'previous_follow_up_id'];
begin
  if p_id is null then
    raise exception 'FOLLOWUP_INVALID: the follow-up needs an id' using errcode = '22023';
  end if;
  if jsonb_typeof(d) <> 'object' or exists (select 1 from jsonb_object_keys(d) k where k <> all (v_allowed)) then
    raise exception 'FOLLOWUP_INVALID: only % can be given', array_to_string(v_allowed, ', ') using errcode = '22023';
  end if;
  if coalesce(d ->> 'due_date', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    raise exception 'FOLLOWUP_INVALID: choose the date' using errcode = '22023';
  end if;
  begin
    v_due := (d ->> 'due_date')::date;
  exception when others then
    raise exception 'FOLLOWUP_INVALID: that date does not exist' using errcode = '22023';
  end;
  if coalesce(d ->> 'due_time', '') !~ '^\s*$' then
    if d ->> 'due_time' !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
      raise exception 'FOLLOWUP_INVALID: the time must be HH:MM' using errcode = '22023';
    end if;
    v_time := (d ->> 'due_time')::time;
  end if;
  if length(v_reason) = 0 or length(v_reason) > 500 then
    raise exception 'FOLLOWUP_INVALID: give the reason (up to 500 characters)' using errcode = '22023';
  end if;
  if length(v_condition) > 120 then
    raise exception 'FOLLOWUP_INVALID: the condition is limited to 120 characters' using errcode = '22023';
  end if;
  if coalesce(d ->> 'consultation_id', '') !~ '^\s*$' then
    begin
      v_consultation := (d ->> 'consultation_id')::uuid;
    exception when others then
      raise exception 'FOLLOWUP_INVALID: unknown consultation' using errcode = '22023';
    end;
    if not exists (select 1 from public.consultation_forms f where f.id = v_consultation and f.client_id = p_client_id
                    and f.business_id = p_business_id and f.status = 'signed') then
      raise exception 'FOLLOWUP_LINK: that consultation is not a completed consultation of this patient' using errcode = 'P0002';
    end if;
  end if;
  if coalesce(d ->> 'previous_follow_up_id', '') !~ '^\s*$' then
    begin
      v_previous := (d ->> 'previous_follow_up_id')::uuid;
    exception when others then
      raise exception 'FOLLOWUP_INVALID: unknown follow-up' using errcode = '22023';
    end;
    if not exists (select 1 from public.pharmacy_follow_ups f where f.id = v_previous and f.client_id = p_client_id and f.business_id = p_business_id) then
      raise exception 'FOLLOWUP_LINK: that follow-up is not one of this patient''s' using errcode = 'P0002';
    end if;
  end if;

  select * into v_existing from public.pharmacy_follow_ups where id = p_id;
  if found then
    if v_existing.business_id = p_business_id and v_existing.client_id = p_client_id and v_existing.due_date = v_due
       and v_existing.due_time is not distinct from v_time and v_existing.reason = v_reason and v_existing.condition = v_condition
       and v_existing.consultation_id is not distinct from v_consultation and v_existing.previous_follow_up_id is not distinct from v_previous then
      return false;
    end if;
    raise exception 'FOLLOWUP_CONFLICT: this follow-up was already scheduled with other details' using errcode = '55000';
  end if;
  if p_window and (v_due < current_date - 1 or v_due > current_date + 5 * 366) then
    raise exception 'FOLLOWUP_INVALID: choose a date from today up to five years ahead' using errcode = '22023';
  end if;
  insert into public.pharmacy_follow_ups (id, business_id, client_id, consultation_id, previous_follow_up_id, condition, reason,
    due_date, due_time, created_by_user_id, created_by_name, created_at, updated_at)
  values (p_id, p_business_id, p_client_id, v_consultation, v_previous, v_condition, v_reason, v_due, v_time,
    p_user_id, coalesce(p_user_name, ''), p_created_at, p_created_at);
  return true;
end $$;
revoke all on function public.pharmacy_follow_up_insert(uuid, uuid, uuid, jsonb, uuid, text, timestamptz, boolean) from public, anon, authenticated;

create or replace function public.schedule_pharmacy_follow_up(p_id uuid, p_client_id uuid, p_details jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_business uuid := public.pharmacy_clinical_member_client(p_client_id);
  v public.pharmacy_follow_ups;
  v_new boolean;
begin
  if exists (select 1 from public.pharmacy_follow_ups f where f.id = p_id and f.business_id is distinct from v_business) then
    raise exception 'FOLLOWUP_CONFLICT: this follow-up was already scheduled with other details' using errcode = '55000';
  end if;
  perform public.pharmacy_profile_ensure(v_business, p_client_id);
  v_new := public.pharmacy_follow_up_insert(v_business, p_client_id, p_id, p_details, auth.uid(),
    public.consultation_actor_name(v_business), now(), true);
  select * into v from public.pharmacy_follow_ups where id = p_id;
  if v_new then
    insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
    values (auth.uid(), case when public.is_business_owner(v_business) then 'owner' else 'staff' end, v_business,
            'follow_up.scheduled', 'follow_up', v.id,
            jsonb_build_object('client_id', v.client_id, 'due_date', v.due_date, 'consultation_id', v.consultation_id,
              'previous_follow_up_id', v.previous_follow_up_id));
  end if;
  return to_jsonb(v) || jsonb_build_object('replayed', not v_new);
end $$;
revoke all on function public.schedule_pharmacy_follow_up(uuid, uuid, jsonb) from public, anon;
grant execute on function public.schedule_pharmacy_follow_up(uuid, uuid, jsonb) to authenticated, service_role;

-- A follow-up of a business the caller belongs to, locked; else not found.
create or replace function public.pharmacy_follow_up_for_update(p_id uuid)
returns public.pharmacy_follow_ups language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v public.pharmacy_follow_ups;
begin
  if auth.uid() is null then
    raise exception 'CLINICAL_AUTH: sign in first' using errcode = '42501';
  end if;
  select * into v from public.pharmacy_follow_ups where id = p_id for update;
  if not found or v.business_id not in (select public.current_business_ids()) then
    raise exception 'FOLLOWUP_NOT_FOUND: that follow-up was not found' using errcode = 'P0002';
  end if;
  return v;
end $$;
revoke all on function public.pharmacy_follow_up_for_update(uuid) from public, anon, authenticated;

create or replace function public.reschedule_pharmacy_follow_up(p_id uuid, p_due_date date, p_due_time text default '')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v public.pharmacy_follow_ups := public.pharmacy_follow_up_for_update(p_id);
  v_time time;
  v_from date := v.due_date;
begin
  if v.status <> 'scheduled' then
    raise exception 'FOLLOWUP_CLOSED: only a scheduled follow-up can be moved' using errcode = '55000';
  end if;
  if p_due_date is null or p_due_date < current_date - 1 or p_due_date > current_date + 5 * 366 then
    raise exception 'FOLLOWUP_INVALID: choose a date from today up to five years ahead' using errcode = '22023';
  end if;
  if coalesce(p_due_time, '') !~ '^\s*$' then
    if p_due_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
      raise exception 'FOLLOWUP_INVALID: the time must be HH:MM' using errcode = '22023';
    end if;
    v_time := p_due_time::time;
  end if;
  -- A replayed move to the same date and time changes nothing.
  if v.due_date = p_due_date and v.due_time is not distinct from v_time then
    return to_jsonb(v) || jsonb_build_object('replayed', true);
  end if;
  update public.pharmacy_follow_ups set due_date = p_due_date, due_time = v_time, reschedule_count = reschedule_count + 1, updated_at = now()
  where id = p_id returning * into v;
  insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  values (auth.uid(), case when public.is_business_owner(v.business_id) then 'owner' else 'staff' end, v.business_id,
          'follow_up.rescheduled', 'follow_up', v.id, jsonb_build_object('client_id', v.client_id, 'from', v_from, 'to', v.due_date));
  return to_jsonb(v) || jsonb_build_object('replayed', false);
end $$;
revoke all on function public.reschedule_pharmacy_follow_up(uuid, date, text) from public, anon;
grant execute on function public.reschedule_pharmacy_follow_up(uuid, date, text) to authenticated, service_role;

-- attended: from scheduled or missed (the patient came late). p_details: attended_at (optional, default now),
-- findings, progress, outcome (findings or outcome needed). Optional readings taken at the visit (p_session_id and
-- p_readings) and the next follow-up (p_next: id, due_date, due_time, reason, condition), in this transaction.
-- missed: from scheduled, when the due date has come; p_details: note (optional). The next follow-up may be given.
create or replace function public.record_pharmacy_follow_up_outcome(p_id uuid, p_outcome text, p_details jsonb default '{}'::jsonb,
  p_session_id uuid default null, p_readings jsonb default null, p_next jsonb default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v public.pharmacy_follow_ups := public.pharmacy_follow_up_for_update(p_id);
  d jsonb := coalesce(p_details, '{}'::jsonb);
  v_name text := coalesce(public.consultation_actor_name(v.business_id), '');
  v_at timestamptz;
  v_findings text := coalesce(btrim(d ->> 'findings'), '');
  v_progress text := coalesce(btrim(d ->> 'progress'), '');
  v_outcome text := coalesce(btrim(d ->> 'outcome'), '');
  v_note text := coalesce(btrim(d ->> 'note'), '');
  v_next_id uuid;
  v_session uuid;
  v_merged boolean;
begin
  if jsonb_typeof(d) <> 'object' then
    raise exception 'FOLLOWUP_INVALID: the details must be an object' using errcode = '22023';
  end if;
  select c.merged_into_client_id is not null into v_merged from public.clients c where c.id = v.client_id;
  if coalesce(v_merged, true) then
    raise exception 'CLINICAL_PATIENT: that patient was not found' using errcode = 'P0002';
  end if;
  if p_outcome is null or p_outcome not in ('attended', 'missed') then
    raise exception 'FOLLOWUP_INVALID: the outcome is attended or missed' using errcode = '22023';
  end if;
  -- A replayed answer whose first reply was lost: the same outcome, already recorded, is answered as it stands.
  if v.status = p_outcome and v.findings = v_findings and v.progress = v_progress and v.outcome = v_outcome
     and (p_outcome = 'attended' or v.note = v_note) then
    return to_jsonb(v) || jsonb_build_object('replayed', true,
      'next_follow_up_id', (select f.id from public.pharmacy_follow_ups f where f.previous_follow_up_id = v.id order by f.created_at limit 1),
      'vital_session_id', (select s.id from public.pharmacy_vital_sessions s where s.follow_up_id = v.id));
  end if;
  perform public.pharmacy_profile_ensure(v.business_id, v.client_id);

  if p_outcome = 'attended' then
    if v.status not in ('scheduled', 'missed') then
      raise exception 'FOLLOWUP_CLOSED: this follow-up is already closed' using errcode = '55000';
    end if;
    if d ? 'attended_at' and coalesce(d ->> 'attended_at', '') <> '' then
      begin
        v_at := (d ->> 'attended_at')::timestamptz;
      exception when others then
        raise exception 'FOLLOWUP_INVALID: the attendance time is not a time' using errcode = '22023';
      end;
    else
      v_at := now();
    end if;
    if v_at > now() + interval '10 minutes' or v_at < v.created_at - interval '1 day' then
      raise exception 'FOLLOWUP_INVALID: the attendance time must be between scheduling and now' using errcode = '22023';
    end if;
    if v_progress not in ('', 'improved', 'stable', 'worse', 'resolved') then
      raise exception 'FOLLOWUP_INVALID: progress is improved, stable, worse or resolved' using errcode = '22023';
    end if;
    if v_findings = '' and v_outcome = '' then
      raise exception 'FOLLOWUP_INVALID: record the findings or the outcome' using errcode = '22023';
    end if;
    if length(v_findings) > 4000 or length(v_outcome) > 4000 then
      raise exception 'FOLLOWUP_INVALID: findings and outcome are limited to 4,000 characters each' using errcode = '22023';
    end if;
    update public.pharmacy_follow_ups set status = 'attended', attended_at = v_at, findings = v_findings, progress = v_progress,
      outcome = v_outcome, closed_by_user_id = auth.uid(), closed_by_name = v_name, updated_at = now()
    where id = p_id returning * into v;
    if p_readings is not null and jsonb_typeof(p_readings) = 'array' and jsonb_array_length(p_readings) > 0 then
      v_session := coalesce(p_session_id, gen_random_uuid());
      perform public.pharmacy_vitals_insert(v.business_id, v.client_id, v_session, v_at, p_readings, '', 'follow_up', null, v.id,
        auth.uid(), v_name);
    end if;
  else
    if v.status <> 'scheduled' then
      raise exception 'FOLLOWUP_CLOSED: only a scheduled follow-up can be marked missed' using errcode = '55000';
    end if;
    if v.due_date > current_date + 1 then
      raise exception 'FOLLOWUP_NOT_DUE: a follow-up that is not due yet cannot be missed' using errcode = '55000';
    end if;
    if p_readings is not null and jsonb_typeof(p_readings) = 'array' and jsonb_array_length(p_readings) > 0 then
      raise exception 'FOLLOWUP_INVALID: readings belong to an attended follow-up' using errcode = '22023';
    end if;
    if length(v_note) > 500 then
      raise exception 'FOLLOWUP_INVALID: the note is limited to 500 characters' using errcode = '22023';
    end if;
    update public.pharmacy_follow_ups set status = 'missed', missed_at = now(), note = v_note,
      closed_by_user_id = auth.uid(), closed_by_name = v_name, updated_at = now()
    where id = p_id returning * into v;
  end if;

  if p_next is not null and jsonb_typeof(p_next) = 'object' then
    begin
      v_next_id := (p_next ->> 'id')::uuid;
    exception when others then
      raise exception 'FOLLOWUP_INVALID: the next follow-up needs an id' using errcode = '22023';
    end;
    perform public.pharmacy_follow_up_insert(v.business_id, v.client_id, v_next_id,
      (p_next - 'id') || jsonb_build_object('previous_follow_up_id', v.id, 'consultation_id', v.consultation_id),
      auth.uid(), v_name, now(), true);
    insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
    select auth.uid(), case when public.is_business_owner(v.business_id) then 'owner' else 'staff' end, v.business_id,
           'follow_up.scheduled', 'follow_up', f.id,
           jsonb_build_object('client_id', f.client_id, 'due_date', f.due_date, 'consultation_id', f.consultation_id,
             'previous_follow_up_id', f.previous_follow_up_id)
      from public.pharmacy_follow_ups f where f.id = v_next_id;
  end if;

  insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  values (auth.uid(), case when public.is_business_owner(v.business_id) then 'owner' else 'staff' end, v.business_id,
          'follow_up.' || p_outcome, 'follow_up', v.id,
          jsonb_build_object('client_id', v.client_id, 'due_date', v.due_date, 'next_follow_up_id', v_next_id, 'vital_session_id', v_session));
  return to_jsonb(v) || jsonb_build_object('replayed', false, 'next_follow_up_id', v_next_id, 'vital_session_id', v_session);
end $$;
revoke all on function public.record_pharmacy_follow_up_outcome(uuid, text, jsonb, uuid, jsonb, jsonb) from public, anon;
grant execute on function public.record_pharmacy_follow_up_outcome(uuid, text, jsonb, uuid, jsonb, jsonb) to authenticated, service_role;

create or replace function public.cancel_pharmacy_follow_up(p_id uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v public.pharmacy_follow_ups := public.pharmacy_follow_up_for_update(p_id);
  v_reason text := coalesce(btrim(p_reason), '');
begin
  if v.status = 'cancelled' and v.note = v_reason then
    return to_jsonb(v) || jsonb_build_object('replayed', true);
  end if;
  if v.status <> 'scheduled' then
    raise exception 'FOLLOWUP_CLOSED: only a scheduled follow-up can be cancelled' using errcode = '55000';
  end if;
  if v_reason = '' or length(v_reason) > 500 then
    raise exception 'FOLLOWUP_REASON: say why it is cancelled (up to 500 characters)' using errcode = '22023';
  end if;
  update public.pharmacy_follow_ups set status = 'cancelled', cancelled_at = now(), note = v_reason,
    closed_by_user_id = auth.uid(), closed_by_name = coalesce(public.consultation_actor_name(v.business_id), ''), updated_at = now()
  where id = p_id returning * into v;
  insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  values (auth.uid(), case when public.is_business_owner(v.business_id) then 'owner' else 'staff' end, v.business_id,
          'follow_up.cancelled', 'follow_up', v.id, jsonb_build_object('client_id', v.client_id, 'due_date', v.due_date));
  return to_jsonb(v) || jsonb_build_object('replayed', false);
end $$;
revoke all on function public.cancel_pharmacy_follow_up(uuid, text) from public, anon;
grant execute on function public.cancel_pharmacy_follow_up(uuid, text) to authenticated, service_role;

-- ── 7. Signing: the consultation's vital signs and follow-up join the record ───
-- The follow-up's reason: the plan the pharmacist wrote, else which consultation set it.
create or replace function public.pharmacy_follow_up_reason(p_data jsonb, p_consultation_date date)
returns text language sql immutable set search_path = public, pg_temp as $$
  select left(coalesce(nullif(btrim(p_data #>> '{assessment,followup_plan}'), ''),
    'Follow-up of the consultation of ' || to_char(p_consultation_date, 'DD Mon YYYY')), 500)
$$;
revoke all on function public.pharmacy_follow_up_reason(jsonb, date) from public, anon, authenticated;

-- carehub_20270307's text (section 4) with the lines marked A2.
create or replace function public.sign_consultation_form(p_id uuid, p_revision integer, p_sale_id uuid default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_row public.consultation_forms;
  v_missing text[] := '{}';
  v_name text;
  v_profile public.pharmacy_patient_profiles;
  v_types jsonb;
  v_vitals jsonb := '[]'::jsonb;                                                              -- A2
  v_follow_up boolean := false;                                                               -- A2
  v_follow_up_date date;                                                                      -- A2
  v_follow_up_id uuid;                                                                        -- A2
  v_session_id uuid;                                                                          -- A2
begin
  if auth.uid() is null then
    raise exception 'CONSULT_AUTH: sign in first' using errcode = '42501';
  end if;
  select * into v_row from public.consultation_forms where id = p_id for update;
  if not found or v_row.business_id not in (select public.current_business_ids())
     or (v_row.status = 'draft' and v_row.created_by_user_id is distinct from auth.uid()) then
    raise exception 'CONSULT_NOT_FOUND: that consultation draft was not found' using errcode = 'P0002';
  end if;
  if v_row.status <> 'draft' then
    raise exception 'CONSULT_SIGNED: this consultation has already been completed and signed' using errcode = '55000';
  end if;
  if p_revision is null or v_row.revision <> p_revision then
    raise exception 'DRAFT_CONFLICT: this draft was changed elsewhere since you opened it (revision %)', v_row.revision
      using errcode = '55000';
  end if;

  if v_row.consultation_type = 'pharmacy' then
    v_types := v_row.data #> '{type_of_consultation,selected}';
    if v_types is null or jsonb_typeof(v_types) <> 'array' or jsonb_array_length(v_types) = 0 then
      v_missing := v_missing || 'type of consultation'::text;
    end if;
    if coalesce(btrim(v_row.data #>> '{pharmacist,name}'), '') = '' then
      v_missing := v_missing || 'pharmacist name'::text;
    end if;
    if coalesce(btrim(v_row.data #>> '{pharmacist,license}'), '') = '' then
      v_missing := v_missing || 'licence number'::text;
    end if;
    if coalesce(v_row.data #>> '{consent,agreed}', 'false') <> 'true' then
      v_missing := v_missing || 'patient consent'::text;
    end if;
    -- A2: "Follow-up: yes" needs its date.
    v_follow_up := coalesce(v_row.data #>> '{assessment,followup_yesno}', '') = 'yes';
    if v_follow_up and coalesce(btrim(v_row.data #>> '{assessment,followup_date}'), '') = '' then
      v_missing := v_missing || 'follow-up date'::text;
    end if;
  end if;
  if cardinality(v_missing) > 0 then
    raise exception 'CONSULT_INCOMPLETE: %', array_to_string(v_missing, ', ') using errcode = '23514';
  end if;
  if p_sale_id is not null and not exists (select 1 from public.sales s where s.id = p_sale_id and s.business_id = v_row.business_id) then
    raise exception 'CONSULT_SALE: that sale was not found in this business' using errcode = 'P0002';
  end if;
  -- A2: the vital signs in the numeric fields must be real values; the follow-up date a date on or after the
  -- consultation (at most five years later).
  if v_row.consultation_type = 'pharmacy' then
    v_vitals := public.pharmacy_vitals_from_consultation(v_row.data, true);
    if v_follow_up then
      begin
        v_follow_up_date := (v_row.data #>> '{assessment,followup_date}')::date;
      exception when others then
        raise exception 'CONSULT_INVALID: the follow-up date is not a date' using errcode = '22023';
      end;
      if v_follow_up_date < v_row.consultation_date or v_follow_up_date > v_row.consultation_date + 5 * 366 then
        raise exception 'CONSULT_INVALID: the follow-up date must be on or after the consultation date' using errcode = '22023';
      end if;
    end if;
  end if;

  v_name := coalesce(public.consultation_actor_name(v_row.business_id), '');
  update public.consultation_forms set
    status = 'signed', signed_at = now(), signed_by_user_id = auth.uid(), signed_by_name = v_name,
    sale_id = coalesce(p_sale_id, sale_id), revision = revision + 1, updated_at = now()
  where id = p_id
  returning * into v_row;

  if v_row.consultation_type = 'pharmacy' then
    v_profile := public.pharmacy_profile_apply_consultation(v_row.business_id, v_row.client_id, v_row.data);
    -- A2: the readings become part of the patient's vital signs, and the follow-up is scheduled.
    if jsonb_array_length(v_vitals) > 0 then
      v_session_id := gen_random_uuid();
      perform public.pharmacy_vitals_insert(v_row.business_id, v_row.client_id, v_session_id,
        least(public.pharmacy_consultation_measured_at(v_row.consultation_date, v_row.created_at), now()), v_vitals, '',
        'consultation', v_row.id, null, auth.uid(), v_name);
    end if;
    if v_follow_up then
      v_follow_up_id := gen_random_uuid();
      perform public.pharmacy_follow_up_insert(v_row.business_id, v_row.client_id, v_follow_up_id,
        jsonb_build_object('due_date', to_char(v_follow_up_date, 'YYYY-MM-DD'),
          'reason', public.pharmacy_follow_up_reason(v_row.data, v_row.consultation_date), 'consultation_id', v_row.id),
        auth.uid(), v_name, now(), false);
    end if;
  end if;

  insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  values (auth.uid(), case when public.is_business_owner(v_row.business_id) then 'owner' else 'staff' end, v_row.business_id,
          'consultation.signed', 'consultation_form', v_row.id,
          jsonb_build_object('client_id', v_row.client_id, 'type', v_row.consultation_type, 'sale_id', v_row.sale_id,
            'vital_session_id', v_session_id, 'follow_up_id', v_follow_up_id));                      -- A2

  return jsonb_build_object('id', v_row.id, 'status', v_row.status, 'revision', v_row.revision,
    'signed_at', v_row.signed_at, 'signed_by_name', v_row.signed_by_name, 'sale_id', v_row.sale_id,
    'patient_no', v_profile.patient_no, 'vital_session_id', v_session_id, 'follow_up_id', v_follow_up_id);  -- A2
end $$;
revoke all on function public.sign_consultation_form(uuid, integer, uuid) from public, anon;
grant execute on function public.sign_consultation_form(uuid, integer, uuid) to authenticated, service_role;

-- ── 8. delete_clients keeps patients with vital signs or follow-ups ────────────
-- carehub_20270307's text (section 6); only the 'clinical' reason changed.
CREATE OR REPLACE FUNCTION public.delete_clients(p_business_id uuid, p_client_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
v_target     uuid[];
v_requested  int;
v_deletion   uuid := gen_random_uuid();
v_actor_name text;
v_kept       jsonb;
v_deletable  uuid[];
v_deleted    int := 0;
begin
if not public.can_delete_clients(p_business_id) then
raise exception 'DELETE_NOT_ALLOWED: only the owner, or a role allowed to delete, can delete clients' using errcode = '42501';
end if;
select coalesce(array_agg(distinct d), '{}') into v_target from unnest(coalesce(p_client_ids, '{}'::uuid[])) d where d is not null;
v_requested := cardinality(v_target);
if v_requested = 0 then
raise exception 'DELETE_NONE: choose at least one client' using errcode = '22023';
end if;
if v_requested > 5000 then
raise exception 'DELETE_TOO_MANY: delete at most 5,000 clients at a time' using errcode = '22023';
end if;
select coalesce(array_agg(id order by id), '{}') into v_target
from (select id from public.clients where business_id = p_business_id and id = any (v_target) order by id for update) l;
with reasons as (
select c.id, c.full_name, array_remove(array[
case when exists (select 1 from public.sales x where x.client_id = c.id) then 'sales' end,
case when exists (select 1 from public.appointments x where x.client_id = c.id) then 'appointments' end,
case when exists (select 1 from public.consultation_forms x where x.client_id = c.id)
or exists (select 1 from public.skincare_consultations x where x.client_id = c.id) then 'consultations' end,
case when exists (select 1 from public.debts x where x.client_id = c.id) then 'debts' end,
case when exists (select 1 from public.customer_requests x where x.client_id = c.id) then 'requests' end,
case when exists (select 1 from public.clients x where x.global_client_id = c.id)
or exists (select 1 from public.client_visits x where x.global_client_id = c.id) then 'linked_records' end,
case when exists (select 1 from public.encounters x where x.client_id = c.id) then 'hospital' end,
case when exists (select 1 from public.pharmacy_patient_profiles x where x.client_id = c.id)
or exists (select 1 from public.pharmacy_vital_sessions x where x.client_id = c.id)
or exists (select 1 from public.pharmacy_follow_ups x where x.client_id = c.id) then 'clinical' end
], null) as why
from public.clients c where c.id = any (v_target)
)
select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', full_name, 'reasons', to_jsonb(why)) order by full_name) filter (where cardinality(why) > 0), '[]'),
coalesce(array_agg(id) filter (where cardinality(why) = 0), '{}')
into v_kept, v_deletable
from reasons;
if cardinality(v_deletable) > 0 then
select coalesce(nullif(s.full_name, ''), auth.email()) into v_actor_name
from (select 1) one left join public.staff s
on s.business_id = p_business_id and s.status = 'active' and lower(s.email) = lower(auth.email());
insert into public.deleted_clients (deletion_id, business_id, client_id, client_name, client, deleted_by, deleted_by_name)
select v_deletion, c.business_id, c.id, c.full_name, to_jsonb(c), auth.uid(), v_actor_name
from public.clients c where c.id = any (v_deletable);
delete from public.clients where id = any (v_deletable);
get diagnostics v_deleted = row_count;
insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
values (auth.uid(), case when public.is_business_owner(p_business_id) then 'owner' else 'staff' end, p_business_id,
'clients.deleted', 'deletion', v_deletion,
jsonb_build_object('deleted', v_deleted, 'kept', jsonb_array_length(v_kept), 'requested', v_requested));
end if;
return jsonb_build_object(
'deletion_id', case when v_deleted > 0 then v_deletion end,
'deleted', v_deleted,
'kept', v_kept,
'not_found', greatest(v_requested - cardinality(v_target), 0));
end $function$;
revoke all on function public.delete_clients(uuid, uuid[]) from public, anon;
grant execute on function public.delete_clients(uuid, uuid[]) to authenticated, service_role;

-- ── 9. Backfill: what the signed consultations already hold (idempotent) ───────
-- No Patient ID is assigned here, and no audit entry is written (nobody acted): the migration header records it.
do $$
declare
  c record;
  v jsonb;
  v_date date;
begin
  for c in select f.* from public.consultation_forms f
            where f.status = 'signed' and f.consultation_type = 'pharmacy' and f.client_id is not null
            order by f.created_at, f.id loop
    if not exists (select 1 from public.pharmacy_vital_sessions s where s.consultation_id = c.id) then
      v := public.pharmacy_vitals_from_consultation(c.data, false);
      if jsonb_array_length(v) > 0 then
        perform public.pharmacy_vitals_insert(c.business_id, c.client_id, gen_random_uuid(),
          least(public.pharmacy_consultation_measured_at(c.consultation_date, c.created_at), now()), v, '', 'consultation', c.id, null,
          c.signed_by_user_id, coalesce(nullif(c.signed_by_name, ''), c.provider_name, ''));
      end if;
    end if;
    if coalesce(c.data #>> '{assessment,followup_yesno}', '') = 'yes'
       and coalesce(c.data #>> '{assessment,followup_date}', '') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       and not exists (select 1 from public.pharmacy_follow_ups f where f.consultation_id = c.id) then
      begin
        v_date := (c.data #>> '{assessment,followup_date}')::date;
      exception when others then
        v_date := null;
      end;
      if v_date is not null then
        perform public.pharmacy_follow_up_insert(c.business_id, c.client_id, gen_random_uuid(),
          jsonb_build_object('due_date', to_char(v_date, 'YYYY-MM-DD'), 'reason', public.pharmacy_follow_up_reason(c.data, c.consultation_date),
            'consultation_id', c.id),
          c.signed_by_user_id, coalesce(nullif(c.signed_by_name, ''), c.provider_name, ''), coalesce(c.signed_at, c.created_at), false);
      end if;
    end if;
  end loop;
end $$;

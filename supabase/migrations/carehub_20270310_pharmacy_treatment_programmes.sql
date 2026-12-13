-- ─────────────────────────────────────────────────────────────────────────────
-- carehub_20270310_pharmacy_treatment_programmes
-- Pharmacy Clinical Care, phase A3: treatment and procedure programmes with a record for every session (the staff
-- member who attended, what was done, and its status), programme changes kept as history, and the follow-up's link to
-- a programme.
-- Request: Platform Development Update, Part A, item 7 (Treatment and Procedures — Repeated Session Management), and
--   the "treatment plan" link of item 6.
-- Docs:  docs/architecture/Pharmacy-Clinical-Care.md §10
-- Tests: apps/carefind/src/test/clinical-care/pharmacyTreatments.db.test.js (PGlite, on top of carehub_20270307 and
--   carehub_20270309)
-- Needs: carehub_20270307_pharmacy_clinical_care (version 20261211194205) and carehub_20270309_pharmacy_vitals_follow_ups
--   (version 20261212074012).
--
-- Status: APPLIED 2026-12-13 as version 20261213201550 with the owner's go-ahead, before the app that uses it (the
--   app's Treatments screens call the functions created here, and its follow-up lists embed the programme).
--   Read-only pre-flight first: the four md5s below unchanged, none of the new objects present.
--   Verified after applying: all 20 function bodies identical to this file (md5 of prosrc, compared with PGlite);
--   execute rights (the five public functions, delete_clients and record_pharmacy_follow_up_outcome for authenticated;
--   none for anon; the helpers for neither), the four tables with RLS and only their member SELECT policy, SELECT only
--   for authenticated, the four guard triggers, and pharmacy_follow_ups.programme_id as written. Probed live the same
--   day, rolled back: 32 checks, every one as expected, nothing kept (results in the probe script's header).
--   Tested before on PGlite (21 tests, eight mutations caught; the A1 and A2 tests pass on top of it).
--
-- Written against the live catalog read 2026-12-13 (read-only):
-- * None of the tables or functions created here exist; pharmacy_follow_ups has no programme_id.
-- * staff: id, business_id, full_name, role, status ('active'), email; every member of the business can read it.
--   businesses.owner_name is the owner's name.
-- * Redefined below from carehub_20270309's text, with the additions marked "A3": pharmacy_follow_up_insert,
--   guard_pharmacy_follow_up, record_pharmacy_follow_up_outcome, delete_clients (prosrc md5 de5e71f3b0334201062f6ae1dcb84a7f,
--   9711ecc73717ebc2f9eb7eb43a4b86f5, d4d23a65136fda9c1416385142927608, 08edeb19858c3472b21e099637fe8c69 live on 2026-12-12).
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHY
-- * A course of treatment (five days of injections, alternate-day dressings, weekly B12) had nowhere to live: each
--   attendance was at best a line in a consultation, with no record of who attended, no count of sessions done or
--   remaining, and no status for those missed, delayed or withheld.
--
-- WHAT
-- 1. pharmacy_treatment_programmes: patient, kind (treatment | procedure) and name, medication, prescribed dose, route,
--    schedule (every N days with up to six times a day, or arranged one at a time), start date, total sessions or
--    ongoing, expected end date (maintained), instructions, prescriber, condition, linked consultation; status
--    active | completed | discontinued; revision; who created it.
-- 2. pharmacy_treatment_sessions: one row per planned session (planned date, optional time, status scheduled |
--    completed | missed | delayed | withheld | cancelled). Recording closes it once; closed sessions never change.
--    Completed needs the confirmation that the treatment was performed and the attending staff member, chosen from the
--    business's active staff or its owner; the name is taken from that row and stored as it was then.
-- 3. pharmacy_treatment_programme_changes (created, modified, extended, discontinued, completed: before, after, reason,
--    who, when) and pharmacy_treatment_session_notes (addenda and corrections after a recorded session). Append-only.
-- 4. Functions: create_treatment_programme, record_treatment_session, schedule_treatment_session,
--    change_treatment_programme (modify | extend | discontinue | complete), add_treatment_session_note. Idempotent on
--    the ids the app chooses; changes need the revision the screen showed (TREATMENT_CONFLICT).
-- 5. One schedule function (pharmacy_treatment_slots) plans sessions; services/treatments.js mirrors it and the
--    database test compares the two.
-- 6. pharmacy_follow_ups.programme_id: a follow-up may name one of the patient's programmes; the next follow-up keeps it.
-- 7. delete_clients: 'clinical' also keeps a patient with a treatment programme.
-- Every write audits (audit_log) with ids, statuses, actions and dates only, never clinical text.
--
-- SECURITY
-- * New tables: RLS on; members of the patient's business SELECT; nothing else for authenticated; nothing for anon;
--   platform admins not given read access. Writes only through SECURITY DEFINER functions (search_path public,
--   pg_temp) that require a signed-in member of the patient's business, refuse merged-away patients, read another
--   business's record as not found, and stamp who and when from the account.
-- * The attending staff member is chosen by id and must be an active staff member or the owner of the business; the
--   name stored is the one on that row, never text from the request.
-- * Guard triggers: recorded sessions, changes and notes refuse UPDATE and DELETE for every role (the table owner and
--   service_role included); a programme never changes patient or business and is never deleted.
-- * Who may read and record is unchanged from A1/A2 (every member; CODE_AUDIT A106 is the open decision).
--
-- ROLLBACK (the app must be rolled back first: its screens call these functions)
--   Restore pharmacy_follow_up_insert, guard_pharmacy_follow_up, record_pharmacy_follow_up_outcome and delete_clients
--   from carehub_20270309 (sections 2, 6 and 8, unchanged text).
--   drop function if exists public.create_treatment_programme(uuid, uuid, jsonb);
--   drop function if exists public.record_treatment_session(uuid, text, jsonb);
--   drop function if exists public.schedule_treatment_session(uuid, uuid, date, text);
--   drop function if exists public.change_treatment_programme(uuid, integer, text, jsonb, text);
--   drop function if exists public.add_treatment_session_note(uuid, uuid, text, text, text);
--   drop function if exists public.pharmacy_treatment_slots(date, integer, text[], integer, date, time);
--   drop function if exists public.pharmacy_treatment_plan(uuid, integer, date, time, text);
--   drop function if exists public.pharmacy_treatment_refresh(uuid);
--   drop function if exists public.pharmacy_treatment_json(uuid);
--   drop function if exists public.pharmacy_treatment_for_update(uuid);
--   drop function if exists public.pharmacy_treatment_attending(uuid, jsonb);
--   drop function if exists public.pharmacy_treatment_text(jsonb, text, integer, boolean);
--   drop function if exists public.pharmacy_treatment_times(jsonb, integer);
--   Data: keep the four tables and pharmacy_follow_ups.programme_id (clinical records).
--
-- PROBE (after applying; one DO block on the QA test pharmacy that raises at the end so nothing is kept):
--   scripts/db-tests/pharmacy-treatments-live-rollback-probe.sql
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1. Small helpers ───────────────────────────────────────────────────────────
-- A trimmed text field of p, at most p_max characters; '' when absent; p_required raises when empty.
create or replace function public.pharmacy_treatment_text(p jsonb, p_key text, p_max integer, p_required boolean)
returns text language plpgsql immutable set search_path = public, pg_temp as $$
declare
  v text;
begin
  if p ? p_key and jsonb_typeof(p -> p_key) not in ('string', 'null') then
    raise exception 'TREATMENT_INVALID: % must be text', replace(p_key, '_', ' ') using errcode = '22023';
  end if;
  v := coalesce(btrim(p ->> p_key), '');
  if p_required and v = '' then
    raise exception 'TREATMENT_INVALID: % is required', replace(p_key, '_', ' ') using errcode = '22023';
  end if;
  if length(v) > p_max then
    raise exception 'TREATMENT_INVALID: % is limited to % characters', replace(p_key, '_', ' '), p_max using errcode = '22023';
  end if;
  return v;
end $$;
revoke all on function public.pharmacy_treatment_text(jsonb, text, integer, boolean) from public, anon, authenticated;

-- The session times of a day: distinct 'HH:MM' strings, sorted, at most p_max.
create or replace function public.pharmacy_treatment_times(p jsonb, p_max integer)
returns text[] language plpgsql immutable set search_path = public, pg_temp as $$
declare
  v text[];
begin
  if p is null or jsonb_typeof(p) = 'null' then
    return '{}';
  end if;
  if jsonb_typeof(p) <> 'array' or exists (select 1 from jsonb_array_elements(p) e
       where jsonb_typeof(e) <> 'string' or (e #>> '{}') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$') then
    raise exception 'TREATMENT_INVALID: times must be HH:MM' using errcode = '22023';
  end if;
  select coalesce(array_agg(distinct t order by t), '{}') into v from jsonb_array_elements_text(p) t;
  if cardinality(v) > p_max then
    raise exception 'TREATMENT_INVALID: at most % times a day', p_max using errcode = '22023';
  end if;
  return v;
end $$;
revoke all on function public.pharmacy_treatment_times(jsonb, integer) from public, anon, authenticated;

-- ── 2. The schedule ────────────────────────────────────────────────────────────
-- The sessions of an every-N-days schedule anchored at p_anchor: each scheduled day at each time (or once, untimed,
-- when there are no times), in order, the first p_count of them strictly after (p_after_date, p_after_time) when given.
-- Keep in step with planSlots in apps/carehub/src/modules/clinical-care/services/treatments.js (the database test
-- compares the two).
create or replace function public.pharmacy_treatment_slots(p_anchor date, p_interval integer, p_times text[], p_count integer,
  p_after_date date default null, p_after_time time default null)
returns table (planned_date date, planned_time time) language plpgsql immutable set search_path = public, pg_temp as $$
declare
  v_times time[];
  v_k integer := 0;
  v_day date;
  v_t time;
  v_n integer := 0;
  i integer;
begin
  if p_count is null or p_count <= 0 or p_interval is null or p_interval < 1 then
    return;
  end if;
  select coalesce(array_agg(t::time order by t), '{}') into v_times from unnest(coalesce(p_times, '{}')) t;
  if p_after_date is not null and p_after_date > p_anchor then
    v_k := (p_after_date - p_anchor) / p_interval;
  end if;
  loop
    v_day := p_anchor + v_k * p_interval;
    for i in 1 .. greatest(cardinality(v_times), 1) loop
      v_t := case when cardinality(v_times) = 0 then null else v_times[i] end;
      if p_after_date is null or v_day > p_after_date
         or (v_day = p_after_date and v_t is not null and (p_after_time is null or v_t > p_after_time)) then
        planned_date := v_day;
        planned_time := v_t;
        return next;
        v_n := v_n + 1;
        if v_n >= p_count then
          return;
        end if;
      end if;
    end loop;
    v_k := v_k + 1;
  end loop;
end $$;
revoke all on function public.pharmacy_treatment_slots(date, integer, text[], integer, date, time) from public, anon, authenticated;

-- ── 3. Tables ──────────────────────────────────────────────────────────────────
create table if not exists public.pharmacy_treatment_programmes (
  id uuid primary key,
  business_id uuid not null references public.businesses(id),
  client_id uuid not null references public.clients(id),
  kind text not null default 'treatment',
  title text not null,
  medication text not null default '',
  dose text not null default '',
  route text not null default '',
  schedule text not null default 'interval',
  interval_days integer,
  times text[] not null default '{}',
  schedule_anchor date not null,
  start_date date not null,
  total_sessions integer,
  expected_end_date date,
  instructions text not null default '',
  prescriber text not null default '',
  condition text not null default '',
  consultation_id uuid references public.consultation_forms(id),
  status text not null default 'active',
  revision integer not null default 1,
  outcome text not null default '',
  closed_at timestamptz,
  closed_by_user_id uuid,
  closed_by_name text not null default '',
  created_by_user_id uuid,
  created_by_name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint pharmacy_treatment_programmes_kind check (kind in ('treatment', 'procedure')),
  constraint pharmacy_treatment_programmes_status check (status in ('active', 'completed', 'discontinued')),
  constraint pharmacy_treatment_programmes_schedule check (
    (schedule = 'interval' and interval_days between 1 and 365 and cardinality(times) <= 6)
    or (schedule = 'manual' and interval_days is null and cardinality(times) <= 1)),
  constraint pharmacy_treatment_programmes_total check (total_sessions is null or total_sessions between 1 and 1000),
  constraint pharmacy_treatment_programmes_lengths check (length(btrim(title)) between 1 and 200 and length(medication) <= 200
    and length(dose) <= 100 and length(route) <= 60 and length(instructions) <= 4000 and length(prescriber) <= 120
    and length(condition) <= 120 and length(outcome) <= 2000),
  constraint pharmacy_treatment_programmes_closed check ((status = 'active') = (closed_at is null)
    and (status = 'active' or length(btrim(outcome)) > 0)),
  constraint pharmacy_treatment_programmes_revision check (revision >= 1)
);
create index if not exists pharmacy_treatment_programmes_business_idx on public.pharmacy_treatment_programmes (business_id, status, start_date desc);
create index if not exists pharmacy_treatment_programmes_client_idx on public.pharmacy_treatment_programmes (client_id, start_date desc);

create table if not exists public.pharmacy_treatment_sessions (
  id uuid primary key,
  programme_id uuid not null references public.pharmacy_treatment_programmes(id),
  business_id uuid not null references public.businesses(id),
  client_id uuid not null references public.clients(id),
  sequence integer not null,
  origin text not null default 'plan',
  replaces_session_id uuid references public.pharmacy_treatment_sessions(id),
  planned_date date not null,
  planned_time time,
  status text not null default 'scheduled',
  performed_confirmed boolean not null default false,
  performed_at timestamptz,
  treatment_performed text not null default '',
  medication text not null default '',
  prescribed_dose text not null default '',
  dose_administered text not null default '',
  route text not null default '',
  site text not null default '',
  attending_staff_id uuid,
  attending_is_owner boolean not null default false,
  attending_name text not null default '',
  attending_designation text not null default '',
  signature text not null default '',
  instructions_given text not null default '',
  observations text not null default '',
  patient_response text not null default '',
  notes text not null default '',
  adverse_reaction boolean not null default false,
  adverse_reaction_details text not null default '',
  reason text not null default '',
  recorded_at timestamptz,
  recorded_by_user_id uuid,
  recorded_by_name text not null default '',
  created_by_user_id uuid,
  created_at timestamptz not null default now(),
  constraint pharmacy_treatment_sessions_status check (status in ('scheduled', 'completed', 'missed', 'delayed', 'withheld', 'cancelled')),
  constraint pharmacy_treatment_sessions_origin check (origin in ('plan', 'added', 'replacement', 'ongoing', 'change')),
  constraint pharmacy_treatment_sessions_sequence unique (programme_id, sequence),
  constraint pharmacy_treatment_sessions_not_self check (replaces_session_id is distinct from id),
  constraint pharmacy_treatment_sessions_recorded check ((status = 'scheduled') = (recorded_at is null)),
  -- Completed only with the confirmation, the time, what was done and who attended.
  constraint pharmacy_treatment_sessions_completed check (status <> 'completed' or (performed_confirmed and performed_at is not null
    and length(btrim(treatment_performed)) > 0 and length(btrim(attending_name)) > 0
    and (attending_staff_id is not null) <> attending_is_owner)),
  constraint pharmacy_treatment_sessions_reason check (status in ('scheduled', 'completed') or length(btrim(reason)) > 0),
  constraint pharmacy_treatment_sessions_adverse check (not adverse_reaction or length(btrim(adverse_reaction_details)) > 0),
  constraint pharmacy_treatment_sessions_signature check (signature = '' or (length(signature) <= 300000
    and signature ~ '^data:image/(png|jpeg);base64,[A-Za-z0-9+/=]+$')),
  constraint pharmacy_treatment_sessions_lengths check (length(treatment_performed) <= 200 and length(medication) <= 200
    and length(prescribed_dose) <= 100 and length(dose_administered) <= 100 and length(route) <= 60 and length(site) <= 100
    and length(attending_name) <= 160 and length(attending_designation) <= 80 and length(instructions_given) <= 4000
    and length(observations) <= 4000 and length(patient_response) <= 4000 and length(notes) <= 4000
    and length(adverse_reaction_details) <= 2000 and length(reason) <= 500)
);
create index if not exists pharmacy_treatment_sessions_programme_idx on public.pharmacy_treatment_sessions (programme_id, sequence);
create index if not exists pharmacy_treatment_sessions_due_idx on public.pharmacy_treatment_sessions (business_id, planned_date) where status = 'scheduled';
create index if not exists pharmacy_treatment_sessions_client_idx on public.pharmacy_treatment_sessions (client_id, planned_date);

create table if not exists public.pharmacy_treatment_programme_changes (
  id uuid primary key default gen_random_uuid(),
  programme_id uuid not null references public.pharmacy_treatment_programmes(id),
  business_id uuid not null references public.businesses(id),
  action text not null,
  revision integer not null,
  before jsonb not null default '{}'::jsonb,
  after jsonb not null default '{}'::jsonb,
  reason text not null default '',
  author_user_id uuid,
  author_name text not null default '',
  created_at timestamptz not null default now(),
  constraint pharmacy_treatment_programme_changes_action check (action in ('created', 'modified', 'extended', 'discontinued', 'completed')),
  constraint pharmacy_treatment_programme_changes_reason check (length(reason) <= 2000
    and (action = 'created' or length(btrim(reason)) > 0)),
  constraint pharmacy_treatment_programme_changes_revision unique (programme_id, revision)
);
create index if not exists pharmacy_treatment_programme_changes_programme_idx on public.pharmacy_treatment_programme_changes (programme_id, revision);

create table if not exists public.pharmacy_treatment_session_notes (
  id uuid primary key,
  session_id uuid not null references public.pharmacy_treatment_sessions(id),
  programme_id uuid not null references public.pharmacy_treatment_programmes(id),
  business_id uuid not null references public.businesses(id),
  kind text not null default 'addendum',
  body text not null,
  reason text not null default '',
  author_user_id uuid,
  author_name text not null default '',
  created_at timestamptz not null default now(),
  constraint pharmacy_treatment_session_notes_kind check (kind in ('addendum', 'correction')),
  constraint pharmacy_treatment_session_notes_body check (length(btrim(body)) between 1 and 4000 and length(reason) <= 500
    and (kind = 'addendum' or length(btrim(reason)) > 0))
);
create index if not exists pharmacy_treatment_session_notes_session_idx on public.pharmacy_treatment_session_notes (session_id, created_at);

alter table public.pharmacy_treatment_programmes enable row level security;
alter table public.pharmacy_treatment_sessions enable row level security;
alter table public.pharmacy_treatment_programme_changes enable row level security;
alter table public.pharmacy_treatment_session_notes enable row level security;
drop policy if exists "pharmacy treatment programmes of own business" on public.pharmacy_treatment_programmes;
create policy "pharmacy treatment programmes of own business" on public.pharmacy_treatment_programmes
  for select to authenticated using (business_id in (select public.current_business_ids()));
drop policy if exists "pharmacy treatment sessions of own business" on public.pharmacy_treatment_sessions;
create policy "pharmacy treatment sessions of own business" on public.pharmacy_treatment_sessions
  for select to authenticated using (business_id in (select public.current_business_ids()));
drop policy if exists "pharmacy treatment changes of own business" on public.pharmacy_treatment_programme_changes;
create policy "pharmacy treatment changes of own business" on public.pharmacy_treatment_programme_changes
  for select to authenticated using (business_id in (select public.current_business_ids()));
drop policy if exists "pharmacy treatment notes of own business" on public.pharmacy_treatment_session_notes;
create policy "pharmacy treatment notes of own business" on public.pharmacy_treatment_session_notes
  for select to authenticated using (business_id in (select public.current_business_ids()));
revoke all on table public.pharmacy_treatment_programmes, public.pharmacy_treatment_sessions,
  public.pharmacy_treatment_programme_changes, public.pharmacy_treatment_session_notes from anon, authenticated;
grant select on table public.pharmacy_treatment_programmes, public.pharmacy_treatment_sessions,
  public.pharmacy_treatment_programme_changes, public.pharmacy_treatment_session_notes to authenticated;

-- ── 4. Guards (every role: the functions below are the only writers) ──────────
create or replace function public.guard_pharmacy_treatment_programme()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'TREATMENT_FIXED: treatment programmes are part of the clinical record and cannot be deleted' using errcode = '55000';
  end if;
  if (new.id, new.business_id, new.client_id, new.created_by_user_id, new.created_by_name, new.created_at)
     is distinct from (old.id, old.business_id, old.client_id, old.created_by_user_id, old.created_by_name, old.created_at) then
    raise exception 'TREATMENT_FIXED: who a programme is for and who started it cannot be changed' using errcode = '55000';
  end if;
  if old.status <> 'active' then
    raise exception 'TREATMENT_CLOSED: this programme is closed and cannot be changed' using errcode = '55000';
  end if;
  -- The expected end date is kept current as sessions are planned and recorded; that alone is not a change.
  if (to_jsonb(new) - array['expected_end_date', 'updated_at']) = (to_jsonb(old) - array['expected_end_date', 'updated_at']) then
    return new;
  end if;
  if new.revision <> old.revision + 1 then
    raise exception 'TREATMENT_FIXED: every change to a programme is a new revision' using errcode = '55000';
  end if;
  return new;
end $$;
revoke all on function public.guard_pharmacy_treatment_programme() from public, anon, authenticated;
drop trigger if exists guard_pharmacy_treatment_programme on public.pharmacy_treatment_programmes;
create trigger guard_pharmacy_treatment_programme before update or delete on public.pharmacy_treatment_programmes
  for each row execute function public.guard_pharmacy_treatment_programme();

-- A planned session can be recorded once (or its plan moved while planned); a recorded one never changes.
create or replace function public.guard_pharmacy_treatment_session()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'TREATMENT_FIXED: treatment sessions are part of the clinical record and cannot be deleted' using errcode = '55000';
  end if;
  if old.status <> 'scheduled' then
    raise exception 'TREATMENT_SESSION_CLOSED: this session has been recorded and cannot be changed' using errcode = '55000';
  end if;
  if (new.id, new.programme_id, new.business_id, new.client_id, new.sequence, new.origin, new.replaces_session_id,
      new.created_by_user_id, new.created_at)
     is distinct from (old.id, old.programme_id, old.business_id, old.client_id, old.sequence, old.origin,
      old.replaces_session_id, old.created_by_user_id, old.created_at) then
    raise exception 'TREATMENT_FIXED: which programme and patient a session belongs to cannot be changed' using errcode = '55000';
  end if;
  return new;
end $$;
revoke all on function public.guard_pharmacy_treatment_session() from public, anon, authenticated;
drop trigger if exists guard_pharmacy_treatment_session on public.pharmacy_treatment_sessions;
create trigger guard_pharmacy_treatment_session before update or delete on public.pharmacy_treatment_sessions
  for each row execute function public.guard_pharmacy_treatment_session();

create or replace function public.guard_pharmacy_treatment_history()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  raise exception 'TREATMENT_FIXED: programme changes and session notes are part of the clinical record and cannot be changed or deleted' using errcode = '55000';
end $$;
revoke all on function public.guard_pharmacy_treatment_history() from public, anon, authenticated;
drop trigger if exists guard_pharmacy_treatment_programme_change on public.pharmacy_treatment_programme_changes;
create trigger guard_pharmacy_treatment_programme_change before update or delete on public.pharmacy_treatment_programme_changes
  for each row execute function public.guard_pharmacy_treatment_history();
drop trigger if exists guard_pharmacy_treatment_session_note on public.pharmacy_treatment_session_notes;
create trigger guard_pharmacy_treatment_session_note before update or delete on public.pharmacy_treatment_session_notes
  for each row execute function public.guard_pharmacy_treatment_history();

-- ── 5. Internal: reading, locking, planning ────────────────────────────────────
-- A programme as the app reads it: the row, its sessions in order, its changes, the notes on its sessions, and counts.
create or replace function public.pharmacy_treatment_json(p_id uuid)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select to_jsonb(p) || jsonb_build_object(
    'sessions', coalesce((select jsonb_agg(to_jsonb(s) order by s.sequence) from public.pharmacy_treatment_sessions s where s.programme_id = p.id), '[]'::jsonb),
    'changes', coalesce((select jsonb_agg(to_jsonb(c) order by c.revision) from public.pharmacy_treatment_programme_changes c where c.programme_id = p.id), '[]'::jsonb),
    'notes', coalesce((select jsonb_agg(to_jsonb(n) order by n.created_at, n.id) from public.pharmacy_treatment_session_notes n where n.programme_id = p.id), '[]'::jsonb))
  from public.pharmacy_treatment_programmes p where p.id = p_id
$$;
revoke all on function public.pharmacy_treatment_json(uuid) from public, anon, authenticated;

-- A programme of a business the caller belongs to, locked, whose patient is not merged away; else not found.
create or replace function public.pharmacy_treatment_for_update(p_id uuid)
returns public.pharmacy_treatment_programmes language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v public.pharmacy_treatment_programmes;
begin
  if auth.uid() is null then
    raise exception 'CLINICAL_AUTH: sign in first' using errcode = '42501';
  end if;
  select * into v from public.pharmacy_treatment_programmes where id = p_id for update;
  if not found or v.business_id not in (select public.current_business_ids()) then
    raise exception 'TREATMENT_NOT_FOUND: that treatment programme was not found' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.clients c where c.id = v.client_id and c.merged_into_client_id is null) then
    raise exception 'CLINICAL_PATIENT: that patient was not found' using errcode = 'P0002';
  end if;
  return v;
end $$;
revoke all on function public.pharmacy_treatment_for_update(uuid) from public, anon, authenticated;

-- The attending staff member: {"staff_id": "<id>"} (an active staff member of the business) or {"owner": true} (the
-- business's owner). Returns staff_id, is_owner, name (from the row) and the default designation.
create or replace function public.pharmacy_treatment_attending(p_business_id uuid, p jsonb)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_id uuid;
  v_name text;
  v_role text;
begin
  if p is null or jsonb_typeof(p) <> 'object' then
    raise exception 'TREATMENT_ATTENDING: choose the staff member who attended' using errcode = '22023';
  end if;
  if coalesce(p ->> 'owner', '') = 'true' then
    select nullif(btrim(b.owner_name), '') into v_name from public.businesses b where b.id = p_business_id;
    if v_name is null then
      raise exception 'TREATMENT_ATTENDING: the owner''s name is not recorded; add it in Settings or choose a staff member' using errcode = '22023';
    end if;
    return jsonb_build_object('staff_id', null, 'is_owner', true, 'name', v_name, 'designation', 'Owner');
  end if;
  begin
    v_id := (p ->> 'staff_id')::uuid;
  exception when others then
    v_id := null;
  end;
  select nullif(btrim(s.full_name), ''), coalesce(btrim(s.role), '') into v_name, v_role from public.staff s
   where s.id = v_id and s.business_id = p_business_id and s.status = 'active';
  if v_id is null or v_name is null then
    raise exception 'TREATMENT_ATTENDING: choose the staff member who attended from the staff of this business' using errcode = '22023';
  end if;
  return jsonb_build_object('staff_id', v_id, 'is_owner', false, 'name', v_name, 'designation', v_role);
end $$;
revoke all on function public.pharmacy_treatment_attending(uuid, jsonb) from public, anon, authenticated;

-- Plans p_count sessions of an every-N-days programme after the given point (or from its anchor), and returns how
-- many were planned. p_origin: plan | ongoing | change.
create or replace function public.pharmacy_treatment_plan(p_programme_id uuid, p_count integer, p_after_date date,
  p_after_time time, p_origin text)
returns integer language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v public.pharmacy_treatment_programmes;
  v_seq integer;
  v_n integer := 0;
  r record;
begin
  select * into v from public.pharmacy_treatment_programmes where id = p_programme_id;
  if v.schedule <> 'interval' or coalesce(p_count, 0) <= 0 then
    return 0;
  end if;
  select coalesce(max(sequence), 0) into v_seq from public.pharmacy_treatment_sessions where programme_id = v.id;
  for r in select * from public.pharmacy_treatment_slots(v.schedule_anchor, v.interval_days, v.times, p_count, p_after_date, p_after_time) loop
    v_seq := v_seq + 1;
    insert into public.pharmacy_treatment_sessions (id, programme_id, business_id, client_id, sequence, origin, planned_date, planned_time, created_by_user_id)
    values (gen_random_uuid(), v.id, v.business_id, v.client_id, v_seq, p_origin, r.planned_date, r.planned_time, auth.uid());
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;
revoke all on function public.pharmacy_treatment_plan(uuid, integer, date, time, text) from public, anon, authenticated;

-- After every write: an ongoing every-N-days programme that is active always has its next session planned (on or after
-- today, after its latest session); and the expected end date of a finite programme is its last planned session.
create or replace function public.pharmacy_treatment_refresh(p_programme_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v public.pharmacy_treatment_programmes;
  v_last record;
  v_end date;
begin
  select * into v from public.pharmacy_treatment_programmes where id = p_programme_id;
  if v.status = 'active' and v.total_sessions is null and v.schedule = 'interval'
     and not exists (select 1 from public.pharmacy_treatment_sessions s where s.programme_id = v.id and s.status = 'scheduled') then
    select s.planned_date, s.planned_time into v_last from public.pharmacy_treatment_sessions s
     where s.programme_id = v.id and s.status <> 'cancelled'
     order by s.planned_date desc, s.planned_time desc nulls first limit 1;
    if v_last.planned_date is null or v_last.planned_date < current_date - 1 then
      perform public.pharmacy_treatment_plan(v.id, 1, current_date - 1, '23:59', 'ongoing');
    else
      perform public.pharmacy_treatment_plan(v.id, 1, v_last.planned_date, v_last.planned_time, 'ongoing');
    end if;
  end if;
  if v.total_sessions is null then
    v_end := null;
  else
    select max(s.planned_date) into v_end from public.pharmacy_treatment_sessions s
     where s.programme_id = v.id and s.status in ('scheduled', 'completed');
  end if;
  if v_end is distinct from v.expected_end_date and v.status = 'active' then
    update public.pharmacy_treatment_programmes set expected_end_date = v_end where id = v.id;
  end if;
end $$;
revoke all on function public.pharmacy_treatment_refresh(uuid) from public, anon, authenticated;

-- ── 6. Starting a programme ────────────────────────────────────────────────────
-- p_details: kind (treatment | procedure), title, medication, dose, route, schedule (interval | manual),
-- interval_days, times (["08:00", "20:00"]), start_date, and one of total_sessions, end_date (every-N-days only) or
-- ongoing: true; instructions, prescriber, condition, consultation_id (a signed consultation of the patient).
create or replace function public.create_treatment_programme(p_id uuid, p_client_id uuid, p_details jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_business uuid := public.pharmacy_clinical_member_client(p_client_id);
  d jsonb := coalesce(p_details, '{}'::jsonb);
  v_allowed constant text[] := array['kind', 'title', 'medication', 'dose', 'route', 'schedule', 'interval_days', 'times',
    'start_date', 'total_sessions', 'end_date', 'ongoing', 'instructions', 'prescriber', 'condition', 'consultation_id'];
  v_kind text := coalesce(nullif(btrim(d ->> 'kind'), ''), 'treatment');
  v_schedule text := coalesce(nullif(btrim(d ->> 'schedule'), ''), 'interval');
  v_interval integer;
  v_times text[];
  v_start date;
  v_total integer;
  v_end date;
  v_ongoing boolean := coalesce(d ->> 'ongoing', '') = 'true';
  v_consultation uuid;
  v_existing public.pharmacy_treatment_programmes;
  v_name text;
  v public.pharmacy_treatment_programmes;
begin
  if p_id is null then
    raise exception 'TREATMENT_INVALID: the programme needs an id' using errcode = '22023';
  end if;
  if jsonb_typeof(d) <> 'object' or exists (select 1 from jsonb_object_keys(d) k where k <> all (v_allowed)) then
    raise exception 'TREATMENT_INVALID: only % can be given', array_to_string(v_allowed, ', ') using errcode = '22023';
  end if;
  if v_kind not in ('treatment', 'procedure') then
    raise exception 'TREATMENT_INVALID: choose treatment or procedure' using errcode = '22023';
  end if;
  if v_schedule not in ('interval', 'manual') then
    raise exception 'TREATMENT_INVALID: the schedule is every N days or arranged one at a time' using errcode = '22023';
  end if;
  if v_schedule = 'interval' then
    if coalesce(d ->> 'interval_days', '') !~ '^[0-9]{1,3}$' or (d ->> 'interval_days')::integer not between 1 and 365 then
      raise exception 'TREATMENT_INVALID: sessions are every 1 to 365 days' using errcode = '22023';
    end if;
    v_interval := (d ->> 'interval_days')::integer;
    v_times := public.pharmacy_treatment_times(d -> 'times', 6);
  else
    v_times := public.pharmacy_treatment_times(d -> 'times', 1);
  end if;
  if coalesce(d ->> 'start_date', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    raise exception 'TREATMENT_INVALID: choose the start date' using errcode = '22023';
  end if;
  begin
    v_start := (d ->> 'start_date')::date;
  exception when others then
    raise exception 'TREATMENT_INVALID: that start date does not exist' using errcode = '22023';
  end;
  if v_start < current_date - 366 or v_start > current_date + 366 then
    raise exception 'TREATMENT_INVALID: the start date must be within a year of today' using errcode = '22023';
  end if;
  if coalesce(d ->> 'total_sessions', '') <> '' then
    if (d ->> 'total_sessions') !~ '^[0-9]{1,4}$' or (d ->> 'total_sessions')::integer not between 1 and 1000 then
      raise exception 'TREATMENT_INVALID: the number of sessions is 1 to 1,000' using errcode = '22023';
    end if;
    v_total := (d ->> 'total_sessions')::integer;
  end if;
  if coalesce(d ->> 'end_date', '') <> '' then
    if v_schedule <> 'interval' then
      raise exception 'TREATMENT_INVALID: a programme arranged one session at a time takes a number of sessions, or is ongoing' using errcode = '22023';
    end if;
    begin
      v_end := (d ->> 'end_date')::date;
    exception when others then
      raise exception 'TREATMENT_INVALID: that end date does not exist' using errcode = '22023';
    end;
    if v_end < v_start then
      raise exception 'TREATMENT_INVALID: the end date is before the start date' using errcode = '22023';
    end if;
  end if;
  if (v_total is not null)::integer + (v_end is not null)::integer + v_ongoing::integer <> 1 then
    raise exception 'TREATMENT_INVALID: give the number of sessions, an end date, or make it ongoing' using errcode = '22023';
  end if;
  if v_end is not null then
    select count(*) into v_total from public.pharmacy_treatment_slots(v_start, v_interval, v_times, 1001) s where s.planned_date <= v_end;
    if v_total > 1000 then
      raise exception 'TREATMENT_INVALID: that is more than 1,000 sessions' using errcode = '22023';
    end if;
  end if;
  if coalesce(d ->> 'consultation_id', '') !~ '^\s*$' then
    begin
      v_consultation := (d ->> 'consultation_id')::uuid;
    exception when others then
      raise exception 'TREATMENT_INVALID: unknown consultation' using errcode = '22023';
    end;
    if not exists (select 1 from public.consultation_forms f where f.id = v_consultation and f.client_id = p_client_id
                    and f.business_id = v_business and f.status = 'signed') then
      raise exception 'TREATMENT_LINK: that consultation is not a completed consultation of this patient' using errcode = 'P0002';
    end if;
  end if;

  -- A replayed start whose first reply was lost is answered as it stands.
  select * into v_existing from public.pharmacy_treatment_programmes where id = p_id;
  if found then
    if v_existing.business_id = v_business and v_existing.client_id = p_client_id and v_existing.created_by_user_id = auth.uid()
       and v_existing.title = public.pharmacy_treatment_text(d, 'title', 200, true) and v_existing.start_date = v_start then
      return public.pharmacy_treatment_json(p_id) || jsonb_build_object('replayed', true);
    end if;
    raise exception 'TREATMENT_CONFLICT: this programme was already started with other details' using errcode = '55000';
  end if;

  perform public.pharmacy_profile_ensure(v_business, p_client_id);
  v_name := coalesce(public.consultation_actor_name(v_business), '');
  insert into public.pharmacy_treatment_programmes (id, business_id, client_id, kind, title, medication, dose, route, schedule,
    interval_days, times, schedule_anchor, start_date, total_sessions, instructions, prescriber, condition, consultation_id,
    created_by_user_id, created_by_name)
  values (p_id, v_business, p_client_id, v_kind, public.pharmacy_treatment_text(d, 'title', 200, true),
    public.pharmacy_treatment_text(d, 'medication', 200, false), public.pharmacy_treatment_text(d, 'dose', 100, false),
    public.pharmacy_treatment_text(d, 'route', 60, false), v_schedule, v_interval, v_times, v_start, v_start, v_total,
    public.pharmacy_treatment_text(d, 'instructions', 4000, false), public.pharmacy_treatment_text(d, 'prescriber', 120, false),
    public.pharmacy_treatment_text(d, 'condition', 120, false), v_consultation, auth.uid(), v_name)
  returning * into v;

  -- A finite every-N-days programme is planned in full; an ongoing one gets its first session (from the start date, so
  -- a programme entered after it began can have its earlier sessions recorded) and then always the next.
  if v_schedule = 'interval' then
    perform public.pharmacy_treatment_plan(v.id, coalesce(v_total, 1), null, null, 'plan');
  else
    insert into public.pharmacy_treatment_sessions (id, programme_id, business_id, client_id, sequence, origin, planned_date, planned_time, created_by_user_id)
    values (gen_random_uuid(), v.id, v.business_id, v.client_id, 1, 'plan', v_start, v_times[1]::time, auth.uid());
  end if;
  perform public.pharmacy_treatment_refresh(v.id);

  insert into public.pharmacy_treatment_programme_changes (programme_id, business_id, action, revision, after, author_user_id, author_name)
  values (v.id, v.business_id, 'created', 1,
    jsonb_build_object('kind', v.kind, 'title', v.title, 'medication', v.medication, 'dose', v.dose, 'route', v.route,
      'schedule', v.schedule, 'interval_days', v.interval_days, 'times', to_jsonb(v.times), 'start_date', v.start_date,
      'total_sessions', v.total_sessions, 'prescriber', v.prescriber, 'condition', v.condition),
    auth.uid(), v_name);
  insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  values (auth.uid(), case when public.is_business_owner(v_business) then 'owner' else 'staff' end, v_business,
          'treatment.created', 'treatment_programme', v.id,
          jsonb_build_object('client_id', p_client_id, 'schedule', v.schedule, 'interval_days', v.interval_days,
            'total_sessions', v.total_sessions, 'start_date', v.start_date, 'consultation_id', v.consultation_id));
  return public.pharmacy_treatment_json(v.id) || jsonb_build_object('replayed', false);
end $$;
revoke all on function public.create_treatment_programme(uuid, uuid, jsonb) from public, anon;
grant execute on function public.create_treatment_programme(uuid, uuid, jsonb) to authenticated, service_role;

-- ── 7. Recording a session ─────────────────────────────────────────────────────
-- p_status completed: confirmed_performed (true), performed_at, treatment_performed, attending ({"staff_id": ...} or
--   {"owner": true}), designation, medication, prescribed_dose, dose_administered, route, site, signature (PNG or JPEG
--   data URL), instructions_given, observations, patient_response, notes, adverse_reaction, adverse_reaction_details.
-- missed | withheld (from the planned date): reason, notes, attending (optional), and new_date/new_time to plan a
--   make-up session. delayed: reason and new_date (new_time) for the session it moves to. cancelled: reason, notes.
-- replacement_id: the id of the session planned in its place (chosen by the app, so a retry plans it once).
create or replace function public.record_treatment_session(p_session_id uuid, p_status text, p_details jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s public.pharmacy_treatment_sessions;
  v public.pharmacy_treatment_programmes;
  d jsonb := coalesce(p_details, '{}'::jsonb);
  v_allowed constant text[] := array['confirmed_performed', 'performed_at', 'treatment_performed', 'attending', 'designation',
    'medication', 'prescribed_dose', 'dose_administered', 'route', 'site', 'signature', 'instructions_given', 'observations',
    'patient_response', 'notes', 'adverse_reaction', 'adverse_reaction_details', 'reason', 'new_date', 'new_time', 'replacement_id'];
  att jsonb;
  v_at timestamptz;
  v_reason text;
  v_new_date date;
  v_new_time time;
  v_replacement uuid;
  v_signature text;
  v_adverse boolean := coalesce(d ->> 'adverse_reaction', '') = 'true';
  v_seq integer;
begin
  if auth.uid() is null then
    raise exception 'CLINICAL_AUTH: sign in first' using errcode = '42501';
  end if;
  select * into s from public.pharmacy_treatment_sessions where id = p_session_id;
  if not found or s.business_id not in (select public.current_business_ids()) then
    raise exception 'TREATMENT_NOT_FOUND: that session was not found' using errcode = 'P0002';
  end if;
  v := public.pharmacy_treatment_for_update(s.programme_id);
  select * into s from public.pharmacy_treatment_sessions where id = p_session_id for update;
  if jsonb_typeof(d) <> 'object' or exists (select 1 from jsonb_object_keys(d) k where k <> all (v_allowed)) then
    raise exception 'TREATMENT_INVALID: only % can be given', array_to_string(v_allowed, ', ') using errcode = '22023';
  end if;
  if p_status is null or p_status not in ('completed', 'missed', 'delayed', 'withheld', 'cancelled') then
    raise exception 'TREATMENT_INVALID: the session is completed, missed, delayed, withheld or cancelled' using errcode = '22023';
  end if;
  v_reason := public.pharmacy_treatment_text(d, 'reason', 500, p_status <> 'completed');

  if p_status = 'completed' then
    if coalesce(d ->> 'confirmed_performed', '') <> 'true' then
      raise exception 'TREATMENT_UNCONFIRMED: confirm that the treatment was actually performed' using errcode = '22023';
    end if;
    begin
      v_at := (d ->> 'performed_at')::timestamptz;
    exception when others then
      raise exception 'TREATMENT_INVALID: the time it was performed is not a time' using errcode = '22023';
    end;
    if v_at is null or v_at > now() + interval '10 minutes' or v_at < (v.start_date - 1)::timestamptz then
      raise exception 'TREATMENT_INVALID: the time it was performed must be between the start of the programme and now' using errcode = '22023';
    end if;
    att := public.pharmacy_treatment_attending(v.business_id, d -> 'attending');
    v_signature := public.pharmacy_treatment_text(d, 'signature', 300000, false);
    if v_signature <> '' and v_signature !~ '^data:image/(png|jpeg);base64,[A-Za-z0-9+/=]+$' then
      raise exception 'TREATMENT_INVALID: the signature must be a PNG or JPEG image' using errcode = '22023';
    end if;
    if v_adverse and public.pharmacy_treatment_text(d, 'adverse_reaction_details', 2000, false) = '' then
      raise exception 'TREATMENT_INVALID: describe the adverse reaction' using errcode = '22023';
    end if;
  else
    if p_status in ('missed', 'withheld') and s.planned_date > current_date + 1 then
      raise exception 'TREATMENT_NOT_DUE: a session that is not due yet cannot be missed or withheld; delay or cancel it' using errcode = '55000';
    end if;
    if d ? 'attending' and jsonb_typeof(d -> 'attending') = 'object' then
      att := public.pharmacy_treatment_attending(v.business_id, d -> 'attending');
    end if;
    if coalesce(d ->> 'new_date', '') <> '' then
      if p_status = 'cancelled' then
        raise exception 'TREATMENT_INVALID: a cancelled session is not moved; delay it instead' using errcode = '22023';
      end if;
      begin
        v_new_date := (d ->> 'new_date')::date;
      exception when others then
        raise exception 'TREATMENT_INVALID: that new date does not exist' using errcode = '22023';
      end;
      if v_new_date < current_date - 1 or v_new_date > current_date + 366 then
        raise exception 'TREATMENT_INVALID: the new date must be from today up to a year ahead' using errcode = '22023';
      end if;
      if coalesce(d ->> 'new_time', '') !~ '^\s*$' then
        if d ->> 'new_time' !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
          raise exception 'TREATMENT_INVALID: the time must be HH:MM' using errcode = '22023';
        end if;
        v_new_time := (d ->> 'new_time')::time;
      end if;
      begin
        v_replacement := coalesce(nullif(d ->> 'replacement_id', '')::uuid, gen_random_uuid());
      exception when others then
        raise exception 'TREATMENT_INVALID: the new session needs an id' using errcode = '22023';
      end;
    elsif p_status = 'delayed' then
      raise exception 'TREATMENT_INVALID: choose the date it is delayed to' using errcode = '22023';
    end if;
  end if;

  -- A replayed answer whose first reply was lost: the same outcome, already recorded, is answered as it stands.
  if s.status <> 'scheduled' then
    if s.status = p_status and s.recorded_by_user_id = auth.uid() and s.reason = v_reason
       and (p_status <> 'completed' or (s.performed_at = v_at and s.attending_name = att ->> 'name'
            and s.treatment_performed = public.pharmacy_treatment_text(d, 'treatment_performed', 200, true))) then
      return jsonb_build_object('session', to_jsonb(s), 'programme', public.pharmacy_treatment_json(v.id), 'replayed', true);
    end if;
    raise exception 'TREATMENT_SESSION_CLOSED: this session has already been recorded' using errcode = '55000';
  end if;
  if v.status <> 'active' then
    raise exception 'TREATMENT_CLOSED: this programme is closed' using errcode = '55000';
  end if;

  if p_status = 'completed' then
    update public.pharmacy_treatment_sessions set status = 'completed', performed_confirmed = true, performed_at = v_at,
      treatment_performed = public.pharmacy_treatment_text(d, 'treatment_performed', 200, true),
      medication = public.pharmacy_treatment_text(d, 'medication', 200, false),
      prescribed_dose = public.pharmacy_treatment_text(d, 'prescribed_dose', 100, false),
      dose_administered = public.pharmacy_treatment_text(d, 'dose_administered', 100, false),
      route = public.pharmacy_treatment_text(d, 'route', 60, false), site = public.pharmacy_treatment_text(d, 'site', 100, false),
      attending_staff_id = (att ->> 'staff_id')::uuid, attending_is_owner = (att ->> 'is_owner')::boolean, attending_name = att ->> 'name',
      attending_designation = coalesce(nullif(public.pharmacy_treatment_text(d, 'designation', 80, false), ''), att ->> 'designation'),
      signature = v_signature,
      instructions_given = public.pharmacy_treatment_text(d, 'instructions_given', 4000, false),
      observations = public.pharmacy_treatment_text(d, 'observations', 4000, false),
      patient_response = public.pharmacy_treatment_text(d, 'patient_response', 4000, false),
      notes = public.pharmacy_treatment_text(d, 'notes', 4000, false),
      adverse_reaction = v_adverse,
      adverse_reaction_details = case when v_adverse then public.pharmacy_treatment_text(d, 'adverse_reaction_details', 2000, false) else '' end,
      recorded_at = now(), recorded_by_user_id = auth.uid(), recorded_by_name = coalesce(public.consultation_actor_name(v.business_id), '')
    where id = p_session_id returning * into s;
  else
    update public.pharmacy_treatment_sessions set status = p_status, reason = v_reason,
      notes = public.pharmacy_treatment_text(d, 'notes', 4000, false),
      attending_staff_id = (att ->> 'staff_id')::uuid, attending_is_owner = coalesce((att ->> 'is_owner')::boolean, false),
      attending_name = coalesce(att ->> 'name', ''),
      attending_designation = case when att is null then '' else coalesce(nullif(public.pharmacy_treatment_text(d, 'designation', 80, false), ''), att ->> 'designation') end,
      recorded_at = now(), recorded_by_user_id = auth.uid(), recorded_by_name = coalesce(public.consultation_actor_name(v.business_id), '')
    where id = p_session_id returning * into s;
    if v_new_date is not null then
      if exists (select 1 from public.pharmacy_treatment_sessions x where x.id = v_replacement) then
        raise exception 'TREATMENT_CONFLICT: the new session id is already in use' using errcode = '55000';
      end if;
      select coalesce(max(sequence), 0) + 1 into v_seq from public.pharmacy_treatment_sessions where programme_id = v.id;
      insert into public.pharmacy_treatment_sessions (id, programme_id, business_id, client_id, sequence, origin, replaces_session_id,
        planned_date, planned_time, created_by_user_id)
      values (v_replacement, v.id, v.business_id, v.client_id, v_seq, 'replacement', s.id, v_new_date, v_new_time, auth.uid());
    end if;
  end if;
  perform public.pharmacy_treatment_refresh(v.id);

  insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  values (auth.uid(), case when public.is_business_owner(v.business_id) then 'owner' else 'staff' end, v.business_id,
          'treatment.session_' || p_status, 'treatment_session', s.id,
          jsonb_build_object('programme_id', v.id, 'client_id', v.client_id, 'planned_date', s.planned_date,
            'attending_staff_id', s.attending_staff_id, 'attending_is_owner', s.attending_is_owner,
            'replacement_session_id', case when v_new_date is null then null else v_replacement end));
  return jsonb_build_object('session', to_jsonb(s), 'programme', public.pharmacy_treatment_json(v.id), 'replayed', false);
end $$;
revoke all on function public.record_treatment_session(uuid, text, jsonb) from public, anon;
grant execute on function public.record_treatment_session(uuid, text, jsonb) to authenticated, service_role;

-- ── 8. Planning one more session ───────────────────────────────────────────────
-- For a programme arranged one session at a time, and for sessions not yet planned (after a missed one without a
-- make-up). A finite programme cannot plan more than it has left to do.
create or replace function public.schedule_treatment_session(p_id uuid, p_programme_id uuid, p_date date, p_time text default '')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v public.pharmacy_treatment_programmes := public.pharmacy_treatment_for_update(p_programme_id);
  v_time time;
  v_existing public.pharmacy_treatment_sessions;
  v_done integer;
  v_planned integer;
  v_seq integer;
begin
  if p_id is null then
    raise exception 'TREATMENT_INVALID: the session needs an id' using errcode = '22023';
  end if;
  if coalesce(p_time, '') !~ '^\s*$' then
    if p_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
      raise exception 'TREATMENT_INVALID: the time must be HH:MM' using errcode = '22023';
    end if;
    v_time := p_time::time;
  end if;
  select * into v_existing from public.pharmacy_treatment_sessions where id = p_id;
  if found then
    if v_existing.programme_id = v.id and v_existing.planned_date = p_date and v_existing.planned_time is not distinct from v_time
       and v_existing.origin = 'added' then
      return jsonb_build_object('session', to_jsonb(v_existing), 'programme', public.pharmacy_treatment_json(v.id), 'replayed', true);
    end if;
    raise exception 'TREATMENT_CONFLICT: that session id is already in use' using errcode = '55000';
  end if;
  if v.status <> 'active' then
    raise exception 'TREATMENT_CLOSED: this programme is closed' using errcode = '55000';
  end if;
  if p_date is null or p_date < least(v.start_date, current_date) - 1 or p_date > current_date + 366 then
    raise exception 'TREATMENT_INVALID: choose a date from the start of the programme up to a year ahead' using errcode = '22023';
  end if;
  select count(*) filter (where status = 'completed'), count(*) filter (where status = 'scheduled') into v_done, v_planned
    from public.pharmacy_treatment_sessions where programme_id = v.id;
  if v.total_sessions is not null and v_done + v_planned >= v.total_sessions then
    raise exception 'TREATMENT_INVALID: every prescribed session is already planned or done; extend the programme to add more' using errcode = '22023';
  end if;
  if v.total_sessions is null and v_planned >= 60 then
    raise exception 'TREATMENT_INVALID: at most 60 sessions can be planned ahead' using errcode = '22023';
  end if;
  select coalesce(max(sequence), 0) + 1 into v_seq from public.pharmacy_treatment_sessions where programme_id = v.id;
  insert into public.pharmacy_treatment_sessions (id, programme_id, business_id, client_id, sequence, origin, planned_date, planned_time, created_by_user_id)
  values (p_id, v.id, v.business_id, v.client_id, v_seq, 'added', p_date, v_time, auth.uid())
  returning * into v_existing;
  perform public.pharmacy_treatment_refresh(v.id);
  insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  values (auth.uid(), case when public.is_business_owner(v.business_id) then 'owner' else 'staff' end, v.business_id,
          'treatment.session_scheduled', 'treatment_session', p_id,
          jsonb_build_object('programme_id', v.id, 'client_id', v.client_id, 'planned_date', p_date));
  return jsonb_build_object('session', to_jsonb(v_existing), 'programme', public.pharmacy_treatment_json(v.id), 'replayed', false);
end $$;
revoke all on function public.schedule_treatment_session(uuid, uuid, date, text) from public, anon;
grant execute on function public.schedule_treatment_session(uuid, uuid, date, text) to authenticated, service_role;

-- ── 9. Reviewing a programme: modify, extend, discontinue, complete ────────────
-- p_revision is the revision the caller read; a programme changed since is refused (TREATMENT_STALE), never overwritten.
-- Every change is a new revision with a row in pharmacy_treatment_programme_changes (before, after, reason, who).
-- Recorded sessions are never touched: a change cancels only sessions still planned ("Replaced by a programme change",
-- "Programme discontinued", "Programme completed") and plans afresh where the schedule needs it.
--   modify:      kind, title, medication, dose, route, instructions, prescriber, condition; for every-N-days programmes
--                also interval_days and times, with from_date (today by default) where the new schedule starts.
--   extend:      add_sessions (more sessions), end_date (every-N-days: sessions up to that date) or ongoing: true.
--   discontinue: p_reason (why). complete: p_reason (the outcome).
create or replace function public.change_treatment_programme(p_programme_id uuid, p_revision integer, p_action text,
  p_details jsonb default '{}'::jsonb, p_reason text default '')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v public.pharmacy_treatment_programmes := public.pharmacy_treatment_for_update(p_programme_id);
  n public.pharmacy_treatment_programmes;
  d jsonb := coalesce(p_details, '{}'::jsonb);
  v_reason text := coalesce(btrim(p_reason), '');
  v_name text := coalesce(public.consultation_actor_name(v.business_id), '');
  v_allowed text[];
  v_from date;
  v_schedule_changed boolean := false;
  v_done integer;
  v_last record;
  v_add integer;
  v_end date;
  v_cancel_reason text;
  v_before jsonb;
  v_after jsonb;
  v_cancelled integer := 0;
  v_planned integer := 0;
begin
  if p_action is null or p_action not in ('modify', 'extend', 'discontinue', 'complete') then
    raise exception 'TREATMENT_INVALID: the change is modify, extend, discontinue or complete' using errcode = '22023';
  end if;
  if v.status <> 'active' then
    raise exception 'TREATMENT_CLOSED: this programme is closed' using errcode = '55000';
  end if;
  if p_revision is distinct from v.revision then
    raise exception 'TREATMENT_STALE: this programme was changed since you opened it; reload it and try again' using errcode = '40001';
  end if;
  if length(v_reason) = 0 or length(v_reason) > 2000 then
    raise exception 'TREATMENT_INVALID: give the reason for the change (up to 2,000 characters)' using errcode = '22023';
  end if;
  v_allowed := case p_action
    when 'modify' then array['kind', 'title', 'medication', 'dose', 'route', 'instructions', 'prescriber', 'condition',
                             'interval_days', 'times', 'from_date']
    when 'extend' then array['add_sessions', 'end_date', 'ongoing']
    else array[]::text[] end;
  if jsonb_typeof(d) <> 'object' or exists (select 1 from jsonb_object_keys(d) k where k <> all (v_allowed)) then
    raise exception 'TREATMENT_INVALID: only % can be given', coalesce(nullif(array_to_string(v_allowed, ', '), ''), 'the reason')
      using errcode = '22023';
  end if;
  select count(*) filter (where status = 'completed') into v_done from public.pharmacy_treatment_sessions where programme_id = v.id;
  n := v;
  n.revision := v.revision + 1;
  n.updated_at := now();

  if p_action = 'modify' then
    if d ? 'kind' then
      n.kind := d ->> 'kind';
      if n.kind is null or n.kind not in ('treatment', 'procedure') then
        raise exception 'TREATMENT_INVALID: choose treatment or procedure' using errcode = '22023';
      end if;
    end if;
    if d ? 'title' then n.title := public.pharmacy_treatment_text(d, 'title', 200, true); end if;
    if d ? 'medication' then n.medication := public.pharmacy_treatment_text(d, 'medication', 200, false); end if;
    if d ? 'dose' then n.dose := public.pharmacy_treatment_text(d, 'dose', 100, false); end if;
    if d ? 'route' then n.route := public.pharmacy_treatment_text(d, 'route', 60, false); end if;
    if d ? 'instructions' then n.instructions := public.pharmacy_treatment_text(d, 'instructions', 4000, false); end if;
    if d ? 'prescriber' then n.prescriber := public.pharmacy_treatment_text(d, 'prescriber', 120, false); end if;
    if d ? 'condition' then n.condition := public.pharmacy_treatment_text(d, 'condition', 120, false); end if;
    if d ? 'interval_days' or d ? 'times' or d ? 'from_date' then
      if v.schedule <> 'interval' then
        raise exception 'TREATMENT_INVALID: sessions of this programme are arranged one at a time' using errcode = '22023';
      end if;
      if d ? 'interval_days' then
        if coalesce(d ->> 'interval_days', '') !~ '^[0-9]{1,3}$' or (d ->> 'interval_days')::integer not between 1 and 365 then
          raise exception 'TREATMENT_INVALID: sessions are every 1 to 365 days' using errcode = '22023';
        end if;
        n.interval_days := (d ->> 'interval_days')::integer;
      end if;
      if d ? 'times' then n.times := public.pharmacy_treatment_times(d -> 'times', 6); end if;
      if coalesce(d ->> 'from_date', '') <> '' then
        begin
          v_from := (d ->> 'from_date')::date;
        exception when others then
          raise exception 'TREATMENT_INVALID: that date does not exist' using errcode = '22023';
        end;
      else
        v_from := current_date;
      end if;
      if v_from < current_date - 1 or v_from > current_date + 366 then
        raise exception 'TREATMENT_INVALID: the new schedule starts from today up to a year ahead' using errcode = '22023';
      end if;
      v_schedule_changed := n.interval_days is distinct from v.interval_days or n.times is distinct from v.times
        or d ? 'from_date';
      if v_schedule_changed then
        n.schedule_anchor := v_from;
      end if;
    end if;
    v_before := jsonb_strip_nulls(jsonb_build_object('kind', v.kind, 'title', v.title, 'medication', v.medication, 'dose', v.dose,
      'route', v.route, 'instructions', v.instructions, 'prescriber', v.prescriber, 'condition', v.condition,
      'interval_days', v.interval_days, 'times', to_jsonb(v.times), 'schedule_anchor', v.schedule_anchor));
    v_after := jsonb_strip_nulls(jsonb_build_object('kind', n.kind, 'title', n.title, 'medication', n.medication, 'dose', n.dose,
      'route', n.route, 'instructions', n.instructions, 'prescriber', n.prescriber, 'condition', n.condition,
      'interval_days', n.interval_days, 'times', to_jsonb(n.times), 'schedule_anchor', n.schedule_anchor));
    if v_before = v_after then
      raise exception 'TREATMENT_INVALID: nothing was changed' using errcode = '22023';
    end if;
    -- Only what changed is kept in the history.
    select coalesce(jsonb_object_agg(b.key, b.value), '{}'::jsonb), coalesce(jsonb_object_agg(b.key, v_after -> b.key), '{}'::jsonb)
      into v_before, v_after
      from jsonb_each(v_before) b where b.value is distinct from v_after -> b.key;

  elsif p_action = 'extend' then
    if (coalesce(d ->> 'add_sessions', '') <> '')::integer + (coalesce(d ->> 'end_date', '') <> '')::integer
       + (coalesce(d ->> 'ongoing', '') = 'true')::integer <> 1 then
      raise exception 'TREATMENT_INVALID: give the sessions to add, a new end date, or make it ongoing' using errcode = '22023';
    end if;
    if v.total_sessions is null then
      raise exception 'TREATMENT_INVALID: an ongoing programme has no end to extend' using errcode = '22023';
    end if;
    select s.planned_date, s.planned_time into v_last from public.pharmacy_treatment_sessions s
     where s.programme_id = v.id and s.status <> 'cancelled'
     order by s.planned_date desc, s.planned_time desc nulls first limit 1;
    if coalesce(d ->> 'ongoing', '') = 'true' then
      n.total_sessions := null;
    elsif coalesce(d ->> 'add_sessions', '') <> '' then
      if (d ->> 'add_sessions') !~ '^[0-9]{1,4}$' or (d ->> 'add_sessions')::integer < 1 then
        raise exception 'TREATMENT_INVALID: add at least one session' using errcode = '22023';
      end if;
      v_add := (d ->> 'add_sessions')::integer;
    else
      if v.schedule <> 'interval' then
        raise exception 'TREATMENT_INVALID: sessions of this programme are arranged one at a time; add sessions instead' using errcode = '22023';
      end if;
      begin
        v_end := (d ->> 'end_date')::date;
      exception when others then
        raise exception 'TREATMENT_INVALID: that end date does not exist' using errcode = '22023';
      end;
      select count(*) into v_add from public.pharmacy_treatment_slots(v.schedule_anchor, v.interval_days, v.times, 1001,
        v_last.planned_date, v_last.planned_time) s where s.planned_date <= v_end;
      if v_add = 0 then
        raise exception 'TREATMENT_INVALID: the new end date adds no session' using errcode = '22023';
      end if;
    end if;
    if v_add is not null then
      if v.total_sessions + v_add > 1000 then
        raise exception 'TREATMENT_INVALID: a programme has at most 1,000 sessions' using errcode = '22023';
      end if;
      n.total_sessions := v.total_sessions + v_add;
    end if;
    v_before := jsonb_build_object('total_sessions', v.total_sessions, 'expected_end_date', v.expected_end_date);

  else
    n.status := case p_action when 'complete' then 'completed' else 'discontinued' end;
    n.outcome := v_reason;
    n.closed_at := now();
    n.closed_by_user_id := auth.uid();
    n.closed_by_name := v_name;
    v_before := jsonb_build_object('status', v.status);
    v_after := jsonb_build_object('status', n.status, 'outcome', n.outcome);
  end if;

  -- Sessions still planned that the change makes obsolete are cancelled, with the reason; recorded ones stay as they are.
  v_cancel_reason := case
    when p_action = 'discontinue' then 'Programme discontinued'
    when p_action = 'complete' then 'Programme completed'
    when v_schedule_changed then 'Replaced by a programme change' end;
  if v_cancel_reason is not null then
    update public.pharmacy_treatment_sessions set status = 'cancelled', reason = v_cancel_reason, recorded_at = now(),
      recorded_by_user_id = auth.uid(), recorded_by_name = v_name
    where programme_id = v.id and status = 'scheduled';
    get diagnostics v_cancelled = row_count;
  end if;

  update public.pharmacy_treatment_programmes set kind = n.kind, title = n.title, medication = n.medication, dose = n.dose,
    route = n.route, instructions = n.instructions, prescriber = n.prescriber, condition = n.condition,
    interval_days = n.interval_days, times = n.times, schedule_anchor = n.schedule_anchor, total_sessions = n.total_sessions,
    status = n.status, outcome = n.outcome, closed_at = n.closed_at, closed_by_user_id = n.closed_by_user_id,
    closed_by_name = n.closed_by_name, revision = n.revision, updated_at = n.updated_at
  where id = v.id returning * into n;

  -- Planning afresh: a new schedule plans what is left from its start; an extension plans the added sessions after the
  -- latest one. An ongoing programme gets its next session from the refresh below.
  if v_schedule_changed and n.total_sessions is not null then
    v_planned := public.pharmacy_treatment_plan(n.id, n.total_sessions - v_done, n.schedule_anchor - 1, '23:59', 'change');
  elsif v_schedule_changed then
    v_planned := public.pharmacy_treatment_plan(n.id, 1, n.schedule_anchor - 1, '23:59', 'change');
  elsif p_action = 'extend' and v_add is not null and n.schedule = 'interval' then
    v_planned := public.pharmacy_treatment_plan(n.id, v_add, v_last.planned_date, v_last.planned_time, 'plan');
  end if;
  perform public.pharmacy_treatment_refresh(n.id);
  select * into n from public.pharmacy_treatment_programmes where id = n.id;
  if p_action = 'extend' then
    v_after := jsonb_build_object('total_sessions', n.total_sessions, 'expected_end_date', n.expected_end_date);
  end if;

  insert into public.pharmacy_treatment_programme_changes (programme_id, business_id, action, revision, before, after, reason,
    author_user_id, author_name)
  values (n.id, n.business_id, case p_action when 'modify' then 'modified' when 'extend' then 'extended'
    when 'discontinue' then 'discontinued' else 'completed' end, n.revision, v_before, v_after, v_reason, auth.uid(), v_name);
  insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  values (auth.uid(), case when public.is_business_owner(n.business_id) then 'owner' else 'staff' end, n.business_id,
          'treatment.' || case p_action when 'modify' then 'modified' when 'extend' then 'extended'
            when 'discontinue' then 'discontinued' else 'completed' end, 'treatment_programme', n.id,
          jsonb_build_object('client_id', n.client_id, 'revision', n.revision, 'fields', (select jsonb_agg(k) from jsonb_object_keys(v_after) k),
            'sessions_cancelled', v_cancelled, 'sessions_planned', v_planned));
  return public.pharmacy_treatment_json(n.id);
end $$;
revoke all on function public.change_treatment_programme(uuid, integer, text, jsonb, text) from public, anon;
grant execute on function public.change_treatment_programme(uuid, integer, text, jsonb, text) to authenticated, service_role;

-- ── 10. Notes on a recorded session ────────────────────────────────────────────
-- A recorded session never changes; what was learnt later is added beside it: an addendum, or a correction (with the
-- reason), each with who and when. Notes can be added after the programme is closed.
create or replace function public.add_treatment_session_note(p_id uuid, p_session_id uuid, p_kind text, p_text text,
  p_reason text default '')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s public.pharmacy_treatment_sessions;
  v_kind text := coalesce(nullif(btrim(p_kind), ''), 'addendum');
  v_body text := coalesce(btrim(p_text), '');
  v_reason text := coalesce(btrim(p_reason), '');
  v_existing public.pharmacy_treatment_session_notes;
  v public.pharmacy_treatment_session_notes;
begin
  if auth.uid() is null then
    raise exception 'CLINICAL_AUTH: sign in first' using errcode = '42501';
  end if;
  select * into s from public.pharmacy_treatment_sessions where id = p_session_id;
  if not found or s.business_id not in (select public.current_business_ids())
     or not exists (select 1 from public.clients c where c.id = s.client_id and c.merged_into_client_id is null) then
    raise exception 'TREATMENT_NOT_FOUND: that session was not found' using errcode = 'P0002';
  end if;
  if p_id is null then
    raise exception 'TREATMENT_INVALID: the note needs an id' using errcode = '22023';
  end if;
  if v_kind not in ('addendum', 'correction') then
    raise exception 'TREATMENT_INVALID: a note is an addendum or a correction' using errcode = '22023';
  end if;
  if length(v_body) = 0 or length(v_body) > 4000 then
    raise exception 'TREATMENT_INVALID: write the note (up to 4,000 characters)' using errcode = '22023';
  end if;
  if length(v_reason) > 500 or (v_kind = 'correction' and v_reason = '') then
    raise exception 'TREATMENT_INVALID: a correction needs the reason (up to 500 characters)' using errcode = '22023';
  end if;
  if s.status = 'scheduled' then
    raise exception 'TREATMENT_INVALID: notes are added to a recorded session; record the session first' using errcode = '22023';
  end if;
  select * into v_existing from public.pharmacy_treatment_session_notes where id = p_id;
  if found then
    if v_existing.session_id = s.id and v_existing.kind = v_kind and v_existing.body = v_body and v_existing.reason = v_reason
       and v_existing.author_user_id = auth.uid() then
      return to_jsonb(v_existing) || jsonb_build_object('replayed', true);
    end if;
    raise exception 'TREATMENT_CONFLICT: this note was already added with other words' using errcode = '55000';
  end if;
  insert into public.pharmacy_treatment_session_notes (id, session_id, programme_id, business_id, kind, body, reason,
    author_user_id, author_name)
  values (p_id, s.id, s.programme_id, s.business_id, v_kind, v_body, v_reason, auth.uid(),
    coalesce(public.consultation_actor_name(s.business_id), ''))
  returning * into v;
  insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  values (auth.uid(), case when public.is_business_owner(s.business_id) then 'owner' else 'staff' end, s.business_id,
          'treatment.session_note', 'treatment_session', s.id,
          jsonb_build_object('programme_id', s.programme_id, 'client_id', s.client_id, 'note_id', v.id, 'kind', v.kind));
  return to_jsonb(v) || jsonb_build_object('replayed', false);
end $$;
revoke all on function public.add_treatment_session_note(uuid, uuid, text, text, text) from public, anon;
grant execute on function public.add_treatment_session_note(uuid, uuid, text, text, text) to authenticated, service_role;

-- ── 11. Follow-ups can be part of a treatment programme ────────────────────────
-- Item 6 asks for follow-ups linked to a consultation, a condition or a treatment plan. The three functions below are
-- carehub_20270309's text (sections 2 and 6) with the lines marked A3 added; nothing else changed. The trigger is
-- unchanged (it calls the function by name). pharmacy_follow_up_insert's p_details may now also hold programme_id.
alter table public.pharmacy_follow_ups add column if not exists programme_id uuid references public.pharmacy_treatment_programmes(id);
create index if not exists pharmacy_follow_ups_programme_idx on public.pharmacy_follow_ups (programme_id) where programme_id is not null;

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
      new.created_by_name, new.created_at, new.programme_id)  -- A3: programme_id
     is distinct from
     (old.id, old.business_id, old.client_id, old.consultation_id, old.previous_follow_up_id, old.created_by_user_id,
      old.created_by_name, old.created_at, old.programme_id) then  -- A3: programme_id
    raise exception 'FOLLOWUP_FIXED: who and what a follow-up is for cannot be changed' using errcode = '55000';
  end if;
  return new;
end $$;
revoke all on function public.guard_pharmacy_follow_up() from public, anon, authenticated;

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
  v_programme uuid;  -- A3
  v_existing public.pharmacy_follow_ups;
  v_allowed constant text[] := array['due_date', 'due_time', 'reason', 'condition', 'consultation_id', 'previous_follow_up_id',
    'programme_id'];  -- A3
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
  -- A3: the treatment programme the follow-up is part of, one of this patient's.
  if coalesce(d ->> 'programme_id', '') !~ '^\s*$' then
    begin
      v_programme := (d ->> 'programme_id')::uuid;
    exception when others then
      raise exception 'FOLLOWUP_INVALID: unknown treatment programme' using errcode = '22023';
    end;
    if not exists (select 1 from public.pharmacy_treatment_programmes t where t.id = v_programme and t.client_id = p_client_id
                    and t.business_id = p_business_id) then
      raise exception 'FOLLOWUP_LINK: that treatment programme is not one of this patient''s' using errcode = 'P0002';
    end if;
  end if;

  select * into v_existing from public.pharmacy_follow_ups where id = p_id;
  if found then
    if v_existing.business_id = p_business_id and v_existing.client_id = p_client_id and v_existing.due_date = v_due
       and v_existing.due_time is not distinct from v_time and v_existing.reason = v_reason and v_existing.condition = v_condition
       and v_existing.consultation_id is not distinct from v_consultation and v_existing.previous_follow_up_id is not distinct from v_previous
       and v_existing.programme_id is not distinct from v_programme then  -- A3
      return false;
    end if;
    raise exception 'FOLLOWUP_CONFLICT: this follow-up was already scheduled with other details' using errcode = '55000';
  end if;
  if p_window and (v_due < current_date - 1 or v_due > current_date + 5 * 366) then
    raise exception 'FOLLOWUP_INVALID: choose a date from today up to five years ahead' using errcode = '22023';
  end if;
  insert into public.pharmacy_follow_ups (id, business_id, client_id, consultation_id, previous_follow_up_id, condition, reason,
    due_date, due_time, created_by_user_id, created_by_name, created_at, updated_at, programme_id)  -- A3: programme_id
  values (p_id, p_business_id, p_client_id, v_consultation, v_previous, v_condition, v_reason, v_due, v_time,
    p_user_id, coalesce(p_user_name, ''), p_created_at, p_created_at, v_programme);
  return true;
end $$;
revoke all on function public.pharmacy_follow_up_insert(uuid, uuid, uuid, jsonb, uuid, text, timestamptz, boolean) from public, anon, authenticated;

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
      (p_next - 'id') || jsonb_build_object('previous_follow_up_id', v.id, 'consultation_id', v.consultation_id,
        'programme_id', v.programme_id),  -- A3: the next follow-up stays in the programme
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

-- ── 12. delete_clients keeps patients with treatment programmes ────────────────
-- carehub_20270309's text (section 8); only the 'clinical' reason changed (A3).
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
or exists (select 1 from public.pharmacy_follow_ups x where x.client_id = c.id)
or exists (select 1 from public.pharmacy_treatment_programmes x where x.client_id = c.id) then 'clinical' end  -- A3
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

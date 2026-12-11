-- ─────────────────────────────────────────────────────────────────────────────
-- carehub_20270307_pharmacy_clinical_care
-- Pharmacy Clinical Care, phase A1: one permanent clinical profile per patient (with a Patient ID), consultations
-- saved progressively as server-side drafts, completed consultations signed and fixed, and amendments kept as an
-- append-only trail.
-- Request: Platform Development Update, Part A, items 1-4 (Clinical Care module, Patient Records, Consultation
-- Management, Automatic Saving and Draft Recovery).
-- Docs:  docs/architecture/Pharmacy-Clinical-Care.md
-- Tests: apps/carefind/src/test/clinical-care/pharmacyClinicalCare.db.test.js (PGlite)
--
-- Status: APPLIED 2026-12-11 as version 20261211194205 with the owner's go-ahead ("yes apply all the migrations"); the
--   statements from section 0 on, unchanged (this header left out). Readiness, re-read just before: exactly as listed
--   under "Written against" below. After: the 8 rows signed (signed_at = created_at, revision 1); the four policies
--   and the guard trigger; anon holds nothing on the new and changed tables; all eleven live function bodies
--   byte-identical to this file. PROBE run live the same day and rolled back: every check as expected (results in
--   scripts/db-tests/pharmacy-clinical-care-live-rollback-probe.sql). Release order kept: migration, probe, then the
--   app (the app's Clinical Care screens call the functions created here).
--
-- Written against the live catalog read 2026-12-11 (read-only):
-- * consultation_forms: 8 rows (3 pharmacy, from 1 business; 2 linked to a sale); columns id, business_id, client_id,
--   client_name, consultation_date, consultation_type, provider_name, recommended_products, sale_id, data, created_at,
--   updated_at; one policy "consultation forms of own business" FOR ALL (current_business_ids() or
--   is_platform_admin()); no triggers; anon and authenticated hold every privilege, TRUNCATE included.
-- * clients (merged_into_client_id present), staff (auth_user_id), businesses (owner_name, email), audit_log
--   (append-only triggers; authenticated SELECT only), sales.
-- * delete_clients(uuid, uuid[]): md5 86241a5597efb82c2c7d13e576b73ebc, EXECUTE postgres, authenticated,
--   service_role. Redefined below with one added keep-reason; the rest of its text is unchanged.
-- * None of the tables or functions created here existed.
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHY
-- * Pharmacists lose consultation information when they leave the form: it lived only in React state inside a
--   modal, and every navigation remounts the page. Nothing reached the database until the final Save.
-- * A completed consultation could be changed or deleted afterwards by any member of the business, in any role,
--   through the API, without a trace (one FOR ALL policy, no triggers). A clinical record must not work that way.
-- * There was no patient clinical profile and no Patient ID: a patient's allergies and history were re-typed on
--   every consultation and kept nowhere else.
--
-- WHAT
-- 1. pharmacy_patient_profiles: one row per patient (client_id is the key, so a patient can never have two
--    profiles). patient_no is a readable Patient ID, PT-00001, PT-00002 ... per business, assigned once and never
--    reused or changed. Baseline clinical information: blood group, medical conditions, surgical history, allergies
--    (drug, food, other) or "no known allergies", notes. Read by members of the business; written only through
--    ensure_pharmacy_patient_profile, update_pharmacy_patient_profile and signing a consultation.
-- 2. consultation_forms gains a lifecycle: status 'draft' | 'signed', revision (optimistic concurrency), the
--    author (created_by_user_id, created_by_name), and the signer (signed_at, signed_by_user_id, signed_by_name).
--    The 8 existing rows were completed forms: they become 'signed', signed_at = created_at, signed_by_name =
--    provider_name (signed_by_user_id stays null: it was not recorded then).
--    A plain insert without a status (the skincare form) is still a completed form: the database stamps the signer
--    from the signed-in account. So the skincare workflow is unchanged.
-- 3. guard_consultation_form (BEFORE INSERT, UPDATE, DELETE; checks API roles only):
--    * insert: author and signer are stamped from the account, never taken from the request;
--    * a signed consultation cannot be changed or deleted by anyone through the API (CONSULT_SIGNED, 55000);
--    * a draft can be changed or discarded only by its author (CONSULT_NOT_AUTHOR, 42501);
--    * id, business, author and creation time never change (CONSULT_FIXED, 42501);
--    * status and signer can change only through sign_consultation_form (CONSULT_SIGN_PATH, 42501);
--    * the patient must belong to the consultation's business (CONSULT_CLIENT, 23503);
--    * each change of a draft increments revision.
-- 4. Policies replace the FOR ALL policy: members read signed consultations; a draft is visible only to its
--    author; members insert; the author updates and deletes (discards) their own drafts. Platform admins keep
--    reading signed consultations, as before, and lose write access they never used.
-- 5. save_consultation_draft (SECURITY INVOKER: RLS and the guard apply): creates the draft with the id the app
--    chose (so a retried or replayed save can never create a second draft) or updates it. p_base_revision is the
--    revision the app last saw: if the draft moved on since (saved from another tab or device), the save is
--    refused DRAFT_CONFLICT (55000) and nothing is overwritten, unless the stored content is already identical (a
--    replayed save: answered as success). p_base_revision null means "keep mine": overwrite. Payload limit 2 MB.
-- 6. sign_consultation_form(id, revision, sale_id) (SECURITY DEFINER): the author completes their draft. The
--    revision must be the one on screen (what is signed is what was seen). A pharmacy consultation needs: a type,
--    the pharmacist's name and licence number, and the patient's consent (CONSULT_INCOMPLETE, 23514, lists what is
--    missing). A linked sale must be one of the business's sales. Then: status signed, signer stamped, the
--    patient's profile created if needed and its baseline updated from the consultation (only fields the
--    consultation filled in; a recorded allergy is never erased automatically), one audit_log entry.
-- 7. consultation_form_amendments: addenda and corrections to a signed consultation (a correction needs a reason).
--    Written only through amend_consultation_form, one audit_log entry each. Append-only for everyone: a trigger
--    refuses UPDATE and DELETE, the table owner included.
-- 8. delete_clients keeps a client who has a clinical profile, with the reason 'clinical' (otherwise deleting such
--    a client would fail on the profile's foreign key). Text otherwise identical to the live function.
--
-- SECURITY
-- * Narrows access. Before: any member could change or delete any consultation, unrecorded; anon held every
--   privilege (rows were protected by RLS only; TRUNCATE is not subject to RLS). After: signed consultations are
--   fixed; drafts are private to their author; deletes only discard one's own draft; anon has nothing on the new
--   and changed tables; TRUNCATE, REFERENCES and TRIGGER revoked from authenticated on consultation_forms.
-- * Who reads clinical data does not change: every member of the business, as today. A pharmacy has no clinical
--   role model in the database yet (the hospital has hospital_my_access). Recorded as CODE_AUDIT A106 with a
--   proposal; not widened here.
-- * SECURITY DEFINER functions (sign_consultation_form, amend_consultation_form, ensure_pharmacy_patient_profile,
--   update_pharmacy_patient_profile, consultation_actor_name): search_path public, pg_temp; each checks a signed-in
--   caller and membership of the business before reading anything back; a record of another business reads as not
--   found without saying which. consultation_actor_name returns only the caller's own name. Internal helpers
--   (pharmacy_profile_ensure, pharmacy_profile_apply_consultation) are not executable by API roles.
-- * Payload: the draft is the same JSON the form saved before; signatures are PNG data URLs, as before. 2 MB cap.
--
-- ROLLBACK (the app must be rolled back first: its Clinical Care screens need these functions)
--   drop trigger if exists guard_consultation_form on public.consultation_forms;
--   drop trigger if exists guard_consultation_form_amendment on public.consultation_form_amendments;
--   drop function if exists public.save_consultation_draft(uuid, uuid, uuid, date, text, text, jsonb, jsonb, integer);
--   drop function if exists public.sign_consultation_form(uuid, integer, uuid);
--   drop function if exists public.amend_consultation_form(uuid, text, text, text);
--   drop function if exists public.ensure_pharmacy_patient_profile(uuid);
--   drop function if exists public.update_pharmacy_patient_profile(uuid, jsonb);
--   drop function if exists public.pharmacy_profile_apply_consultation(uuid, uuid, jsonb);
--   drop function if exists public.pharmacy_profile_ensure(uuid, uuid);
--   drop function if exists public.guard_consultation_form(); drop function if exists public.guard_consultation_form_amendment();
--   drop function if exists public.consultation_actor_name(uuid);
--   drop policy ... (the four policies below); then recreate the original:
--     create policy "consultation forms of own business" on public.consultation_forms for all
--       using (business_id in (select current_business_ids()) or is_platform_admin())
--       with check (business_id in (select current_business_ids()) or is_platform_admin());
--   restore delete_clients from carehub_20270209_hospital_encounters (the live text, without the 'clinical' line).
--   Data: drafts (status 'draft') are unfinished work; decide with the pharmacies before dropping them. Keep
--   pharmacy_patient_profiles, consultation_form_amendments and the new columns (they hold clinical records).
--
-- PROBE (after applying; one DO block on the QA test pharmacy that raises at the end so nothing is kept):
--   as a staff member: save_consultation_draft creates revision 1; a second save with base 1 gives 2; a save with
--   base 1 again is DRAFT_CONFLICT; another member cannot see the draft; sign with nothing filled is
--   CONSULT_INCOMPLETE; filled in, it signs and a PT- profile exists; a PATCH or DELETE of the signed row changes
--   nothing; amend 'correction' without a reason is refused, with a reason it is kept; anon reads nothing.
--   Script and its 2026-12-11 results: scripts/db-tests/pharmacy-clinical-care-live-rollback-probe.sql (28 checks;
--   two member user ids instead of a staff member, since the QA pharmacy's expired plan refuses new staff and the
--   probe does not bypass that guard; it also checks a replayed save, the old app's plain insert and delete_clients).
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 0. The signed-in person's display name, for authorship stamps ─────────────
-- Staff: their staff name at this business. The owner (no staff row): businesses.owner_name of the business they
-- own (a branch's owner owns its parent). Else their sign-in email. Only ever the caller's own name.
create or replace function public.consultation_actor_name(p_business_id uuid)
returns text language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(
    (select nullif(btrim(s.full_name), '') from public.staff s
      where s.business_id = p_business_id and s.status = 'active' and lower(s.email) = lower(auth.email())
      order by s.created_at nulls last limit 1),
    (select nullif(btrim(b.owner_name), '') from public.businesses b
      where lower(b.email) = lower(auth.email()) order by (b.id = p_business_id) desc, (b.parent_business_id is null) desc limit 1),
    auth.email(),
    '')
$$;
revoke all on function public.consultation_actor_name(uuid) from public, anon;
grant execute on function public.consultation_actor_name(uuid) to authenticated, service_role;

-- ── 1. Patient clinical profiles ──────────────────────────────────────────────
create table if not exists public.pharmacy_patient_profiles (
  client_id uuid primary key references public.clients(id),
  business_id uuid not null references public.businesses(id),
  patient_no text not null,
  blood_group text not null default '',
  medical_conditions text[] not null default '{}',
  medical_other text not null default '',
  surgical_history text not null default '',
  no_known_allergies boolean not null default false,
  drug_allergies text not null default '',
  food_allergies text not null default '',
  other_allergies text not null default '',
  notes text not null default '',
  created_at timestamptz not null default now(),
  created_by_user_id uuid,
  updated_at timestamptz not null default now(),
  updated_by_user_id uuid,
  updated_by_name text not null default '',
  constraint pharmacy_patient_profiles_patient_no_format check (patient_no ~ '^PT-[0-9]{5,}$'),
  constraint pharmacy_patient_profiles_patient_no_unique unique (business_id, patient_no)
);
create index if not exists pharmacy_patient_profiles_business_idx on public.pharmacy_patient_profiles (business_id);

alter table public.pharmacy_patient_profiles enable row level security;
drop policy if exists "pharmacy patient profiles of own business" on public.pharmacy_patient_profiles;
create policy "pharmacy patient profiles of own business" on public.pharmacy_patient_profiles
  for select to authenticated using (business_id in (select public.current_business_ids()));
revoke all on table public.pharmacy_patient_profiles from anon, authenticated;
grant select on table public.pharmacy_patient_profiles to authenticated;

-- Creates the profile on first use, with the next Patient ID of the business. Internal: callers check access.
create or replace function public.pharmacy_profile_ensure(p_business_id uuid, p_client_id uuid)
returns public.pharmacy_patient_profiles language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v public.pharmacy_patient_profiles;
  v_next integer;
begin
  select * into v from public.pharmacy_patient_profiles where client_id = p_client_id;
  if found then return v; end if;
  -- One numbering at a time per business; re-check after waiting, in case the same patient was just created.
  perform pg_advisory_xact_lock(hashtext('pharmacy_patient_no'), hashtext(p_business_id::text));
  select * into v from public.pharmacy_patient_profiles where client_id = p_client_id;
  if found then return v; end if;
  select coalesce(max((substring(patient_no from '^PT-([0-9]+)$'))::integer), 0) + 1 into v_next
    from public.pharmacy_patient_profiles where business_id = p_business_id;
  insert into public.pharmacy_patient_profiles (client_id, business_id, patient_no, created_by_user_id, updated_by_user_id, updated_by_name)
  values (p_client_id, p_business_id, 'PT-' || lpad(v_next::text, 5, '0'), auth.uid(), auth.uid(),
          coalesce(public.consultation_actor_name(p_business_id), ''))
  returning * into v;
  return v;
end $$;
revoke all on function public.pharmacy_profile_ensure(uuid, uuid) from public, anon, authenticated;

-- The patient's profile (created with a Patient ID on first use). Any member of the patient's business.
create or replace function public.ensure_pharmacy_patient_profile(p_client_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_business uuid;
begin
  if auth.uid() is null then
    raise exception 'CONSULT_AUTH: sign in first' using errcode = '42501';
  end if;
  select c.business_id into v_business from public.clients c
   where c.id = p_client_id and c.merged_into_client_id is null
     and c.business_id in (select public.current_business_ids());
  if v_business is null then
    raise exception 'CONSULT_CLIENT: that patient was not found' using errcode = 'P0002';
  end if;
  return to_jsonb(public.pharmacy_profile_ensure(v_business, p_client_id));
end $$;
revoke all on function public.ensure_pharmacy_patient_profile(uuid) from public, anon;
grant execute on function public.ensure_pharmacy_patient_profile(uuid) to authenticated, service_role;

-- Updates the baseline fields present in p_profile (others are left as they are). Never patient_no.
create or replace function public.update_pharmacy_patient_profile(p_client_id uuid, p_profile jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_business uuid;
  v_before public.pharmacy_patient_profiles;
  v_after public.pharmacy_patient_profiles;
  v_changed text[];
  v_allowed constant text[] := array['blood_group', 'medical_conditions', 'medical_other', 'surgical_history',
    'no_known_allergies', 'drug_allergies', 'food_allergies', 'other_allergies', 'notes'];
begin
  if auth.uid() is null then
    raise exception 'CONSULT_AUTH: sign in first' using errcode = '42501';
  end if;
  if p_profile is null or jsonb_typeof(p_profile) <> 'object' then
    raise exception 'CONSULT_INVALID: the profile must be an object' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_object_keys(p_profile) k where k <> all (v_allowed)) then
    raise exception 'CONSULT_INVALID: only % can be changed', array_to_string(v_allowed, ', ') using errcode = '22023';
  end if;
  if p_profile ? 'medical_conditions' and jsonb_typeof(p_profile -> 'medical_conditions') <> 'array' then
    raise exception 'CONSULT_INVALID: medical_conditions must be a list' using errcode = '22023';
  end if;
  if p_profile ? 'no_known_allergies' and jsonb_typeof(p_profile -> 'no_known_allergies') <> 'boolean' then
    raise exception 'CONSULT_INVALID: no_known_allergies must be true or false' using errcode = '22023';
  end if;
  select c.business_id into v_business from public.clients c
   where c.id = p_client_id and c.merged_into_client_id is null
     and c.business_id in (select public.current_business_ids());
  if v_business is null then
    raise exception 'CONSULT_CLIENT: that patient was not found' using errcode = 'P0002';
  end if;
  v_before := public.pharmacy_profile_ensure(v_business, p_client_id);
  update public.pharmacy_patient_profiles p set
    blood_group        = case when p_profile ? 'blood_group' then coalesce(btrim(p_profile ->> 'blood_group'), '') else p.blood_group end,
    medical_conditions = case when p_profile ? 'medical_conditions'
                              then array(select btrim(x) from jsonb_array_elements_text(p_profile -> 'medical_conditions') x where btrim(x) <> '')
                              else p.medical_conditions end,
    medical_other      = case when p_profile ? 'medical_other' then coalesce(btrim(p_profile ->> 'medical_other'), '') else p.medical_other end,
    surgical_history   = case when p_profile ? 'surgical_history' then coalesce(btrim(p_profile ->> 'surgical_history'), '') else p.surgical_history end,
    no_known_allergies = case when p_profile ? 'no_known_allergies' then (p_profile ->> 'no_known_allergies')::boolean else p.no_known_allergies end,
    drug_allergies     = case when p_profile ? 'drug_allergies' then coalesce(btrim(p_profile ->> 'drug_allergies'), '') else p.drug_allergies end,
    food_allergies     = case when p_profile ? 'food_allergies' then coalesce(btrim(p_profile ->> 'food_allergies'), '') else p.food_allergies end,
    other_allergies    = case when p_profile ? 'other_allergies' then coalesce(btrim(p_profile ->> 'other_allergies'), '') else p.other_allergies end,
    notes              = case when p_profile ? 'notes' then coalesce(btrim(p_profile ->> 'notes'), '') else p.notes end,
    updated_at = now(), updated_by_user_id = auth.uid(), updated_by_name = coalesce(public.consultation_actor_name(v_business), '')
  where p.client_id = p_client_id
  returning * into v_after;
  -- "No known allergies" cannot stand beside a recorded allergy.
  if v_after.no_known_allergies and (v_after.drug_allergies <> '' or v_after.food_allergies <> '' or v_after.other_allergies <> '') then
    raise exception 'CONSULT_INVALID: "no known allergies" cannot be set while an allergy is recorded' using errcode = '22023';
  end if;
  -- Field names only: the audit trail is readable more widely than clinical values should be.
  select coalesce(array_agg(k order by k), '{}') into v_changed
    from unnest(v_allowed) k where to_jsonb(v_before) -> k is distinct from to_jsonb(v_after) -> k;
  if cardinality(v_changed) > 0 then
    insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
    values (auth.uid(), case when public.is_business_owner(v_business) then 'owner' else 'staff' end, v_business,
            'patient_profile.updated', 'client', p_client_id, jsonb_build_object('fields', to_jsonb(v_changed)));
  end if;
  return to_jsonb(v_after);
end $$;
revoke all on function public.update_pharmacy_patient_profile(uuid, jsonb) from public, anon;
grant execute on function public.update_pharmacy_patient_profile(uuid, jsonb) to authenticated, service_role;

-- ── 2. Consultation lifecycle ─────────────────────────────────────────────────
alter table public.consultation_forms
  add column if not exists status text not null default 'signed',
  add column if not exists revision integer not null default 1,
  add column if not exists created_by_user_id uuid,
  add column if not exists created_by_name text not null default '',
  add column if not exists signed_at timestamptz,
  add column if not exists signed_by_user_id uuid,
  add column if not exists signed_by_name text not null default '';

-- Existing rows were saved as finished forms.
update public.consultation_forms
   set signed_at = created_at, signed_by_name = coalesce(provider_name, '')
 where status = 'signed' and signed_at is null;

alter table public.consultation_forms drop constraint if exists consultation_forms_status_check;
alter table public.consultation_forms add constraint consultation_forms_status_check check (status in ('draft', 'signed'));
alter table public.consultation_forms drop constraint if exists consultation_forms_signed_stamped;
alter table public.consultation_forms add constraint consultation_forms_signed_stamped check (status <> 'signed' or signed_at is not null);

create index if not exists consultation_forms_author_drafts_idx
  on public.consultation_forms (business_id, created_by_user_id, updated_at desc) where status = 'draft';

create or replace function public.guard_consultation_form()
returns trigger language plpgsql set search_path = public, pg_temp as $$
declare
  v_api constant boolean := current_user in ('authenticated', 'anon');
begin
  if tg_op = 'INSERT' then
    if v_api then
      new.created_by_user_id := auth.uid();
      new.created_by_name := coalesce(public.consultation_actor_name(new.business_id), '');
      new.revision := 1;
      new.created_at := now();
      new.updated_at := now();
      new.signed_at := null; new.signed_by_user_id := null; new.signed_by_name := '';
      if new.status = 'signed' then
        new.signed_at := now();
        new.signed_by_user_id := auth.uid();
        new.signed_by_name := new.created_by_name;
      end if;
      if not exists (select 1 from public.clients c where c.id = new.client_id and c.business_id = new.business_id) then
        raise exception 'CONSULT_CLIENT: the patient must belong to this business' using errcode = '23503';
      end if;
    elsif new.status = 'signed' and new.signed_at is null then
      new.signed_at := now();
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    if v_api then
      if old.status <> 'draft' then
        raise exception 'CONSULT_SIGNED: a completed consultation is part of the clinical record and cannot be deleted' using errcode = '55000';
      end if;
      if old.created_by_user_id is distinct from auth.uid() then
        raise exception 'CONSULT_NOT_AUTHOR: only the person who started this draft can discard it' using errcode = '42501';
      end if;
    end if;
    return old;
  end if;

  -- UPDATE
  if not v_api then
    return new;
  end if;
  if old.status <> 'draft' then
    raise exception 'CONSULT_SIGNED: a completed consultation cannot be changed; add an addendum or a correction instead' using errcode = '55000';
  end if;
  if old.created_by_user_id is distinct from auth.uid() then
    raise exception 'CONSULT_NOT_AUTHOR: only the person who started this draft can change it' using errcode = '42501';
  end if;
  if new.id <> old.id or new.business_id <> old.business_id or new.created_at <> old.created_at
     or new.created_by_user_id is distinct from old.created_by_user_id or new.created_by_name <> old.created_by_name then
    raise exception 'CONSULT_FIXED: a consultation''s id, business, author and creation time cannot change' using errcode = '42501';
  end if;
  if new.status <> old.status or new.signed_at is distinct from old.signed_at
     or new.signed_by_user_id is distinct from old.signed_by_user_id or new.signed_by_name <> old.signed_by_name then
    raise exception 'CONSULT_SIGN_PATH: a consultation is completed only through sign_consultation_form' using errcode = '42501';
  end if;
  if new.client_id <> old.client_id
     and not exists (select 1 from public.clients c where c.id = new.client_id and c.business_id = new.business_id) then
    raise exception 'CONSULT_CLIENT: the patient must belong to this business' using errcode = '23503';
  end if;
  new.revision := old.revision + 1;
  new.updated_at := now();
  return new;
end $$;
revoke all on function public.guard_consultation_form() from public, anon, authenticated;

drop trigger if exists guard_consultation_form on public.consultation_forms;
create trigger guard_consultation_form before insert or update or delete on public.consultation_forms
  for each row execute function public.guard_consultation_form();

drop policy if exists "consultation forms of own business" on public.consultation_forms;
drop policy if exists "consultation forms: read signed or own drafts" on public.consultation_forms;
drop policy if exists "consultation forms: members add" on public.consultation_forms;
drop policy if exists "consultation forms: author edits own draft" on public.consultation_forms;
drop policy if exists "consultation forms: author discards own draft" on public.consultation_forms;
create policy "consultation forms: read signed or own drafts" on public.consultation_forms for select to authenticated
  using ((business_id in (select public.current_business_ids()) and (status = 'signed' or created_by_user_id = auth.uid()))
         or (status = 'signed' and public.is_platform_admin()));
create policy "consultation forms: members add" on public.consultation_forms for insert to authenticated
  with check (business_id in (select public.current_business_ids()));
create policy "consultation forms: author edits own draft" on public.consultation_forms for update to authenticated
  using (business_id in (select public.current_business_ids()) and status = 'draft' and created_by_user_id = auth.uid())
  with check (business_id in (select public.current_business_ids()));
create policy "consultation forms: author discards own draft" on public.consultation_forms for delete to authenticated
  using (business_id in (select public.current_business_ids()) and status = 'draft' and created_by_user_id = auth.uid());

revoke all on table public.consultation_forms from anon;
revoke truncate, references, trigger on table public.consultation_forms from authenticated;
grant select, insert, update, delete on table public.consultation_forms to authenticated;

-- ── 3. Saving a draft ─────────────────────────────────────────────────────────
create or replace function public.save_consultation_draft(
  p_id uuid, p_business_id uuid, p_client_id uuid, p_consultation_date date, p_consultation_type text,
  p_provider_name text, p_recommended_products jsonb, p_data jsonb, p_base_revision integer)
returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_row public.consultation_forms;
  v_client_name text;
  v_type text := coalesce(nullif(btrim(p_consultation_type), ''), 'pharmacy');
  v_products jsonb := coalesce(p_recommended_products, '[]'::jsonb);
begin
  if auth.uid() is null then
    raise exception 'CONSULT_AUTH: sign in to save' using errcode = '42501';
  end if;
  if p_id is null or p_business_id is null or p_client_id is null then
    raise exception 'CONSULT_INVALID: a draft needs its id, business and patient' using errcode = '22023';
  end if;
  if p_data is null or jsonb_typeof(p_data) <> 'object' or jsonb_typeof(v_products) <> 'array' then
    raise exception 'CONSULT_INVALID: the consultation content is not in the expected shape' using errcode = '22023';
  end if;
  if octet_length(p_data::text) + octet_length(v_products::text) > 2000000 then
    raise exception 'CONSULT_TOO_LARGE: the consultation is too large to save (limit 2 MB)' using errcode = '54000';
  end if;
  select c.full_name into v_client_name from public.clients c
   where c.id = p_client_id and c.business_id = p_business_id and c.merged_into_client_id is null;
  if not found then
    raise exception 'CONSULT_CLIENT: that patient was not found in this business' using errcode = 'P0002';
  end if;

  select * into v_row from public.consultation_forms where id = p_id;
  if not found then
    begin
      insert into public.consultation_forms (id, business_id, client_id, client_name, consultation_date,
        consultation_type, provider_name, recommended_products, data, status)
      values (p_id, p_business_id, p_client_id, coalesce(v_client_name, ''), coalesce(p_consultation_date, current_date),
        v_type, coalesce(p_provider_name, ''), v_products, p_data, 'draft')
      returning * into v_row;
    exception when unique_violation then
      -- The id exists but is not visible to the caller: someone else's draft, or another business's record.
      raise exception 'CONSULT_NOT_FOUND: that consultation draft was not found' using errcode = 'P0002';
    end;
    return jsonb_build_object('id', v_row.id, 'revision', v_row.revision, 'status', v_row.status,
                              'updated_at', v_row.updated_at, 'created', true);
  end if;

  if v_row.business_id <> p_business_id or (v_row.status = 'draft' and v_row.created_by_user_id is distinct from auth.uid()) then
    raise exception 'CONSULT_NOT_FOUND: that consultation draft was not found' using errcode = 'P0002';
  end if;
  if v_row.status <> 'draft' then
    raise exception 'CONSULT_SIGNED: this consultation has already been completed and signed' using errcode = '55000';
  end if;
  if p_base_revision is not null and v_row.revision <> p_base_revision then
    -- A replay of a save that already landed (its answer was lost) is not a conflict.
    if v_row.data = p_data and v_row.client_id = p_client_id and v_row.recommended_products = v_products
       and v_row.consultation_date = coalesce(p_consultation_date, v_row.consultation_date)
       and v_row.consultation_type = v_type and v_row.provider_name = coalesce(p_provider_name, '') then
      return jsonb_build_object('id', v_row.id, 'revision', v_row.revision, 'status', v_row.status,
                                'updated_at', v_row.updated_at, 'created', false);
    end if;
    raise exception 'DRAFT_CONFLICT: this draft was changed elsewhere since you opened it (revision %)', v_row.revision
      using errcode = '55000';
  end if;

  update public.consultation_forms set
    client_id = p_client_id, client_name = coalesce(v_client_name, ''),
    consultation_date = coalesce(p_consultation_date, consultation_date), consultation_type = v_type,
    provider_name = coalesce(p_provider_name, ''), recommended_products = v_products, data = p_data
  where id = p_id
  returning * into v_row;
  return jsonb_build_object('id', v_row.id, 'revision', v_row.revision, 'status', v_row.status,
                            'updated_at', v_row.updated_at, 'created', false);
end $$;
revoke all on function public.save_consultation_draft(uuid, uuid, uuid, date, text, text, jsonb, jsonb, integer) from public, anon;
grant execute on function public.save_consultation_draft(uuid, uuid, uuid, date, text, text, jsonb, jsonb, integer) to authenticated;

-- ── 4. Signing: the consultation becomes part of the clinical record ──────────
-- Copies the baseline the pharmacist reviewed into the patient's profile: only fields the consultation filled in.
-- A recorded allergy is never erased automatically: "no known allergies" is set only when none is recorded.
create or replace function public.pharmacy_profile_apply_consultation(p_business_id uuid, p_client_id uuid, p_data jsonb)
returns public.pharmacy_patient_profiles language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v public.pharmacy_patient_profiles;
  v_conditions text[];
  v_nka boolean := coalesce(p_data #>> '{allergies,none_on_file}', 'false') = 'true';
  v_drug text := coalesce(btrim(p_data #>> '{allergies,drug_allergies}'), '');
  v_food text := coalesce(btrim(p_data #>> '{allergies,food_allergies}'), '');
  v_other text := coalesce(btrim(p_data #>> '{allergies,other_allergies}'), '');
begin
  v := public.pharmacy_profile_ensure(p_business_id, p_client_id);
  if jsonb_typeof(p_data #> '{medical_history,selected}') = 'array' then
    select coalesce(array_agg(btrim(x)), '{}') into v_conditions
      from jsonb_array_elements_text(p_data #> '{medical_history,selected}') x where btrim(x) <> '';
  end if;
  if v_nka then
    v_drug := ''; v_food := ''; v_other := '';
  end if;
  update public.pharmacy_patient_profiles p set
    blood_group = coalesce(nullif(btrim(p_data #>> '{client_info,blood_group}'), ''), p.blood_group),
    medical_conditions = case when cardinality(v_conditions) > 0 then v_conditions else p.medical_conditions end,
    medical_other = coalesce(nullif(btrim(p_data #>> '{medical_history,other}'), ''), p.medical_other),
    surgical_history = coalesce(nullif(btrim(p_data #>> '{medical_history,surgical}'), ''), p.surgical_history),
    drug_allergies = coalesce(nullif(v_drug, ''), p.drug_allergies),
    food_allergies = coalesce(nullif(v_food, ''), p.food_allergies),
    other_allergies = coalesce(nullif(v_other, ''), p.other_allergies),
    no_known_allergies = case
      when v_drug <> '' or v_food <> '' or v_other <> '' then false
      when v_nka and p.drug_allergies = '' and p.food_allergies = '' and p.other_allergies = '' then true
      else p.no_known_allergies end,
    updated_at = now(), updated_by_user_id = auth.uid(), updated_by_name = coalesce(public.consultation_actor_name(p_business_id), '')
  where p.client_id = p_client_id
  returning * into v;
  return v;
end $$;
revoke all on function public.pharmacy_profile_apply_consultation(uuid, uuid, jsonb) from public, anon, authenticated;

create or replace function public.sign_consultation_form(p_id uuid, p_revision integer, p_sale_id uuid default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_row public.consultation_forms;
  v_missing text[] := '{}';
  v_name text;
  v_profile public.pharmacy_patient_profiles;
  v_types jsonb;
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
  end if;
  if cardinality(v_missing) > 0 then
    raise exception 'CONSULT_INCOMPLETE: %', array_to_string(v_missing, ', ') using errcode = '23514';
  end if;
  if p_sale_id is not null and not exists (select 1 from public.sales s where s.id = p_sale_id and s.business_id = v_row.business_id) then
    raise exception 'CONSULT_SALE: that sale was not found in this business' using errcode = 'P0002';
  end if;

  v_name := coalesce(public.consultation_actor_name(v_row.business_id), '');
  update public.consultation_forms set
    status = 'signed', signed_at = now(), signed_by_user_id = auth.uid(), signed_by_name = v_name,
    sale_id = coalesce(p_sale_id, sale_id), revision = revision + 1, updated_at = now()
  where id = p_id
  returning * into v_row;

  if v_row.consultation_type = 'pharmacy' then
    v_profile := public.pharmacy_profile_apply_consultation(v_row.business_id, v_row.client_id, v_row.data);
  end if;

  insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  values (auth.uid(), case when public.is_business_owner(v_row.business_id) then 'owner' else 'staff' end, v_row.business_id,
          'consultation.signed', 'consultation_form', v_row.id,
          jsonb_build_object('client_id', v_row.client_id, 'type', v_row.consultation_type, 'sale_id', v_row.sale_id));

  return jsonb_build_object('id', v_row.id, 'status', v_row.status, 'revision', v_row.revision,
    'signed_at', v_row.signed_at, 'signed_by_name', v_row.signed_by_name, 'sale_id', v_row.sale_id,
    'patient_no', v_profile.patient_no);
end $$;
revoke all on function public.sign_consultation_form(uuid, integer, uuid) from public, anon;
grant execute on function public.sign_consultation_form(uuid, integer, uuid) to authenticated, service_role;

-- ── 5. Amendments to a signed consultation ────────────────────────────────────
create table if not exists public.consultation_form_amendments (
  id uuid primary key default gen_random_uuid(),
  consultation_id uuid not null references public.consultation_forms(id),
  business_id uuid not null references public.businesses(id),
  kind text not null,
  body text not null,
  reason text not null default '',
  author_user_id uuid,
  author_name text not null default '',
  created_at timestamptz not null default now(),
  constraint consultation_form_amendments_kind check (kind in ('addendum', 'correction')),
  constraint consultation_form_amendments_body check (length(btrim(body)) > 0),
  constraint consultation_form_amendments_reason check (kind <> 'correction' or length(btrim(reason)) > 0)
);
create index if not exists consultation_form_amendments_consultation_idx
  on public.consultation_form_amendments (consultation_id, created_at);

alter table public.consultation_form_amendments enable row level security;
drop policy if exists "consultation amendments of own business" on public.consultation_form_amendments;
create policy "consultation amendments of own business" on public.consultation_form_amendments
  for select to authenticated
  using (business_id in (select public.current_business_ids()) or public.is_platform_admin());
revoke all on table public.consultation_form_amendments from anon, authenticated;
grant select on table public.consultation_form_amendments to authenticated;

create or replace function public.guard_consultation_form_amendment()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  raise exception 'AMENDMENT_FIXED: amendments are part of the clinical record and cannot be changed or deleted' using errcode = '55000';
end $$;
revoke all on function public.guard_consultation_form_amendment() from public, anon, authenticated;
drop trigger if exists guard_consultation_form_amendment on public.consultation_form_amendments;
create trigger guard_consultation_form_amendment before update or delete on public.consultation_form_amendments
  for each row execute function public.guard_consultation_form_amendment();

create or replace function public.amend_consultation_form(p_id uuid, p_kind text, p_body text, p_reason text default '')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_row public.consultation_forms;
  v_amendment public.consultation_form_amendments;
begin
  if auth.uid() is null then
    raise exception 'CONSULT_AUTH: sign in first' using errcode = '42501';
  end if;
  select * into v_row from public.consultation_forms where id = p_id;
  if not found or v_row.business_id not in (select public.current_business_ids())
     or (v_row.status = 'draft' and v_row.created_by_user_id is distinct from auth.uid()) then
    raise exception 'CONSULT_NOT_FOUND: that consultation was not found' using errcode = 'P0002';
  end if;
  if v_row.status <> 'signed' then
    raise exception 'CONSULT_NOT_SIGNED: a draft is edited directly; amendments are for completed consultations' using errcode = '55000';
  end if;
  if coalesce(p_kind, '') not in ('addendum', 'correction') then
    raise exception 'CONSULT_INVALID: an amendment is an addendum or a correction' using errcode = '22023';
  end if;
  if coalesce(btrim(p_body), '') = '' then
    raise exception 'CONSULT_INVALID: write the amendment' using errcode = '22023';
  end if;
  if p_kind = 'correction' and coalesce(btrim(p_reason), '') = '' then
    raise exception 'CONSULT_REASON: a correction needs a reason' using errcode = '22023';
  end if;
  insert into public.consultation_form_amendments (consultation_id, business_id, kind, body, reason, author_user_id, author_name)
  values (v_row.id, v_row.business_id, p_kind, btrim(p_body), coalesce(btrim(p_reason), ''), auth.uid(),
          coalesce(public.consultation_actor_name(v_row.business_id), ''))
  returning * into v_amendment;
  insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  values (auth.uid(), case when public.is_business_owner(v_row.business_id) then 'owner' else 'staff' end, v_row.business_id,
          'consultation.amended', 'consultation_form', v_row.id,
          jsonb_build_object('amendment_id', v_amendment.id, 'kind', p_kind));
  return to_jsonb(v_amendment);
end $$;
revoke all on function public.amend_consultation_form(uuid, text, text, text) from public, anon;
grant execute on function public.amend_consultation_form(uuid, text, text, text) to authenticated, service_role;

-- ── 6. delete_clients keeps patients with a clinical profile ──────────────────
-- The live text (md5 86241a5597efb82c2c7d13e576b73ebc, carehub_20270209) with one added reason, 'clinical'.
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
case when exists (select 1 from public.pharmacy_patient_profiles x where x.client_id = c.id) then 'clinical' end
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

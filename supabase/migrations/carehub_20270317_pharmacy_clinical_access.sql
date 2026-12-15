-- =============================================================================================
-- carehub_20270317_pharmacy_clinical_access  (CODE_AUDIT A106)
--
-- At a pharmacy every member of the business, cashiers included, could read every patient's clinical record through the
-- API (consultations, clinical profile, vitals, follow-ups, treatments, medications, chronic care) and call the clinical
-- write functions, although the Clinical Care screen is shown only to some roles. Read from the live catalog 2026-12-15:
-- 18 tables read by business membership (16 pharmacy_* tables, consultation_forms and its amendments) and 14 functions
-- that check membership.
--
-- Owner decision (2026-12-15): the database enforces what the Clinical Care menu already shows. A pharmacy member reads
-- and writes clinical records when they are
--   * the owner (is_business_owner, which includes the owner of a parent business and a staff member with role 'Owner'), or
--   * an active staff member whose role's menu includes Clinical Care (module id 'consultation'), resolved as the app
--     resolves it (lib/permissions.js getPerms): role 'Owner' always; a custom role (roles row of that name) by its
--     permissions.nav; otherwise the preset of that name (Manager, Pharmacist, Therapist and Doctor include it, every
--     other preset and the default do not).
-- Other business types keep the rule they had (membership): skincare consultations, the only other consultation_forms
-- rows, are not changed. Platform admin reads signed consultations and amendments as before.
--
-- This migration:
--   1. adds pharmacy_clinical_access(business) (callable by signed-in users, so the app can ask);
--   2. replaces membership with it in the read policies of the 16 pharmacy_* tables and consultation_form_amendments,
--      and in the four consultation_forms policies (read, add, edit own draft, discard own draft);
--   3. replaces membership with it in the 14 functions that check it (5 shared helpers and 9 functions that check inline),
--      by rewriting that one condition in the live body; the migration stops if a function does not contain it;
--   4. adds consultation_recommended_product_ids(client): the product ids recommended on a client's latest signed
--      consultation, for any member, so the till still tags a sale line 'recommended' without reading the record.
--
-- Live at writing: 19 active pharmacy staff; 6 keep access (custom roles with Clinical Care, a preset Manager) and 13 lose
-- it, none of whom can open Clinical Care today. Owners are unaffected.
-- STATUS: applied live 2026-12-15 (owner's go-ahead). Rolled-back check passed: owner, preset Pharmacist and a custom role with
-- Clinical Care read and write; Cashier, a custom role without it, an inactive pharmacist and another business are refused;
-- every member still gets the recommended product ids; anon denied; nothing kept. Pharmacy-Clinical-Care.md section 13.
-- =============================================================================================

-- 1. ---------------------------------------------------------------------------------------------------------------------------
create or replace function public.pharmacy_clinical_access(p_business_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    auth.uid() is not null
    and p_business_id in (select public.current_business_ids())
    and (
      (select b.business_type from public.businesses b where b.id = p_business_id) is distinct from 'pharmacy'
      or public.is_business_owner(p_business_id)
      or exists (
        select 1
          from public.staff s
          left join public.roles r on r.business_id = s.business_id and r.name = s.role
         where s.business_id = p_business_id
           and s.status = 'active'
           and lower(s.email) = lower(btrim(auth.email()))
           and case
                 when s.role = 'Owner' then true
                 when r.id is null then s.role in ('Manager', 'Pharmacist', 'Therapist', 'Doctor')
                 else jsonb_typeof(r.permissions -> 'nav') = 'array' and (r.permissions -> 'nav') ? 'consultation'
               end)
    ),
    false)
$$;
revoke all on function public.pharmacy_clinical_access(uuid) from public, anon;
grant execute on function public.pharmacy_clinical_access(uuid) to authenticated, service_role;
comment on function public.pharmacy_clinical_access(uuid) is
  'CODE_AUDIT A106: may the caller read and write clinical records of this business? At a pharmacy: the owner, or staff whose role menu includes Clinical Care (consultation); other business types: any member (carehub_20270317).';

-- 2. ---------------------------------------------------------------------------------------------------------------------------
do $$
declare
  t record;
begin
  for t in
    select c.relname as tbl, p.polname as pol
      from pg_class c join pg_policy p on p.polrelid = c.oid
     where c.relnamespace = 'public'::regnamespace
       and c.relname in ('pharmacy_patient_profiles', 'pharmacy_vital_sessions', 'pharmacy_vital_readings', 'pharmacy_follow_ups',
                         'pharmacy_treatment_programmes', 'pharmacy_treatment_programme_changes', 'pharmacy_treatment_sessions',
                         'pharmacy_treatment_session_notes', 'pharmacy_medications', 'pharmacy_medication_changes',
                         'pharmacy_medication_entries', 'pharmacy_medication_entry_notes', 'pharmacy_chronic_conditions',
                         'pharmacy_chronic_condition_changes', 'pharmacy_chronic_reviews', 'pharmacy_chronic_review_notes')
       and p.polcmd = 'r'
  loop
    execute format('drop policy %I on public.%I', t.pol, t.tbl);
  end loop;
end $$;

do $$
declare
  v_tbl text;
  v_n integer := 0;
begin
  foreach v_tbl in array array['pharmacy_patient_profiles', 'pharmacy_vital_sessions', 'pharmacy_vital_readings', 'pharmacy_follow_ups',
                               'pharmacy_treatment_programmes', 'pharmacy_treatment_programme_changes', 'pharmacy_treatment_sessions',
                               'pharmacy_treatment_session_notes', 'pharmacy_medications', 'pharmacy_medication_changes',
                               'pharmacy_medication_entries', 'pharmacy_medication_entry_notes', 'pharmacy_chronic_conditions',
                               'pharmacy_chronic_condition_changes', 'pharmacy_chronic_reviews', 'pharmacy_chronic_review_notes']
  loop
    if to_regclass('public.' || v_tbl) is null then
      raise exception 'A106: table % is missing', v_tbl;
    end if;
    execute format('drop policy if exists %I on public.%I', v_tbl || ': clinical staff read', v_tbl);
    execute format('create policy %I on public.%I for select to authenticated using (public.pharmacy_clinical_access(business_id))',
                   v_tbl || ': clinical staff read', v_tbl);
    v_n := v_n + 1;
  end loop;
  if v_n <> 16 then
    raise exception 'A106: expected 16 pharmacy tables, did %', v_n;
  end if;
end $$;

drop policy if exists "consultation amendments of own business" on public.consultation_form_amendments;
drop policy if exists "consultation amendments: clinical staff read" on public.consultation_form_amendments;
create policy "consultation amendments: clinical staff read" on public.consultation_form_amendments for select to authenticated
  using (public.pharmacy_clinical_access(business_id) or public.is_platform_admin());

drop policy if exists "consultation forms: read signed or own drafts" on public.consultation_forms;
create policy "consultation forms: read signed or own drafts" on public.consultation_forms for select to authenticated
  using ((public.pharmacy_clinical_access(business_id) and (status = 'signed' or created_by_user_id = auth.uid()))
         or (status = 'signed' and public.is_platform_admin()));

drop policy if exists "consultation forms: members add" on public.consultation_forms;
drop policy if exists "consultation forms: clinical staff add" on public.consultation_forms;
create policy "consultation forms: clinical staff add" on public.consultation_forms for insert to authenticated
  with check (public.pharmacy_clinical_access(business_id));

drop policy if exists "consultation forms: author edits own draft" on public.consultation_forms;
create policy "consultation forms: author edits own draft" on public.consultation_forms for update to authenticated
  using (public.pharmacy_clinical_access(business_id) and status = 'draft' and created_by_user_id = auth.uid())
  with check (public.pharmacy_clinical_access(business_id));

drop policy if exists "consultation forms: author discards own draft" on public.consultation_forms;
create policy "consultation forms: author discards own draft" on public.consultation_forms for delete to authenticated
  using (public.pharmacy_clinical_access(business_id) and status = 'draft' and created_by_user_id = auth.uid());

-- 3. ---------------------------------------------------------------------------------------------------------------------------
-- Each function below checks membership with "<row>.business_id [not] in (select public.current_business_ids())". Only that
-- condition changes; the rest of each live body, and its grants, stay as they are. Re-running finds the condition already
-- replaced and leaves the function alone.
do $$
declare
  f record;
  v_def text;
  v_new text;
  v_seen integer := 0;
begin
  for f in
    select p.oid, p.proname
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('pharmacy_clinical_member_client', 'pharmacy_chronic_for_update', 'pharmacy_follow_up_for_update',
                         'pharmacy_medication_for_update', 'pharmacy_treatment_for_update',
                         'add_chronic_review_note', 'add_medication_entry_note', 'add_treatment_session_note', 'amend_consultation_form',
                         'close_medication_entry', 'record_treatment_session', 'sign_consultation_form',
                         'update_pharmacy_patient_profile', 'void_vital_reading')
  loop
    v_seen := v_seen + 1;
    v_def := pg_get_functiondef(f.oid);
    v_new := regexp_replace(v_def, '([a-z_]+)\.business_id not in \(select public\.current_business_ids\(\)\)',
                            'not public.pharmacy_clinical_access(\1.business_id)', 'g');
    v_new := regexp_replace(v_new, '([a-z_]+)\.business_id in \(select public\.current_business_ids\(\)\)',
                            'public.pharmacy_clinical_access(\1.business_id)', 'g');
    if v_new = v_def then
      if position('pharmacy_clinical_access(' in v_def) > 0 then
        continue;
      end if;
      raise exception 'A106: % has no membership check to replace', f.proname;
    end if;
    if position('current_business_ids' in v_new) > 0 then
      raise exception 'A106: % still checks membership after the rewrite', f.proname;
    end if;
    execute v_new;
  end loop;
  if v_seen <> 14 then
    raise exception 'A106: expected 14 clinical functions, found %', v_seen;
  end if;
end $$;

-- 4. ---------------------------------------------------------------------------------------------------------------------------
-- The till tags a sale line 'recommended' when it was recommended on the client's latest signed consultation. A cashier no
-- longer reads the record, so this returns the product ids only (no clinical text), for any member of the client's business.
create or replace function public.consultation_recommended_product_ids(p_client_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce((
    select coalesce(jsonb_agg(item -> 'id') filter (where item ? 'id'), '[]'::jsonb)
      from (
        select cf.recommended_products
          from public.consultation_forms cf
         where auth.uid() is not null
           and cf.client_id = p_client_id
           and cf.status = 'signed'
           and cf.business_id in (select public.current_business_ids())
         order by cf.consultation_date desc, cf.created_at desc
         limit 1
      ) latest
      cross join lateral jsonb_array_elements(case when jsonb_typeof(latest.recommended_products) = 'array'
                                                   then latest.recommended_products else '[]'::jsonb end) item
  ), '[]'::jsonb)
$$;
revoke all on function public.consultation_recommended_product_ids(uuid) from public, anon;
grant execute on function public.consultation_recommended_product_ids(uuid) to authenticated, service_role;
comment on function public.consultation_recommended_product_ids(uuid) is
  'Product ids recommended on the client''s latest signed consultation, for any member of the client''s business; no clinical text (CODE_AUDIT A106, carehub_20270317).';

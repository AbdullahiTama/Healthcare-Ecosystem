-- =============================================================================================
-- carehub_20270433_clinical_access_other_healthcare
--
-- WHY: "Other Healthcare" businesses now open Clinical Care (lib/permissions.js, CLINICAL_CARE_TYPES). Until this
-- migration pharmacy_clinical_access() lets ANY member of a business that is not a pharmacy read and write clinical
-- records, so a cashier hidden from Clinical Care in the menu could still read them through the API.
--
-- WHAT: replaces the one type test in pharmacy_clinical_access(business): 'other' follows the pharmacy rule (the owner,
-- or active staff whose role menu includes `consultation`). Pharmacies and every remaining type keep the rule they had.
--
-- SECURITY: narrows access only. Same signature, SECURITY DEFINER, pinned search_path, same grants.
-- DATA: none changed. ROLLBACK: re-create the function from carehub_20270317.
-- STATUS: APPLIED to production 2026-12-27 (version 20261227100911) with the owner's approval. Before: the live function
-- was the carehub_20270317 one. After: md5(prosrc) 8c861f0bd99a177694c23157f52ed84b equals this file; anon cannot execute it.
-- =============================================================================================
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
      coalesce((select b.business_type from public.businesses b where b.id = p_business_id), '') not in ('pharmacy', 'other')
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
  'May the caller read and write clinical records of this business? Pharmacies and Other Healthcare: the owner, or staff whose role menu includes Clinical Care (consultation); other business types: any member (carehub_20270317, carehub_20270433).';

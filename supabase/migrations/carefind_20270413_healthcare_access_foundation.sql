-- ─────────────────────────────────────────────────────────────────────────────
-- carefind_20270413_healthcare_access_foundation
-- CareFind healthcare access, Phases 1 and 2: a trustworthy data foundation for facilities, services, availability,
-- prices, location provenance, official registry records (Federal Health Facility Registry, HFR), insurance listings,
-- accessibility and verification records, plus one public discovery search.
-- Docs:  docs/carefind/HEALTHCARE_DISCOVERY_DATA_MODEL.md, docs/carefind/HFR_INTEGRATION.md
-- Tests: apps/carefind/src/test/healthcare-access/healthcareAccessFoundation.db.test.js (PGlite)
--
-- Status: APPLIED TO PRODUCTION 2026-12-20 with the owner's approval (Supabase migration version 20261220151040). Its
-- own verify block passed; the stored text matches this file apart from this status line and a trailing blank line.
-- Catalog, grants, a rolled-back role check and the security advisors were checked afterwards (CODE_AUDIT A158).
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHY
-- * A facility can offer one service and not another, but CareFind had no structured service list, no service-level
--   availability, no price shape other than one fixed amount, and nothing that recorded where a fact came from.
-- * The official national register of health facilities (HFR) must be usable for discovery without pretending that a
--   registry entry is a CareHub business, an operating facility, or a provider of any particular service.
--
-- WHAT (reuse first)
-- 1. healthcare_service_catalogue: discovery categories (not claims). business_services (existing, per-business) gains a
--    link to it, service-level availability with provenance and expiry, and a price shape (fixed, from, range,
--    assessment, contact, unavailable). Existing prices become "fixed"; existing services become "awaiting
--    confirmation" (a bookable service is not proof that it is currently available).
-- 2. businesses gains location provenance (source, verified at, accuracy). Existing valid coordinates are recorded as
--    provider supplied (they were typed by the business). Automated sources never overwrite better ones.
-- 3. registry_facilities: one row per official record, UNIQUE (source, external_id), so a re-import updates instead of
--    duplicating. It is never a businesses row; an authorised admin may link it to one (one registry record per business).
--    The raw payload is kept apart (registry_facility_payloads) and is not public.
--    registry_sync_runs (one running sync per source, enforced by a unique partial index, stale locks expire),
--    registry_sync_errors, registry_match_candidates (reviewable, never auto-merged) and registry_mapping_audit
--    (append-only).
-- 4. insurance_schemes (seeded with NHIA only; nothing else is invented) and facility_insurance_listings: a listing says
--    "listed in a network", never "your plan covers this service".
-- 5. facility_accessibility_features: provider-confirmed accessibility, missing information stays missing.
-- 6. facility_verifications: specific verification records with source and date (one verified attribute is not an
--    endorsement of the provider).
-- 7. Medicine stock freshness is NOT here: carefind_20270319_stock_freshness (CODE_AUDIT A147) already records it from
--    CareHub's stock movements and exposes carefind_products.stock_checked_at.
-- 8. search_care_facilities(): businesses and unlinked registry records in one ranked, paged, server-side search.
--
-- SECURITY
-- * Public (anon) reads go through views and one SECURITY DEFINER search that expose public columns only: no staff
--   identity, no raw registry payload, no admin ids, no evidence references.
-- * Registry, sync, matching, insurance and verification writes: service_role only (the CareFind admin API, which
--   checks the admin's permission first). No anon or authenticated write path is added to them.
-- * Service availability and prices stay writable by the business's own members (existing business_services RLS). The
--   trigger stamps who confirmed and when from the session, so a client cannot forge a confirmation date; members
--   cannot set "patient reported".
-- * businesses: patients read listings through the carefind_businesses view (CODE_AUDIT A154), not the table. The view
--   gains three columns at the end: lga (the facility's local government area, needed for the LGA filter; public
--   information for a public facility, and in the Federal registry anyway), coordinates_source and
--   coordinates_verified_at (where the map pin came from). No table grant is added. Everything else in the view is
--   unchanged (carefind_20270322, read 2026-12-20).
--
-- ROLLBACK (reverse order)
--   drop function healthcare_access_metrics, search_care_facilities, registry_* functions, service_availability_effective,
--     care_facility_category;
--   drop view carefind_facility_services, carefind_registry_facilities, carefind_facility_verifications;
--   recreate carefind_businesses as in carefind_20270322 (without the three appended columns);
--   drop tables facility_verifications, facility_accessibility_features, facility_insurance_listings, insurance_schemes,
--   registry_mapping_audit, registry_match_candidates, registry_sync_errors, registry_sync_runs,
--   registry_facility_payloads, registry_facilities, healthcare_service_catalogue (after dropping the business_services
--   columns that reference it); drop the new columns and triggers on business_services and businesses.
--
-- PROBE AFTER APPLYING (read only)
--   select count(*) from healthcare_service_catalogue;                         -- the seeded catalogue
--   select availability_status, price_type, count(*) from business_services group by 1, 2;  -- no 'provider_confirmed'
--   set role anon; select * from carefind_facility_services limit 1; select * from search_care_facilities(null) limit 1;
--   set role anon; select * from registry_facility_payloads;                   -- must fail (permission denied)
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1. Healthcare service catalogue ─────────────────────────────────────────────────────────────────────────────────
create table if not exists public.healthcare_service_catalogue (
  id          uuid primary key default gen_random_uuid(),
  slug        text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name        text not null check (char_length(btrim(name)) between 2 and 120),
  category    text not null check (category in ('general', 'maternal_newborn', 'diagnostics', 'specialist', 'pharmacy')),
  synonyms    text[] not null default '{}',
  -- Facility categories (care_facility_category) that are generally appropriate for the service. A discovery hint for
  -- ranking only: it never says that a particular facility offers the service.
  facility_categories text[] not null default '{}',
  sort_order  integer not null default 100,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now()
);

comment on table public.healthcare_service_catalogue is
  'Discovery categories for healthcare services. Not a claim that any facility provides a service (carefind_20270413).';

insert into public.healthcare_service_catalogue (slug, name, category, synonyms, facility_categories, sort_order) values
  ('general-outpatient', 'General outpatient consultation', 'general', array['gopd','outpatient','consultation','see a doctor','general practitioner','gp','doctor','clinic visit'], array['hospital','clinic','primary_health_centre'], 10),
  ('primary-healthcare', 'Primary healthcare', 'general', array['phc','primary health care','immunisation','immunization','vaccination','health centre'], array['primary_health_centre','clinic','hospital'], 11),
  ('emergency-department', 'Emergency department', 'general', array['emergency','accident and emergency','a&e','casualty','emergency room','er'], array['hospital'], 12),
  ('specialist-consultation', 'Specialist consultation', 'general', array['specialist','consultant'], array['hospital','clinic'], 13),
  ('follow-up-care', 'Follow-up care', 'general', array['follow up','follow-up','review visit'], array['hospital','clinic','primary_health_centre'], 14),
  ('blood-transfusion', 'Blood transfusion', 'general', array['blood bank','transfusion','blood donation'], array['hospital'], 15),
  ('antenatal-care', 'Antenatal care', 'maternal_newborn', array['antenatal','anc','pregnancy check','prenatal','ante-natal'], array['hospital','clinic','primary_health_centre'], 20),
  ('delivery-services', 'Delivery services', 'maternal_newborn', array['delivery','labour','labor','childbirth','give birth','maternity'], array['hospital','clinic','primary_health_centre'], 21),
  ('emergency-obstetric-care', 'Emergency obstetric care', 'maternal_newborn', array['emoc','obstetric emergency','emergency obstetric'], array['hospital'], 22),
  ('caesarean-section', 'Caesarean section', 'maternal_newborn', array['caesarean','cesarean','c-section','c section','cs operation'], array['hospital'], 23),
  ('postnatal-care', 'Postnatal care', 'maternal_newborn', array['postnatal','post-natal','postpartum'], array['hospital','clinic','primary_health_centre'], 24),
  ('neonatal-care', 'Neonatal care', 'maternal_newborn', array['neonatal','newborn','nicu','special care baby unit','scbu'], array['hospital'], 25),
  ('family-planning', 'Family planning', 'maternal_newborn', array['family planning','contraception','contraceptive','birth control'], array['hospital','clinic','primary_health_centre','pharmacy'], 26),
  ('laboratory-testing', 'Laboratory testing', 'diagnostics', array['lab','laboratory','lab test','blood test','test'], array['laboratory','hospital','clinic'], 30),
  ('full-blood-count', 'Full blood count', 'diagnostics', array['fbc','cbc','full blood count','complete blood count'], array['laboratory','hospital','clinic'], 31),
  ('blood-glucose', 'Blood glucose test', 'diagnostics', array['blood sugar','sugar test','glucose','fbs','rbs'], array['laboratory','hospital','clinic','pharmacy'], 32),
  ('malaria-test', 'Malaria test', 'diagnostics', array['malaria','mp test','malaria parasite','rdt','malaria rdt'], array['laboratory','hospital','clinic','pharmacy','primary_health_centre'], 33),
  ('urinalysis', 'Urinalysis', 'diagnostics', array['urine test','urinalysis','urine analysis'], array['laboratory','hospital','clinic'], 34),
  ('pregnancy-test', 'Pregnancy test', 'diagnostics', array['pregnancy test','hcg'], array['laboratory','hospital','clinic','pharmacy'], 35),
  ('ultrasound', 'Ultrasound', 'diagnostics', array['ultrasound','scan','sonography','usg','pelvic scan','obstetric scan'], array['imaging','hospital','clinic'], 36),
  ('x-ray', 'X-ray', 'diagnostics', array['x-ray','xray','x ray','radiograph'], array['imaging','hospital'], 37),
  ('ct-scan', 'CT scan', 'diagnostics', array['ct','ct scan','cat scan'], array['imaging','hospital'], 38),
  ('mri', 'MRI', 'diagnostics', array['mri','mri scan','magnetic resonance'], array['imaging','hospital'], 39),
  ('dental', 'Dental care', 'specialist', array['dentist','dental','teeth','tooth','toothache'], array['dental','hospital','clinic'], 40),
  ('eye-care', 'Eye care', 'specialist', array['eye','eye test','eye examination','optometrist','ophthalmologist','glasses'], array['eye','hospital','clinic'], 41),
  ('paediatrics', 'Paediatrics', 'specialist', array['paediatrician','pediatrician','paediatrics','pediatrics','child doctor','children'], array['hospital','clinic'], 42),
  ('cardiology', 'Cardiology', 'specialist', array['cardiologist','heart','cardiology'], array['hospital','clinic'], 43),
  ('dermatology', 'Dermatology', 'specialist', array['dermatologist','skin','dermatology'], array['hospital','clinic'], 44),
  ('mental-health', 'Mental health', 'specialist', array['mental health','psychiatrist','psychiatry','psychologist','counselling','counseling','depression','anxiety'], array['hospital','clinic'], 45),
  ('physiotherapy', 'Physiotherapy', 'specialist', array['physio','physiotherapy','physiotherapist','rehabilitation'], array['hospital','clinic'], 46),
  ('oncology', 'Oncology', 'specialist', array['oncologist','cancer','oncology'], array['hospital'], 47),
  ('hypertension-care', 'Hypertension care', 'specialist', array['hypertension','high blood pressure','blood pressure','bp check'], array['hospital','clinic','primary_health_centre','pharmacy'], 48),
  ('diabetes-care', 'Diabetes care', 'specialist', array['diabetes','diabetic','sugar disease'], array['hospital','clinic','primary_health_centre','pharmacy'], 49),
  ('asthma-care', 'Asthma care', 'specialist', array['asthma','inhaler','breathing problem'], array['hospital','clinic','primary_health_centre','pharmacy'], 50),
  ('prescription-dispensing', 'Prescription dispensing', 'pharmacy', array['prescription','dispensing','fill prescription'], array['pharmacy','hospital'], 60),
  ('otc-medicines', 'Over-the-counter medicines', 'pharmacy', array['otc','over the counter','drugs','medicine','medicines'], array['pharmacy'], 61),
  ('pharmacist-consultation', 'Pharmacist consultation', 'pharmacy', array['pharmacist','pharmacist advice','medication review'], array['pharmacy'], 62)
on conflict (slug) do nothing;

alter table public.healthcare_service_catalogue enable row level security;
drop policy if exists "service catalogue public read" on public.healthcare_service_catalogue;
create policy "service catalogue public read" on public.healthcare_service_catalogue for select using (is_active);
revoke all on public.healthcare_service_catalogue from public, anon, authenticated;
grant select on public.healthcare_service_catalogue to anon, authenticated;
grant all on public.healthcare_service_catalogue to service_role;

-- ── 2. Service-level availability and prices on business_services ───────────────────────────────────────────────────
alter table public.business_services
  add column if not exists catalogue_service_id      uuid references public.healthcare_service_catalogue(id) on delete set null,
  add column if not exists availability_status       text not null default 'awaiting_confirmation',
  add column if not exists availability_source       text,
  add column if not exists availability_confirmed_at timestamptz,
  add column if not exists availability_review_due_at timestamptz,
  add column if not exists availability_confirmed_by uuid,
  add column if not exists availability_note         text,
  add column if not exists price_type                text,
  add column if not exists price_min_kobo            bigint,
  add column if not exists price_max_kobo            bigint,
  add column if not exists price_conditions          text,
  add column if not exists price_currency            text not null default 'NGN',
  add column if not exists price_includes_all_components boolean not null default false,
  add column if not exists price_updated_at          timestamptz,
  add column if not exists price_source              text;

-- Backfill: an existing amount is a fixed price the business entered; no amount means "contact the provider".
update public.business_services
   set price_type = case when price_kobo is not null then 'fixed' else 'contact_provider' end,
       price_updated_at = case when price_kobo is not null then coalesce(updated_at, created_at) end,
       price_source = case when price_kobo is not null then 'provider' end
 where price_type is null;
alter table public.business_services alter column price_type set default 'contact_provider';
alter table public.business_services alter column price_type set not null;

do $c$
begin
  if not exists (select 1 from pg_constraint where conname = 'business_services_availability_status_check') then
    alter table public.business_services add constraint business_services_availability_status_check check (availability_status in
      ('provider_confirmed', 'temporarily_unavailable', 'not_offered', 'awaiting_confirmation', 'patient_reported'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'business_services_availability_source_check') then
    alter table public.business_services add constraint business_services_availability_source_check
      check (availability_source is null or availability_source in ('provider', 'platform_verified', 'patient_report'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'business_services_availability_note_check') then
    alter table public.business_services add constraint business_services_availability_note_check
      check (availability_note is null or char_length(availability_note) <= 500);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'business_services_price_type_check') then
    alter table public.business_services add constraint business_services_price_type_check check (price_type in
      ('fixed', 'starting_from', 'range', 'requires_assessment', 'contact_provider', 'unavailable'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'business_services_price_shape_check') then
    alter table public.business_services add constraint business_services_price_shape_check check (
      (price_min_kobo is null or price_min_kobo >= 0) and (price_max_kobo is null or price_max_kobo >= 0)
      and (price_type <> 'fixed' or price_kobo is not null)
      and (price_type <> 'starting_from' or price_min_kobo is not null)
      and (price_type <> 'range' or (price_min_kobo is not null and price_max_kobo is not null and price_min_kobo <= price_max_kobo)));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'business_services_price_currency_check') then
    alter table public.business_services add constraint business_services_price_currency_check check (price_currency ~ '^[A-Z]{3}$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'business_services_price_conditions_check') then
    alter table public.business_services add constraint business_services_price_conditions_check
      check (price_conditions is null or char_length(price_conditions) <= 500);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'business_services_price_source_check') then
    alter table public.business_services add constraint business_services_price_source_check
      check (price_source is null or price_source in ('provider', 'platform_verified'));
  end if;
end
$c$;

create index if not exists idx_business_services_catalogue on public.business_services (catalogue_service_id)
  where catalogue_service_id is not null;

-- How long a provider confirmation stands before it must be confirmed again.
create or replace function public.service_confirmation_period() returns interval
language sql immutable set search_path = public, pg_temp as $f$ select interval '90 days' $f$;

-- The availability a patient may be shown. A confirmation (or an "unavailable" mark) whose review date has passed is
-- no longer current; a missing status is never "confirmed".
create or replace function public.service_availability_effective(
  p_status text, p_confirmed_at timestamptz, p_review_due_at timestamptz, p_now timestamptz default now())
returns text language sql stable set search_path = public, pg_temp as $f$
  select case
    when p_status is null then 'awaiting_confirmation'
    when p_status in ('provider_confirmed', 'temporarily_unavailable')
         and (p_confirmed_at is null or p_review_due_at is null or p_review_due_at <= p_now) then 'confirmation_expired'
    else p_status
  end
$f$;

-- Provenance is stamped by the database, never taken from the client:
--   * a status change (or a re-confirmation, signalled by writing availability_confirmed_at) records now(), the
--     session's user and a review date (now() + 90 days unless a later, valid one is given);
--   * "awaiting confirmation" clears the confirmation;
--   * "patient reported" can be set only by a trusted server write (no signed-in user);
--   * a price change records now() and its source.
create or replace function public.business_services_stamp_provenance() returns trigger
language plpgsql set search_path = public, pg_temp as $f$
declare
  v_uid uuid := auth.uid();
  v_status_changed boolean := tg_op = 'INSERT' or new.availability_status is distinct from old.availability_status;
  v_reconfirm boolean := tg_op = 'UPDATE' and new.availability_confirmed_at is distinct from old.availability_confirmed_at;
begin
  if new.availability_status = 'patient_reported' and v_uid is not null and v_status_changed then
    raise exception 'A business cannot mark its own service as patient reported' using errcode = '42501';
  end if;

  if new.availability_status = 'awaiting_confirmation' then
    new.availability_confirmed_at := null;
    new.availability_confirmed_by := null;
    new.availability_review_due_at := null;
    if v_status_changed then new.availability_source := null; end if;
  elsif v_status_changed or v_reconfirm then
    new.availability_confirmed_at := now();
    new.availability_confirmed_by := v_uid;
    if v_uid is not null then
      new.availability_source := case when new.availability_status = 'patient_reported' then 'patient_report' else 'provider' end;
    else
      new.availability_source := coalesce(new.availability_source,
        case when new.availability_status = 'patient_reported' then 'patient_report' else 'platform_verified' end);
    end if;
    if new.availability_review_due_at is null or new.availability_review_due_at <= now()
       or new.availability_review_due_at > now() + public.service_confirmation_period() then
      new.availability_review_due_at := now() + public.service_confirmation_period();
    end if;
  elsif tg_op = 'UPDATE' then
    -- No confirmation happened: the stamps cannot be edited.
    new.availability_confirmed_at := old.availability_confirmed_at;
    new.availability_confirmed_by := old.availability_confirmed_by;
    new.availability_review_due_at := old.availability_review_due_at;
    new.availability_source := old.availability_source;
  end if;

  -- Writers that know only price_kobo (CareHub's service settings, the booking flow) keep working: while the writer
  -- leaves price_type as it was, a fixed or "contact the provider" price follows price_kobo, as the backfill above does.
  -- Without this, a price entered in CareHub would be hidden as "contact the provider", and clearing a fixed price
  -- there would fail the fixed-needs-a-price check. A starting-from or range price is never changed this way.
  if tg_op = 'INSERT' then
    if new.price_type = 'contact_provider' and new.price_kobo is not null then new.price_type := 'fixed'; end if;
  elsif new.price_type is not distinct from old.price_type and new.price_kobo is distinct from old.price_kobo
        and old.price_type in ('fixed', 'contact_provider') then
    new.price_type := case when new.price_kobo is null then 'contact_provider' else 'fixed' end;
  end if;

  if tg_op = 'INSERT' or row(new.price_type, new.price_kobo, new.price_min_kobo, new.price_max_kobo, new.price_conditions,
                            new.price_currency, new.price_includes_all_components)
                         is distinct from row(old.price_type, old.price_kobo, old.price_min_kobo, old.price_max_kobo,
                            old.price_conditions, old.price_currency, old.price_includes_all_components) then
    if new.price_type in ('fixed', 'starting_from', 'range') then
      new.price_updated_at := now();
      new.price_source := case when v_uid is not null then 'provider' else coalesce(new.price_source, 'platform_verified') end;
    else
      new.price_updated_at := case when new.price_type = 'contact_provider' then null else now() end;
      new.price_source := case when new.price_type = 'contact_provider' then null
                               when v_uid is not null then 'provider' else coalesce(new.price_source, 'platform_verified') end;
    end if;
  else
    new.price_updated_at := old.price_updated_at;
    new.price_source := old.price_source;
  end if;
  return new;
end
$f$;

drop trigger if exists business_services_stamp_provenance on public.business_services;
create trigger business_services_stamp_provenance before insert or update on public.business_services
  for each row execute function public.business_services_stamp_provenance();

-- ── 3. Location provenance on businesses ────────────────────────────────────────────────────────────────────────────
alter table public.businesses
  add column if not exists coordinates_source      text,
  add column if not exists coordinates_verified_at timestamptz,
  add column if not exists coordinates_accuracy_m  integer;

do $c$
begin
  if not exists (select 1 from pg_constraint where conname = 'businesses_coordinates_source_check') then
    alter table public.businesses add constraint businesses_coordinates_source_check check (coordinates_source is null
      or coordinates_source in ('verified_manual', 'provider_confirmed', 'hfr', 'google_geocode'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'businesses_coordinates_accuracy_check') then
    alter table public.businesses add constraint businesses_coordinates_accuracy_check
      check (coordinates_accuracy_m is null or coordinates_accuracy_m > 0);
  end if;
end
$c$;

-- Higher is more reliable.
create or replace function public.coordinate_source_rank(p_source text) returns integer
language sql immutable set search_path = public, pg_temp as $f$
  select case p_source when 'verified_manual' then 4 when 'provider_confirmed' then 3 when 'hfr' then 2
                       when 'google_geocode' then 1 else 0 end
$f$;

-- Runs after businesses_sync_coordinates (trigger names fire in alphabetical order), so it sees the final pair.
--   * no valid location: no source;
--   * a signed-in write (the business in CareHub Settings or registration) is provider-confirmed: the business is
--     accountable for its own location and may move;
--   * an automated write (no signed-in user: registry or geocoding) never replaces a more reliable location; the old
--     location is kept.
create or replace function public.businesses_tag_coordinate_source() returns trigger
language plpgsql set search_path = public, pg_temp as $f$
declare
  v_uid uuid := auth.uid();
  v_valid boolean := public.valid_coordinates(new.latitude, new.longitude);
  v_moved boolean := tg_op = 'INSERT' or row(new.latitude, new.longitude) is distinct from row(old.latitude, old.longitude);
begin
  if not v_valid then
    new.coordinates_source := null;
    new.coordinates_verified_at := null;
    new.coordinates_accuracy_m := null;
    return new;
  end if;
  if not v_moved and tg_op = 'UPDATE' then
    -- The location did not change. A signed-in user cannot relabel it (or date it); a trusted server write may
    -- (the backfill below, an admin's verified correction), and nothing is stamped for it.
    if v_uid is not null then
      new.coordinates_source := old.coordinates_source;
      new.coordinates_verified_at := old.coordinates_verified_at;
      new.coordinates_accuracy_m := old.coordinates_accuracy_m;
    end if;
    return new;
  end if;
  if v_uid is not null then
    new.coordinates_source := 'provider_confirmed';
    new.coordinates_verified_at := now();
    return new;
  end if;
  if tg_op = 'UPDATE' and v_moved and public.valid_coordinates(old.latitude, old.longitude)
     and public.coordinate_source_rank(new.coordinates_source) < public.coordinate_source_rank(old.coordinates_source) then
    new.latitude := old.latitude; new.longitude := old.longitude; new.lat := old.lat; new.lng := old.lng;
    new.coordinates_source := old.coordinates_source;
    new.coordinates_verified_at := old.coordinates_verified_at;
    new.coordinates_accuracy_m := old.coordinates_accuracy_m;
    return new;
  end if;
  new.coordinates_source := coalesce(new.coordinates_source, 'provider_confirmed');
  new.coordinates_verified_at := coalesce(new.coordinates_verified_at, now());
  return new;
end
$f$;

drop trigger if exists businesses_zz_coordinate_provenance on public.businesses;
create trigger businesses_zz_coordinate_provenance before insert or update on public.businesses
  for each row execute function public.businesses_tag_coordinate_source();

-- Existing valid locations were entered by the businesses themselves; when is unknown, so no date is invented.
update public.businesses set coordinates_source = 'provider_confirmed'
 where coordinates_source is null and public.valid_coordinates(latitude, longitude);

-- The public listing view (carefind_20270322, unchanged) with three columns appended. Keep its WHERE clause in step
-- with the public row policy, as that migration says.
create or replace view public.carefind_businesses
with (security_barrier = true)
as
  select id, name, business_type, address, city, state, location_label, phone, whatsapp, website, hours, maps_link,
    cover_url, logo_url, description, latitude, longitude, lat, lng, booking_enabled, booking_type, booking_slots,
    consultation_medium, online_consultation_fee, physical_consultation_fee, show_prices, show_price_on_carefind,
    shop_allow_pay_on_delivery, status, visible_on_carefind, created_at, updated_at,
    lga, coordinates_source, coordinates_verified_at
    from public.businesses
   where status = 'active'
     and visible_on_carefind = true
     and deleted_at is null;
revoke all on public.carefind_businesses from public, anon, authenticated;
grant select on public.carefind_businesses to anon, authenticated, service_role;

-- ── 4. Facility category (one vocabulary for businesses and registry records) ──────────────────────────────────────
create or replace function public.care_facility_category(p_type text) returns text
language sql immutable set search_path = public, pg_temp as $f$
  select case
    when p_type is null then 'other'
    when lower(p_type) ~ '(pharm|chemist|drug ?store|patent medicine)' then 'pharmacy'
    when lower(p_type) ~ '(primary health|phc|health cent|health post|dispensary|maternity cent)' then 'primary_health_centre'
    when lower(p_type) ~ '(lab|diagnostic)' then 'laboratory'
    when lower(p_type) ~ '(imaging|radiolog|x-?ray|scan|ultrasound)' then 'imaging'
    when lower(p_type) ~ '(dental|dentist)' then 'dental'
    when lower(p_type) ~ '(optic|optom|eye|ophthal)' then 'eye'
    when lower(p_type) ~ '(hospital|medical cent|teaching|specialist)' then 'hospital'
    when lower(p_type) ~ '(clinic|maternity|nursing home|medical)' then 'clinic'
    else 'other'
  end
$f$;

-- ── 5. Official registry records ────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.registry_facilities (
  id                  uuid primary key default gen_random_uuid(),
  source              text not null default 'hfr' check (source in ('hfr')),
  external_id         text not null check (char_length(btrim(external_id)) between 1 and 128),
  facility_code       text,
  name                text not null check (char_length(btrim(name)) between 1 and 300),
  facility_type       text,                          -- verbatim from the registry
  facility_category   text not null default 'other', -- care_facility_category(facility_type)
  ownership           text,                          -- verbatim from the registry
  ownership_category  text not null default 'unknown' check (ownership_category in ('public', 'private', 'unknown')),
  level_of_care       text,
  registry_status     text,                          -- verbatim; never shown as "operational"
  address             text,
  state               text,
  lga                 text,
  ward                text,
  city                text,
  latitude            double precision,
  longitude           double precision,
  coordinates_source  text check (coordinates_source is null or coordinates_source in ('hfr', 'verified_manual')),
  coordinates_verified_at timestamptz,
  phone               text,
  email               text,
  website             text,
  source_updated_at   timestamptz,
  payload_hash        text not null,
  first_seen_at       timestamptz not null default now(),
  last_synced_at      timestamptz not null default now(),
  last_changed_at     timestamptz not null default now(),
  listing_status      text not null default 'active' check (listing_status in ('active', 'missing_from_source')),
  business_id         uuid references public.businesses(id) on delete set null,
  linked_at           timestamptz,
  linked_by_admin_id  uuid,
  constraint registry_facilities_source_external_key unique (source, external_id),
  constraint registry_facilities_coordinates_pair check ((latitude is null) = (longitude is null)),
  constraint registry_facilities_coordinates_valid check (latitude is null or public.valid_coordinates(latitude, longitude)),
  constraint registry_facilities_link_stamped check (business_id is null or linked_at is not null)
);

create unique index if not exists registry_facilities_business_once on public.registry_facilities (business_id)
  where business_id is not null;
create index if not exists idx_registry_facilities_state_lga on public.registry_facilities (lower(state), lower(lga));
create index if not exists idx_registry_facilities_category on public.registry_facilities (facility_category);
create index if not exists idx_registry_facilities_name on public.registry_facilities (lower(name));
create index if not exists idx_registry_facilities_coords on public.registry_facilities (latitude, longitude)
  where latitude is not null;

comment on table public.registry_facilities is
  'Official health facility registry records (HFR). Registry presence only: not a CareHub business, not proof of operation or of any service (carefind_20270413).';

create table if not exists public.registry_facility_payloads (
  registry_facility_id uuid primary key references public.registry_facilities(id) on delete cascade,
  payload              jsonb not null,
  fetched_at           timestamptz not null default now()
);

create table if not exists public.registry_sync_runs (
  id                    uuid primary key default gen_random_uuid(),
  source                text not null default 'hfr' check (source in ('hfr')),
  status                text not null default 'running'
                        check (status in ('running', 'succeeded', 'partial', 'failed', 'not_configured')),
  trigger               text not null check (trigger in ('admin', 'cron')),
  triggered_by_admin_id uuid,
  started_at            timestamptz not null default now(),
  heartbeat_at          timestamptz not null default now(),
  finished_at           timestamptz,
  pages_fetched         integer not null default 0,
  records_seen          integer not null default 0,
  inserted              integer not null default 0,
  updated               integer not null default 0,
  unchanged             integer not null default 0,
  rejected              integer not null default 0,
  complete              boolean not null default false, -- every page was read (only then may records be marked missing)
  error                 text check (error is null or char_length(error) <= 2000),
  resume_from           text,    -- last page fully stored; cleared when the run cannot safely be continued
  -- A pass is one read of the whole registry, possibly over several runs (each limited by the function's time).
  -- pass_started_at is when the pass's first run started; resumed_from is where a continuing run picked up.
  pass_started_at       timestamptz not null default now(),
  resumed_from          text
);
-- One running sync per source: a second start fails on this index instead of overlapping.
create unique index if not exists registry_sync_one_running on public.registry_sync_runs (source) where status = 'running';
create index if not exists idx_registry_sync_runs_started on public.registry_sync_runs (source, started_at desc);

create table if not exists public.registry_sync_errors (
  id           bigserial primary key,
  run_id       uuid not null references public.registry_sync_runs(id) on delete cascade,
  stage        text not null check (stage in ('fetch', 'validate', 'store')),
  external_id  text,
  page         text,
  message      text not null check (char_length(message) <= 1000),
  created_at   timestamptz not null default now()
);
create index if not exists idx_registry_sync_errors_run on public.registry_sync_errors (run_id);

create table if not exists public.registry_match_candidates (
  id                    uuid primary key default gen_random_uuid(),
  registry_facility_id  uuid not null references public.registry_facilities(id) on delete cascade,
  business_id           uuid not null references public.businesses(id) on delete cascade,
  score                 numeric(4, 3) not null check (score >= 0 and score <= 1),
  reasons               text[] not null default '{}',
  status                text not null default 'pending' check (status in ('pending', 'linked', 'rejected')),
  reviewed_by_admin_id  uuid,
  reviewed_at           timestamptz,
  note                  text check (note is null or char_length(note) <= 500),
  created_at            timestamptz not null default now(),
  constraint registry_match_candidates_pair_key unique (registry_facility_id, business_id)
);
create index if not exists idx_registry_match_candidates_pending on public.registry_match_candidates (created_at)
  where status = 'pending';

create table if not exists public.registry_mapping_audit (
  id                    bigserial primary key,
  registry_facility_id  uuid,
  business_id           uuid,
  action                text not null check (action in ('link', 'unlink', 'reject_candidate', 'correct_coordinates')),
  admin_id              uuid not null,
  note                  text,
  before                jsonb,
  after                 jsonb,
  created_at            timestamptz not null default now()
);

create or replace function public.registry_mapping_audit_append_only() returns trigger
language plpgsql set search_path = public, pg_temp as $f$
begin
  raise exception 'registry_mapping_audit is append-only' using errcode = '42501';
end
$f$;
drop trigger if exists registry_mapping_audit_append_only on public.registry_mapping_audit;
create trigger registry_mapping_audit_append_only before update or delete on public.registry_mapping_audit
  for each row execute function public.registry_mapping_audit_append_only();

-- Writes to the registry tables: service_role only.
alter table public.registry_facilities enable row level security;
alter table public.registry_facility_payloads enable row level security;
alter table public.registry_sync_runs enable row level security;
alter table public.registry_sync_errors enable row level security;
alter table public.registry_match_candidates enable row level security;
alter table public.registry_mapping_audit enable row level security;
revoke all on public.registry_facilities, public.registry_facility_payloads, public.registry_sync_runs,
  public.registry_sync_errors, public.registry_match_candidates, public.registry_mapping_audit from public, anon, authenticated;
grant all on public.registry_facilities, public.registry_facility_payloads, public.registry_sync_runs,
  public.registry_sync_errors, public.registry_match_candidates, public.registry_mapping_audit to service_role;
grant usage on sequence public.registry_sync_errors_id_seq, public.registry_mapping_audit_id_seq to service_role;

-- Public view: what CareFind may show about a registry record.
create or replace view public.carefind_registry_facilities as
select r.id, r.source, r.external_id, r.facility_code, r.name, r.facility_type, r.facility_category, r.ownership,
       r.ownership_category, r.level_of_care, r.address, r.state, r.lga, r.ward, r.city, r.latitude, r.longitude,
       r.coordinates_source, r.phone, r.email, r.website, r.last_synced_at, r.source_updated_at, r.business_id
  from public.registry_facilities r
 where r.listing_status = 'active';
revoke all on public.carefind_registry_facilities from public, anon, authenticated;
grant select on public.carefind_registry_facilities to anon, authenticated, service_role;

-- ── 5a. Sync bookkeeping functions (service_role only) ──────────────────────────────────────────────────────────────
-- Starts a run. A run whose heartbeat is older than 15 minutes is treated as dead (the function timed out) and closed
-- as failed first, so a crash cannot block syncing for ever. A live run makes this raise 'sync_already_running'.
create or replace function public.registry_begin_sync(p_source text, p_trigger text, p_admin_id uuid default null,
  p_resume boolean default false)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_id uuid;
  v_prev registry_sync_runs%rowtype;
begin
  update registry_sync_runs set status = 'failed', finished_at = now(), resume_from = null,
         error = coalesce(error || ' ', '') || 'Stopped without finishing (no progress for 15 minutes).'
   where source = p_source and status = 'running' and heartbeat_at < now() - interval '15 minutes';
  -- Continue only from the latest finished run, and only if it stopped cleanly part-way (resume_from kept).
  if p_resume then
    select * into v_prev from registry_sync_runs
     where source = p_source and status in ('succeeded', 'partial', 'failed')
     order by started_at desc limit 1;
    if not found or v_prev.status <> 'partial' or v_prev.resume_from is null then
      raise exception 'nothing_to_resume' using errcode = 'P0001', hint = 'Start a full sync instead.';
    end if;
  end if;
  begin
    insert into registry_sync_runs (source, trigger, triggered_by_admin_id, pass_started_at, resumed_from)
    values (p_source, p_trigger, p_admin_id,
            case when p_resume then v_prev.pass_started_at else now() end,
            case when p_resume then v_prev.resume_from end)
    returning id into v_id;
  exception when unique_violation then
    raise exception 'sync_already_running' using errcode = 'P0001', hint = 'Another registry sync is in progress.';
  end;
  return v_id;
end
$f$;

-- Records a run that could not start because the integration is not configured (no request was made).
create or replace function public.registry_record_unconfigured(p_source text, p_trigger text, p_admin_id uuid, p_reason text)
returns uuid language sql security definer set search_path = public, pg_temp as $f$
  insert into registry_sync_runs (source, status, trigger, triggered_by_admin_id, finished_at, error)
  values (p_source, 'not_configured', p_trigger, p_admin_id, now(), left(p_reason, 2000))
  returning id
$f$;

-- Applies one page of normalised records in one transaction. Each element of p_rows:
--   { external_id, facility_code, name, facility_type, ownership, ownership_category, level_of_care, registry_status,
--     address, state, lga, ward, city, latitude, longitude, phone, email, website, source_updated_at, payload_hash,
--     payload }
-- Insert when new; update when payload_hash differs; otherwise only last_synced_at moves. Never touches business_id or
-- a verified manual location correction. Returns { inserted, updated, unchanged }.
create or replace function public.registry_apply_page(p_run_id uuid, p_source text, p_rows jsonb, p_page text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  r jsonb;
  v_existing registry_facilities%rowtype;
  v_id uuid;
  v_ins int := 0; v_upd int := 0; v_same int := 0;
  v_lat double precision; v_lng double precision;
begin
  if not exists (select 1 from registry_sync_runs where id = p_run_id and status = 'running' and source = p_source) then
    raise exception 'registry run % is not running', p_run_id using errcode = 'P0001';
  end if;
  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    v_lat := nullif(r->>'latitude', '')::double precision;
    v_lng := nullif(r->>'longitude', '')::double precision;
    if not public.valid_coordinates(v_lat, v_lng) then v_lat := null; v_lng := null; end if;

    select * into v_existing from registry_facilities where source = p_source and external_id = r->>'external_id' for update;
    if not found then
      insert into registry_facilities (source, external_id, facility_code, name, facility_type, facility_category, ownership,
        ownership_category, level_of_care, registry_status, address, state, lga, ward, city, latitude, longitude,
        coordinates_source, phone, email, website, source_updated_at, payload_hash)
      values (p_source, r->>'external_id', r->>'facility_code', r->>'name', r->>'facility_type',
        public.care_facility_category(r->>'facility_type'), r->>'ownership', coalesce(r->>'ownership_category', 'unknown'),
        r->>'level_of_care', r->>'registry_status', r->>'address', r->>'state', r->>'lga', r->>'ward', r->>'city',
        v_lat, v_lng, case when v_lat is not null then 'hfr' end, r->>'phone', r->>'email', r->>'website',
        nullif(r->>'source_updated_at', '')::timestamptz, r->>'payload_hash')
      returning id into v_id;
      v_ins := v_ins + 1;
    elsif v_existing.payload_hash is distinct from r->>'payload_hash' or v_existing.listing_status <> 'active' then
      v_id := v_existing.id;
      update registry_facilities set
        facility_code = r->>'facility_code', name = r->>'name', facility_type = r->>'facility_type',
        facility_category = public.care_facility_category(r->>'facility_type'), ownership = r->>'ownership',
        ownership_category = coalesce(r->>'ownership_category', 'unknown'), level_of_care = r->>'level_of_care',
        registry_status = r->>'registry_status', address = r->>'address', state = r->>'state', lga = r->>'lga',
        ward = r->>'ward', city = r->>'city',
        -- A verified manual correction is better than the registry's coordinates: keep it.
        latitude = case when v_existing.coordinates_source = 'verified_manual' then v_existing.latitude else v_lat end,
        longitude = case when v_existing.coordinates_source = 'verified_manual' then v_existing.longitude else v_lng end,
        coordinates_source = case when v_existing.coordinates_source = 'verified_manual' then 'verified_manual'
                                  when v_lat is not null then 'hfr' end,
        coordinates_verified_at = case when v_existing.coordinates_source = 'verified_manual'
                                       then v_existing.coordinates_verified_at end,
        phone = r->>'phone', email = r->>'email', website = r->>'website',
        source_updated_at = nullif(r->>'source_updated_at', '')::timestamptz, payload_hash = r->>'payload_hash',
        listing_status = 'active', last_synced_at = now(), last_changed_at = now()
      where id = v_id;
      v_upd := v_upd + 1;
    else
      v_id := v_existing.id;
      update registry_facilities set last_synced_at = now() where id = v_id;
      v_same := v_same + 1;
    end if;
    if r ? 'payload' then
      insert into registry_facility_payloads (registry_facility_id, payload, fetched_at) values (v_id, r->'payload', now())
      on conflict (registry_facility_id) do update set payload = excluded.payload, fetched_at = excluded.fetched_at;
    end if;
  end loop;

  update registry_sync_runs set heartbeat_at = now(), pages_fetched = pages_fetched + 1,
         records_seen = records_seen + v_ins + v_upd + v_same, inserted = inserted + v_ins, updated = updated + v_upd,
         unchanged = unchanged + v_same, resume_from = p_page
   where id = p_run_id;
  return jsonb_build_object('inserted', v_ins, 'updated', v_upd, 'unchanged', v_same);
end
$f$;

create or replace function public.registry_record_error(p_run_id uuid, p_stage text, p_external_id text, p_page text, p_message text)
returns void language sql security definer set search_path = public, pg_temp as $f$
  insert into registry_sync_errors (run_id, stage, external_id, page, message)
  values (p_run_id, p_stage, left(p_external_id, 128), left(p_page, 200), left(coalesce(p_message, 'Unknown error'), 1000));
  update registry_sync_runs set rejected = rejected + case when p_stage = 'validate' then 1 else 0 end, heartbeat_at = now()
   where id = p_run_id;
$f$;

-- Closes a run. Only a complete, successful run may mark records it did not see as missing from the source.
-- p_complete: the pass reached the end of the registry with every page stored. p_resumable: the run stopped part-way
-- with every page it read stored, so a later run may continue after resume_from; otherwise resume_from is cleared and
-- the next sync starts a new pass. Records not seen since the pass began are marked missing only by a complete pass.
create or replace function public.registry_finish_sync(p_run_id uuid, p_status text, p_complete boolean, p_error text default null,
  p_resumable boolean default false)
returns registry_sync_runs language plpgsql security definer set search_path = public, pg_temp as $f$
declare v_run registry_sync_runs%rowtype;
begin
  if p_status not in ('succeeded', 'partial', 'failed') then
    raise exception 'invalid finishing status %', p_status using errcode = '22023';
  end if;
  update registry_sync_runs set status = p_status, complete = coalesce(p_complete, false), finished_at = now(),
         error = left(p_error, 2000),
         resume_from = case when p_status = 'partial' and coalesce(p_resumable, false) then resume_from end
   where id = p_run_id and status = 'running'
  returning * into v_run;
  if not found then raise exception 'registry run % is not running', p_run_id using errcode = 'P0001'; end if;
  if p_status = 'succeeded' and v_run.complete then
    update registry_facilities set listing_status = 'missing_from_source', last_changed_at = now()
     where source = v_run.source and listing_status = 'active' and last_synced_at < v_run.pass_started_at;
  end if;
  return v_run;
end
$f$;

-- Links an official record to an internal business after an admin review. One record per business, one business per
-- record. Audited in the same transaction; also records the specific verification "official registry record matched".
create or replace function public.registry_link_business(p_registry_id uuid, p_business_id uuid, p_admin_id uuid, p_note text default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $f$
declare v_before registry_facilities%rowtype;
begin
  if p_admin_id is null then raise exception 'admin required' using errcode = '42501'; end if;
  select * into v_before from registry_facilities where id = p_registry_id for update;
  if not found then raise exception 'registry record not found' using errcode = 'P0002'; end if;
  if not exists (select 1 from businesses where id = p_business_id) then
    raise exception 'business not found' using errcode = 'P0002';
  end if;
  if v_before.business_id is not null and v_before.business_id <> p_business_id then
    raise exception 'registry record already linked to another business' using errcode = '23505';
  end if;
  if exists (select 1 from registry_facilities where business_id = p_business_id and id <> p_registry_id) then
    raise exception 'business already linked to another registry record' using errcode = '23505';
  end if;
  update registry_facilities set business_id = p_business_id, linked_at = now(), linked_by_admin_id = p_admin_id
   where id = p_registry_id;
  update registry_match_candidates set status = case when business_id = p_business_id then 'linked' else 'rejected' end,
         reviewed_by_admin_id = p_admin_id, reviewed_at = now()
   where registry_facility_id = p_registry_id and status = 'pending';
  insert into facility_verifications (business_id, registry_facility_id, kind, status, source, evidence_reference,
    verified_by_admin_id, note)
  values (p_business_id, p_registry_id, 'registry_record_matched', 'verified', v_before.source,
    v_before.source || ':' || v_before.external_id, p_admin_id, left(p_note, 500));
  insert into registry_mapping_audit (registry_facility_id, business_id, action, admin_id, note, before, after)
  values (p_registry_id, p_business_id, 'link', p_admin_id, left(p_note, 500),
    jsonb_build_object('business_id', v_before.business_id), jsonb_build_object('business_id', p_business_id));
end
$f$;

create or replace function public.registry_unlink_business(p_registry_id uuid, p_admin_id uuid, p_note text)
returns void language plpgsql security definer set search_path = public, pg_temp as $f$
declare v_before registry_facilities%rowtype;
begin
  if p_admin_id is null then raise exception 'admin required' using errcode = '42501'; end if;
  if coalesce(btrim(p_note), '') = '' then raise exception 'a reason is required' using errcode = '22023'; end if;
  select * into v_before from registry_facilities where id = p_registry_id for update;
  if not found then raise exception 'registry record not found' using errcode = 'P0002'; end if;
  if v_before.business_id is null then return; end if;
  update registry_facilities set business_id = null, linked_at = null, linked_by_admin_id = null where id = p_registry_id;
  update facility_verifications set status = 'revoked'
   where registry_facility_id = p_registry_id and business_id = v_before.business_id
     and kind = 'registry_record_matched' and status = 'verified';
  insert into registry_mapping_audit (registry_facility_id, business_id, action, admin_id, note, before, after)
  values (p_registry_id, v_before.business_id, 'unlink', p_admin_id, left(p_note, 500),
    jsonb_build_object('business_id', v_before.business_id), jsonb_build_object('business_id', null));
end
$f$;

create or replace function public.registry_reject_candidate(p_candidate_id uuid, p_admin_id uuid, p_note text default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $f$
declare v registry_match_candidates%rowtype;
begin
  if p_admin_id is null then raise exception 'admin required' using errcode = '42501'; end if;
  update registry_match_candidates set status = 'rejected', reviewed_by_admin_id = p_admin_id, reviewed_at = now(),
         note = left(p_note, 500)
   where id = p_candidate_id and status = 'pending' returning * into v;
  if not found then raise exception 'candidate not pending' using errcode = 'P0002'; end if;
  insert into registry_mapping_audit (registry_facility_id, business_id, action, admin_id, note)
  values (v.registry_facility_id, v.business_id, 'reject_candidate', p_admin_id, left(p_note, 500));
end
$f$;

-- A verified manual location correction for a registry record (the next sync keeps it).
create or replace function public.registry_correct_coordinates(p_registry_id uuid, p_lat double precision,
  p_lng double precision, p_admin_id uuid, p_note text)
returns void language plpgsql security definer set search_path = public, pg_temp as $f$
declare v registry_facilities%rowtype;
begin
  if p_admin_id is null then raise exception 'admin required' using errcode = '42501'; end if;
  if not public.valid_coordinates(p_lat, p_lng) then raise exception 'invalid coordinates' using errcode = '22023'; end if;
  if coalesce(btrim(p_note), '') = '' then raise exception 'a reason is required' using errcode = '22023'; end if;
  select * into v from registry_facilities where id = p_registry_id for update;
  if not found then raise exception 'registry record not found' using errcode = 'P0002'; end if;
  update registry_facilities set latitude = p_lat, longitude = p_lng, coordinates_source = 'verified_manual',
         coordinates_verified_at = now(), last_changed_at = now()
   where id = p_registry_id;
  insert into registry_mapping_audit (registry_facility_id, business_id, action, admin_id, note, before, after)
  values (p_registry_id, v.business_id, 'correct_coordinates', p_admin_id, left(p_note, 500),
    jsonb_build_object('latitude', v.latitude, 'longitude', v.longitude, 'source', v.coordinates_source),
    jsonb_build_object('latitude', p_lat, 'longitude', p_lng, 'source', 'verified_manual'));
end
$f$;

-- ── 6. Insurance ────────────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.insurance_schemes (
  id         uuid primary key default gen_random_uuid(),
  slug       text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name       text not null check (char_length(btrim(name)) between 2 and 200),
  kind       text not null check (kind in ('national', 'state', 'hmo', 'community', 'other')),
  website    text,
  is_active  boolean not null default true,
  created_at timestamptz not null default now()
);
-- Only the national scheme is seeded. State schemes and HMOs are added by an admin from official sources.
insert into public.insurance_schemes (slug, name, kind, website)
values ('nhia', 'National Health Insurance Authority (NHIA)', 'national', 'https://www.nhia.gov.ng')
on conflict (slug) do nothing;

create table if not exists public.facility_insurance_listings (
  id                    uuid primary key default gen_random_uuid(),
  business_id           uuid references public.businesses(id) on delete cascade,
  registry_facility_id  uuid references public.registry_facilities(id) on delete cascade,
  scheme_id             uuid not null references public.insurance_schemes(id) on delete restrict,
  plan_name             text check (plan_name is null or char_length(plan_name) <= 200),
  listing_status        text not null default 'listed_in_network'
                        check (listing_status in ('listed_in_network', 'provider_reported', 'listing_ended')),
  source                text not null check (source in ('official_list', 'insurer_confirmed', 'provider_reported')),
  source_reference      text check (source_reference is null or char_length(source_reference) <= 500),
  verified_at           timestamptz,
  verified_by_admin_id  uuid,
  review_due_at         timestamptz,
  note                  text check (note is null or char_length(note) <= 500),
  created_at            timestamptz not null default now(),
  constraint facility_insurance_listings_one_subject check ((business_id is null) <> (registry_facility_id is null)),
  constraint facility_insurance_listings_verified check (source = 'provider_reported' or verified_at is not null)
);
create unique index if not exists facility_insurance_business_scheme_plan on public.facility_insurance_listings
  (business_id, scheme_id, coalesce(plan_name, '')) where business_id is not null;
create unique index if not exists facility_insurance_registry_scheme_plan on public.facility_insurance_listings
  (registry_facility_id, scheme_id, coalesce(plan_name, '')) where registry_facility_id is not null;

alter table public.insurance_schemes enable row level security;
alter table public.facility_insurance_listings enable row level security;
drop policy if exists "insurance schemes public read" on public.insurance_schemes;
create policy "insurance schemes public read" on public.insurance_schemes for select using (is_active);
drop policy if exists "insurance listings public read" on public.facility_insurance_listings;
create policy "insurance listings public read" on public.facility_insurance_listings for select
  using (listing_status <> 'listing_ended');
revoke all on public.insurance_schemes, public.facility_insurance_listings from public, anon, authenticated;
grant select on public.insurance_schemes to anon, authenticated;
grant select (id, business_id, registry_facility_id, scheme_id, plan_name, listing_status, source, verified_at, review_due_at)
  on public.facility_insurance_listings to anon, authenticated;
grant all on public.insurance_schemes, public.facility_insurance_listings to service_role;

-- ── 7. Accessibility (provider-confirmed) ───────────────────────────────────────────────────────────────────────────
create table if not exists public.facility_accessibility_features (
  business_id   uuid not null references public.businesses(id) on delete cascade,
  feature       text not null check (feature in ('wheelchair_access', 'ramp', 'accessible_toilet',
                  'accessible_consultation_room', 'lift', 'accessible_parking', 'sign_language', 'communication_assistance')),
  status        text not null check (status in ('available', 'not_available')),
  confirmed_at  timestamptz not null default now(),
  confirmed_by  uuid,
  note          text check (note is null or char_length(note) <= 300),
  primary key (business_id, feature)
);

create or replace function public.facility_accessibility_stamp() returns trigger
language plpgsql set search_path = public, pg_temp as $f$
begin
  new.confirmed_at := now();
  new.confirmed_by := auth.uid();
  return new;
end
$f$;
drop trigger if exists facility_accessibility_stamp on public.facility_accessibility_features;
create trigger facility_accessibility_stamp before insert or update on public.facility_accessibility_features
  for each row execute function public.facility_accessibility_stamp();

alter table public.facility_accessibility_features enable row level security;
drop policy if exists "accessibility public read" on public.facility_accessibility_features;
create policy "accessibility public read" on public.facility_accessibility_features for select using (true);
drop policy if exists "accessibility business write" on public.facility_accessibility_features;
create policy "accessibility business write" on public.facility_accessibility_features for all to authenticated
  using (business_id in (select public.current_business_ids()))
  with check (business_id in (select public.current_business_ids()));
revoke all on public.facility_accessibility_features from public, anon, authenticated;
grant select (business_id, feature, status, confirmed_at, note) on public.facility_accessibility_features to anon, authenticated;
grant insert, update, delete on public.facility_accessibility_features to authenticated;
grant all on public.facility_accessibility_features to service_role;

-- ── 8. Verification records ─────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.facility_verifications (
  id                    uuid primary key default gen_random_uuid(),
  business_id           uuid references public.businesses(id) on delete cascade,
  registry_facility_id  uuid references public.registry_facilities(id) on delete cascade,
  profile_id            uuid,
  kind                  text not null check (kind in ('facility_identity', 'registry_record_matched',
                          'professional_credential', 'professional_licence', 'pharmacy_premises', 'nhia_network_listing',
                          'service_availability', 'provider_claim_approved')),
  status                text not null default 'verified' check (status in ('verified', 'revoked')),
  source                text not null check (char_length(btrim(source)) between 2 and 200),
  evidence_reference    text check (evidence_reference is null or char_length(evidence_reference) <= 500),
  verified_at           timestamptz not null default now(),
  verified_by_admin_id  uuid,
  expires_at            timestamptz,
  note                  text check (note is null or char_length(note) <= 500),
  created_at            timestamptz not null default now(),
  constraint facility_verifications_subject check (business_id is not null or registry_facility_id is not null or profile_id is not null),
  constraint facility_verifications_expiry check (expires_at is null or expires_at > verified_at)
);
create index if not exists idx_facility_verifications_business on public.facility_verifications (business_id) where business_id is not null;
create index if not exists idx_facility_verifications_registry on public.facility_verifications (registry_facility_id) where registry_facility_id is not null;
create index if not exists idx_facility_verifications_profile on public.facility_verifications (profile_id) where profile_id is not null;

alter table public.facility_verifications enable row level security;
revoke all on public.facility_verifications from public, anon, authenticated;
grant all on public.facility_verifications to service_role;

-- Public: the kind, its source and dates. An expired record reads as expired; a revoked one is not shown.
create or replace view public.carefind_facility_verifications as
select v.id, v.business_id, v.registry_facility_id, v.profile_id, v.kind, v.source, v.verified_at, v.expires_at,
       case when v.expires_at is not null and v.expires_at <= now() then 'expired' else 'verified' end as status
  from public.facility_verifications v
 where v.status = 'verified';
revoke all on public.carefind_facility_verifications from public, anon, authenticated;
grant select on public.carefind_facility_verifications to anon, authenticated, service_role;

-- ── 9. Public view of facility services ─────────────────────────────────────────────────────────────────────────────
-- Active services of active, listed businesses. Prices follow the business's single price setting (show_prices).
create or replace view public.carefind_facility_services as
select s.id, s.business_id, s.catalogue_service_id, c.slug as service_slug, c.category as service_category,
       s.name, s.description, s.duration_minutes,
       public.service_availability_effective(s.availability_status, s.availability_confirmed_at, s.availability_review_due_at)
         as availability_status,
       s.availability_confirmed_at, s.availability_review_due_at, s.availability_source,
       case when b.show_prices = false then 'contact_provider' else s.price_type end as price_type,
       case when b.show_prices = false then null else s.price_kobo end as price_kobo,
       case when b.show_prices = false then null else s.price_min_kobo end as price_min_kobo,
       case when b.show_prices = false then null else s.price_max_kobo end as price_max_kobo,
       case when b.show_prices = false then null else s.price_conditions end as price_conditions,
       s.price_currency,
       case when b.show_prices = false then false else s.price_includes_all_components end as price_includes_all_components,
       case when b.show_prices = false then null else s.price_updated_at end as price_updated_at,
       case when b.show_prices = false then null else s.price_source end as price_source
  from public.business_services s
  join public.carefind_businesses b on b.id = s.business_id   -- public listings only (the view's rule)
  left join public.healthcare_service_catalogue c on c.id = s.catalogue_service_id
 where s.is_active = true;
revoke all on public.carefind_facility_services from public, anon, authenticated;
grant select on public.carefind_facility_services to anon, authenticated, service_role;

-- ── 11. Saved facilities ────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.saved_facilities (
  id                    uuid primary key default gen_random_uuid(),
  user_id               uuid not null,
  business_id           uuid references public.businesses(id) on delete cascade,
  registry_facility_id  uuid references public.registry_facilities(id) on delete cascade,
  created_at            timestamptz not null default now(),
  constraint saved_facilities_one_subject check ((business_id is null) <> (registry_facility_id is null))
);
create unique index if not exists saved_facilities_user_business on public.saved_facilities (user_id, business_id)
  where business_id is not null;
create unique index if not exists saved_facilities_user_registry on public.saved_facilities (user_id, registry_facility_id)
  where registry_facility_id is not null;
alter table public.saved_facilities enable row level security;
drop policy if exists "saved facilities own" on public.saved_facilities;
create policy "saved facilities own" on public.saved_facilities for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());
revoke all on public.saved_facilities from public, anon, authenticated;
grant select, insert, delete on public.saved_facilities to authenticated;
grant all on public.saved_facilities to service_role;

-- ── 12. Discovery search ────────────────────────────────────────────────────────────────────────────────────────────
-- Listed businesses and active registry records that are not linked to a business (a linked record is shown through
-- its business), filtered and ranked on the server, one page at a time.
-- Rank (in this order, per the product brief): offers the requested service; that availability is currently
-- confirmed; the facility type suits the request; distance; listed in the requested insurance scheme; a published
-- price; verification evidence. No paid placement exists.
create or replace function public.search_care_facilities(
  p_query               text default null,
  p_service_slugs       text[] default null,
  p_state               text default null,
  p_lga                 text default null,
  p_lat                 double precision default null,
  p_lng                 double precision default null,
  p_radius_km           double precision default null,
  p_categories          text[] default null,
  p_ownership           text default null,
  p_scheme_slug         text default null,
  p_accessibility       text[] default null,
  p_bookable_only       boolean default false,
  p_confirmed_only      boolean default false,
  p_max_price_kobo      bigint default null,
  p_include_registry    boolean default true,
  p_limit               integer default 20,
  p_offset              integer default 0)
returns table (
  kind text, id uuid, name text, facility_category text, facility_type text, ownership_category text,
  address text, city text, state text, lga text, latitude double precision, longitude double precision,
  coordinates_source text, distance_m double precision, phone text, whatsapp text, booking_enabled boolean,
  cover_url text, registry_matched boolean, registry_synced_at timestamptz,
  matched_services jsonb, service_match text, confirmed_service boolean, lowest_price_kobo bigint,
  insurance_listed boolean, verification_kinds text[], accessibility_features text[], total_count bigint)
language plpgsql stable security definer set search_path = public, pg_temp as $f$
#variable_conflict use_column
declare
  -- Search text is matched literally: LIKE's wildcards and escape character are escaped, never stripped.
  v_state text := nullif(regexp_replace(btrim(coalesce(p_state, '')), '([%_\\])', '\\\1', 'g'), '');
  v_lga text := nullif(regexp_replace(btrim(coalesce(p_lga, '')), '([%_\\])', '\\\1', 'g'), '');
  v_q text := nullif(regexp_replace(btrim(coalesce(p_query, '')), '([%_\\])', '\\\1', 'g'), '');
  v_located boolean := public.valid_coordinates(p_lat, p_lng);
  v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 50);
  v_offset integer := least(greatest(coalesce(p_offset, 0), 0), 1000);
  v_slugs text[] := case when coalesce(cardinality(p_service_slugs), 0) = 0 then null else p_service_slugs end;
  v_cats text[] := case when coalesce(cardinality(p_categories), 0) = 0 then null else p_categories end;
  v_access text[] := case when coalesce(cardinality(p_accessibility), 0) = 0 then null else p_accessibility end;
  v_service_cats text[];
begin
  if v_slugs is not null then
    select array_agg(distinct fc) into v_service_cats
      from healthcare_service_catalogue c, unnest(c.facility_categories) fc where c.slug = any (v_slugs);
  end if;

  return query
  with biz as (
    select 'business'::text as kind, b.id, b.name, public.care_facility_category(b.business_type) as facility_category,
           b.business_type as facility_type, 'unknown'::text as ownership_category,
           b.address, b.city, b.state, b.lga,
           case when public.valid_coordinates(b.latitude, b.longitude) then b.latitude end as latitude,
           case when public.valid_coordinates(b.latitude, b.longitude) then b.longitude end as longitude,
           b.coordinates_source, b.phone, b.whatsapp, coalesce(b.booking_enabled, false) as booking_enabled, b.cover_url,
           exists (select 1 from registry_facilities r where r.business_id = b.id and r.listing_status = 'active') as registry_matched,
           (select max(r.last_synced_at) from registry_facilities r where r.business_id = b.id) as registry_synced_at,
           b.show_prices
      from carefind_businesses b   -- public listings only: active, listed, not deleted (CODE_AUDIT A154)
  ), reg as (
    select 'registry'::text, r.id, r.name, r.facility_category, r.facility_type, r.ownership_category,
           r.address, r.city, r.state, r.lga, r.latitude, r.longitude, r.coordinates_source,
           r.phone, null::text, false, null::text, true, r.last_synced_at, false
      from registry_facilities r
     where p_include_registry and r.listing_status = 'active' and r.business_id is null
  ), facilities as (
    select * from biz union all select * from reg
  ), scored as (
    select f.*,
           case when v_located and f.latitude is not null then
             2 * 6371000 * asin(least(1, sqrt(
               power(sin(radians(f.latitude - p_lat) / 2), 2)
               + cos(radians(p_lat)) * cos(radians(f.latitude)) * power(sin(radians(f.longitude - p_lng) / 2), 2))))
           end as dist,
           svc.services, svc.any_confirmed, svc.min_price,
           (f.kind = 'business' and p_scheme_slug is not null and exists (
              select 1 from facility_insurance_listings l join insurance_schemes sc on sc.id = l.scheme_id
               where l.business_id = f.id and sc.slug = p_scheme_slug and l.listing_status <> 'listing_ended'))
           or (f.kind = 'registry' and p_scheme_slug is not null and exists (
              select 1 from facility_insurance_listings l join insurance_schemes sc on sc.id = l.scheme_id
               where l.registry_facility_id = f.id and sc.slug = p_scheme_slug and l.listing_status <> 'listing_ended'))
             as insured,
           coalesce((select array_agg(distinct v.kind order by v.kind) from facility_verifications v
                      where v.status = 'verified' and (v.expires_at is null or v.expires_at > now())
                        and ((f.kind = 'business' and v.business_id = f.id) or (f.kind = 'registry' and v.registry_facility_id = f.id))),
                    '{}'::text[]) as verifications,
           coalesce((select array_agg(a.feature order by a.feature) from facility_accessibility_features a
                      where f.kind = 'business' and a.business_id = f.id and a.status = 'available'), '{}'::text[]) as access
      from facilities f
      left join lateral (
        select jsonb_agg(jsonb_build_object('id', s.id, 'slug', c.slug, 'name', s.name,
                 'availability', public.service_availability_effective(s.availability_status, s.availability_confirmed_at, s.availability_review_due_at),
                 'availability_confirmed_at', s.availability_confirmed_at,
                 'price_type', case when f.show_prices = false then 'contact_provider' else s.price_type end,
                 'price_kobo', case when f.show_prices = false then null else s.price_kobo end,
                 'price_min_kobo', case when f.show_prices = false then null else s.price_min_kobo end,
                 'price_max_kobo', case when f.show_prices = false then null else s.price_max_kobo end,
                 'price_updated_at', case when f.show_prices = false then null else s.price_updated_at end)
                 order by c.sort_order) as services,
               bool_or(public.service_availability_effective(s.availability_status, s.availability_confirmed_at, s.availability_review_due_at) = 'provider_confirmed') as any_confirmed,
               min(case when f.show_prices = false then null
                        when s.price_type = 'fixed' then s.price_kobo
                        when s.price_type in ('starting_from', 'range') then s.price_min_kobo end) as min_price
          from business_services s
          join healthcare_service_catalogue c on c.id = s.catalogue_service_id
         where f.kind = 'business' and v_slugs is not null and s.business_id = f.id and s.is_active
           and c.slug = any (v_slugs) and s.availability_status <> 'not_offered'
      ) svc on true
     where (v_q is null or f.name ilike '%' || v_q || '%' or f.city ilike '%' || v_q || '%' or f.address ilike '%' || v_q || '%'
            or f.facility_type ilike '%' || v_q || '%')
       and (v_state is null or f.state ilike '%' || v_state || '%')
       and (v_lga is null or f.lga ilike '%' || v_lga || '%' or f.city ilike '%' || v_lga || '%')
       and (v_cats is null or f.facility_category = any (v_cats))
       and (p_ownership is null or f.ownership_category = p_ownership)
       and (not coalesce(p_bookable_only, false) or f.booking_enabled)
       and (v_access is null or (f.kind = 'business' and (select count(*) from facility_accessibility_features a
              where a.business_id = f.id and a.status = 'available' and a.feature = any (v_access)) = cardinality(v_access)))
  ), filtered as (
    select s.* from scored s
     where (v_slugs is null or s.services is not null or s.facility_category = any (coalesce(v_service_cats, '{}')))
       and (not coalesce(p_confirmed_only, false) or coalesce(s.any_confirmed, false))
       and (p_scheme_slug is null or s.insured)
       and (p_max_price_kobo is null or (s.min_price is not null and s.min_price <= p_max_price_kobo))
       and (p_radius_km is null or not v_located or (s.dist is not null and s.dist <= p_radius_km * 1000))
  )
  select s.kind, s.id, s.name, s.facility_category, s.facility_type, s.ownership_category, s.address, s.city, s.state, s.lga,
         s.latitude, s.longitude, s.coordinates_source, s.dist, s.phone, s.whatsapp, s.booking_enabled, s.cover_url,
         s.registry_matched, s.registry_synced_at, coalesce(s.services, '[]'::jsonb),
         case when v_slugs is null then 'not_requested' when s.services is not null then 'listed' else 'facility_type_only' end,
         coalesce(s.any_confirmed, false), s.min_price, coalesce(s.insured, false), s.verifications, s.access,
         count(*) over ()
    from filtered s
   order by
     (v_slugs is not null and s.services is not null) desc,
     coalesce(s.any_confirmed, false) desc,
     (v_service_cats is not null and s.facility_category = any (v_service_cats)) desc,
     s.dist asc nulls last,
     coalesce(s.insured, false) desc,
     (s.min_price is not null) desc,
     cardinality(s.verifications) desc,
     (s.kind = 'business') desc,
     s.name asc, s.id asc
   limit v_limit offset v_offset;
end
$f$;

revoke all on function public.search_care_facilities(text, text[], text, text, double precision, double precision,
  double precision, text[], text, text, text[], boolean, boolean, bigint, boolean, integer, integer) from public;
grant execute on function public.search_care_facilities(text, text[], text, text, double precision, double precision,
  double precision, text[], text, text, text[], boolean, boolean, bigint, boolean, integer, integer) to anon, authenticated, service_role;

-- Registry functions: the service role only.
revoke all on function public.registry_begin_sync(text, text, uuid, boolean) from public, anon, authenticated;
revoke all on function public.registry_record_unconfigured(text, text, uuid, text) from public, anon, authenticated;
revoke all on function public.registry_apply_page(uuid, text, jsonb, text) from public, anon, authenticated;
revoke all on function public.registry_record_error(uuid, text, text, text, text) from public, anon, authenticated;
revoke all on function public.registry_finish_sync(uuid, text, boolean, text, boolean) from public, anon, authenticated;
revoke all on function public.registry_link_business(uuid, uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.registry_unlink_business(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.registry_reject_candidate(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.registry_correct_coordinates(uuid, double precision, double precision, uuid, text) from public, anon, authenticated;
grant execute on function public.registry_begin_sync(text, text, uuid, boolean), public.registry_record_unconfigured(text, text, uuid, text),
  public.registry_apply_page(uuid, text, jsonb, text), public.registry_record_error(uuid, text, text, text, text),
  public.registry_finish_sync(uuid, text, boolean, text, boolean), public.registry_link_business(uuid, uuid, uuid, text),
  public.registry_unlink_business(uuid, uuid, text), public.registry_reject_candidate(uuid, uuid, text),
  public.registry_correct_coordinates(uuid, double precision, double precision, uuid, text) to service_role;

-- ── 13. Healthcare access metrics (admin) ───────────────────────────────────────────────────────────────────────────
-- What the admin "Healthcare data" screen reports. Counts only, no patient detail.
--   * successful_connections: appointments booked through CareFind (source = 'carefind') that the provider marked
--     arrived, checked in or completed. A visit the provider recorded is the evidence a patient reached care.
--   * The rest of `connections` are steps towards one and are never added into it: bookings requested, and call and
--     WhatsApp taps (contact_leads records the tap, not whether anyone answered).
--   * data_quality: how much of what patients see is confirmed, priced, located and checked right now.
-- The service role only (the admin handler checks the admin's permission first).
create or replace function public.healthcare_access_metrics(p_days integer default 30)
returns jsonb language sql stable set search_path = public, pg_temp as $f$
  with w as (select now() - make_interval(days => least(greatest(coalesce(p_days, 30), 1), 365)) as since),
  appts as (
    select a.status from public.appointments a, w
     where a.created_at >= w.since and coalesce(a.source, 'carehub') = 'carefind'
  ),
  taps as (select l.channel from public.contact_leads l, w where l.created_at >= w.since),
  svc as (
    select s.catalogue_service_id, s.price_type,
           public.service_availability_effective(s.availability_status, s.availability_confirmed_at, s.availability_review_due_at) as eff
      from public.business_services s
      join public.carefind_businesses b on b.id = s.business_id
     where coalesce(s.is_active, true)
  )
  select jsonb_build_object(
    'period_days', least(greatest(coalesce(p_days, 30), 1), 365),
    'connections', jsonb_build_object(
      'successful_connections', (select count(*) from appts where status in ('arrived', 'checked_in', 'completed')),
      'bookings_requested', (select count(*) from appts),
      'bookings_cancelled', (select count(*) from appts where status = 'cancelled'),
      'call_taps', (select count(*) from taps where channel = 'call'),
      'whatsapp_taps', (select count(*) from taps where channel = 'whatsapp')),
    'data_quality', jsonb_build_object(
      'listings', (select count(*) from public.carefind_businesses),
      'listings_with_confirmed_location', (select count(*) from public.carefind_businesses
                                            where coordinates_source in ('verified_manual', 'provider_confirmed', 'hfr')),
      'services_listed', (select count(*) from svc),
      'services_in_catalogue', (select count(*) from svc where catalogue_service_id is not null),
      'services_confirmed_current', (select count(*) from svc where eff = 'provider_confirmed'),
      'services_confirmation_expired', (select count(*) from svc where eff = 'confirmation_expired'),
      'services_with_price', (select count(*) from svc where price_type in ('fixed', 'starting_from', 'range')),
      'registry_records_active', (select count(*) from public.registry_facilities where listing_status = 'active'),
      'registry_records_linked', (select count(*) from public.registry_facilities where listing_status = 'active' and business_id is not null),
      'verification_records_current', (select count(*) from public.carefind_facility_verifications where status = 'verified'))
  )
$f$;
revoke all on function public.healthcare_access_metrics(integer) from public, anon, authenticated;
grant execute on function public.healthcare_access_metrics(integer) to service_role;

-- ── 14. Trigger functions are not callable directly; verification ────────────────────────────────────────────────
-- Supabase grants EXECUTE on new functions to anon and authenticated by default. Triggers fire without it.
revoke all on function public.business_services_stamp_provenance(), public.businesses_tag_coordinate_source(),
  public.facility_accessibility_stamp(), public.registry_mapping_audit_append_only() from public, anon, authenticated;

-- A statement completing is not evidence (docs/architecture/pending-migrations/README.md): check what was set up.
do $v$
declare
  v_missing text;
begin
  select string_agg(t, ', ') into v_missing from unnest(array['healthcare_service_catalogue', 'registry_facilities',
    'registry_sync_runs', 'registry_sync_errors', 'registry_match_candidates', 'registry_mapping_audit', 'insurance_schemes',
    'facility_insurance_listings', 'facility_accessibility_features', 'facility_verifications', 'saved_facilities']) t
   where to_regclass('public.' || t) is null;
  if v_missing is not null then raise exception 'verify: missing tables %', v_missing; end if;

  select string_agg(c.relname, ', ') into v_missing from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and not c.relrowsecurity
     and c.relname in ('healthcare_service_catalogue', 'registry_facilities', 'registry_sync_runs', 'registry_sync_errors',
       'registry_match_candidates', 'registry_mapping_audit', 'insurance_schemes', 'facility_insurance_listings',
       'facility_accessibility_features', 'facility_verifications', 'saved_facilities');
  if v_missing is not null then raise exception 'verify: RLS off on %', v_missing; end if;

  if (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'search_care_facilities') <> 1
     or (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'registry_begin_sync') <> 1
     or (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'registry_finish_sync') <> 1 then
    raise exception 'verify: expected exactly one overload of search_care_facilities, registry_begin_sync and registry_finish_sync';
  end if;

  if has_function_privilege('anon', 'public.healthcare_access_metrics(integer)', 'execute')
     or has_function_privilege('authenticated', 'public.healthcare_access_metrics(integer)', 'execute')
     or has_function_privilege('authenticated', 'public.registry_begin_sync(text, text, uuid, boolean)', 'execute')
     or has_function_privilege('anon', 'public.registry_link_business(uuid, uuid, uuid, text)', 'execute') then
    raise exception 'verify: an admin-only function is executable by anon or authenticated';
  end if;

  if has_table_privilege('anon', 'public.facility_verifications', 'select')
     or has_table_privilege('anon', 'public.saved_facilities', 'select')
     or has_table_privilege('anon', 'public.registry_facilities', 'select') then
    raise exception 'verify: a private table is readable by anon';
  end if;

  if (select count(*) from public.business_services where price_type is null) > 0 then
    raise exception 'verify: business_services rows without price_type';
  end if;

  if not exists (select 1 from information_schema.columns where table_schema = 'public'
                  and table_name = 'carefind_businesses' and column_name = 'coordinates_source') then
    raise exception 'verify: carefind_businesses does not expose coordinates_source';
  end if;
end
$v$;


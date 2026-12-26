-- carehub_20270417_affiliate_terms_and_agreements
--
-- Status: APPLIED to production 2026-12-23 (version 20261223162445), verified live. Written against the live functions read on 2026-12-23 (affiliate_my_dashboard, affiliate_track_click
-- and affiliate_attribute_registration are byte-identical to carehub_20270401; 3 affiliates, 1 of them active, 0 commissions).
-- Deploy the CareHub app first (it works without this migration), then apply this.
--
-- The CareHub Affiliate Terms and Conditions, their electronic signature, and the signed record
-- (docs/architecture/Affiliate-Marketing-and-Commission-System.md section 11):
--   1. affiliate_terms_versions: every published version, append-only. The text carries {{commission_rate}}, so the
--      percentage shown always comes from the affiliate's own applicable rate and is never typed into the terms.
--   2. affiliate_agreements: one row per signature, append-only: the exact text as signed, version, commission rate, programme
--      figures, name, signature, date and time, and a SHA-256 fingerprint of what was shown.
--   3. Signing activates participation. An affiliate approved from now on has no working referral link until they sign.
--      Affiliates approved before this migration keep their link and are asked to sign (agreement_grandfathered).
--      A later revision that requires acceptance asks for a new signature but never stops an existing link.
--   4. Commission is NOT touched: the rate engine, the ledger and earnings on referrals already made do not depend on a
--      signature. A rate change keeps applying to later payments only.
--
-- Security implications
--   * Both tables: RLS on, SELECT only, no API role may write. Definer functions are the only writers.
--   * An affiliate signs only for themselves (auth.uid()), and only what they were shown: the fingerprint sent back must
--     match the terms, rate and programme figures at the moment of signing, else nothing is stored.
--   * Affiliates read only their own agreements. Only platform administrators publish terms (audited in admin_audit_log).
--
-- Rollback: re-run the three functions of section 5 from carehub_20270401, drop the functions created here, then
-- export affiliate_agreements before dropping any table: it is the record of what was agreed.

do $$
begin
  if to_regprocedure('public._affiliate_effective_rate(uuid)') is null then
    raise exception 'apply carehub_20270401_affiliate_programme first';
  end if;
end $$;

-- ── 1. Tables ──────────────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.affiliate_terms_versions (
  id uuid primary key default gen_random_uuid(),
  version integer not null unique check (version > 0),
  title text not null check (length(btrim(title)) between 5 and 150),
  body text not null check (length(body) between 200 and 30000 and position('{{commission_rate}}' in body) > 0),
  requires_acceptance boolean not null,
  change_summary text check (change_summary is null or length(change_summary) <= 500),
  published_at timestamptz not null default clock_timestamp(),
  published_by uuid
);

create table if not exists public.affiliate_agreements (
  id uuid primary key default gen_random_uuid(),
  affiliate_id uuid not null references public.affiliates(id),
  terms_id uuid not null references public.affiliate_terms_versions(id),
  terms_version integer not null,
  terms_title text not null,
  terms_text text not null,
  commission_rate_percent numeric(5,2) not null check (commission_rate_percent between 0 and 100),
  programme jsonb not null,
  fingerprint text not null check (fingerprint ~ '^[0-9a-f]{64}$'),
  signer_name text not null check (length(signer_name) between 2 and 120),
  signer_email text not null,
  signer_user_id uuid not null,
  signature_type text not null check (signature_type in ('typed', 'drawn')),
  signature text not null check (length(signature) between 2 and 300000),
  accepted_at timestamptz not null default clock_timestamp()
);
create index if not exists affiliate_agreements_affiliate_idx on public.affiliate_agreements (affiliate_id, accepted_at desc);
create index if not exists affiliate_agreements_terms_idx on public.affiliate_agreements (terms_id);

drop trigger if exists affiliate_terms_versions_append_only on public.affiliate_terms_versions;
create trigger affiliate_terms_versions_append_only before update or delete on public.affiliate_terms_versions
  for each row execute function public.affiliate_append_only();
drop trigger if exists affiliate_agreements_append_only on public.affiliate_agreements;
create trigger affiliate_agreements_append_only before update or delete on public.affiliate_agreements
  for each row execute function public.affiliate_append_only();
drop trigger if exists affiliate_terms_versions_no_truncate on public.affiliate_terms_versions;
create trigger affiliate_terms_versions_no_truncate before truncate on public.affiliate_terms_versions
  for each statement execute function public.financial_no_truncate();
drop trigger if exists affiliate_agreements_no_truncate on public.affiliate_agreements;
create trigger affiliate_agreements_no_truncate before truncate on public.affiliate_agreements
  for each statement execute function public.financial_no_truncate();

-- Affiliates approved before there were terms to sign keep their working link. Set once, when the column is created.
do $$
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'affiliates' and column_name = 'agreement_grandfathered') then
    alter table public.affiliates add column agreement_grandfathered boolean not null default false;
    update public.affiliates set agreement_grandfathered = true where approved_at is not null;
  end if;
end $$;

-- ── 2. Version 1 ───────────────────────────────────────────────────────────────────────────────────────────────────
-- Plain text: blank lines separate paragraphs, and a short line that starts with a number and a full stop is a heading.
insert into public.affiliate_terms_versions (version, title, requires_acceptance, body)
values (1, 'CareHub Affiliate Programme Terms and Conditions', true, $terms$Welcome to the CareHub Affiliate Programme!

We appreciate your interest in partnering with CareHub. These terms explain how our affiliate programme works and what you can expect from us.

1. Commission

As a CareHub affiliate, you will earn {{commission_rate}} commission on every eligible and successfully completed sale made through your affiliate link. Your applicable commission percentage will be displayed on your dashboard. If CareHub updates the commission rate, the new rate will be communicated and reflected in your account.

2. Commission Payments

Your earnings will be calculated from verified eligible sales. Payments will be made at the end of the applicable payment cycle, following the platform's payment procedures. Please ensure that your payment details are accurate and up to date.

3. Your Role as an Affiliate

Affiliates are expected to promote CareHub honestly and professionally, share their affiliate links responsibly and provide accurate information about CareHub's products and services.

4. Earnings and Transparency

Only genuine, completed and eligible transactions qualify for commission. Where an order is cancelled or refunded, the related commission may be adjusted accordingly. Affiliates can monitor their referrals and earnings through their dashboard.

5. Programme Updates

CareHub may occasionally update its affiliate commission structure or programme terms. Any applicable changes will be communicated and made available for review and acceptance where necessary.

6. Our Partnership

We encourage a professional, respectful and transparent relationship between CareHub and its affiliates. Affiliates are expected to represent the platform responsibly.

7. Agreement and Acceptance

By signing and accepting these terms, the affiliate confirms that they have read and understood the conditions of the CareHub Affiliate Programme and agree to participate under them.$terms$)
on conflict (version) do nothing;

-- ── 3. Helpers (private) ───────────────────────────────────────────────────────────────────────────────────────────
-- What this affiliate is asked to sign now: the latest terms with their own rate written in, the programme figures, and
-- the fingerprint of all of it.
create or replace function public._affiliate_agreement_offer(p_affiliate_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  s public.affiliate_programme_settings := public._affiliate_settings();
  t public.affiliate_terms_versions;
  v_rate numeric := public._affiliate_effective_rate(p_affiliate_id);
  v jsonb;
begin
  select * into t from public.affiliate_terms_versions order by version desc limit 1;
  v := jsonb_build_object(
    'version', t.version, 'title', t.title,
    'text', replace(t.body, '{{commission_rate}}', trim_scale(v_rate)::text || '%'),
    'rate_percent', trim_scale(v_rate),
    'programme', jsonb_build_object('attribution_window_days', s.attribution_window_days,
       'commission_duration_months', s.commission_duration_months, 'min_payout_amount', trim_scale(s.min_payout_amount),
       'payout_schedule', s.payout_schedule));
  return v || jsonb_build_object('fingerprint', encode(sha256(convert_to(v::text, 'UTF8')), 'hex'),
    'terms_id', t.id, 'change_summary', t.change_summary, 'published_at', t.published_at);
end $$;

-- True once the affiliate has signed any version (or was approved before terms existed): their link may bring referrals.
create or replace function public._affiliate_may_refer(p_affiliate_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.affiliates a where a.id = p_affiliate_id and a.agreement_grandfathered)
      or exists (select 1 from public.affiliate_agreements g where g.affiliate_id = p_affiliate_id)
$$;

-- True while no signature covers the newest version that requires one.
create or replace function public._affiliate_must_sign(p_affiliate_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select max(g.terms_version) from public.affiliate_agreements g where g.affiliate_id = p_affiliate_id), 0)
       < (select max(t.version) from public.affiliate_terms_versions t where t.requires_acceptance)
$$;

create or replace function public._affiliate_agreement_list(p_affiliate_id uuid)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'terms_version', g.terms_version, 'terms_title', g.terms_title,
           'rate_percent', g.commission_rate_percent, 'signer_name', g.signer_name, 'accepted_at', g.accepted_at,
           'fingerprint', g.fingerprint) order by g.accepted_at desc), '[]'::jsonb)
    from public.affiliate_agreements g where g.affiliate_id = p_affiliate_id
$$;

create or replace function public._affiliate_agreement_state(a public.affiliates)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('must_sign', public._affiliate_must_sign(a.id), 'may_refer', public._affiliate_may_refer(a.id),
                            'offer', public._affiliate_agreement_offer(a.id), 'signed', public._affiliate_agreement_list(a.id))
$$;

-- ── 4. Signing, reading and publishing ─────────────────────────────────────────────────────────────────────────────
create or replace function public.affiliate_sign_agreement(p_fingerprint text, p_full_name text, p_signature_type text, p_signature text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  a public.affiliates;
  o jsonb;
  v_name text := btrim(regexp_replace(coalesce(p_full_name, ''), '[[:cntrl:][:space:]]+', ' ', 'g'));
  v_signature text := btrim(coalesce(p_signature, ''));
  v_id uuid;
begin
  select * into a from public.affiliates where user_id = auth.uid() for update;
  if not found then raise exception 'No affiliate account.' using errcode = '42501'; end if;
  if a.status <> 'active' then raise exception 'You can sign the agreement once your application is approved and your account is active.'; end if;
  if length(v_name) < 2 or length(v_name) > 120 then raise exception 'Enter your full name (2 to 120 characters).'; end if;
  if p_signature_type = 'typed' then
    v_signature := regexp_replace(v_signature, '[[:cntrl:][:space:]]+', ' ', 'g');
    if lower(v_signature) <> lower(v_name) then raise exception 'Type your signature exactly as your full name.'; end if;
  elsif p_signature_type = 'drawn' then
    if length(v_signature) > 300000 or v_signature !~ '^data:image/png;base64,[A-Za-z0-9+/]+=*$' then
      raise exception 'Draw your signature again.';
    end if;
  else
    raise exception 'Add your signature.';
  end if;

  -- The settings row is also locked by a rate change and by publishing, so what is checked here is what is stored.
  perform 1 from public.affiliate_programme_settings where id for share;
  o := public._affiliate_agreement_offer(a.id);
  if p_fingerprint is distinct from o->>'fingerprint' then
    raise exception 'The commission rate or terms changed while you were reading. Review the updated agreement and sign again.';
  end if;
  if o->>'fingerprint' = (select g.fingerprint from public.affiliate_agreements g where g.affiliate_id = a.id order by g.accepted_at desc limit 1) then
    raise exception 'You have already signed this agreement.';
  end if;

  insert into public.affiliate_agreements (affiliate_id, terms_id, terms_version, terms_title, terms_text, commission_rate_percent, programme,
                                           fingerprint, signer_name, signer_email, signer_user_id, signature_type, signature)
  values (a.id, (o->>'terms_id')::uuid, (o->>'version')::int, o->>'title', o->>'text', (o->>'rate_percent')::numeric, o->'programme',
          o->>'fingerprint', v_name, a.email, auth.uid(), p_signature_type, v_signature)
  returning id into v_id;
  perform public._affiliate_log(a.id, 'affiliate', 'agreement.signed', 'affiliate_agreements', v_id::text,
                                jsonb_build_object('version', o->'version', 'rate', o->'rate_percent', 'signature_type', p_signature_type));
  return public.affiliate_agreement_document(v_id);
end $$;

-- One signed agreement in full, for its signer or a platform administrator.
create or replace function public.affiliate_agreement_document(p_agreement_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare g public.affiliate_agreements;
begin
  select x.* into g from public.affiliate_agreements x join public.affiliates a on a.id = x.affiliate_id
   where x.id = p_agreement_id and (a.user_id = auth.uid() or public.is_platform_admin());
  if not found then raise exception 'Agreement not found.' using errcode = 'P0002'; end if;
  return to_jsonb(g) - 'signer_user_id';
end $$;

create or replace function public.admin_affiliate_terms()
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public._affiliate_require_admin();
  return jsonb_build_object(
    'versions', (select jsonb_agg(to_jsonb(t) || jsonb_build_object('signatures',
                   (select count(distinct g.affiliate_id) from public.affiliate_agreements g where g.terms_id = t.id)) order by t.version desc)
                   from public.affiliate_terms_versions t),
    'default_rate_percent', (public._affiliate_settings()).default_rate_percent,
    'active_affiliates', (select count(*) from public.affiliates where status = 'active'),
    'awaiting_signature', (select count(*) from public.affiliates a where a.status = 'active' and public._affiliate_must_sign(a.id)));
end $$;

create or replace function public.admin_affiliate_agreements(p_affiliate_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public._affiliate_require_admin();
  return jsonb_build_object('must_sign', public._affiliate_must_sign(p_affiliate_id), 'may_refer', public._affiliate_may_refer(p_affiliate_id),
                            'signed', public._affiliate_agreement_list(p_affiliate_id));
end $$;

-- p_based_on: the version the administrator edited, so two administrators cannot overwrite each other unseen.
create or replace function public.admin_affiliate_publish_terms(p_based_on integer, p_title text, p_body text,
                                                                p_requires_acceptance boolean, p_change_summary text)
returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t public.affiliate_terms_versions;
  v_body text := btrim(replace(coalesce(p_body, ''), chr(13), ''), E' \n\t');
  v_title text := btrim(coalesce(p_title, ''));
begin
  perform public._affiliate_require_admin();
  perform 1 from public.affiliate_programme_settings where id for update;
  select * into t from public.affiliate_terms_versions order by version desc limit 1;
  if p_based_on is distinct from t.version then
    raise exception 'Version % was published while you were editing. Reload and make your changes to it.', t.version;
  end if;
  if length(v_title) not between 5 and 150 then raise exception 'Enter a title (5 to 150 characters).'; end if;
  if length(v_body) not between 200 and 30000 then raise exception 'The terms must be between 200 and 30,000 characters.'; end if;
  if position('{{commission_rate}}' in v_body) = 0 then
    raise exception 'Keep {{commission_rate}} in the terms: it is replaced by each affiliate''s own rate.';
  end if;
  if replace(v_body, '{{commission_rate}}', '') ~ '\{\{|\}\}' then raise exception 'Only {{commission_rate}} can be used between double braces.'; end if;
  if p_requires_acceptance is null then raise exception 'Choose whether affiliates must sign again.'; end if;
  if length(btrim(coalesce(p_change_summary, ''))) not between 3 and 500 then
    raise exception 'Summarise what changed (3 to 500 characters). Affiliates see this.';
  end if;
  if v_title = t.title and v_body = t.body then raise exception 'The terms are unchanged.'; end if;

  insert into public.affiliate_terms_versions (version, title, body, requires_acceptance, change_summary, published_by)
  values (t.version + 1, v_title, v_body, p_requires_acceptance, btrim(p_change_summary), auth.uid());
  perform public._affiliate_log(null, 'admin', 'terms.published', 'affiliate_terms_versions', (t.version + 1)::text,
                                jsonb_build_object('requires_acceptance', p_requires_acceptance, 'summary', btrim(p_change_summary)));
  insert into public.admin_audit_log (actor_admin_id, action, target_table, target_id, before, after)
  values (auth.uid(), 'affiliate.terms_published', 'affiliate_terms_versions', (t.version + 1)::text, jsonb_build_object('version', t.version),
          jsonb_build_object('version', t.version + 1, 'requires_acceptance', p_requires_acceptance, 'summary', btrim(p_change_summary)));
  return t.version + 1;
end $$;

-- ── 5. The three functions of carehub_20270401 that depend on the agreement ────────────────────────────────────────
-- affiliate_my_dashboard: unchanged except that 'code' is null until the affiliate may refer, and 'agreement' is added.
create or replace function public.affiliate_my_dashboard()
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  a public.affiliates;
  s public.affiliate_programme_settings := public._affiliate_settings();
begin
  select * into a from public.affiliates where user_id = auth.uid();
  if not found then return null; end if;
  return jsonb_build_object(
    'affiliate', jsonb_build_object('id', a.id, 'full_name', a.full_name, 'email', a.email, 'phone', a.phone, 'country', a.country,
       'promotional_channels', to_jsonb(a.promotional_channels), 'profile_urls', to_jsonb(a.profile_urls),
       'audience_description', a.audience_description, 'status', a.status, 'status_reason', a.status_reason,
       'applied_at', a.applied_at, 'approved_at', a.approved_at, 'payout_method', a.payout_method, 'payout_details', a.payout_details,
       'payout_details_verified', a.payout_details_verified_at is not null),
    'code', (select c.code from public.affiliate_referral_codes c where c.affiliate_id = a.id and c.is_active and public._affiliate_may_refer(a.id)),
    'agreement', public._affiliate_agreement_state(a),
    'rate_percent', coalesce(a.commission_rate_override, s.default_rate_percent),
    'rate_is_override', a.commission_rate_override is not null,
    'programme', jsonb_build_object('attribution_window_days', s.attribution_window_days, 'commission_duration_months', s.commission_duration_months,
       'min_payout_amount', s.min_payout_amount, 'payout_schedule', s.payout_schedule),
    'stats', jsonb_build_object(
       'clicks', (select count(*) from public.affiliate_clicks k where k.affiliate_id = a.id),
       'registrations', (select count(*) from public.affiliate_referrals r where r.affiliate_id = a.id),
       'businesses_referred', (select count(*) from public.affiliate_referrals r where r.affiliate_id = a.id and r.review_status <> 'rejected'),
       'conversions', (select count(distinct c.business_id) from public.affiliate_commissions c where c.affiliate_id = a.id and c.entry_type = 'commission' and c.status <> 'rejected'),
       'eligible_payments', (select count(*) from public.affiliate_commissions c where c.affiliate_id = a.id and c.entry_type = 'commission' and c.status not in ('rejected', 'reversed')),
       'eligible_payment_value', (select coalesce(sum(c.base_amount), 0) from public.affiliate_commissions c where c.affiliate_id = a.id and c.entry_type = 'commission' and c.status not in ('rejected', 'reversed')),
       'earned', (select coalesce(sum(c.amount), 0) from public.affiliate_commissions c where c.affiliate_id = a.id and c.entry_type = 'commission' and c.status in ('pending', 'approved', 'paid')),
       'pending', (select coalesce(sum(c.amount), 0) from public.affiliate_commissions c where c.affiliate_id = a.id and c.entry_type = 'commission' and c.status = 'pending'),
       'approved', (select coalesce(sum(c.amount), 0) from public.affiliate_commissions c where c.affiliate_id = a.id and c.entry_type = 'commission' and c.status = 'approved'),
       'paid', (select coalesce(sum(c.amount), 0) from public.affiliate_commissions c where c.affiliate_id = a.id and c.entry_type = 'commission' and c.status = 'paid'),
       'clawback_outstanding', (select coalesce(-sum(c.amount), 0) from public.affiliate_commissions c where c.affiliate_id = a.id and c.entry_type = 'clawback' and c.status = 'approved')),
    'referrals', coalesce((select jsonb_agg(x order by x.attributed_at desc) from (
       select r.id, r.attributed_at, r.source, b.name as business_name, b.business_type, b.state,
              case when r.review_status = 'rejected' then 'rejected'
                   when r.eligible_until is not null and r.eligible_until < now() then 'expired'
                   else 'active' end as attribution_status,
              r.eligible_until,
              exists (select 1 from public.affiliate_commissions c where c.referral_id = r.id and c.entry_type = 'commission' and c.status <> 'rejected') as converted,
              (select count(*) from public.affiliate_commissions c where c.referral_id = r.id and c.entry_type = 'commission' and c.status not in ('rejected', 'reversed')) as eligible_payments
         from public.affiliate_referrals r join public.businesses b on b.id = r.business_id
        where r.affiliate_id = a.id order by r.attributed_at desc limit 500) x), '[]'::jsonb),
    'commissions', coalesce((select jsonb_agg(x order by x.created_at desc) from (
       select c.id, c.created_at, c.entry_type, b.name as business_name, c.payment_reference, c.payment_method, c.base_amount,
              c.rate_percent, c.amount, c.status, c.status_reason, c.paid_at
         from public.affiliate_commissions c join public.businesses b on b.id = c.business_id
        where c.affiliate_id = a.id order by c.created_at desc limit 500) x), '[]'::jsonb),
    'payouts', coalesce((select jsonb_agg(x order by x.created_at desc) from (
       select p.id, p.amount, p.status, p.created_at, p.paid_at, p.paid_on, p.payment_method, p.payment_reference
         from public.affiliate_payouts p where p.affiliate_id = a.id order by p.created_at desc limit 200) x), '[]'::jsonb));
end $$;

-- affiliate_track_click: unchanged except the _affiliate_may_refer condition.
create or replace function public.affiliate_track_click(p_code text, p_existing_token text, p_landing_path text,
                                                        p_referrer_host text, p_ip_hash text, p_ua_hash text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s public.affiliate_programme_settings := public._affiliate_settings();
  v_code public.affiliate_referral_codes;
  v_existing public.affiliate_clicks;
  v_token text;
  v_suspicious boolean;
  v_expires timestamptz;
begin
  if p_code is null or btrim(p_code) !~* '^[A-Z0-9]{6,20}$' then
    return jsonb_build_object('valid', false);
  end if;
  select c.* into v_code from public.affiliate_referral_codes c join public.affiliates a on a.id = c.affiliate_id
   where upper(c.code) = upper(btrim(p_code)) and c.is_active and a.status = 'active'
     and public._affiliate_may_refer(a.id);
  if not found then return jsonb_build_object('valid', false); end if;

  if p_existing_token ~ '^[0-9a-f]{64}$' then
    select * into v_existing from public.affiliate_clicks
     where token_hash = encode(sha256(convert_to(p_existing_token, 'UTF8')), 'hex') and expires_at > now() and converted_business_id is null;
  end if;

  v_suspicious := p_ip_hash is not null and (
    select count(*) from public.affiliate_clicks k
     where k.affiliate_id = v_code.affiliate_id and k.ip_hash = left(p_ip_hash, 128) and k.created_at > now() - interval '1 hour'
  ) >= s.suspicious_clicks_per_hour;

  if v_existing.id is not null and (s.attribution_model = 'first_click' or v_existing.affiliate_id = v_code.affiliate_id) then
    insert into public.affiliate_clicks (affiliate_id, code_id, outcome, ip_hash, ua_hash, landing_path, referrer_host, suspicious)
    values (v_code.affiliate_id, v_code.id, 'kept_existing', left(p_ip_hash, 128), left(p_ua_hash, 128), left(p_landing_path, 300), left(p_referrer_host, 255), v_suspicious);
    return jsonb_build_object('valid', true, 'token', null, 'kept_existing', true, 'expires_at', v_existing.expires_at);
  end if;

  v_token := encode(uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid()), 'hex');
  v_expires := now() + make_interval(days => s.attribution_window_days);
  insert into public.affiliate_clicks (affiliate_id, code_id, outcome, token_hash, expires_at, ip_hash, ua_hash, landing_path, referrer_host, suspicious)
  values (v_code.affiliate_id, v_code.id, 'issued', encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), v_expires,
          left(p_ip_hash, 128), left(p_ua_hash, 128), left(p_landing_path, 300), left(p_referrer_host, 255), v_suspicious);
  return jsonb_build_object('valid', true, 'token', v_token, 'kept_existing', false, 'expires_at', v_expires,
                            'max_age_seconds', s.attribution_window_days * 86400);
end $$;

-- affiliate_attribute_registration: unchanged except the two _affiliate_may_refer conditions.
create or replace function public.affiliate_attribute_registration(p_business_email text, p_token text, p_typed_code text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s public.affiliate_programme_settings := public._affiliate_settings();
  b record;
  v_click public.affiliate_clicks;
  v_code public.affiliate_referral_codes;
  a public.affiliates;
  v_source text;
  v_reason text;
  v_flags text[] := '{}';
  v_ref public.affiliate_referrals;
begin
  if coalesce(btrim(p_token), '') = '' and coalesce(btrim(p_typed_code), '') = '' then
    return jsonb_build_object('attributed', false, 'reason', 'no_referral');
  end if;
  select bz.id, bz.email, bz.phone, bz.referring_agent_id into b
    from public.businesses bz
   where lower(bz.email) = lower(btrim(p_business_email)) and bz.parent_business_id is null
   order by bz.created_at desc nulls last limit 1
   for update;
  if b.id is null then return jsonb_build_object('attributed', false, 'reason', 'business_not_found'); end if;
  if b.referring_agent_id is not null then return jsonb_build_object('attributed', false, 'reason', 'legacy_agent'); end if;
  if exists (select 1 from public.affiliate_referrals r where r.business_id = b.id) then
    return jsonb_build_object('attributed', false, 'reason', 'already_attributed');
  end if;

  if p_token ~ '^[0-9a-f]{64}$' then
    select * into v_click from public.affiliate_clicks where token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
    if v_click.id is not null then
      if v_click.expires_at <= now() then
        v_reason := 'expired';
      elsif v_click.converted_business_id is not null then
        v_reason := 'token_used';
      else
        select * into a from public.affiliates where id = v_click.affiliate_id and status = 'active' and public._affiliate_may_refer(id);
        if a.id is not null then
          v_source := 'link';
          select * into v_code from public.affiliate_referral_codes where id = v_click.code_id;
        else
          v_reason := 'affiliate_not_active';
        end if;
      end if;
    end if;
  end if;

  if v_source is null and coalesce(btrim(p_typed_code), '') ~* '^[A-Z0-9]{6,20}$' then
    select c.* into v_code from public.affiliate_referral_codes c join public.affiliates af on af.id = c.affiliate_id
     where upper(c.code) = upper(btrim(p_typed_code)) and c.is_active and af.status = 'active'
       and public._affiliate_may_refer(af.id);
    if v_code.id is not null then
      select * into a from public.affiliates where id = v_code.affiliate_id;
      v_source := 'code_entry';
      v_click := null;
    end if;
  end if;

  if v_source is null then
    return jsonb_build_object('attributed', false, 'reason', coalesce(v_reason, 'invalid_code'));
  end if;

  if lower(a.email) = lower(b.email) or exists (select 1 from auth.users u where u.id = a.user_id and lower(u.email) = lower(b.email)) then
    perform public._affiliate_log(a.id, 'system', 'attribution.self_referral_blocked', 'businesses', b.id::text, jsonb_build_object('source', v_source));
    return jsonb_build_object('attributed', false, 'reason', 'self_referral');
  end if;

  if public._affiliate_digits(a.phone) is not null and public._affiliate_digits(a.phone) = public._affiliate_digits(b.phone) then
    v_flags := array_append(v_flags, 'phone_matches_affiliate');
  end if;
  if v_click.id is not null and v_click.suspicious then
    v_flags := array_append(v_flags, 'suspicious_click_volume');
  end if;
  if (select count(*) from public.affiliate_referrals r where r.affiliate_id = a.id and r.attributed_at > now() - interval '24 hours') >= 10 then
    v_flags := array_append(v_flags, 'registration_burst');
  end if;

  insert into public.affiliate_referrals (affiliate_id, business_id, code_id, click_id, source, eligible_until, fraud_flags, review_status)
  values (a.id, b.id, v_code.id, v_click.id, v_source,
          case when s.commission_duration_months = 0 then null else now() + make_interval(months => s.commission_duration_months) end,
          v_flags, case when cardinality(v_flags) > 0 then 'flagged' else 'clear' end)
  returning * into v_ref;
  if v_click.id is not null then
    update public.affiliate_clicks set converted_business_id = b.id where id = v_click.id;
  end if;
  perform public._affiliate_log(a.id, 'system', 'attribution.created', 'affiliate_referrals', v_ref.id::text,
                                jsonb_build_object('business_id', b.id, 'source', v_source, 'flags', to_jsonb(v_flags)));
  return jsonb_build_object('attributed', true, 'referral_id', v_ref.id, 'source', v_source, 'flagged', cardinality(v_flags) > 0);
end $$;

-- ── 6. Row-level security and grants ───────────────────────────────────────────────────────────────────────────────
do $$
declare t text; f text;
begin
  foreach t in array array['affiliate_terms_versions', 'affiliate_agreements'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
    execute format('grant select on public.%I to authenticated, service_role', t);
  end loop;
  foreach f in array array['public._affiliate_agreement_offer(uuid)', 'public._affiliate_may_refer(uuid)', 'public._affiliate_must_sign(uuid)',
    'public._affiliate_agreement_list(uuid)', 'public._affiliate_agreement_state(public.affiliates)'] loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f);
  end loop;
  foreach f in array array['public.affiliate_sign_agreement(text,text,text,text)', 'public.affiliate_agreement_document(uuid)',
    'public.admin_affiliate_terms()', 'public.admin_affiliate_agreements(uuid)',
    'public.admin_affiliate_publish_terms(integer,text,text,boolean,text)', 'public.affiliate_my_dashboard()'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
  foreach f in array array['public.affiliate_track_click(text,text,text,text,text,text)', 'public.affiliate_attribute_registration(text,text,text)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

drop policy if exists "affiliate terms: platform admin" on public.affiliate_terms_versions;
create policy "affiliate terms: platform admin" on public.affiliate_terms_versions for select to authenticated using (public.is_platform_admin());
drop policy if exists "affiliate agreements: own or platform admin" on public.affiliate_agreements;
create policy "affiliate agreements: own or platform admin" on public.affiliate_agreements for select to authenticated
  using (public.is_platform_admin() or affiliate_id in (select id from public.affiliates where user_id = auth.uid()));

-- ── 7. Assertions ──────────────────────────────────────────────────────────────────────────────────────────────────
do $$
declare bad text;
begin
  select string_agg(p.oid::regprocedure::text, ', ') into bad from pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.proname like '%affiliate%' and has_function_privilege('anon', p.oid, 'execute');
  if bad is not null then raise exception 'anon can execute: %', bad; end if;
  if has_function_privilege('authenticated', 'public.affiliate_attribute_registration(text,text,text)', 'execute')
     or has_function_privilege('authenticated', 'public._affiliate_agreement_state(public.affiliates)', 'execute') then
    raise exception 'private affiliate functions must not be callable by signed-in users';
  end if;
  if has_table_privilege('authenticated', 'public.affiliate_agreements', 'insert, update, delete')
     or has_table_privilege('service_role', 'public.affiliate_agreements', 'insert, update, delete')
     or has_table_privilege('authenticated', 'public.affiliate_terms_versions', 'insert, update, delete')
     or has_table_privilege('service_role', 'public.affiliate_terms_versions', 'insert, update, delete') then
    raise exception 'terms and agreements must not be writable by API roles';
  end if;
  if not exists (select 1 from public.affiliate_terms_versions where requires_acceptance) then raise exception 'version 1 of the terms is missing'; end if;
end $$;

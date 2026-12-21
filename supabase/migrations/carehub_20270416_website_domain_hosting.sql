-- carehub_20270416_website_domain_hosting.sql
-- Status: APPLIED to production 2026-12-21 with the owner's go-ahead (version 20261221221835; pre-apply checks passed,
--   function bodies verified against this file). Applied after carehub_20270415_website_guest_checkout.sql (and after
--   carehub_20270413_website_pages.sql, whose website_public_site this file extends). Before applying, check that
--   production still matches what this file assumes, and stop if it does not:
--   * md5(prosrc) of request_website_domain = b6c990436b1decc98c42589757158b80 (20270335 as applied; read 2026-12-21);
--   * business_website_events_action_check allows exactly the eight 20270335 actions (read 2026-12-21);
--   * no website has a custom domain yet (0 of 3 on 2026-12-21), so no existing domain changes state.
--
-- WHAT
--   Custom domains connected through the hosting provider (Vercel) instead of by hand (website builder, Phase 5).
--   1. business_websites gains the hosting check: custom_domain_check (the last answer from the hosting provider: whether
--      the domain is attached to the hosting project, verified for it, and correctly configured; the DNS records the
--      provider asked for), custom_domain_checked_at, custom_domain_verified_at and custom_domain_attached_at.
--   2. business_website_events may also record 'domain_attached' and 'domain_detached'.
--   3. request_website_domain: unchanged rules, plus (a) a domain that is attached to the hosting project must be
--      disconnected (through the server, which detaches it from the hosting project first) before it can be changed or
--      removed, so the database never forgets a domain that is still attached; (b) a new domain starts with an empty check.
--   4. website_domain_record(website, domain, result, actor_id, actor_email) — service_role only: stores what the
--      hosting provider answered and derives custom_domain_status from it. 'verified' (the status website_resolve_host
--      serves) is set ONLY when the provider reports the domain attached, verified and not misconfigured. The client
--      cannot call it and cannot write these columns (business_websites has no client write grants, 20270335).
--   5. website_public_site also returns custom_domain, only when verified: the public site's canonical address.
--   6. website_public_sitemap() — the published websites (slug, verified custom domain, published_at) for the CareFind
--      sitemap, so a site with a verified domain is listed once, at its domain.
--
-- SECURITY
--   * Hosting credentials never reach the database: the CareHub server (api/_handlers/website-domain.js) holds
--     VERCEL_TOKEN and records only the provider's answer here.
--   * Authorisation is unchanged: the server first calls request_website_domain / website_can_manage AS THE USER (their
--     own JWT), then records the provider's answer with the service role.
--   * A domain is never served before the provider verified it; website_resolve_host is unchanged.
--
-- ROLLBACK
--   Restore request_website_domain and website_public_site from 20270335 / 20270413; DROP FUNCTION
--   website_domain_record(uuid, text, jsonb, uuid, text), website_public_sitemap(); restore the action CHECK; DROP the
--   four columns.

BEGIN;

-- 1. Hosting check columns ────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.business_websites
  ADD COLUMN IF NOT EXISTS custom_domain_check jsonb CHECK (custom_domain_check IS NULL OR jsonb_typeof(custom_domain_check) = 'object'),
  ADD COLUMN IF NOT EXISTS custom_domain_checked_at timestamptz,
  ADD COLUMN IF NOT EXISTS custom_domain_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS custom_domain_attached_at timestamptz;

-- 2. Event actions ────────────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.business_website_events DROP CONSTRAINT IF EXISTS business_website_events_action_check;
ALTER TABLE public.business_website_events ADD CONSTRAINT business_website_events_action_check
  CHECK (action IN ('created', 'published', 'unpublished', 'template_changed', 'address_changed',
                    'domain_requested', 'domain_status_changed', 'domain_removed', 'domain_attached', 'domain_detached'));

-- 3. Requesting / removing a domain ───────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.request_website_domain(p_business_id uuid, p_domain text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  w public.business_websites%ROWTYPE;
  v_domain text := lower(btrim(COALESCE(p_domain, '')));
BEGIN
  IF NOT public.website_can_manage(p_business_id) THEN
    RAISE EXCEPTION 'You are not allowed to manage this business''s website' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO w FROM public.business_websites WHERE business_id = p_business_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Save the website first' USING ERRCODE = 'P0002'; END IF;
  IF w.custom_domain IS NOT DISTINCT FROM NULLIF(v_domain, '') THEN
    RETURN jsonb_build_object('custom_domain', w.custom_domain, 'custom_domain_status', w.custom_domain_status);
  END IF;
  IF w.custom_domain_attached_at IS NOT NULL THEN
    RAISE EXCEPTION 'Disconnect % first', w.custom_domain USING ERRCODE = '55000';
  END IF;
  IF v_domain = '' THEN
    UPDATE public.business_websites
       SET custom_domain = NULL, custom_domain_status = 'none', custom_domain_check = NULL, custom_domain_checked_at = NULL,
           custom_domain_verified_at = NULL, updated_at = now()
     WHERE id = w.id;
    PERFORM public.website_log(w.id, p_business_id, 'domain_removed', NULL, jsonb_build_object('domain', w.custom_domain));
    RETURN jsonb_build_object('custom_domain', NULL, 'custom_domain_status', 'none');
  END IF;
  IF v_domain !~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$' OR v_domain ~ '(carefind|carehub|vercel)\.' THEN
    RAISE EXCEPTION 'Enter a domain you own, such as www.example.com' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.business_websites WHERE custom_domain = v_domain AND id <> w.id) THEN
    RAISE EXCEPTION 'That domain is already used by another website' USING ERRCODE = '23505';
  END IF;
  UPDATE public.business_websites
     SET custom_domain = v_domain, custom_domain_status = 'pending', custom_domain_check = NULL, custom_domain_checked_at = NULL,
         custom_domain_verified_at = NULL, updated_at = now()
   WHERE id = w.id;
  PERFORM public.website_log(w.id, p_business_id, 'domain_requested', NULL, jsonb_build_object('domain', v_domain));
  RETURN jsonb_build_object('custom_domain', v_domain, 'custom_domain_status', 'pending');
END;
$$;
REVOKE ALL ON FUNCTION public.request_website_domain(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_website_domain(uuid, text) TO authenticated, service_role;

-- 4. The hosting provider's answer ────────────────────────────────────────────────────────────────────────────────────
-- p_result (built by the server from the provider's responses; anything else in it is dropped):
--   attached       bool   the domain is on the hosting project
--   detached       bool   the server has just removed it from the hosting project
--   verified       bool   the provider verified the domain for the project (ownership)
--   misconfigured  bool   the provider cannot serve it yet (DNS not pointing at it / no certificate possible)
--   configured_by  text   how the provider sees the DNS: A | CNAME | http | dns-01 | null
--   verification   [{type, domain, value, reason}]   ownership records the provider asked for
--   records        [{type, name, value}]             records that point the domain at the hosting
--   error          {code, message}                   a definite refusal (e.g. the domain belongs to someone else)
CREATE OR REPLACE FUNCTION public.website_domain_record(
  p_website_id uuid, p_domain text, p_result jsonb, p_actor_id uuid DEFAULT NULL, p_actor_email text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  w public.business_websites%ROWTYPE;
  r jsonb := COALESCE(p_result, '{}'::jsonb);
  v_check jsonb;
  v_status text;
  v_attached boolean := COALESCE((r ->> 'attached')::boolean, false);
  v_verified boolean := COALESCE((r ->> 'verified')::boolean, false);
  v_misconfigured boolean := COALESCE((r ->> 'misconfigured')::boolean, true);
  v_error boolean := jsonb_typeof(r -> 'error') = 'object';
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501'; END IF;
  IF jsonb_typeof(r) <> 'object' THEN RAISE EXCEPTION 'Invalid result' USING ERRCODE = '22023'; END IF;
  SELECT * INTO w FROM public.business_websites WHERE id = p_website_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Website not found' USING ERRCODE = 'P0002'; END IF;
  -- The domain changed while the provider was being asked: the answer is about another domain.
  IF w.custom_domain IS DISTINCT FROM lower(btrim(COALESCE(p_domain, ''))) THEN
    RETURN jsonb_build_object('stale', true, 'custom_domain', w.custom_domain, 'custom_domain_status', w.custom_domain_status);
  END IF;

  IF COALESCE((r ->> 'detached')::boolean, false) THEN
    UPDATE public.business_websites
       SET custom_domain_attached_at = NULL, custom_domain_check = NULL, custom_domain_checked_at = now(),
           custom_domain_verified_at = NULL,
           custom_domain_status = CASE WHEN custom_domain_status = 'verified' THEN 'pending' ELSE custom_domain_status END,
           updated_at = now()
     WHERE id = w.id;
    INSERT INTO public.business_website_events (website_id, business_id, action, detail, actor_id, actor_email)
    VALUES (w.id, w.business_id, 'domain_detached', jsonb_build_object('domain', w.custom_domain), p_actor_id, p_actor_email);
    RETURN jsonb_build_object('custom_domain', w.custom_domain, 'custom_domain_status',
                              CASE WHEN w.custom_domain_status = 'verified' THEN 'pending' ELSE w.custom_domain_status END, 'attached', false);
  END IF;

  -- Only known keys, bounded sizes; nothing the provider sends is stored verbatim.
  v_check := jsonb_build_object(
    'attached', v_attached,
    'verified', v_verified,
    'misconfigured', v_misconfigured,
    'configured_by', CASE WHEN r ->> 'configured_by' IN ('A', 'CNAME', 'http', 'dns-01') THEN r ->> 'configured_by' END,
    'verification', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('type', upper(left(v ->> 'type', 10)), 'domain', left(v ->> 'domain', 253),
                                          'value', left(v ->> 'value', 512), 'reason', left(v ->> 'reason', 200)) ORDER BY o)
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(r -> 'verification') = 'array' THEN r -> 'verification' ELSE '[]'::jsonb END)
             WITH ORDINALITY AS x(v, o)
       WHERE o <= 10 AND jsonb_typeof(v) = 'object' AND upper(v ->> 'type') IN ('TXT', 'CNAME', 'A', 'AAAA', 'NS')), '[]'::jsonb),
    'records', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('type', upper(left(v ->> 'type', 10)), 'name', left(v ->> 'name', 253),
                                          'value', left(v ->> 'value', 512)) ORDER BY o)
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(r -> 'records') = 'array' THEN r -> 'records' ELSE '[]'::jsonb END)
             WITH ORDINALITY AS x(v, o)
       WHERE o <= 10 AND jsonb_typeof(v) = 'object' AND upper(v ->> 'type') IN ('TXT', 'CNAME', 'A', 'AAAA', 'NS')), '[]'::jsonb),
    'error', CASE WHEN v_error THEN jsonb_build_object('code', left(r -> 'error' ->> 'code', 60), 'message', left(r -> 'error' ->> 'message', 300)) END
  );

  v_status := CASE
    WHEN v_error THEN 'failed'
    WHEN v_attached AND v_verified AND NOT v_misconfigured THEN 'verified'
    -- Already serving, and the provider now reports a DNS problem: keep serving (requests that still arrive are
    -- answered) and show the problem; the owner is told to fix the records.
    WHEN v_attached AND v_verified AND w.custom_domain_status = 'verified' THEN 'verified'
    ELSE 'pending'
  END;

  UPDATE public.business_websites
     SET custom_domain_check = v_check,
         custom_domain_checked_at = now(),
         custom_domain_attached_at = CASE WHEN v_attached THEN COALESCE(custom_domain_attached_at, now()) ELSE NULL END,
         custom_domain_verified_at = CASE WHEN v_status = 'verified' THEN COALESCE(custom_domain_verified_at, now()) ELSE NULL END,
         custom_domain_status = v_status,
         updated_at = now()
   WHERE id = w.id;

  IF v_attached AND w.custom_domain_attached_at IS NULL THEN
    INSERT INTO public.business_website_events (website_id, business_id, action, detail, actor_id, actor_email)
    VALUES (w.id, w.business_id, 'domain_attached', jsonb_build_object('domain', w.custom_domain), p_actor_id, p_actor_email);
  END IF;
  IF v_status <> w.custom_domain_status THEN
    INSERT INTO public.business_website_events (website_id, business_id, action, detail, actor_id, actor_email)
    VALUES (w.id, w.business_id, 'domain_status_changed',
            jsonb_build_object('domain', w.custom_domain, 'from', w.custom_domain_status, 'to', v_status, 'source', 'hosting'),
            p_actor_id, p_actor_email);
  END IF;

  RETURN jsonb_build_object('custom_domain', w.custom_domain, 'custom_domain_status', v_status, 'check', v_check);
END;
$$;
REVOKE ALL ON FUNCTION public.website_domain_record(uuid, text, jsonb, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.website_domain_record(uuid, text, jsonb, uuid, text) TO service_role;

-- 5. The public site's canonical address ──────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.website_public_site(p_slug text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'id', w.id,
    'slug', w.slug,
    'template', w.published_template,
    'content', public.website_public_content(w.published),
    'published_at', w.published_at,
    'custom_domain', CASE WHEN w.custom_domain_status = 'verified' THEN w.custom_domain END,
    'business', jsonb_build_object('id', b.id, 'name', b.name, 'business_type', b.business_type, 'city', b.city, 'state', b.state),
    'commerce_enabled', public.is_ecommerce_vendor_approved(b.id)
  )
  FROM public.business_websites w
  JOIN public.businesses b ON b.id = w.business_id
  WHERE w.slug = lower(btrim(p_slug)) AND w.status = 'published'
$$;
REVOKE ALL ON FUNCTION public.website_public_site(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.website_public_site(text) TO anon, authenticated, service_role;

-- 6. Published websites for the sitemap ───────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.website_public_sitemap()
RETURNS TABLE (slug text, custom_domain text, published_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT w.slug, CASE WHEN w.custom_domain_status = 'verified' THEN w.custom_domain END, w.published_at
    FROM public.business_websites w
   WHERE w.status = 'published'
   ORDER BY w.slug
$$;
REVOKE ALL ON FUNCTION public.website_public_sitemap() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.website_public_sitemap() TO anon, authenticated, service_role;

COMMIT;

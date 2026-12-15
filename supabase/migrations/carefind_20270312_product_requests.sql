-- ─────────────────────────────────────────────────────────────────────────────
-- carefind_20270312_product_requests
-- Platform update Part E (item 15): docs/architecture/CareFind-Product-Requests.md (E-a).
--
-- WHAT
-- 1. product_requests: what a shopper could not find, how to reach them, an optional photo, and the CareFind team's
--    follow-up (status, note, who and when).
-- 2. Only the server reads or writes it (service role): RLS on with no policies, and no privileges for anon or
--    authenticated. Contact details never reach the browser except through the admin API.
-- 3. Kept: DELETE is refused, and what the shopper submitted cannot be changed afterwards (only the follow-up fields and
--    a photo attached once). A deleted account keeps its requests, with user_id cleared.
-- 4. submit_product_request(): validates and inserts in one step, with rate limits held in the database so they apply
--    across serverless instances: 5 an hour from one network (ip_hash), 5 a day for one phone or email.
-- 5. Private bucket product-request-photos (5 MB, JPEG/PNG/WebP), no storage policies: the server writes and signs.
--
-- SECURITY IMPLICATIONS
-- * Personal data (name, phone, email, area) is readable only by the service role, used by /api/product-request and
--   /api/admin-auth; the admin API checks the `product_requests` permission and audits photo views and status changes.
-- * ip_hash is a keyed hash computed by the server; the network address itself is never stored.
-- * submit_product_request is executable by service_role only.
--
-- ROLLBACK (only while no request has been submitted)
--   DROP FUNCTION public.submit_product_request(text, text, text, text, text, text, text, text, uuid);
--   DROP TABLE public.product_requests;  (needs the delete guard dropped first if rows exist: they are retained data)
--   DELETE FROM storage.buckets WHERE id = 'product-request-photos';  (only if empty)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.product_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_name text NOT NULL CHECK (char_length(btrim(product_name)) BETWEEN 2 AND 120),
  details text CHECK (details IS NULL OR char_length(details) <= 1000),
  search_query text CHECK (search_query IS NULL OR char_length(search_query) <= 200),
  requester_name text NOT NULL CHECK (char_length(btrim(requester_name)) BETWEEN 2 AND 120),
  phone text CHECK (phone IS NULL OR phone ~ '^\+?[0-9]{7,15}$'),
  email text CHECK (email IS NULL OR (char_length(email) <= 254 AND email ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$')),
  location text CHECK (location IS NULL OR char_length(location) <= 120),
  photo_path text CHECK (photo_path IS NULL OR photo_path ~ '^[0-9a-f-]{36}/photo\.(jpg|png|webp)$'),
  user_id uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  ip_hash text CHECK (ip_hash IS NULL OR ip_hash ~ '^[0-9a-f]{64}$'),
  source text NOT NULL DEFAULT 'products_search' CHECK (source IN ('products_search')),
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'in_progress', 'found', 'not_available', 'closed')),
  admin_note text CHECK (admin_note IS NULL OR char_length(admin_note) <= 2000),
  handled_by uuid REFERENCES public.admin_users (id) ON DELETE SET NULL,
  handled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT product_requests_contact CHECK (phone IS NOT NULL OR email IS NOT NULL)
);

COMMENT ON TABLE public.product_requests IS
  'Products shoppers asked CareFind to find or source (Part E). Server-only: RLS on, no policies. Rows are retained (DELETE refused). carefind_20270312.';

CREATE INDEX IF NOT EXISTS product_requests_created_idx ON public.product_requests (created_at DESC);
CREATE INDEX IF NOT EXISTS product_requests_status_idx ON public.product_requests (status, created_at DESC);
CREATE INDEX IF NOT EXISTS product_requests_ip_recent_idx ON public.product_requests (ip_hash, created_at DESC) WHERE ip_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS product_requests_phone_idx ON public.product_requests (phone, created_at DESC) WHERE phone IS NOT NULL;
CREATE INDEX IF NOT EXISTS product_requests_email_idx ON public.product_requests (lower(email), created_at DESC) WHERE email IS NOT NULL;

ALTER TABLE public.product_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.product_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.product_requests TO service_role;

-- What the shopper submitted is fixed; only the follow-up changes, and a photo can be attached once.
CREATE OR REPLACE FUNCTION public.product_requests_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Product requests are kept: they cannot be deleted.' USING ERRCODE = '42501';
  END IF;
  IF NEW.product_name IS DISTINCT FROM OLD.product_name
     OR NEW.details IS DISTINCT FROM OLD.details
     OR NEW.search_query IS DISTINCT FROM OLD.search_query
     OR NEW.requester_name IS DISTINCT FROM OLD.requester_name
     OR NEW.phone IS DISTINCT FROM OLD.phone
     OR NEW.email IS DISTINCT FROM OLD.email
     OR NEW.location IS DISTINCT FROM OLD.location
     OR NEW.ip_hash IS DISTINCT FROM OLD.ip_hash
     OR NEW.source IS DISTINCT FROM OLD.source
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.id IS DISTINCT FROM OLD.id
     -- user_id may only be cleared (account deleted), never set or changed.
     OR (NEW.user_id IS DISTINCT FROM OLD.user_id AND NEW.user_id IS NOT NULL)
     -- A photo can be attached once, and never removed or replaced.
     OR (OLD.photo_path IS NOT NULL AND NEW.photo_path IS DISTINCT FROM OLD.photo_path)
  THEN
    RAISE EXCEPTION 'What the requester submitted cannot be changed.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS product_requests_guard ON public.product_requests;
CREATE TRIGGER product_requests_guard
  BEFORE UPDATE OR DELETE ON public.product_requests
  FOR EACH ROW EXECUTE FUNCTION public.product_requests_guard();

-- Submission, called by the server only. Returns the new request's id; raises P0001 with a readable message when a
-- rate limit is reached, 22023 for invalid input (the server validates first; this is the backstop).
CREATE OR REPLACE FUNCTION public.submit_product_request(
  p_product_name text,
  p_details text,
  p_search_query text,
  p_requester_name text,
  p_phone text,
  p_email text,
  p_location text,
  p_ip_hash text,
  p_user_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_id uuid;
  v_phone text := nullif(btrim(coalesce(p_phone, '')), '');
  v_email text := nullif(lower(btrim(coalesce(p_email, ''))), '');
BEGIN
  IF v_phone IS NULL AND v_email IS NULL THEN
    RAISE EXCEPTION 'Give a phone number or an email address so the team can reach you.' USING ERRCODE = '22023';
  END IF;

  -- One submission at a time per network, so two parallel requests cannot both pass the count.
  IF p_ip_hash IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('product_requests:' || p_ip_hash));
    IF (SELECT count(*) FROM public.product_requests
         WHERE ip_hash = p_ip_hash AND created_at > now() - interval '1 hour') >= 5 THEN
      RAISE EXCEPTION 'You have sent several requests in the last hour. Please try again later.' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF (SELECT count(*) FROM public.product_requests
       WHERE created_at > now() - interval '1 day'
         AND ((v_phone IS NOT NULL AND phone = v_phone) OR (v_email IS NOT NULL AND lower(email) = v_email))) >= 5 THEN
    RAISE EXCEPTION 'This contact has sent several requests today. Please try again tomorrow.' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.product_requests
    (product_name, details, search_query, requester_name, phone, email, location, ip_hash, user_id)
  VALUES
    (btrim(p_product_name), nullif(btrim(coalesce(p_details, '')), ''), nullif(btrim(coalesce(p_search_query, '')), ''),
     btrim(p_requester_name), v_phone, v_email, nullif(btrim(coalesce(p_location, '')), ''), p_ip_hash, p_user_id)
  RETURNING id INTO v_id;
  RETURN v_id;
EXCEPTION
  WHEN check_violation OR not_null_violation THEN
    RAISE EXCEPTION 'Some details are missing or not valid. Check the form and try again.' USING ERRCODE = '22023';
END;
$$;

REVOKE ALL ON FUNCTION public.submit_product_request(text, text, text, text, text, text, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_product_request(text, text, text, text, text, text, text, text, uuid) TO service_role;

-- Private bucket for the optional photo. No storage policies: only the server (service role) uploads and signs links.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('product-request-photos', 'product-request-photos', false, 5242880, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO UPDATE
   SET public = false,
       file_size_limit = EXCLUDED.file_size_limit,
       allowed_mime_types = EXCLUDED.allowed_mime_types;

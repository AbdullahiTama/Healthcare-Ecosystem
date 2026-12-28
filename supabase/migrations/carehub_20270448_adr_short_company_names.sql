-- ─────────────────────────────────────────────────────────────────────────────
-- ADR: suggest companies whose distinctive name is two letters. 2026-12-28.
-- Status: APPLIED 2026-12-28 with the owner's approval (version 20261228143640); live body md5-matches. Tested on PGlite
-- (apps/carefind/src/test/adr/companyRegistrationMatch.db.test.js). Apply after carehub_20270447.
--
-- PROBLEM (found in the live check of 20270447): the distinctive part had to be three letters or more, so a report naming
--   "JJ Pharma" was not matched to the registered "JJ Pharmaceuticals" (both "jj").
-- WHAT: adr_company_name_matches also accepts two-letter distinctive names when they are exactly equal. The rest of the
--   body is unchanged (live md5 of prosrc 520014698f8ed100dcbc8414fa94290c on 2026-12-28).
-- SECURITY: unchanged. Suggestions and reviewer alerts only; nothing is routed by name; no API role may execute it.
-- ROLLBACK: re-run adr_company_name_matches from carehub_20270447.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.adr_company_name_matches(p_business_id uuid, p_text text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH typed AS (
    SELECT lower(regexp_replace(btrim(coalesce(p_text, '')), '\s+', ' ', 'g')) AS t, public.adr_company_name_key(p_text) AS k
  ), names AS (
    SELECT b.name AS n FROM businesses b WHERE b.id = p_business_id
    UNION ALL
    SELECT a.alias FROM business_aliases a WHERE a.business_id = p_business_id AND a.is_approved IS TRUE
  )
  SELECT EXISTS (
    SELECT 1 FROM typed, names, LATERAL (SELECT public.adr_company_name_key(names.n) AS k) nk
     WHERE length(typed.t) >= 3
       AND (position(typed.t IN lower(names.n)) > 0
            -- One distinctive name holds the other as whole words.
            OR (length(typed.k) >= 2 AND typed.k = nk.k)
            OR (length(typed.k) >= 3 AND length(nk.k) >= 3
                AND (position(' ' || typed.k || ' ' IN ' ' || nk.k || ' ') > 0
                     OR position(' ' || nk.k || ' ' IN ' ' || typed.k || ' ') > 0)))
  )
$$;

REVOKE ALL ON FUNCTION public.adr_company_name_matches(uuid, text) FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- Master Catalog duplicates: never suggest a pair whose generic names or strengths differ
-- (owner review 2026-12-01, item 4, for the Master Catalog; CODE_AUDIT A68)
-- Docs: docs/architecture/Product-Duplicate-Detection.md
--
-- STATUS: APPLIED 2026-12-02 as version 20261202104329, with the owner's go-ahead (given knowing the effect below).
--   Tested on PGlite (apps/carefind/src/test/catalogue/cataloguePairsGenericStrength.db.test.js). Live dry run (rolled
--   back, each business's suggestions as its owner): 143 suggestions became 141 in 18 businesses; dropped: Ciprotab
--   eye/ear drops vs Ciprotab-D (different products) and two IV giving sets whose generic names are worded differently
--   (likely one product; hidden by the owner's rule, can still be merged by hand). Probed after: 141 suggestions, an
--   outsider sees none, anon cannot execute.
--
-- PROBLEM
-- -------
-- The owner's rule for duplicates is brand name, generic name and strength together (applied to Inventory in the app,
-- lib/productMatches.js). The Master Catalog's duplicate review (catalogue_pairs, carehub_20270128) pairs items by the
-- same barcode, the same letters and digits in the name, or a near-identical name with the same numbers. It never
-- looked at the generic_name and strength columns, so two items whose names read alike were suggested as duplicates
-- even when their generic names (or recorded strengths) differ.
--
-- FIX
-- ---
-- catalogue_pairs, as in carehub_20270128, plus: a 'name' or 'similar' pair is not suggested when both items have a
-- generic name and they differ, or both have a strength and they differ (case, spaces and punctuation ignored). A blank
-- generic name or strength does not decide, as in Inventory. A shared barcode is still always suggested: one barcode is
-- one product. Dismissals, ordering and the security checks are unchanged.
--
-- SECURITY IMPLICATIONS
-- ---------------------
-- None: the same read-only function with one more condition. Same ownership check (nothing for a business outside
-- current_business_ids()), same grants.
--
-- ROLLBACK
-- --------
-- Re-create catalogue_pairs from carehub_20270128_catalogue_pairs_speed.sql.
-- ============================================================================

BEGIN;

create or replace function public.catalogue_pairs(p_business_id uuid)
returns table (item_a uuid, item_b uuid, reason text, score real)
language sql stable security definer set search_path = public, pg_temp as $$
  with items as (
    select m.id, m.name_key, nullif(btrim(m.barcode), '') as barcode,
           regexp_replace(m.name_key, '[^a-z0-9]', '', 'g') as squashed,
           btrim(regexp_replace(m.name_key, '[^0-9]+', ' ', 'g')) as numbers,
           -- Generic name and strength, compared without case, spaces or punctuation; '' when not recorded.
           regexp_replace(lower(coalesce(m.generic_name, '')), '[^a-z0-9]', '', 'g') as generic_key,
           regexp_replace(lower(coalesce(m.strength, '')), '[^a-z0-9.%/]', '', 'g') as strength_key
      from public.master_products m
     where m.business_id = p_business_id and m.archived_at is null
       and p_business_id in (select public.current_business_ids())
  ), words as (
    select distinct i.id, w.word from items i, unnest(regexp_split_to_array(i.name_key, '[^a-z]+')) as w(word)
     where length(w.word) >= 4
  ), candidates as (
    select distinct x.id as a, y.id as b from words x join words y on y.word = x.word and x.id < y.id
  ), found as (
    select x.id as a, y.id as b, 'barcode' as reason, 1.0::real as score, 1 as strength
      from items x join items y on y.barcode = x.barcode and x.id < y.id
    union all
    select x.id, y.id, 'name', 0.99::real, 2
      from items x join items y on y.squashed = x.squashed and x.squashed <> '' and x.id < y.id
     where (x.generic_key = '' or y.generic_key = '' or x.generic_key = y.generic_key)
       and (x.strength_key = '' or y.strength_key = '' or x.strength_key = y.strength_key)
    union all
    select x.id, y.id, 'similar', similarity(x.name_key, y.name_key), 3
      from candidates c join items x on x.id = c.a join items y on y.id = c.b
     where x.numbers = y.numbers
       and similarity(x.name_key, y.name_key) >= 0.8
       and not public.catalogue_size_variants(x.name_key, y.name_key)
       and (x.generic_key = '' or y.generic_key = '' or x.generic_key = y.generic_key)
       and (x.strength_key = '' or y.strength_key = '' or x.strength_key = y.strength_key)
  )
  select distinct on (f.a, f.b) f.a, f.b, f.reason, f.score
    from found f
   where not exists (select 1 from public.catalogue_duplicate_dismissals d where d.item_a = f.a and d.item_b = f.b)
   order by f.a, f.b, f.strength
$$;

revoke all on function public.catalogue_pairs(uuid) from public, anon;
grant execute on function public.catalogue_pairs(uuid) to authenticated, service_role;

COMMIT;

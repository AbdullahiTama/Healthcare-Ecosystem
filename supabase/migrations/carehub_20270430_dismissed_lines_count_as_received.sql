-- ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- carehub_20270430_dismissed_lines_count_as_received
-- A purchase line marked "Already added by hand" counts its quantity as received, so editing, deleting or
-- bulk-editing the purchase never adds that stock a second time. CODE_AUDIT A173 (follow-up to A143,
-- carehub_20270410).
-- Docs:  docs/architecture/Purchase-Inventory-Sync.md (§ Lines marked "Already added by hand")
-- Tests: scripts/db-tests/purchaseDismissedLines.pglite.mjs (PGlite, on the live purchase chain; it checks first that
--        the functions it patches have the live md5s below)
--
-- Status: APPLIED to production 2026-12-26 (version 20261226205823), after these read-only pre-checks, all as
-- expected on the day:
--   * live md5(prosrc): edit_purchase 842c2d3548ecaf738998987fb06ad080 (carehub_20270223 + the carehub_20270304
--     patch), get_purchase_for_edit e25066bdcff982372dfad089a670b0a0, purchase_line_received
--     f0325421fadea1bf0ec071c04c387ed2, delete_purchases a766ee7ecfe187601824bd2e5801146d, bulk_edit_purchases
--     8f7fcd72435276a549bff80784cc8e7f, dismiss_purchase_inventory_sync 7c76f086257d362f56cb975007616ef1
--     (all as on 2026-12-26). The migration refuses, changing nothing, if any line it patches is not found exactly
--     once.
--   * SELECT count(*) FROM purchase_inventory_sync_dismissals;   -- 0 on 2026-12-26. If not 0, the migration fills
--     the new column for them, and refuses if any dismissed line has stock movements (see step 1).
--   Afterwards the live md5(prosrc) equalled PGlite's (listed in the docs, § Rollout), purchase_line_hand_added
--   (2df22cfbf94270063695d18828ab56a9) was executable only by postgres and service_role, and a probe on a QA test
--   business, rolled back, behaved as the suite says.
-- ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
--
-- WHY (found 2026-12-26 while working out how a pharmacy should fix a purchase line; reproduced on PGlite)
-- carehub_20270410 lets a person mark a purchase line whose stock never reached Inventory as "Already added by hand"
-- (dismiss_purchase_inventory_sync: "I checked Inventory: this stock is already there, so it must not be added
-- again"). Only the sync banner read that record. Edit Purchase, bulk edit and delete work from what a line has
-- added (its pre-ledger ledger_base plus purchase_line_received, the line's stock-ledger movements), which is 0 for
-- a marked line, so:
--   * any later save of Edit Purchase on that purchase, even with nothing changed on the line, added the whole
--     quantity again (a 'correction' of +qty), and the edit form showed it as "Stock 8 → 14";
--   * picking a product on a marked line that matched no product received the quantity into it;
--   * bulk edit skipped the purchase ("its stock in Inventory differs from its quantities");
--   * deleting the purchase took nothing back for the marked line, while removing that line in Edit Purchase
--     (after the bug above) took back what the edit had added.
-- No line had been marked yet (0 rows on 2026-12-26), so no stock was wrong.
--
-- WHAT
-- 1. purchase_inventory_sync_dismissals.product_id: the product the line stocked when it was marked (NULL: the line
--    matched no product). Filled by dismiss_purchase_inventory_sync from now on. Rows already there are filled from
--    their purchase (or its deleted copy) the same way; a dismissed line that already has stock movements was edited
--    since it was marked and may have had its stock added twice, so the migration refuses and names the count.
-- 2. purchase_line_hand_added(business, purchase, line, product): the quantity marked on that line while it stocked
--    that product (NULL product: while it matched none). Not executable by API roles.
-- 3. purchase_line_received(business, purchase, line, product) adds it. Its four readers then treat a marked line
--    exactly like a received one, through the rules they already have:
--      * edit_purchase: the same product and quantity move nothing; another quantity moves the difference; another
--        product takes the marked units back from the old one and receives the line into the new one; a removed line
--        gives them back;
--      * get_purchase_for_edit: received (and so the form's stock preview and lowest quantity) includes them;
--      * bulk_edit_purchases: a marked line whose quantity is unchanged no longer makes it skip the purchase;
--      * delete_purchases: takes them back with the rest of the purchase (restore puts them back).
-- 4. A line marked while it matched no product is treated as a pre-ledger line that matches no product: its stock is
--    somewhere nobody can identify. edit_purchase keeps its product and quantity (and refuses to remove it),
--    get_purchase_for_edit reports it locked, delete_purchases keeps the purchase (reason 'hand_added'), and
--    bulk_edit_purchases does not skip for it (edit_purchase leaves it as it is).
--    get_purchase_for_edit also says which lines were marked ('dismissed'), so the form can say why one is locked.
-- The patches replace exact lines of the live bodies (as carehub_20270304 did); everything else in them stays
-- byte for byte, with the same owner, SECURITY DEFINER, search_path and grants. purchase_line_sync_state and the
-- sync banner are unchanged: a marked line is still 'dismissed' and is never offered again.
--
-- SECURITY
-- * No permission or tenant check changes: each patched function checks the caller as before, and the helper is
--   SECURITY INVOKER, called only from them. The only new output is get_purchase_for_edit's 'dismissed' flag, which
--   members of the business can already read in purchase_inventory_sync_dismissals.
-- * purchase_inventory_sync_dismissals stays append-only for everyone; the backfill in step 1 turns its trigger off
--   inside this migration's own transaction (ALTER TABLE holds an exclusive lock until it commits), and only when
--   there are rows to fill.
--
-- ROLLBACK (one transaction)
--   Re-create get_purchase_for_edit and purchase_line_received from carehub_20261229, delete_purchases and
--   bulk_edit_purchases from carehub_20270114, dismiss_purchase_inventory_sync from carehub_20270410, and
--   edit_purchase from carehub_20270223 followed by carehub_20270304's "$patch$" block; then
--   DROP FUNCTION public.purchase_line_hand_added(uuid, uuid, text, uuid);
--   The product_id column can stay (nothing else reads it). The test suite runs exactly this and checks the md5s.
--
-- VERIFY
--   SELECT md5(prosrc) FROM pg_proc WHERE proname IN (...the six above...);   -- the post-apply md5s in the docs
--   SELECT position('carehub_20270430' IN prosrc) > 0 FROM pg_proc WHERE proname IN ('edit_purchase',
--          'get_purchase_for_edit', 'delete_purchases', 'bulk_edit_purchases', 'dismiss_purchase_inventory_sync');
--   SELECT proacl FROM pg_proc WHERE proname = 'purchase_line_hand_added';            -- postgres, service_role only
-- ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────

-- ── 1. Which product a marked line stocked ──────────────────────────────────────────────────────────────────────
DO $column$
DECLARE
  r         record;
  v_p       public.purchases%ROWTYPE;
  v_found   boolean;
  v_edited  integer;
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'purchase_inventory_sync_dismissals' AND column_name = 'product_id') THEN
    RETURN;   -- already added (and filled) by an earlier run
  END IF;
  ALTER TABLE public.purchase_inventory_sync_dismissals ADD COLUMN product_id uuid;
  IF NOT EXISTS (SELECT 1 FROM public.purchase_inventory_sync_dismissals) THEN
    RETURN;
  END IF;

  -- A line is marked only while nothing of it is in the stock ledger. Movements since then mean an edit (before this
  -- fix) added its stock again: someone must look at those lines before they count as received.
  SELECT count(*) INTO v_edited
    FROM public.purchase_inventory_sync_dismissals d
   WHERE EXISTS (SELECT 1 FROM public.stock_movements m
                  WHERE m.business_id = d.business_id AND m.source_id = d.purchase_id::text AND m.source_line_id = d.line_id
                    AND m.source_type IN ('purchase', 'purchase_edit'));
  IF v_edited > 0 THEN
    RAISE EXCEPTION '% purchase line(s) marked "Already added by hand" have stock movements since, so their stock may have been added twice. Nothing was changed. Check them first (docs/architecture/Purchase-Inventory-Sync.md).', v_edited;
  END IF;

  ALTER TABLE public.purchase_inventory_sync_dismissals DISABLE TRIGGER purchase_sync_dismissals_append_only;
  FOR r IN SELECT id, purchase_id, line_id FROM public.purchase_inventory_sync_dismissals LOOP
    SELECT * INTO v_p FROM public.purchases WHERE id = r.purchase_id;
    v_found := FOUND;
    IF NOT v_found THEN
      SELECT (jsonb_populate_record(NULL::public.purchases, x.purchase)).* INTO v_p
        FROM public.deleted_purchases x WHERE x.purchase_id = r.purchase_id ORDER BY x.deleted_at DESC LIMIT 1;
      v_found := FOUND;
    END IF;
    CONTINUE WHEN NOT v_found;
    -- The same product the sync state reported for the line when it was marked (purchase_line_sync_state).
    UPDATE public.purchase_inventory_sync_dismissals
       SET product_id = (SELECT CASE WHEN (x ->> 'product_id') ~* '^[0-9a-f-]{36}$' THEN (x ->> 'product_id')::uuid END
                           FROM jsonb_array_elements(public.purchase_items_normalized(v_p)) x
                          WHERE x ->> 'id' = r.line_id LIMIT 1)
     WHERE id = r.id;
  END LOOP;
  ALTER TABLE public.purchase_inventory_sync_dismissals ENABLE TRIGGER purchase_sync_dismissals_append_only;
END $column$;

COMMENT ON COLUMN public.purchase_inventory_sync_dismissals.product_id IS
  'The product the line stocked when it was marked (NULL: it matched no product). Its quantity counts as received on that product (purchase_line_received).';

-- ── 2. The quantity marked on a line ────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.purchase_line_hand_added(p_business_id uuid, p_purchase_id uuid, p_line_id text, p_product_id uuid)
RETURNS integer LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT coalesce(max(greatest(coalesce(d.quantity, 0), 0)), 0)::int
    FROM public.purchase_inventory_sync_dismissals d
   WHERE d.business_id = p_business_id AND d.purchase_id = p_purchase_id AND d.line_id = p_line_id
     AND d.product_id IS NOT DISTINCT FROM p_product_id
$$;
REVOKE ALL ON FUNCTION public.purchase_line_hand_added(uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated;

-- ── 3. What a line has put into Inventory on a product ──────────────────────────────────────────────────────────
-- Its stock-ledger movements (purchase receipts and edits) plus the quantity marked "Already added by hand" while it
-- stocked this product. With the pre-ledger ledger_base its callers add, it is what an edit moves from and what a
-- removed line or a deleted purchase takes back (get_purchase_for_edit, edit_purchase, bulk_edit_purchases,
-- delete_purchases).
CREATE OR REPLACE FUNCTION public.purchase_line_received(p_business_id uuid, p_purchase_id uuid, p_line_id text, p_product_id uuid)
RETURNS integer LANGUAGE sql STABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT (SELECT coalesce(sum(quantity), 0)::int FROM public.stock_movements
           WHERE business_id = p_business_id AND source_id = p_purchase_id::text AND source_line_id = p_line_id
             AND product_id = p_product_id AND source_type IN ('purchase', 'purchase_edit'))
       + CASE WHEN p_product_id IS NULL THEN 0
              ELSE public.purchase_line_hand_added(p_business_id, p_purchase_id, p_line_id, p_product_id) END
$$;

-- ── 4. Lines marked while they matched no product ───────────────────────────────────────────────────────────────
-- Replaces exact lines of a live function body: each anchor must occur exactly once, or nothing is changed. A body
-- that already carries this migration's name was patched by an earlier run and is left alone.
CREATE OR REPLACE FUNCTION pg_temp.carehub_20270430_patch(p_fn regprocedure, p_edits text[]) RETURNS void
LANGUAGE plpgsql AS $patcher$
DECLARE
  v_def text := pg_get_functiondef(p_fn);
  i     integer;
BEGIN
  IF position('carehub_20270430' IN v_def) > 0 THEN
    RETURN;
  END IF;
  FOR i IN 1 .. array_length(p_edits, 1) LOOP
    IF length(v_def) - length(replace(v_def, p_edits[i][1], '')) <> length(p_edits[i][1]) THEN
      RAISE EXCEPTION '% is not the version this migration patches: "%" was not found exactly once. Nothing was changed.',
        p_fn, left(btrim(p_edits[i][1]), 90);
    END IF;
    v_def := replace(v_def, p_edits[i][1], p_edits[i][2]);
  END LOOP;
  EXECUTE v_def;
END $patcher$;

SELECT pg_temp.carehub_20270430_patch(
  'public.edit_purchase(uuid, text, date, date, text, jsonb, numeric, text, text, integer, numeric, boolean)'::regprocedure,
  ARRAY[
    [$a$    IF o IS NOT NULL AND v_old_pid IS NULL AND v_old_base > 0 THEN
$a$,
     $b$    -- carehub_20270430: also a line marked "Already added by hand" while it matched no product.
    IF o IS NOT NULL AND v_old_pid IS NULL
       AND v_old_base + public.purchase_line_hand_added(v_biz, v_p.id, v_id, NULL) > 0 THEN
$b$],
    [$a$      IF v_old_base > 0 THEN
        RAISE EXCEPTION '% is not linked to a product in Inventory, so it cannot be removed here.$a$,
     $b$      -- carehub_20270430: also a line marked "Already added by hand" while it matched no product.
      IF v_old_base + public.purchase_line_hand_added(v_biz, v_p.id, o ->> 'id', NULL) > 0 THEN
        RAISE EXCEPTION '% is not linked to a product in Inventory, so it cannot be removed here.$b$]
  ]);

SELECT pg_temp.carehub_20270430_patch(
  'public.get_purchase_for_edit(uuid)'::regprocedure,
  ARRAY[
    [$a$      'locked', v_pid IS NULL AND coalesce((e ->> 'ledger_base')::int, 0) > 0,
$a$,
     $b$      -- carehub_20270430: a line marked "Already added by hand" while it matched no product is locked too;
      -- 'dismissed' says the line was marked (its quantity counts as received: purchase_line_received).
      'locked', v_pid IS NULL AND coalesce((e ->> 'ledger_base')::int, 0)
                                  + public.purchase_line_hand_added(v_p.business_id, v_p.id, e ->> 'id', NULL) > 0,
      'dismissed', EXISTS (SELECT 1 FROM public.purchase_inventory_sync_dismissals d
                            WHERE d.purchase_id = v_p.id AND d.line_id = e ->> 'id'),
$b$]
  ]);

SELECT pg_temp.carehub_20270430_patch(
  'public.delete_purchases(uuid, uuid[])'::regprocedure,
  ARRAY[
    [$a$          if v_base > 0 then raise exception 'KEEP|not_linked|%', coalesce(o ->> 'name', ''); end if;
$a$,
     $b$          if v_base > 0 then raise exception 'KEEP|not_linked|%', coalesce(o ->> 'name', ''); end if;
          -- carehub_20270430: marked "Already added by hand" while it matched no product: nor can that stock.
          if public.purchase_line_hand_added(v_p.business_id, v_p.id, o ->> 'id', null) > 0 then
            raise exception 'KEEP|hand_added|%', coalesce(o ->> 'name', '');
          end if;
$b$]
  ]);

SELECT pg_temp.carehub_20270430_patch(
  'public.bulk_edit_purchases(uuid, uuid[], jsonb, text, text)'::regprocedure,
  ARRAY[
    [$a$             when bool_or(nullif(x ->> 'product_id', '') is null and coalesce((x ->> 'ledger_base')::int, 0) = 0
$a$,
     $b$             -- carehub_20270430: edit_purchase keeps a line marked "Already added by hand" while it matched no
             -- product as it is, so such a line does not stop a header edit.
             when bool_or(nullif(x ->> 'product_id', '') is null and coalesce((x ->> 'ledger_base')::int, 0)
                            + public.purchase_line_hand_added(v_p.business_id, v_p.id, x ->> 'id', null) = 0
$b$]
  ]);

SELECT pg_temp.carehub_20270430_patch(
  'public.dismiss_purchase_inventory_sync(uuid, text[], text)'::regprocedure,
  ARRAY[
    [$a$    INSERT INTO public.purchase_inventory_sync_dismissals (business_id, purchase_id, line_id, product_name, quantity, reason,
$a$,
     $b$    -- carehub_20270430: with the product the line stocks now; its quantity counts as received on it.
    INSERT INTO public.purchase_inventory_sync_dismissals (business_id, purchase_id, line_id, product_id, product_name, quantity, reason,
$b$],
    [$a$    VALUES (v_p.business_id, v_p.id, s ->> 'line_id', s ->> 'name', trunc(public.purchase_num(s ->> 'qty'))::int, v_reason,
$a$,
     $b$    VALUES (v_p.business_id, v_p.id, s ->> 'line_id', nullif(s ->> 'product_id', '')::uuid, s ->> 'name', trunc(public.purchase_num(s ->> 'qty'))::int, v_reason,
$b$]
  ]);

DROP FUNCTION pg_temp.carehub_20270430_patch(regprocedure, text[]);

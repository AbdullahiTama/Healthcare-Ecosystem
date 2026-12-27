-- carehub_20270439_receive_batch_in_unit
-- STATUS: applied to production 2026-12-27, version 20261227141233. Requires carehub_20270432.
--
-- Stock → Receive Stock in a packaging unit: "5 Packs" becomes 100 tablets in the batch, and the batch keeps what was
-- typed. The last stock screen that could only take the smallest unit (docs/carehub/PRODUCT_UNITS_AND_CONVERSIONS.md).
--
-- 1. stock_batches.entered: what was typed, with the packaging of that day. Null for every existing batch and for one
--    received in the smallest unit. A batch split off by a transfer does not copy it.
-- 2. receive_stock_batch_in_unit(): converts with product_unit_entry (the one conversion rule) and adds the batch.
--
-- Security: SECURITY INVOKER, so the row security of stock_batches, products and enterprise_locations applies as it does to
-- the plain insert the screen makes today. The unit must belong to the product and the business, and the warehouse to the
-- business. Not executable by anon. No existing row, policy or function is changed.
--
-- Rollback: DROP FUNCTION public.receive_stock_batch_in_unit(uuid, jsonb, jsonb); the column can stay.

BEGIN;

ALTER TABLE public.stock_batches ADD COLUMN IF NOT EXISTS entered jsonb;
COMMENT ON COLUMN public.stock_batches.entered IS 'The unit and quantity typed when the batch was received, when not the base unit: { id, label, qty, loose, factor, base, pack, base_qty }. quantity is always base units. carehub_20270439.';

-- p_batch: the batch as the screen fills it in, without a quantity. p_entered: { unit_id, qty, loose? }.
CREATE OR REPLACE FUNCTION public.receive_stock_batch_in_unit(p_business_id uuid, p_batch jsonb, p_entered jsonb)
RETURNS public.stock_batches LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
DECLARE
  v_product uuid := nullif(p_batch ->> 'product_id', '')::uuid;
  v_location uuid := nullif(p_batch ->> 'location_id', '')::uuid;
  v jsonb := public.product_unit_entry(p_business_id, v_product, p_entered);
  r public.stock_batches%ROWTYPE;
BEGIN
  IF v IS NULL THEN RAISE EXCEPTION 'Choose the unit again.' USING ERRCODE = '22023'; END IF;
  IF (v ->> 'base_qty')::bigint <= 0 THEN RAISE EXCEPTION 'Enter a quantity greater than zero.' USING ERRCODE = '22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.enterprise_locations l WHERE l.id = v_location AND l.business_id = p_business_id) THEN
    RAISE EXCEPTION 'Choose which warehouse this stock is going into.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.stock_batches (business_id, location_id, product_id, product_name, batch_number, quantity, expiry_date, date_received,
                                    supplier_source, storage_location, status, notes, received_by, entered)
  VALUES (p_business_id, v_location, v_product, p_batch ->> 'product_name', p_batch ->> 'batch_number', (v ->> 'base_qty')::integer,
          (p_batch ->> 'expiry_date')::date, (p_batch ->> 'date_received')::date, p_batch ->> 'supplier_source', p_batch ->> 'storage_location',
          coalesce(p_batch ->> 'status', 'available'), p_batch ->> 'notes', p_batch ->> 'received_by', v - 'product_id')
  RETURNING * INTO r;
  RETURN r;
END $$;
REVOKE ALL ON FUNCTION public.receive_stock_batch_in_unit(uuid, jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.receive_stock_batch_in_unit(uuid, jsonb, jsonb) TO authenticated, service_role;

COMMIT;

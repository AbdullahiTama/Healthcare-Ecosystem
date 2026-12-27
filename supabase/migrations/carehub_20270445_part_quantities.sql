-- =============================================================================================
-- carehub_20270445_part_quantities
--
-- WHY: units (20270432) hold whole quantities only, so 2.5 kg of a product counted in grams, or half a pack, has to be worked
-- out by hand and typed in the smallest unit.
--
-- WHAT: a unit can be marked "allow part of one" (product_units.allow_part, off for every unit there is). Its quantity then takes
-- up to 3 decimals wherever a unit is typed: sales, purchases, restock, batches, counts and transfers.
--
-- UNCHANGED: stock, batches and movements still hold whole numbers of the smallest unit. A part is accepted only when it comes to
-- one exactly (2.5 kg = 2,500 g; 0.333 of a pack of 20 is refused), so nothing is ever rounded into or out of stock. The smallest
-- unit is always whole. The price guard, permissions, grants and every existing row are as they were. Switching the mark off
-- leaves what was recorded in parts readable and correctable.
--
-- SECURITY: the mark is saved by save_product_units under the checks it has. Quantities are checked here whatever the screen sends.
-- ROLLBACK: re-create the four functions from carehub_20270432; the column can stay.
-- STATUS: APPLIED to production 2026-12-27 (version 20261227161653). Requires carehub_20270432 and carehub_20270439 (applied).
-- =============================================================================================
begin;

alter table public.product_units add column if not exists allow_part boolean not null default false;
alter table public.product_units drop constraint if exists product_units_base_whole;
alter table public.product_units add constraint product_units_base_whole check (not (is_base and allow_part));
comment on column public.product_units.allow_part is
  'Quantities of this unit may have up to 3 decimals, when they come to a whole number of base units. carehub_20270445.';

-- How many of a unit p_base base units are: null when that is not a whole number, or 3 decimals where parts are allowed.
create or replace function public.unit_quantity(p_base numeric, p_factor integer, p_part boolean) returns numeric
language sql immutable set search_path = pg_catalog, pg_temp as $$
  select case when p_base % p_factor = 0 then trim_scale(p_base / p_factor)
              when p_part and round(p_base / p_factor, 3) * p_factor = p_base then trim_scale(round(p_base / p_factor, 3)) end
$$;
revoke all on function public.unit_quantity(numeric, integer, boolean) from public, anon, authenticated;

do $$
declare
  c_entry constant text := 'product_unit_entry(uuid, uuid, jsonb, boolean)';
  c_sales constant text := 'sales_stamp_units()';
  c_purch constant text := 'purchase_line_unit(uuid, jsonb, jsonb, numeric, numeric, uuid)';
  c_save  constant text := 'save_product_units(uuid, jsonb, boolean, uuid[])';
  v_edits text[][] := array[
    array[c_entry,
          'v_qty < 0 OR v_loose < 0 OR v_qty <> trunc(v_qty) OR v_loose <> trunc(v_loose) THEN',
          'v_qty < 0 OR v_loose < 0 OR (v_qty <> trunc(v_qty) AND NOT u.allow_part) OR v_loose <> trunc(v_loose) THEN'],
    array[c_entry,
          '  v_base := v_qty * u.factor + v_loose;
',
          '  v_base := v_qty * u.factor + v_loose;
  IF v_qty <> round(v_qty, 3) OR v_base <> trunc(v_base) THEN
    RAISE EXCEPTION ''% % does not come to a whole number in the smallest unit, %. Enter another quantity.'', trim_scale(v_qty), u.label, u.base_label
      USING ERRCODE = ''22023'';
  END IF;
'],
    array[c_entry, '''qty'', v_qty::bigint, ''loose''', '''qty'', trim_scale(v_qty), ''loose'''],
    -- A line already recorded in parts can still be corrected after the mark is switched off.
    array[c_sales,
          'v_uqty <= 0 OR v_uqty <> trunc(v_uqty)
',
          'v_uqty <= 0 OR v_uqty <> round(v_uqty, 3) OR v_qty <> trunc(v_qty)
       OR (v_uqty <> trunc(v_uqty) AND NOT u.allow_part AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_old) o
            WHERE o -> ''unit'' ->> ''id'' = u.id::text AND (o -> ''unit'' ->> ''qty'')::numeric = v_uqty))
'],
    array[c_sales,
          'IF v_qty IS NULL OR v_price IS NULL OR v_qty % u.factor <> 0 THEN v_out',
          'IF v_qty IS NULL OR v_price IS NULL OR public.unit_quantity(v_qty, u.factor, u.allow_part) IS NULL THEN v_out'],
    array[c_sales, 'v_uqty := v_qty / u.factor;', 'v_uqty := public.unit_quantity(v_qty, u.factor, u.allow_part);'],
    array[c_sales, '''qty'', v_uqty::bigint,', '''qty'', trim_scale(v_uqty),'],
    array[c_purch,
          '  IF p_qty % u.factor <> 0 THEN RETURN ''{}''::jsonb; END IF;
',
          '  -- Bought in parts before the mark was switched off: it still reads as it was bought.
  IF p_old -> ''unit'' ->> ''id'' = u.id::text AND public.purchase_num(p_old -> ''unit'' ->> ''qty'') % 1 <> 0 THEN u.allow_part := true; END IF;
  IF public.unit_quantity(p_qty, u.factor, u.allow_part) IS NULL THEN RETURN ''{}''::jsonb; END IF;
'],
    array[c_purch, '''qty'', (p_qty / u.factor)::bigint,', '''qty'', public.unit_quantity(p_qty, u.factor, u.allow_part),'],
    array[c_save,
          '''dispensing'', coalesce(e ->> ''dispensing'', '''') = ''true'', ''rp''',
          '''dispensing'', coalesce(e ->> ''dispensing'', '''') = ''true'', ''part'', CASE WHEN s ->> ''base'' = ''true'' THEN ''false'' ELSE e ->> ''part'' END, ''rp'''],
    -- A screen that does not know the mark leaves it as it is.
    array[c_save,
          'for_dispensing = (d ->> ''dispensing'')::boolean, retail_price',
          'for_dispensing = (d ->> ''dispensing'')::boolean, allow_part = CASE WHEN d ->> ''part'' IS NULL THEN o.allow_part ELSE d ->> ''part'' = ''true'' END, retail_price'],
    array[c_save, 'jsonb_build_object(''was'', o.id))', 'jsonb_build_object(''was'', o.id, ''part'', coalesce(d ->> ''part'', o.allow_part::text)))'],
    array[c_save,
          'for_purchase, for_wholesale, for_retail, for_dispensing, retail_price, wholesale_price, sort_order, created_by)',
          'for_purchase, for_wholesale, for_retail, for_dispensing, allow_part, retail_price, wholesale_price, sort_order, created_by)'],
    array[c_save,
          '(d ->> ''dispensing'')::boolean,
      (d ->> ''rp'')',
          '(d ->> ''dispensing'')::boolean,
      coalesce(d ->> ''part'', '''') = ''true'' AND NOT (d ->> ''base'')::boolean, (d ->> ''rp'')'],
    array[c_save,
          '''capsule'', ''piece'')',
          '''capsule'', ''piece'', ''kilogram'', ''gram'', ''litre'', ''millilitre'', ''metre'', ''centimetre'')']];
  v_fn regprocedure;
  v_def text;
  v_hits integer;
  i integer;
begin
  for i in 1 .. array_length(v_edits, 1) loop
    v_fn := to_regprocedure('public.' || v_edits[i][1]);
    if v_fn is null then raise exception '% is missing: apply the earlier migrations first', v_edits[i][1]; end if;
    v_def := replace(pg_get_functiondef(v_fn), E'\r\n', E'\n');
    continue when position(v_edits[i][3] in v_def) > 0;
    v_hits := (length(v_def) - length(replace(v_def, v_edits[i][2], ''))) / length(v_edits[i][2]);
    if v_hits <> 1 then
      raise exception '% was expected to contain "%" once, found %: review it before applying', v_edits[i][1], v_edits[i][2], v_hits;
    end if;
    execute replace(v_def, v_edits[i][2], v_edits[i][3]);
  end loop;
end $$;

commit;

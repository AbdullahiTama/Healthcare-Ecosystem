-- =============================================================================================
-- carehub_20270443_refund_methods
--
-- WHY: a customer who paid by a business's own method (Moniepoint, USSD) can only be refunded as Cash, Transfer or POS, so the
-- method's total never shows the money going back.
--
-- WHAT
--   1. refund_sale               takes one of the business's own methods that is switched on (credit_payment_method, 20270442).
--   2. refund_payment_methods()  the business's own methods a refund can use, for the refund form. A missing function tells the
--                                app that this migration is not applied, and it offers Cash, Transfer and POS as before.
--   3. delete_sale               never takes back more than the sale still holds. It reversed each method on its own, so a sale
--                                paid by one method and refunded by another lost the refunded money a second time.
--
-- UNCHANGED: every existing row; who may refund or delete; refund limits, returned items, stock and request keys; the cash a shift
-- expects (only Cash refunds come out of it); a deletion where refunds went back by the method the customer paid with.
--
-- SECURITY: refund_sale and delete_sale keep their owner, grants and permission checks. The method is looked up only after the
-- caller may refund this sale. refund_payment_methods runs as the caller: row level security shows only their own business.
-- ROLLBACK: re-create refund_sale (20270319 as changed by 20270411) and delete_sale (20270411) and drop refund_payment_methods.
-- Refunds already recorded by an own method stay valid (sale_payments has accepted them since 20270431).
-- STATUS: APPLIED to production 2026-12-27, version 20261227151943. Requires carehub_20270442.
-- =============================================================================================
begin;

create or replace function public.refund_payment_methods(p_business_id uuid)
returns setof text language sql stable security invoker set search_path = public, pg_temp as $$
  select m.name from public.pos_payment_methods m
   where m.business_id = p_business_id and m.builtin is null and m.is_active and (m.show_on_main or m.show_in_more)
   order by m.sort_order, m.name
$$;
revoke all on function public.refund_payment_methods(uuid) from public, anon;
grant execute on function public.refund_payment_methods(uuid) to authenticated;

-- Each fragment is replaced in the function as it stands, and the migration stops if one is not found exactly once.
do $$
declare
  v_edits text[][] := array[
    array['refund_sale(uuid, numeric, text, text, jsonb, text)',
          'IF p_method IS NULL OR p_method NOT IN (''Cash'', ''Transfer'', ''POS'') THEN',
          'IF p_method IS NULL THEN'],
    -- after the permission check, and after a refund sent again has had its first answer
    array['refund_sale(uuid, numeric, text, text, jsonb, text)',
          'SELECT * INTO v_actor FROM public.pos_actor(v_sale.business_id);',
          'p_method := public.credit_payment_method(v_sale.business_id, p_method);
  SELECT * INTO v_actor FROM public.pos_actor(v_sale.business_id);'],
    array['delete_sale(uuid, text)',
          'SELECT method, round(sum(CASE WHEN kind = ''refund'' THEN -amount ELSE amount END), 2) AS net
      FROM public.sale_payment_lines WHERE sale_id = v_sale.id GROUP BY method',
          'SELECT method, round(sum(CASE WHEN kind = ''refund'' THEN -amount ELSE amount END), 2) AS net,
           round(sum(sum(CASE WHEN kind = ''refund'' THEN -amount ELSE amount END)) OVER (), 2) AS held
      FROM public.sale_payment_lines WHERE sale_id = v_sale.id GROUP BY method ORDER BY 2 DESC, 1'],
    array['delete_sale(uuid, text)',
          'CONTINUE WHEN r.net <= 0;',
          'r.net := least(r.net, r.held - v_reversed); -- a refund by another method already took its share back
    CONTINUE WHEN r.net <= 0;']];
  v_fn regprocedure;
  v_def text;
  v_hits integer;
  i integer;
begin
  if to_regprocedure('public.credit_payment_method(uuid, text)') is null then
    raise exception 'credit_payment_method is missing: apply carehub_20270442 first';
  end if;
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

-- ============================================================================
-- CareFind data fix: take the QA / test listings out of public discovery
-- Prepared 2026-12-19. APPLIED to production 2026-12-19 on the owner's
-- go-ahead (CODE_AUDIT A145). Result: 5 businesses and 313 products recorded
-- (310 had been public); check returned 0 public QA businesses, 0 products.
-- Do not run again unless the undo below has been run first.
-- Programme: docs/carefind/CAREFIND_PRODUCT_TRANSFORMATION.md, Phase 1 (T1).
--
-- WHY
--   Five businesses seeded for QA (sql/qa_seed_carehub.sql and later manual
--   tests) are listed to the public on production, with 310 products that
--   appear in patient medicine search. Read live 2026-12-19:
--     44643df9-cdb8-4873-8921-8c8d3f51d188  Test Pharmacy — QA · jimeta      0 products
--     2518332c-3eca-4ad1-baad-73f2baa1c76e  Test Hospital                    1 product
--     d8663307-bec2-4881-a623-8df32eece770  Test Pharmacy — QA               6 products, 2 appointments, claimed
--     a98114a1-4d03-4aa1-a930-93a59d051620  Test Wholesale Distributors — QA 1 product
--     aad12fcd-d263-4bc5-b7c1-46e6350acc45  Test Hospital — QA             302 products, 1 appointment, claimed
--
-- WHAT IT DOES (nothing is deleted)
--   1. Records each row's current values in carefind_data_fix_20261219_qa
--      so the change can be undone exactly.
--   2. Sets businesses.visible_on_carefind = false for those five.
--   3. Sets products.list_on_carefind = false for their products. Needed
--      because the public view carefind_products does not check the
--      business's visibility (see the programme doc, finding T2).
--   Accounts, staff, sales, appointments and CareHub data are untouched; the
--   QA businesses keep working in CareHub for testing.
--
-- SAFETY
--   * One transaction. Each id must still carry its expected name, otherwise
--     the script raises and nothing changes (a reused id is never touched).
--   * Safe to run twice: the record table keeps the first values.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> paste this file -> Run.
--   The last query must show 0 public businesses and 0 public products.
--
-- UNDO (restores exactly what was recorded)
--   begin;
--   update public.businesses b set visible_on_carefind = r.old_visible
--     from public.carefind_data_fix_20261219_qa r
--    where r.kind = 'business' and r.row_id = b.id;
--   update public.products p set list_on_carefind = r.old_visible
--     from public.carefind_data_fix_20261219_qa r
--    where r.kind = 'product' and r.row_id = p.id;
--   commit;
-- ============================================================================

begin;

create table if not exists public.carefind_data_fix_20261219_qa (
  kind        text        not null check (kind in ('business', 'product')),
  row_id      uuid        not null,
  old_visible boolean,
  recorded_at timestamptz not null default now(),
  primary key (kind, row_id)
);
-- Internal record: no API access.
revoke all on public.carefind_data_fix_20261219_qa from anon, authenticated;
alter table public.carefind_data_fix_20261219_qa enable row level security;

do $$
declare
  expected constant jsonb := jsonb_build_object(
    '44643df9-cdb8-4873-8921-8c8d3f51d188', 'Test Pharmacy — QA · jimeta',
    '2518332c-3eca-4ad1-baad-73f2baa1c76e', 'Test Hospital',
    'd8663307-bec2-4881-a623-8df32eece770', 'Test Pharmacy — QA',
    'a98114a1-4d03-4aa1-a930-93a59d051620', 'Test Wholesale Distributors — QA',
    'aad12fcd-d263-4bc5-b7c1-46e6350acc45', 'Test Hospital — QA'
  );
  k text;
  found_name text;
begin
  for k in select jsonb_object_keys(expected) loop
    select name into found_name from public.businesses where id = k::uuid;
    if found_name is distinct from expected ->> k then
      raise exception 'Business % is named %, expected %. Nothing was changed.', k, found_name, expected ->> k;
    end if;
  end loop;
end $$;

with targets(id) as (values
  ('44643df9-cdb8-4873-8921-8c8d3f51d188'::uuid), ('2518332c-3eca-4ad1-baad-73f2baa1c76e'::uuid),
  ('d8663307-bec2-4881-a623-8df32eece770'::uuid), ('a98114a1-4d03-4aa1-a930-93a59d051620'::uuid),
  ('aad12fcd-d263-4bc5-b7c1-46e6350acc45'::uuid)
), rec_b as (
  insert into public.carefind_data_fix_20261219_qa (kind, row_id, old_visible)
  select 'business', b.id, b.visible_on_carefind from public.businesses b join targets t on t.id = b.id
  on conflict do nothing
  returning 1
), rec_p as (
  insert into public.carefind_data_fix_20261219_qa (kind, row_id, old_visible)
  select 'product', p.id, p.list_on_carefind from public.products p join targets t on t.id = p.business_id
  on conflict do nothing
  returning 1
)
select (select count(*) from rec_b) as businesses_recorded, (select count(*) from rec_p) as products_recorded;

update public.businesses set visible_on_carefind = false
 where id in (select row_id from public.carefind_data_fix_20261219_qa where kind = 'business');

update public.products set list_on_carefind = false
 where id in (select row_id from public.carefind_data_fix_20261219_qa where kind = 'product');

-- Verification: both must be 0.
select
  (select count(*) from public.businesses b
     join public.carefind_data_fix_20261219_qa r on r.kind = 'business' and r.row_id = b.id
    where b.visible_on_carefind) as public_qa_businesses,
  (select count(*) from public.carefind_products p
     join public.carefind_data_fix_20261219_qa r on r.kind = 'product' and r.row_id = p.id) as public_qa_products;

commit;

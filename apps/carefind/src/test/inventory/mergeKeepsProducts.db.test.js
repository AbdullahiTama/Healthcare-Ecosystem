// @vitest-environment node
// carehub_20270302_merge_keeps_products on PGlite (CODE_AUDIT A93), applied over the migrations it replaces or
// narrows (carehub_20261220 merge, carehub_20270109 / 20270110 bulk delete), with the live stock ledger
// (docs/architecture/stock-ledger-live-snapshot.sql), the live current_business_ids(), is_business_owner(),
// is_platform_admin(), plan_limit() and the live products foreign keys (read 2026-11-10 and 2026-12-06).
//
// What a pharmacy lost on 2026-11-30 must not be possible again: a merge of different products (brand, strength,
// generic), of products with different barcodes, a merge with no copy and no undo, a plain DELETE by any member.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { productIdentity } from '../../../../carehub/src/lib/productMatches.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const repoFile = (rel) => readFileSync(fileURLToPath(new URL('../../../../../' + rel, import.meta.url)), 'utf8')
const LEDGER_LIVE = repoFile('docs/architecture/stock-ledger-live-snapshot.sql')
const OLD_MERGE = repoFile('supabase/migrations/carehub_20261220_merge_duplicate_products.sql')
const BULK_DELETE = repoFile('supabase/migrations/carehub_20270109_inventory_bulk_delete.sql')
const PLAN_LIMIT = repoFile('supabase/migrations/carehub_20270110_restore_respects_plan_limit.sql')
const MIGRATION = repoFile('supabase/migrations/carehub_20270302_merge_keeps_products.sql')

const BIZ = 'a0000000-0000-4000-8000-000000000001'
const OTHER = 'b0000000-0000-4000-8000-000000000001'
const OWNER = 'owner@pharm.ng', MANAGER = 'manager@pharm.ng', CASHIER = 'cashier@pharm.ng', STRANGER = 'owner@other.ng'
const UID = { [OWNER]: '10000000-0000-4000-8000-000000000001', [MANAGER]: '10000000-0000-4000-8000-000000000002', [CASHIER]: '10000000-0000-4000-8000-000000000003', [STRANGER]: '10000000-0000-4000-8000-000000000004' }
const SHOPPER = '20000000-0000-4000-8000-000000000001'
const P = {
  lofnacPlus: 'c0000000-0000-4000-8000-000000000001', curefenac: 'c0000000-0000-4000-8000-000000000002',
  panadol500: 'c0000000-0000-4000-8000-000000000003', panadol1000: 'c0000000-0000-4000-8000-000000000004',
  amoxA: 'c0000000-0000-4000-8000-000000000005', amoxB: 'c0000000-0000-4000-8000-000000000006', amoxBlank: 'c0000000-0000-4000-8000-000000000007',
  wfiKeep: 'c0000000-0000-4000-8000-000000000008', wfiDup: 'c0000000-0000-4000-8000-000000000009', wfiZero: 'c0000000-0000-4000-8000-00000000000a',
  barA: 'c0000000-0000-4000-8000-00000000000b', barB: 'c0000000-0000-4000-8000-00000000000c',
  ramipril: 'c0000000-0000-4000-8000-00000000000d', ramitace: 'c0000000-0000-4000-8000-00000000000e',
  theirs: 'c0000000-0000-4000-8000-00000000000f',
}

let db
const one = async (sql) => (await db.query(sql)).rows[0]
const all = async (sql) => (await db.query(sql)).rows

// Runs `sql` as `email` (anon when null) and commits; returns rows or { error }.
async function as(email, sql) {
  await db.exec('begin')
  try {
    if (email) await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ sub: UID[email], email, role: 'authenticated' })])
    await db.exec(`set local role ${email ? 'authenticated' : 'anon'}`)
    const rows = (await db.query(sql)).rows
    await db.exec('reset role')
    await db.exec('commit')
    return { rows }
  } catch (e) {
    await db.exec('rollback')
    return { error: e.message }
  }
}
const merge = (keeper, dups, email = OWNER) =>
  as(email, `select merge_duplicate_products('${BIZ}', '${keeper}', array[${dups.map((d) => `'${d}'`).join(',')}]::uuid[]) r`)
const restore = (mergeId, email = OWNER) => as(email, `select restore_merged_products('${BIZ}', '${mergeId}') r`)
const stockOf = async (id) => (await one(`select stock from products where id = '${id}'`))?.stock
const snapshotOfProducts = () => all(`select id, name, stock, barcode from products order by id`)

beforeEach(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(nullif(current_setting('request.jwt.claims', true),'')::jsonb ->> 'sub','')::uuid $$;
    create function auth.email() returns text language sql stable as $$ select nullif(current_setting('request.jwt.claims', true),'')::jsonb ->> 'email' $$;
    grant usage on schema public, auth to anon, authenticated, service_role;
    grant execute on all functions in schema auth to anon, authenticated, service_role;

    create table businesses (id uuid primary key, name text, email text, parent_business_id uuid, branch_depth_limit integer default 3, is_platform_admin boolean default false, plan text default 'growth');
    CREATE OR REPLACE FUNCTION public.plan_limit(p_plan text, p_what text) RETURNS integer LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $function$
      select case coalesce(p_plan, 'basic')
        when 'tiny' then case p_what when 'products' then 15 end
        when 'growth' then case p_what when 'locations' then 5 end
        else case p_what when 'staff' then 5 when 'locations' then 2 when 'products' then 5000 end
      end
    $function$;
    create table staff (id uuid primary key default gen_random_uuid(), business_id uuid, full_name text, email text, role text, status text default 'active', auth_user_id uuid);
    create table roles (id uuid primary key default gen_random_uuid(), business_id uuid, name text, permissions jsonb default '{}');
    insert into businesses (id, name, email) values ('${BIZ}', 'Pharm', '${OWNER}'), ('${OTHER}', 'Other', '${STRANGER}');
    insert into staff (business_id, full_name, email, role) values ('${BIZ}', 'Musa', '${MANAGER}', 'Manager'), ('${BIZ}', 'Bisi', '${CASHIER}', 'Cashier');
    insert into roles (business_id, name, permissions) values ('${BIZ}', 'Manager', '{"canDelete": true}'), ('${BIZ}', 'Cashier', '{"canDelete": false}');

    CREATE OR REPLACE FUNCTION public.current_business_ids() RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
      WITH RECURSIVE visible AS (
        SELECT b.id, b.parent_business_id, b.branch_depth_limit, 0 AS depth FROM businesses b WHERE lower(b.email) = lower(auth.email())
        UNION ALL
        SELECT child.id, child.parent_business_id, child.branch_depth_limit, visible.depth + 1
        FROM businesses child INNER JOIN visible ON child.parent_business_id = visible.id WHERE visible.depth < visible.branch_depth_limit
      )
      SELECT id FROM visible
      UNION
      SELECT b.id FROM businesses b INNER JOIN staff s ON s.business_id = b.id WHERE lower(s.email) = lower(auth.email()) AND s.status = 'active'
    $function$;
    CREATE OR REPLACE FUNCTION public.is_business_owner(bid uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
      WITH RECURSIVE ancestry AS (
        SELECT b.id, b.parent_business_id, b.email, 0 AS depth FROM public.businesses b WHERE b.id = bid
        UNION ALL
        SELECT p.id, p.parent_business_id, p.email, a.depth + 1 FROM public.businesses p JOIN ancestry a ON p.id = a.parent_business_id WHERE a.depth < 10
      )
      SELECT auth.uid() IS NOT NULL
         AND bid IN (SELECT public.current_business_ids())
         AND (
           EXISTS (SELECT 1 FROM ancestry a WHERE lower(a.email) = lower(auth.email()))
           OR EXISTS (SELECT 1 FROM public.staff s WHERE s.business_id = bid AND s.status = 'active' AND s.role = 'Owner' AND lower(s.email) = lower(auth.email()))
         )
    $function$;
    REVOKE ALL ON FUNCTION public.is_business_owner(uuid) FROM PUBLIC, anon, authenticated;
    CREATE OR REPLACE FUNCTION public.is_platform_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
      SELECT COALESCE((SELECT is_platform_admin FROM businesses WHERE lower(email) = lower(auth.email())), false)
    $function$;

    create table products (id uuid primary key default gen_random_uuid(), business_id uuid, name text, generic_name text, category text,
      price numeric, cost_price numeric, stock integer default 0, barcode text, reorder_level integer,
      tracking_mode text not null default 'none' check (tracking_mode = any (array['none','batch_only','batch_expiry'])),
      created_at timestamptz default now());
    alter table products enable row level security;
    create policy "products of own business" on products for all to authenticated
      using ((business_id in (select current_business_ids())) or is_platform_admin());
    -- Live grants on 2026-12-06 included DELETE and TRUNCATE for anon and authenticated.
    grant all on products to anon, authenticated, service_role;

    create table stock_batches (id uuid primary key default gen_random_uuid(), business_id uuid, product_id uuid references products(id), quantity integer default 0);
    create table stock_movements (id uuid primary key default gen_random_uuid(), business_id uuid, batch_id uuid, from_location_id uuid, to_location_id uuid,
      movement_type text not null, quantity integer not null, reason text, moved_by text, created_at timestamptz default now(), product_id uuid,
      source_type text, source_id text, source_line_id text, idempotency_key text, actor_id uuid, qty_before integer, qty_after integer,
      check (movement_type = any (array['opening','purchase_receipt','sale','sale_reversal','return_restock','return_writeoff','adjustment','write_off','transfer','tracking_change','correction','dispense'])));
    grant select, insert on stock_movements to authenticated;
    create table audit_log (id uuid primary key default gen_random_uuid(), actor_id uuid, actor_type text default 'staff', branch_id uuid, action text,
      target_type text, target_id uuid, metadata jsonb default '{}', created_at timestamptz default now());

    -- Live foreign keys to products and their ON DELETE rules; product_reviews' live columns (2026-12-06).
    create table product_reviews (id uuid primary key default gen_random_uuid(), user_id uuid, product_id uuid references products(id) on delete cascade,
      rating integer, comment text, created_at timestamptz default now(), unique (user_id, product_id));
    create table order_items (id uuid primary key default gen_random_uuid(), product_id uuid references products(id));
    create table out_of_stock (id uuid primary key default gen_random_uuid(), business_id uuid, product_id uuid references products(id) on delete set null);
    create table ecommerce_products (id uuid primary key default gen_random_uuid(), business_id uuid, product_id uuid references products(id) on delete cascade);
    create table shop_order_items (id uuid primary key default gen_random_uuid(), product_id uuid references products(id) on delete restrict);
    create table stock_validation_items (id uuid primary key default gen_random_uuid(), product_id uuid references products(id) on delete cascade);
    create table stock_transfer_lines (id uuid primary key default gen_random_uuid(), from_product_id uuid references products(id) on delete set null, to_product_id uuid references products(id) on delete set null);
  `)
  await db.exec(LEDGER_LIVE)
  await db.exec(`
    create trigger enforce_product_stock_floor before insert or update of stock on products for each row execute function enforce_product_stock_floor();
    create trigger journal_opening_stock after insert on products for each row execute function journal_opening_stock();
    insert into products (id, business_id, name, generic_name, category, price, cost_price, stock, barcode) values
      ('${P.lofnacPlus}', '${BIZ}', 'Lofnac Plus', 'DICLOFENAC', 'Medicines', 500, 350, 9, '8906009238524'),
      ('${P.curefenac}', '${BIZ}', 'curefenac 100mg tab', 'DICLOFENAC', 'Medicines', 300, 200, 12, '6156000152769'),
      ('${P.panadol500}', '${BIZ}', 'Panadol 500mg', 'paracetamol', 'Medicines', 400, 250, 5, null),
      ('${P.panadol1000}', '${BIZ}', 'Panadol 1000mg', 'paracetamol', 'Medicines', 700, 450, 4, null),
      ('${P.amoxA}', '${BIZ}', 'Amoxil 500mg', 'amoxicillin', 'Medicines', 900, 600, 6, null),
      ('${P.amoxB}', '${BIZ}', 'AMOXIL 500 mg', 'ampicillin', 'Medicines', 900, 600, 3, null),
      ('${P.amoxBlank}', '${BIZ}', 'Amoxil 0.5g', '', 'Medicines', 900, 600, 2, null),
      ('${P.wfiKeep}', '${BIZ}', 'Water for Injection ', '', 'Medicines', 200, 120, 14, ''),
      ('${P.wfiDup}', '${BIZ}', 'water for injection', '', 'Medicines', 200, 130, 7, '6151006000229'),
      ('${P.wfiZero}', '${BIZ}', 'WATER FOR INJECTION', null, 'Medicines', 200, 110, 0, null),
      ('${P.barA}', '${BIZ}', 'Ocefix 400mg', 'cefixime', 'Medicines', 4800, 3000, 2, '8906035499210'),
      ('${P.barB}', '${BIZ}', 'Ocefix 400 mg', 'cefixime', 'Medicines', 4800, 3000, 1, '8906035499234'),
      ('${P.ramipril}', '${BIZ}', 'Ramipril 5mg', 'ramipril', 'Medicines', 900, 500, 3, null),
      ('${P.ramitace}', '${BIZ}', 'Ramitace 5mg', 'ramipril', 'Medicines', 1500, 900, 6, null),
      ('${P.theirs}', '${OTHER}', 'water for injection', '', 'Medicines', 200, 100, 3, null);
    insert into product_reviews (id, user_id, product_id, rating, created_at) values
      ('d0000000-0000-4000-8000-000000000001', '${SHOPPER}', '${P.wfiKeep}', 3, now() - interval '2 days'),
      ('d0000000-0000-4000-8000-000000000002', '${SHOPPER}', '${P.wfiDup}', 5, now() - interval '1 day');
    insert into ecommerce_products (id, business_id, product_id) values ('e0000000-0000-4000-8000-000000000001', '${BIZ}', '${P.wfiDup}');
    insert into stock_validation_items (id, product_id) values ('e0000000-0000-4000-8000-000000000002', '${P.wfiDup}');
    insert into out_of_stock (id, business_id, product_id) values ('e0000000-0000-4000-8000-000000000003', '${BIZ}', '${P.wfiZero}');
    insert into stock_transfer_lines (id, from_product_id, to_product_id) values ('e0000000-0000-4000-8000-000000000004', '${P.wfiDup}', null);
    delete from stock_movements;
  `)
  await db.exec(OLD_MERGE)
  await db.exec(BULK_DELETE)
  await db.exec(PLAN_LIMIT)
  await db.exec(MIGRATION)
})

describe('the duplicate rule in SQL matches the app (productMatches.js)', () => {
  const samples = [
    ['Panadol 500mg', 'paracetamol'], ['Panadol 500 mg', 'Paracetamol 500mg'], ['PANADOL 0.5g', ''], ['Panadol', 'paracetamol 500mg'],
    ['Amoxil 250mg/5ml suspension', 'amoxicillin'], ['Amoxil 250 mg / 5 ml susp', null], ['Augmentin 625mg (500mg/125mg)', 'co-amoxiclav'],
    ['Vitamin D3 1000 IU', ''], ['Vitamin B12', ''], ['Hydrocortisone cream 1%', 'hydrocortisone'], ['Insulin 100 units/ml', ''],
    ['Saline 0.9% 500ml', ''], ['Ventolin 100mcg/actuation', 'salbutamol'], ['Ferrous 200 mg tablets', ''], ['Vit D 10,000 IU', ''],
    ['Zinc 20 mg/tablet', 'zinc'], ['ORS 20.5g/1L', ''], ['Folic 5mg/tab', ''],
    ['curefenac 100mg tab', 'DICLOFENAC'], ['Lofnac Plus', 'DICLOFENAC'], ['Curefenac 50mg', 'DICLOFENAC'], ['dalacin c 300mgx16', ''],
    ['ciprotab by 10', 'CIPROFLOXACIN 500MG'], ['water for injection', ''], ['Water for Injection ', ''], ['M&B  PARACETAMOL', null],
    [' NKOYO Fluconazole 150mg (', 'FLUCONAZOLE 200MG'], ['Flucamed  (fluconazole susp)', 'fluconazole'], ['Flucamed eye drop', null],
    ['Kadfix Capsules 400mg (Cefixime )', 'CEFIXIME 400MG'], ['Postinor 2', ''], ['Mist. Mag. Trisilicate 200ml', ''],
    ['Paracetamol 0,5 g', ''], ['Iron 1.250 mg', ''], ['Gauze 10cm x 10cm', ''], ['abc -', ''], ['', ''], [null, null],
  ]
  it.each(samples)('%s / %s', async (name, generic) => {
    const sql = await db.query('select product_identity($1, $2) id', [name, generic])
    expect(sql.rows[0].id).toEqual(productIdentity({ name, generic_name: generic }))
  })
})

describe('merge: only the same product', () => {
  it('refuses different brands with the same generic name (what happened on 2026-11-30), changing nothing', async () => {
    const before = await snapshotOfProducts()
    const r = await merge(P.lofnacPlus, [P.curefenac])
    expect(r.error).toMatch(/^MERGE_NOT_SAME: "curefenac 100mg tab" and "Lofnac Plus" are different products/)
    expect(await snapshotOfProducts()).toEqual(before)
    expect(await all('select * from stock_movements')).toEqual([])
    expect(await all('select * from merged_products')).toEqual([])
  })

  it('refuses a different brand of the same generic and strength (Ramipril 5mg into Ramitace 5mg, 2026-11-30)', async () => {
    expect((await merge(P.ramitace, [P.ramipril])).error).toMatch(/^MERGE_NOT_SAME: "Ramipril 5mg" and "Ramitace 5mg"/)
    expect(await stockOf(P.ramipril)).toBe(3)
  })

  it('refuses different strengths', async () => {
    expect((await merge(P.panadol500, [P.panadol1000])).error).toMatch(/^MERGE_NOT_SAME/)
  })

  it('refuses different generic names, but a blank generic name does not decide', async () => {
    expect((await merge(P.amoxA, [P.amoxB])).error).toMatch(/^MERGE_NOT_SAME: these products have different generic names/)
    expect((await merge(P.amoxA, [P.amoxB, P.amoxBlank])).error).toMatch(/^MERGE_NOT_SAME/)
    // "Amoxil 0.5g" is "Amoxil 500mg": same brand and strength, generic unknown.
    const ok = await merge(P.amoxA, [P.amoxBlank])
    expect(ok.error).toBeUndefined()
    expect(await stockOf(P.amoxA)).toBe(8)
  })

  it('refuses products with different barcodes', async () => {
    const r = await merge(P.barA, [P.barB])
    expect(r.error).toBe('MERGE_BARCODE_CONFLICT: these products have different barcodes (8906035499210, 8906035499234), so they are different products')
    expect(await stockOf(P.barB)).toBe(1)
  })

  it('cannot reach another business\'s product', async () => {
    expect((await merge(P.wfiKeep, [P.theirs])).error).toMatch(/^MERGE_NOT_FOUND/)
  })
})

describe('merge: a copy of everything, then undo', () => {
  it('keeps a full copy of every duplicate (stocked or not), records the repointed rows, carries the barcode and audits', async () => {
    const r = await merge(P.wfiKeep, [P.wfiDup, P.wfiZero], MANAGER)
    expect(r.error).toBeUndefined()
    const res = r.rows[0].r
    expect(res).toMatchObject({ keeper_id: P.wfiKeep, merged: 2, units_moved: 7, barcode_set: '6151006000229', stock: 21 })
    expect(await all(`select id from products where id in ('${P.wfiDup}', '${P.wfiZero}')`)).toEqual([])
    expect((await one(`select barcode from products where id = '${P.wfiKeep}'`)).barcode).toBe('6151006000229')

    const copies = await all(`select product_id, product_name, product_barcode, units_moved, merged_by_name, keeper_name, keeper_barcode_before,
      keeper_barcode_set, product->>'cost_price' cost, product->>'stock' stock, repointed, jsonb_array_length(removed_reviews) removed
      from merged_products where merge_id = '${res.merge_id}' order by product_id`)
    expect(copies).toEqual([
      { product_id: P.wfiDup, product_name: 'water for injection', product_barcode: '6151006000229', units_moved: 7, merged_by_name: 'Musa',
        keeper_name: 'Water for Injection ', keeper_barcode_before: '', keeper_barcode_set: '6151006000229', cost: '130', stock: '7',
        repointed: { product_reviews: ['d0000000-0000-4000-8000-000000000002'], ecommerce_products: ['e0000000-0000-4000-8000-000000000001'],
          stock_batches: [], out_of_stock: [], order_items: [], shop_order_items: [], stock_validation_items: ['e0000000-0000-4000-8000-000000000002'],
          stock_transfer_lines_from: ['e0000000-0000-4000-8000-000000000004'], stock_transfer_lines_to: [] },
        removed: 1 },
      { product_id: P.wfiZero, product_name: 'WATER FOR INJECTION', product_barcode: null, units_moved: 0, merged_by_name: 'Musa',
        keeper_name: 'Water for Injection ', keeper_barcode_before: '', keeper_barcode_set: '6151006000229', cost: '110', stock: '0',
        repointed: { product_reviews: [], ecommerce_products: [], stock_batches: [], out_of_stock: ['e0000000-0000-4000-8000-000000000003'],
          order_items: [], shop_order_items: [], stock_validation_items: [], stock_transfer_lines_from: [], stock_transfer_lines_to: [] },
        removed: 0 },
    ])
    // The shopper keeps one review (the newer one, now on the kept product); the older one is in the copy.
    expect(await all(`select id, product_id from product_reviews`)).toEqual([{ id: 'd0000000-0000-4000-8000-000000000002', product_id: P.wfiKeep }])
    expect(await all(`select product_id, quantity, source_type, idempotency_key from stock_movements order by quantity`)).toEqual([
      { product_id: P.wfiDup, quantity: -7, source_type: 'product_merge', idempotency_key: `merge:${res.merge_id}:${P.wfiDup}:out` },
      { product_id: P.wfiKeep, quantity: 7, source_type: 'product_merge', idempotency_key: `merge:${res.merge_id}:${P.wfiDup}:in` },
    ])
    expect(await all(`select action, actor_type, target_id, metadata from audit_log`)).toEqual([{
      action: 'inventory.products_merged', actor_type: 'staff', target_id: res.merge_id,
      metadata: { keeper_id: P.wfiKeep, keeper_name: 'Water for Injection ', merged: 2, units_moved: 7, barcode_set: '6151006000229' },
    }])
  })

  it('undo puts every product back under its original id, with its rows, reviews, barcode and stock', async () => {
    const before = await snapshotOfProducts()
    const rowsBefore = await all(`select 'r' t, id, product_id::text p from product_reviews union all select 'e', id, product_id::text from ecommerce_products
      union all select 'v', id, product_id::text from stock_validation_items union all select 'o', id, product_id::text from out_of_stock
      union all select 's', id, from_product_id::text from stock_transfer_lines order by 1, 2`)
    const m = await merge(P.wfiKeep, [P.wfiDup, P.wfiZero])
    const r = await restore(m.rows[0].r.merge_id)
    expect(r.error).toBeUndefined()
    expect(r.rows[0].r).toEqual({ restored: 2, skipped_already_back: 0, skipped_plan_limit: 0, units_returned: 7, units_not_returned: 0, units_unpriced: 0 })
    expect(await snapshotOfProducts()).toEqual(before)
    expect(await all(`select 'r' t, id, product_id::text p from product_reviews union all select 'e', id, product_id::text from ecommerce_products
      union all select 'v', id, product_id::text from stock_validation_items union all select 'o', id, product_id::text from out_of_stock
      union all select 's', id, from_product_id::text from stock_transfer_lines order by 1, 2`)).toEqual(rowsBefore)
    // The restored product carries its own prices again.
    expect((await one(`select cost_price, price from products where id = '${P.wfiDup}'`))).toEqual({ cost_price: '130', price: '200' })
    expect(await all(`select product_id, quantity, source_type from stock_movements where source_type = 'product_unmerge' order by quantity`)).toEqual([
      { product_id: P.wfiKeep, quantity: -7, source_type: 'product_unmerge' }, { product_id: P.wfiDup, quantity: 7, source_type: 'product_unmerge' },
    ])
    expect((await all(`select restored_at is not null back, units_returned from merged_products order by product_id`))).toEqual([
      { back: true, units_returned: 7 }, { back: true, units_returned: 0 },
    ])
    expect((await all(`select action from audit_log order by created_at`)).map((a) => a.action)).toEqual(['inventory.products_merged', 'inventory.merge_restored'])
    // A second undo finds nothing left to restore.
    expect((await restore(m.rows[0].r.merge_id)).rows[0].r).toMatchObject({ restored: 0 })
  })

  it('undo returns only the units the kept product still holds, and reports the rest', async () => {
    const m = await merge(P.wfiKeep, [P.wfiDup])
    // The kept product (14 + 7 = 21) sells 18 before the merge is undone.
    await db.exec(`select apply_stock_change('${BIZ}', '${P.wfiKeep}', -18, 'sale', null, 'sale', 'x', null, 'sold', 'k1', null)`)
    const r = await restore(m.rows[0].r.merge_id)
    expect(r.rows[0].r).toMatchObject({ restored: 1, units_returned: 3, units_not_returned: 4 })
    expect(await stockOf(P.wfiKeep)).toBe(0)
    expect(await stockOf(P.wfiDup)).toBe(3)
  })

  it('a product merged again after an undo moves its stock again (the ledger key is per merge)', async () => {
    const first = await merge(P.wfiKeep, [P.wfiDup])
    await restore(first.rows[0].r.merge_id)
    const again = await merge(P.wfiKeep, [P.wfiDup])
    expect(again.error).toBeUndefined()
    expect(again.rows[0].r).toMatchObject({ units_moved: 7, stock: 21 })
    expect(await all(`select id from products where id = '${P.wfiDup}'`)).toEqual([])
  })

  it('undo respects the plan\'s product limit', async () => {
    const m = await merge(P.wfiKeep, [P.wfiDup, P.wfiZero])
    await db.exec(`update businesses set plan = 'tiny' where id = '${BIZ}'`)   // 15 allowed; 12 left after the merge, 14 with two new ones: room for one
    await db.exec(`insert into products (business_id, name, stock) values ('${BIZ}', 'New A', 0), ('${BIZ}', 'New B', 0)`)
    const r = await restore(m.rows[0].r.merge_id)
    expect(r.rows[0].r).toMatchObject({ restored: 1, skipped_plan_limit: 1 })
  })

  it('a partial copy (rebuilt from older records) comes back with table defaults and, having no price, without stock', async () => {
    const m = await merge(P.wfiKeep, [P.wfiDup])
    await db.exec(`update merged_products set product = jsonb_build_object('id', product_id, 'business_id', business_id, 'name', product_name, 'barcode', product_barcode)`)
    const r = await restore(m.rows[0].r.merge_id)
    expect(r.error).toBeUndefined()
    expect(r.rows[0].r).toMatchObject({ restored: 1, units_returned: 0, units_unpriced: 7 })
    // tracking_mode is NOT NULL with a default: a copy without it still restores.
    expect(await one(`select price, cost_price, category, stock, tracking_mode, barcode is not distinct from (select product_barcode from merged_products) same_barcode
      from products where id = '${P.wfiDup}'`)).toEqual({ price: null, cost_price: null, category: null, stock: 0, tracking_mode: 'none', same_barcode: true })
    expect(await stockOf(P.wfiKeep)).toBe(21)
  })

  it('an unknown merge is refused', async () => {
    expect((await restore('f0000000-0000-4000-8000-000000000000')).error).toMatch(/^RESTORE_NOT_FOUND/)
  })
})

describe('who may merge and undo', () => {
  it('a cashier, another business\'s owner and anon are refused; nothing changes', async () => {
    const before = await snapshotOfProducts()
    expect((await merge(P.wfiKeep, [P.wfiDup], CASHIER)).error).toMatch(/^MERGE_NOT_ALLOWED/)
    expect((await merge(P.wfiKeep, [P.wfiDup], STRANGER)).error).toMatch(/^MERGE_NOT_ALLOWED/)
    expect((await as(null, `select merge_duplicate_products('${BIZ}', '${P.wfiKeep}', array['${P.wfiDup}']::uuid[])`)).error).toMatch(/permission denied/)
    const m = await merge(P.wfiKeep, [P.wfiDup])
    expect((await restore(m.rows[0].r.merge_id, CASHIER)).error).toMatch(/^MERGE_NOT_ALLOWED/)
    expect((await restore(m.rows[0].r.merge_id, STRANGER)).error).toMatch(/^MERGE_NOT_ALLOWED/)
    expect((await as(null, `select restore_merged_products('${BIZ}', '${m.rows[0].r.merge_id}')`)).error).toMatch(/permission denied/)
    expect((await restore(m.rows[0].r.merge_id, MANAGER)).error).toBeUndefined()
    expect(await snapshotOfProducts()).toEqual(before)
  })
})

describe('no plain DELETE of products', () => {
  it.each([OWNER, MANAGER, CASHIER])('%s cannot DELETE or TRUNCATE products through the API', async (email) => {
    expect((await as(email, `delete from products where id = '${P.panadol500}'`)).error).toMatch(/permission denied for table products/)
    expect((await as(email, `truncate products cascade`)).error).toMatch(/permission denied/)
    expect(await stockOf(P.panadol500)).toBe(5)
  })

  it('delete_products (restorable, with canDelete) still deletes', async () => {
    const r = await as(OWNER, `select delete_products('${BIZ}', array['${P.panadol500}']::uuid[], false, null) r`)
    expect(r.rows[0].r.deleted).toBe(1)
  })
})

describe('copies are readable without their cost prices', () => {
  it('members read the merge history but not the copy; deleted_products no longer exposes its copy', async () => {
    await merge(P.wfiKeep, [P.wfiDup])
    await as(OWNER, `select delete_products('${BIZ}', array['${P.panadol500}']::uuid[], false, null)`)
    const hist = await as(CASHIER, `select product_name, product_barcode, keeper_name, units_moved, merged_by_name, restored_at from merged_products`)
    expect(hist.rows).toEqual([{ product_name: 'water for injection', product_barcode: '6151006000229', keeper_name: 'Water for Injection ',
      units_moved: 7, merged_by_name: OWNER, restored_at: null }])
    expect((await as(CASHIER, `select product from merged_products`)).error).toMatch(/permission denied/)
    expect((await as(CASHIER, `select repointed from merged_products`)).error).toMatch(/permission denied/)
    expect((await as(CASHIER, `select product from deleted_products`)).error).toMatch(/permission denied/)
    expect((await as(CASHIER, `select id, deletion_id, product_name, deleted_at, deleted_by_name, deleted_all, restored_at from deleted_products`)).rows).toHaveLength(1)
    expect((await as(STRANGER, `select product_name from merged_products`)).rows).toEqual([])
    expect((await as(null, `select product_name from merged_products`)).error).toMatch(/permission denied/)
    expect((await as(CASHIER, `insert into merged_products (merge_id, business_id, keeper_id, product_id, product) values (gen_random_uuid(), '${BIZ}', gen_random_uuid(), gen_random_uuid(), '{}')`)).error).toMatch(/permission denied/)
  })
})

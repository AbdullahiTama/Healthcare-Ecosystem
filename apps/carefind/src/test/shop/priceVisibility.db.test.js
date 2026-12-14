// @vitest-environment node
// carefind_20270208_price_visibility_single_control on PGlite: the public view carefind_products applies the business
// setting businesses.show_prices as the only price control (docs/architecture/CareFind-Price-Visibility.md, decision B-1).
// The view starts from its definition after carefind_20270206 (applied first, as live).
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const migration = (name) => readFileSync(fileURLToPath(new URL(`../../../../../supabase/migrations/${name}.sql`, import.meta.url)), 'utf8')
const GUEST_SHOP = migration('carefind_20270206_guest_shop_read')
const MIGRATION = migration('carefind_20270208_price_visibility_single_control')

const ON = 'a0000000-0000-4000-8000-000000000001'
const OFF = 'a0000000-0000-4000-8000-000000000002'
const P = (n) => 'c0000000-0000-4000-8000-00000000000' + n
// P1 ON, toggle on · P2 ON, per-product toggle off · P3 OFF, toggle on · P4 OFF, toggle off · P5 ON, prescription ·
// P6 personal seller (no business) · P7 OFF, prescription · P8 ON, unpriced (not listed: the WHERE clause)

let db
async function asAnon(sql) {
  await db.exec('begin')
  try {
    await db.exec('set local role anon')
    return (await db.query(sql)).rows
  } finally {
    await db.exec('rollback')
  }
}
const prices = () => asAnon('select id, price, show_price from carefind_products order by id')

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
    create function auth.email() returns text language sql stable as $$ select null::text $$;
    grant usage on schema public, auth to anon, authenticated, service_role;

    create table businesses (id uuid primary key, name text, email text, show_prices boolean not null default true, is_platform_admin boolean default false);
    create table ecommerce_applications (business_id uuid, status text);
    create table products (id uuid primary key, business_id uuid, owner_id uuid, name text, generic_name text, category text,
      emoji text, image_url text, description text, whatsapp text, sale_type text, price_unit text, min_purchase integer,
      seller_location text, latitude double precision, longitude double precision, price numeric, cost_price numeric,
      stock integer, reorder_level integer, rx_status text, show_price boolean default true, list_on_carefind boolean default true,
      created_at timestamp default now(), updated_at timestamptz default now());
    create table ecommerce_products (id uuid primary key, business_id uuid, product_id uuid, status text,
      is_restricted boolean default false, prescription_required boolean);

    CREATE FUNCTION public.is_rx_restricted(p_rx_status text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $function$
      select coalesce(p_rx_status, '') in ('prescription_only', 'controlled') $function$;
    CREATE FUNCTION public.is_carefind_unpriced(p_rx_status text, p_price numeric) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $function$
      select not public.is_rx_restricted(p_rx_status) and coalesce(p_price, 0) <= 0 $function$;
    CREATE FUNCTION public.is_ecommerce_vendor_approved(p_business_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
      SELECT EXISTS (SELECT 1 FROM ecommerce_applications WHERE business_id = p_business_id AND status = 'Approved') $function$;
    grant execute on function public.is_rx_restricted(text), public.is_carefind_unpriced(text, numeric) to anon, authenticated;

    -- Neither table is readable by anon: the view must not depend on the caller's access (it runs as its owner).
    alter table products enable row level security;
    alter table businesses enable row level security;
    alter table ecommerce_products enable row level security;

    -- The view as live before carefind_20270206 (that migration then appends reorder_level).
    CREATE VIEW public.carefind_products AS SELECT id, business_id, owner_id, name, generic_name, category, emoji, image_url,
      description, whatsapp, sale_type, price_unit, min_purchase, seller_location, latitude, longitude, stock, list_on_carefind,
      created_at, rx_status, is_rx_restricted(rx_status) AS rx_restricted,
      CASE WHEN is_rx_restricted(rx_status) THEN NULL::numeric ELSE price END AS price,
      CASE WHEN is_rx_restricted(rx_status) THEN false ELSE show_price END AS show_price, updated_at
      FROM products p WHERE list_on_carefind = true AND NOT is_carefind_unpriced(rx_status, price);
    grant select on carefind_products to anon, authenticated;

    insert into businesses (id, name, show_prices) values ('${ON}', 'Shows prices', true), ('${OFF}', 'Hides prices', false);
    insert into products (id, business_id, name, price, cost_price, stock, rx_status, show_price) values
      ('${P(1)}', '${ON}', 'Paracetamol', 500, 300, 10, null, true),
      ('${P(2)}', '${ON}', 'Vitamin C', 800, 500, 10, null, false),
      ('${P(3)}', '${OFF}', 'Ibuprofen', 400, 200, 10, null, true),
      ('${P(4)}', '${OFF}', 'Zinc', 300, 100, 10, null, false),
      ('${P(5)}', '${ON}', 'Amoxicillin', 1500, 900, 10, 'prescription_only', true),
      ('${P(6)}', null, 'Personal sale', 250, 100, 1, null, true),
      ('${P(7)}', '${OFF}', 'Tramadol', 2000, 900, 10, 'controlled', true),
      ('${P(8)}', '${ON}', 'Unpriced', 0, 0, 10, null, true);
  `)
  await db.exec(GUEST_SHOP)
})

describe('before the fix (reproduces the report)', () => {
  it('hides a price at a business whose setting is ON, and sends prices of a business whose setting is OFF', async () => {
    expect(await prices()).toEqual([
      { id: P(1), price: '500', show_price: true },
      { id: P(2), price: '800', show_price: false }, // ON, yet hidden by the per-product toggle
      { id: P(3), price: '400', show_price: true }, // OFF, yet priced
      { id: P(4), price: '300', show_price: false },
      { id: P(5), price: null, show_price: false },
      { id: P(6), price: '250', show_price: true },
      { id: P(7), price: null, show_price: false },
    ])
  })
})

describe('after carefind_20270208_price_visibility_single_control', () => {
  beforeAll(async () => { await db.exec(MIGRATION) })

  it('ON shows every price, OFF hides every price, whatever the per-product toggle says', async () => {
    expect(await prices()).toEqual([
      { id: P(1), price: '500', show_price: true },
      { id: P(2), price: '800', show_price: true },
      { id: P(3), price: null, show_price: false },
      { id: P(4), price: null, show_price: false },
      { id: P(5), price: null, show_price: false }, // prescription: never priced
      { id: P(6), price: '250', show_price: true }, // personal seller: no setting, as before
      { id: P(7), price: null, show_price: false },
    ])
  })

  it('follows the setting at once when the business changes it', async () => {
    await db.exec(`update businesses set show_prices = true where id = '${OFF}'`)
    try {
      expect((await asAnon(`select price from carefind_products where id = '${P(3)}'`))).toEqual([{ price: '400' }])
      await db.exec(`update businesses set show_prices = false where id = '${ON}'`)
      expect((await asAnon(`select price, show_price from carefind_products where id = '${P(1)}'`))).toEqual([{ price: null, show_price: false }])
    } finally {
      await db.exec(`update businesses set show_prices = (id = '${ON}')`)
    }
  })

  it('keeps the same rows, the same columns in the same order, and no cost', async () => {
    const ids = (await asAnon('select id from carefind_products order by id')).map((r) => r.id)
    expect(ids).toEqual([P(1), P(2), P(3), P(4), P(5), P(6), P(7)])
    const cols = await db.query(`select string_agg(column_name, ',' order by ordinal_position) c from information_schema.columns where table_name = 'carefind_products'`)
    expect(cols.rows[0].c).toBe('id,business_id,owner_id,name,generic_name,category,emoji,image_url,description,whatsapp,sale_type,price_unit,min_purchase,seller_location,latitude,longitude,stock,list_on_carefind,created_at,rx_status,rx_restricted,price,show_price,updated_at,reorder_level')
  })

  it('keeps the grants: anon and authenticated may read the view', async () => {
    const r = await db.query(`select string_agg(grantee, ',' order by grantee) g from information_schema.role_table_grants where table_name = 'carefind_products' and privilege_type = 'SELECT' and grantee in ('anon','authenticated')`)
    expect(r.rows[0].g).toBe('anon,authenticated')
  })

  it('is safe to apply twice', async () => {
    await db.exec(MIGRATION)
    expect((await prices()).map((r) => r.price)).toEqual(['500', '800', null, null, null, '250', null])
  })
})

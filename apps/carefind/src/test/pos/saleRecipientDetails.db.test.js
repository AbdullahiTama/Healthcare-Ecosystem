// @vitest-environment node
// carehub_20270408_sale_recipient_details on PGlite, against the live state it extends (read 2026-12-17):
//   * sales grants: authenticated SELECT, INSERT (table level) and UPDATE on the eight held-content columns only
//     (carehub_20270101); anon nothing;
//   * the row policy "sales of own business" and the live current_business_ids() / is_platform_admin().
// Recipient details (who collected the products) are recorded with the sale in one insert, the signature moved into
// its own table by the trigger; nothing can change them afterwards; a signature is readable by its business only.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const MIGRATION = readFileSync(fileURLToPath(new URL('../../../../../supabase/migrations/carehub_20270408_sale_recipient_details.sql', import.meta.url)), 'utf8')

const BIZ = 'a0000000-0000-4000-8000-000000000001'
const OTHER = 'b0000000-0000-4000-8000-000000000001'
const OWNER = 'owner@pharm.ng'
const CASHIER = 'cashier@pharm.ng'
const STRANGER = 'owner@other.ng'
const OLD_SALE = 'd0000000-0000-4000-8000-000000000001'
const SIGNED = 'd0000000-0000-4000-8000-000000000002'
const PLAIN = 'd0000000-0000-4000-8000-000000000003'
const SIGNATURE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

let db
const claims = (email) => JSON.stringify({ sub: '10000000-0000-4000-8000-0000000000' + String(email.length).padStart(2, '0'), email, role: 'authenticated' })
// Runs `sql` as a signed-in member (or anon) inside a transaction that is always rolled back, and returns the rows or
// the error message, so each test starts from the same data. COMMIT-time checks (the deferred link) run before the
// rollback by ending with `set constraints all immediate`.
// `sql` may be a list of statements: the rows are the last one's.
async function as(email, sql) {
  await db.exec('begin')
  try {
    if (email) await db.query('select set_config($1,$2,true)', ['request.jwt.claims', claims(email)])
    await db.exec(`set local role ${email ? 'authenticated' : 'anon'}`)
    let res
    for (const statement of [].concat(sql)) res = await db.query(statement)
    await db.exec('set constraints all immediate')
    return { rows: res.rows }
  } catch (e) {
    return { error: e.message }
  } finally {
    await db.exec('rollback')
  }
}
async function commitAs(email, sql) {
  await db.query('select set_config($1,$2,false)', ['request.jwt.claims', claims(email)])
  await db.exec('set role authenticated')
  try { return (await db.query(sql)).rows } finally { await db.exec('reset role'); await db.query(`select set_config('request.jwt.claims','',false)`) }
}
// The till's insert (saleRepository.create), with the recipient columns recipientColumns() adds.
const sale = (id, extra = '') => `insert into sales (id, business_id, txn_no, client_name, items, subtotal, total, payment_method, amount_paid, balance, is_credit${extra ? ', ' + extra.split('|')[0] : ''})
  values ('${id}', '${BIZ}', 'TXN${id.slice(-4)}', 'Ibrahim', '[{"id":"p1","qty":1,"price":1200}]', 1200, 1200, 'Credit', 0, 1200, true${extra ? ', ' + extra.split('|')[1] : ''}) returning id`

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(nullif(current_setting('request.jwt.claims', true),'')::jsonb ->> 'sub','')::uuid $$;
    create function auth.email() returns text language sql stable as $$ select nullif(current_setting('request.jwt.claims', true),'')::jsonb ->> 'email' $$;
    grant usage on schema public, auth to anon, authenticated, service_role;
    grant execute on all functions in schema auth to anon, authenticated, service_role;
    create table businesses (id uuid primary key, name text, email text, parent_business_id uuid, branch_depth_limit integer default 3, is_platform_admin boolean default false);
    create table staff (id uuid primary key default gen_random_uuid(), business_id uuid, email text, role text, status text default 'active');
    insert into businesses (id, name, email) values ('${BIZ}', 'Pharm', '${OWNER}'), ('${OTHER}', 'Other', '${STRANGER}');
    insert into staff (business_id, email, role) values ('${BIZ}', '${CASHIER}', 'Cashier');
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
    CREATE OR REPLACE FUNCTION public.is_platform_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
      SELECT COALESCE((SELECT is_platform_admin FROM businesses WHERE lower(email) = lower(auth.email())), false)
    $function$;
    revoke execute on function public.current_business_ids(), public.is_platform_admin() from public;
    grant execute on function public.current_business_ids() to authenticated, anon, service_role;
    grant execute on function public.is_platform_admin() to authenticated, service_role;

    create table sales (id uuid primary key default gen_random_uuid(), business_id uuid, txn_no text not null,
      client_id uuid, client_name text, items jsonb default '[]'::jsonb, subtotal numeric default 0, discount numeric default 0,
      total numeric default 0, payment_method text, payment_split jsonb, amount_paid numeric default 0, balance numeric default 0,
      is_credit boolean default false, is_on_hold boolean default false, notes text, status text,
      refunded_amount numeric not null default 0, created_at timestamp default now());
    insert into sales (id, business_id, txn_no, client_name, total, payment_method, amount_paid, balance)
      values ('${OLD_SALE}', '${BIZ}', 'TXN0001', 'Ibrahim', 900, 'Cash', 900, 0);
    alter table sales enable row level security;
    create policy "sales of own business" on sales for all to public
      using ((business_id in (select current_business_ids())) or is_platform_admin())
      with check ((business_id in (select current_business_ids())) or is_platform_admin());
    -- Live grants (carehub_20261211 + carehub_20270101).
    revoke all on public.sales from anon;
    revoke all on public.sales from authenticated;
    grant select, insert on public.sales to authenticated;
    grant update (items, subtotal, discount, total, balance, client_id, client_name, notes) on public.sales to authenticated;
  `)
  await db.exec(MIGRATION)
  // Two sales recorded as the till records them, committed: one with every recipient field, one with none.
  await commitAs(CASHIER, sale(SIGNED, `recipient_name, recipient_note, recipient_signature|'Tama', 'Collected for her brother', '${SIGNATURE}'`))
  await commitAs(CASHIER, sale(PLAIN))
})

describe('recording recipient details with a sale', () => {
  it('keeps the name and note on the sale and moves the signature into its own table, in the same insert', async () => {
    const row = (await db.query(`select client_name, recipient_name, recipient_note, recipient_signature, recipient_signed from sales where id = '${SIGNED}'`)).rows[0]
    // The customer stays the account holder; the recipient is recorded beside them.
    expect(row).toEqual({ client_name: 'Ibrahim', recipient_name: 'Tama', recipient_note: 'Collected for her brother', recipient_signature: null, recipient_signed: true })
    const sig = (await db.query(`select business_id, signature from sale_recipient_signatures where sale_id = '${SIGNED}'`)).rows
    expect(sig).toEqual([{ business_id: BIZ, signature: SIGNATURE }])
  })

  it('a sale without recipient details is recorded as before: nothing set, no signature row', async () => {
    const row = (await db.query(`select recipient_name, recipient_note, recipient_signed from sales where id = '${PLAIN}'`)).rows[0]
    expect(row).toEqual({ recipient_name: null, recipient_note: null, recipient_signed: false })
    expect((await db.query(`select 1 from sale_recipient_signatures where sale_id = '${PLAIN}'`)).rows).toHaveLength(0)
  })

  it('a sale recorded before the migration keeps empty recipient details (nothing is assumed)', async () => {
    const row = (await db.query(`select recipient_name, recipient_note, recipient_signed from sales where id = '${OLD_SALE}'`)).rows[0]
    expect(row).toEqual({ recipient_name: null, recipient_note: null, recipient_signed: false })
  })

  it('recipient_signed cannot be claimed without a signature', async () => {
    const id = 'd0000000-0000-4000-8000-000000000010'
    const res = await as(CASHIER, [sale(id, 'recipient_signed|true'), `select recipient_signed from sales where id = '${id}'`])
    expect(res).toEqual({ rows: [{ recipient_signed: false }] })
  })

  it('refuses a signature that is not a PNG data URL, and then records no sale at all', async () => {
    const id = 'd0000000-0000-4000-8000-000000000011'
    for (const bad of ['<img src=x onerror=alert(1)>', 'data:image/svg+xml;base64,PHN2Zz4=', 'https://evil.example/sig.png', 'data:image/png;base64,' + 'A'.repeat(300000)]) {
      expect((await as(CASHIER, sale(id, `recipient_signature|'${bad}'`))).error).toMatch(/sale_recipient_signatures_png_check/)
    }
    expect((await db.query(`select 1 from sales where id = '${id}'`)).rows).toHaveLength(0)
  })

  it('refuses untidy or over-long names and notes', async () => {
    const id = 'd0000000-0000-4000-8000-000000000012'
    expect((await as(CASHIER, sale(id, `recipient_name|' Tama '`))).error).toMatch(/sales_recipient_name_check/)
    expect((await as(CASHIER, sale(id, `recipient_name|''`))).error).toMatch(/sales_recipient_name_check/)
    expect((await as(CASHIER, sale(id, `recipient_name|'${'x'.repeat(121)}'`))).error).toMatch(/sales_recipient_name_check/)
    expect((await as(CASHIER, sale(id, `recipient_note|'${'x'.repeat(501)}'`))).error).toMatch(/sales_recipient_note_check/)
    expect((await as(CASHIER, sale(id, `recipient_name, recipient_note|'${'x'.repeat(120)}', '${'y'.repeat(500)}'`))).error).toBeUndefined()
  })

  it('a duplicate of a recorded sale (an offline replay) is refused and leaves its signature as it was', async () => {
    const res = await as(CASHIER, sale(SIGNED, `recipient_name, recipient_signature|'Someone else', '${SIGNATURE.replace('iVBOR', 'iVBOX')}'`))
    expect(res.error).toMatch(/duplicate key|sales_pkey/)
    expect((await db.query(`select signature from sale_recipient_signatures where sale_id = '${SIGNED}'`)).rows).toEqual([{ signature: SIGNATURE }])
  })

  it('a sale for another business is refused by the sales policy, signature and all', async () => {
    const id = 'd0000000-0000-4000-8000-000000000013'
    const res = await as(STRANGER, sale(id, `recipient_signature|'${SIGNATURE}'`))
    expect(res.error).toMatch(/row-level security/)
  })
})

describe('after the sale: nobody changes the recipient details', () => {
  it('the till cannot change or remove them, on any sale', async () => {
    for (const set of ["recipient_name = 'Other'", 'recipient_name = null', "recipient_note = 'x'", 'recipient_signed = false', `recipient_signature = '${SIGNATURE}'`]) {
      for (const who of [OWNER, CASHIER]) {
        expect((await as(who, `update sales set ${set} where id = '${SIGNED}'`)).error).toMatch(/permission denied/)
      }
    }
  })

  it('no client role can insert, change or delete a signature', async () => {
    for (const who of [OWNER, CASHIER, null]) {
      expect((await as(who, `insert into sale_recipient_signatures (sale_id, business_id, signature) values ('${PLAIN}', '${BIZ}', '${SIGNATURE}')`)).error).toMatch(/permission denied/)
      expect((await as(who, `update sale_recipient_signatures set signature = '${SIGNATURE}' where sale_id = '${SIGNED}'`)).error).toMatch(/permission denied/)
      expect((await as(who, `delete from sale_recipient_signatures where sale_id = '${SIGNED}'`)).error).toMatch(/permission denied/)
    }
  })
})

describe('who can read a signature', () => {
  it('members of the business (the owner and the cashier)', async () => {
    for (const who of [OWNER, CASHIER]) {
      expect((await as(who, `select signature from sale_recipient_signatures where sale_id = '${SIGNED}'`)).rows).toEqual([{ signature: SIGNATURE }])
    }
  })

  it('not another business, and not anyone signed out', async () => {
    expect((await as(STRANGER, `select signature from sale_recipient_signatures`)).rows).toEqual([])
    expect((await as(STRANGER, `select recipient_name from sales where id = '${SIGNED}'`)).rows).toEqual([])
    expect((await as(null, `select signature from sale_recipient_signatures`)).error).toMatch(/permission denied/)
    expect((await as(null, `select recipient_name from sales`)).error).toMatch(/permission denied/)
  })

  it('the trigger function cannot be called directly', async () => {
    expect((await as(CASHIER, 'select public.sales_store_recipient_signature()')).error).toMatch(/permission denied|trigger functions can only be called as triggers/)
  })
})

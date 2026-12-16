// Baseline of businesses, staff and roles (carehub_20260727_baseline_businesses_staff_roles, CODE_AUDIT A128).
// Proves: (1) what the baseline creates is character-for-character the production definition (read 2026-12-16);
// (2) every live column is created by exactly one place, the baseline or a named migration, so nothing is missing
// or stated twice; (3) re-applying it to tables that already have the full live shape changes nothing (production);
// (4) the keys and checks behave. Uses its own database: _harness.mjs creates hand-made businesses/staff tables.
//   node scripts/db-tests/coreTablesBaseline.pglite.mjs
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const MIG = REPO + '/supabase/migrations/'
const FILE = 'carehub_20260727_baseline_businesses_staff_roles.sql'
const SQL = fs.readFileSync(MIG + FILE, 'utf8')

const results = []
const ok = (name, cond, extra) => { results.push(!!cond); console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${cond || extra === undefined ? '' : '  -> ' + extra}`) }
const expectError = async (name, fn, text) => {
  try { await fn(); ok(name, false, 'expected an error, got none') } catch (e) { ok(name, !text || String(e.message).includes(text) || e.code === text, e.message) }
}

// ---- production, 2026-12-16 ------------------------------------------------------------------------------------
// Each live column: [name, type, not null, default, created by]. 'B' = this baseline; otherwise the first migration
// that adds it.
const LIVE = {
  businesses: [
    ['id', 'uuid', true, 'gen_random_uuid()', 'B'], ['name', 'text', true, null, 'B'], ['owner', 'text', true, null, 'B'],
    ['email', 'text', false, null, 'B'], ['phone', 'text', false, null, 'B'], ['whatsapp', 'text', false, null, 'B'],
    ['address', 'text', false, null, 'B'], ['state', 'text', false, null, 'B'], ['city', 'text', false, null, 'B'],
    ['business_type', 'text', false, "'skincare'::text", 'B'], ['hours', 'text', false, null, 'B'], ['maps_link', 'text', false, null, 'B'],
    ['lat', 'double precision', false, null, 'B'], ['lng', 'double precision', false, null, 'B'], ['website', 'text', false, null, 'B'],
    ['status', 'text', false, "'pending'::text", 'B'], ['visible_on_carefind', 'boolean', false, 'true', 'B'],
    ['created_at', 'timestamp without time zone', false, 'now()', 'B'], ['parent_business_id', 'uuid', false, null, 'B'],
    ['branch_name', 'text', false, null, 'B'], ['plan', 'text', false, "'basic'::text", 'B'], ['cover_url', 'text', false, null, 'B'],
    ['enterprise_type', 'text', false, null, 'B'], ['is_platform_admin', 'boolean', false, 'false', 'B'],
    ['plan_expires_at', 'timestamp with time zone', false, "(now() + '30 days'::interval)", 'B'], ['location_label', 'text', false, null, 'B'],
    ['show_price_on_carefind', 'boolean', false, 'true', 'B'], ['logo_url', 'text', false, null, 'B'], ['description', 'text', false, null, 'B'],
    ['latitude', 'double precision', false, null, 'carefind_20260801_marketplace_global_upgrades.sql'],
    ['longitude', 'double precision', false, null, 'carefind_20260801_marketplace_global_upgrades.sql'],
    ['booking_enabled', 'boolean', false, 'false', 'carehub_20260802_booking_config.sql'],
    ['booking_type', 'text', false, "'physical'::text", 'carehub_20260802_booking_config.sql'],
    ['booking_slots', 'jsonb', false, `'["09:00", "10:00", "11:00", "12:00", "14:00", "15:00", "16:00"]'::jsonb`, 'carehub_20260802_booking_config.sql'],
    ['referring_agent_id', 'uuid', false, null, 'carehub_20260802_referral_agent_program.sql'],
    ['referral_code_used', 'text', false, null, 'carehub_20260802_referral_agent_program.sql'],
    ['show_prices', 'boolean', true, 'true', 'carehub_20260809_price_visibility.sql'],
    ['online_consultation_fee', 'integer', false, null, 'carehub_20260810_consultation_fees_and_payments.sql'],
    ['physical_consultation_fee', 'integer', false, null, 'carehub_20260810_consultation_fees_and_payments.sql'],
    ['branch_depth_limit', 'integer', false, '5', 'carehub_20260810_recursive_business_ids.sql'],
    ['consultation_medium', 'text', false, "'whatsapp'::text", 'carehub_20260811_business_wallets_and_booking_payments.sql'],
    ['consultation_medium_link', 'text', false, null, 'carehub_20260811_business_wallets_and_booking_payments.sql'],
    ['paystack_subaccount_code', 'text', false, null, 'B'],
    ['shop_allow_pay_on_delivery', 'boolean', true, 'false', 'carehub_20260903_payments_appointments_ecommerce.sql'],
    ['lga', 'text', false, null, 'carehub_20260904_facility_discovery_location.sql'],
    ['area', 'text', false, null, 'carehub_20260904_facility_discovery_location.sql'],
    ['owner_name', 'text', false, null, 'carefind_20260906_carefindhub_foundation.sql'],
    ['owner_email', 'text', false, null, 'carefind_20260906_carefindhub_foundation.sql'],
    ['category', 'text', false, null, 'carefind_20260906_carefindhub_foundation.sql'],
    ['ecommerce_enabled', 'boolean', true, 'false', 'carefind_20260906_carefindhub_foundation.sql'],
    ['deleted_at', 'timestamp with time zone', false, null, 'carefind_20260906_carefindhub_foundation.sql'],
    ['operating_model', 'text', false, null, 'carehub_20270102_importer_operating_models.sql'],
    ['operating_model_changed_at', 'timestamp with time zone', false, null, 'carehub_20270102_importer_operating_models.sql'],
    ['account_kind', 'text', true, "'business'::text", 'carehub_20270102_importer_operating_models.sql'],
    ['updated_at', 'timestamp with time zone', false, 'now()', 'carefind_20270201_seo_updated_at.sql'],
  ],
  staff: [
    ['id', 'uuid', true, 'gen_random_uuid()', 'B'], ['business_id', 'uuid', false, null, 'B'], ['full_name', 'text', true, null, 'B'],
    ['email', 'text', true, null, 'B'], ['role', 'text', false, "'Cashier'::text", 'B'], ['phone', 'text', false, null, 'B'],
    ['status', 'text', false, "'active'::text", 'B'], ['created_at', 'timestamp without time zone', false, 'now()', 'B'],
    ['show_on_carefind', 'boolean', false, 'false', 'B'], ['public_title', 'text', false, null, 'B'], ['auth_user_id', 'uuid', false, null, 'B'],
    ['invited_at', 'timestamp with time zone', false, null, 'B'], ['invited_by_email', 'text', false, null, 'B'],
    ['invite_token_hash', 'text', false, null, 'B'], ['invite_expires_at', 'timestamp with time zone', false, null, 'B'],
    ['accepted_at', 'timestamp with time zone', false, null, 'B'],
    ['owns_login', 'boolean', true, 'false', 'carehub_20261219_staff_offboarding_and_scope.sql'],
  ],
  roles: [
    ['id', 'uuid', true, 'gen_random_uuid()', 'B'], ['business_id', 'uuid', true, null, 'B'], ['name', 'text', true, null, 'B'],
    ['permissions', 'jsonb', true, "'{}'::jsonb", 'B'], ['created_at', 'timestamp with time zone', false, 'now()', 'B'],
  ],
}
// Live constraints and indexes the baseline owns (pg_get_constraintdef / pg_get_indexdef, production 2026-12-16).
const LIVE_CONSTRAINTS = {
  businesses_pkey: 'PRIMARY KEY (id)',
  businesses_email_key: 'UNIQUE (email)',
  businesses_parent_business_id_fkey: 'FOREIGN KEY (parent_business_id) REFERENCES businesses(id)',
  staff_pkey: 'PRIMARY KEY (id)',
  staff_email_key: 'UNIQUE (email)',
  staff_business_id_fkey: 'FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE',
  staff_status_check: "CHECK ((status = ANY (ARRAY['active'::text, 'inactive'::text, 'invited'::text]))) NOT VALID",
  roles_pkey: 'PRIMARY KEY (id)',
  roles_business_id_name_key: 'UNIQUE (business_id, name)',
}
const LIVE_INDEXES = {
  businesses_pkey: 'CREATE UNIQUE INDEX businesses_pkey ON public.businesses USING btree (id)',
  businesses_email_key: 'CREATE UNIQUE INDEX businesses_email_key ON public.businesses USING btree (email)',
  idx_businesses_parent_business_id_fk: 'CREATE INDEX idx_businesses_parent_business_id_fk ON public.businesses USING btree (parent_business_id)',
  idx_businesses_paystack_subaccount: 'CREATE INDEX idx_businesses_paystack_subaccount ON public.businesses USING btree (paystack_subaccount_code) WHERE (paystack_subaccount_code IS NOT NULL)',
  staff_pkey: 'CREATE UNIQUE INDEX staff_pkey ON public.staff USING btree (id)',
  staff_email_key: 'CREATE UNIQUE INDEX staff_email_key ON public.staff USING btree (email)',
  idx_staff_business_id_fk: 'CREATE INDEX idx_staff_business_id_fk ON public.staff USING btree (business_id)',
  staff_business_email_key: 'CREATE UNIQUE INDEX staff_business_email_key ON public.staff USING btree (business_id, lower(email))',
  staff_invite_token_hash_key: 'CREATE UNIQUE INDEX staff_invite_token_hash_key ON public.staff USING btree (invite_token_hash) WHERE (invite_token_hash IS NOT NULL)',
  roles_pkey: 'CREATE UNIQUE INDEX roles_pkey ON public.roles USING btree (id)',
  roles_business_id_name_key: 'CREATE UNIQUE INDEX roles_business_id_name_key ON public.roles USING btree (business_id, name)',
}
// RLS flags (enabled / forced). roles is enabled by carehub_20260802_roles_rls, not here.
const LIVE_RLS = { businesses: [true, true], staff: [true, true], roles: [false, false] }

const TABLES = ['businesses', 'staff', 'roles']
const catalog = async (db) => {
  const cols = (await db.query(`select c.relname t, a.attname n, format_type(a.atttypid, a.atttypmod) typ, a.attnotnull nn,
      pg_get_expr(d.adbin, d.adrelid) def from pg_attribute a join pg_class c on c.oid = a.attrelid
      left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
      where c.relnamespace = 'public'::regnamespace and c.relname = any($1) and a.attnum > 0 and not a.attisdropped order by 1, a.attnum`, [TABLES])).rows
  // contype 'n': Postgres 18 (PGlite) records NOT NULL as constraints; 17 (production) does not. NOT NULL is
  // compared per column instead.
  const cons = (await db.query(`select conname n, pg_get_constraintdef(oid) d from pg_constraint
      where contype <> 'n' and conrelid in (select oid from pg_class where relnamespace = 'public'::regnamespace and relname = any($1)) order by 1`, [TABLES])).rows
  const idx = (await db.query(`select indexname n, indexdef d from pg_indexes where schemaname = 'public' and tablename = any($1) order by 1`, [TABLES])).rows
  const rls = (await db.query(`select relname t, relrowsecurity e, relforcerowsecurity f from pg_class
      where relnamespace = 'public'::regnamespace and relname = any($1) order by 1`, [TABLES])).rows
  return { cols, cons, idx, rls }
}

// ==== 1. an empty database: the baseline alone ===================================================================
let db = new PGlite()
try { await db.exec(SQL); ok('applies to an empty database', true) } catch (e) { ok('applies to an empty database', false, e.message) }
let cat = await catalog(db)
for (const t of TABLES) {
  const want = LIVE[t].filter((c) => c[4] === 'B')
  const got = cat.cols.filter((c) => c.t === t)
  ok(`${t}: creates exactly the ${want.length} columns no migration creates`, got.map((c) => c.n).join() === want.map((c) => c[0]).join(), got.map((c) => c.n).join())
  for (const [n, typ, nn, def] of want) {
    const g = got.find((c) => c.n === n)
    ok(`${t}.${n}: ${typ}${nn ? ' NOT NULL' : ''}${def ? ' DEFAULT ' + def : ''}, as in production`, g && g.typ === typ && g.nn === nn && g.def === def, g && `${g.typ} ${g.nn} ${g.def}`)
  }
  const [e, f] = LIVE_RLS[t]
  const r = cat.rls.find((x) => x.t === t)
  ok(`${t}: row level security ${e ? 'enabled' : 'left to its migration'}${f ? ' and forced' : ''}, as in production`, r.e === e && r.f === f, `${r.e}/${r.f}`)
}
ok('creates exactly the constraints production has that no migration creates',
  cat.cons.map((c) => c.n).join() === Object.keys(LIVE_CONSTRAINTS).sort().join(), cat.cons.map((c) => c.n).join())
for (const c of cat.cons) ok(`constraint ${c.n} is defined as in production`, c.d === LIVE_CONSTRAINTS[c.n], c.d)
ok('creates exactly the indexes production has that no migration creates',
  cat.idx.map((c) => c.n).join() === Object.keys(LIVE_INDEXES).sort().join(), cat.idx.map((c) => c.n).join())
for (const i of cat.idx) ok(`index ${i.n} is defined as in production`, i.d === LIVE_INDEXES[i.n], i.d)
const policies = (await db.query(`select count(*)::int n from pg_policy`)).rows[0].n
const triggers = (await db.query(`select count(*)::int n from pg_trigger where not tgisinternal`)).rows[0].n
ok('creates no policy and no trigger (they belong to later migrations)', policies === 0 && triggers === 0, `${policies} policies, ${triggers} triggers`)
const before = JSON.stringify(cat)
try { await db.exec(SQL); ok('re-runs cleanly', true) } catch (e) { ok('re-runs cleanly', false, e.message) }
ok('...and the re-run changes nothing', JSON.stringify(await catalog(db)) === before)

// ==== 2. every live column comes from exactly one place =========================================================
const strip = (s) => s.replace(/--[^\n]*/g, '').toLowerCase().replace(/\s+/g, ' ')
const migText = new Map()
const text = (f) => { if (!migText.has(f)) migText.set(f, strip(fs.readFileSync(MIG + f, 'utf8'))); return migText.get(f) }
const allMigs = fs.readdirSync(MIG).filter((f) => f.endsWith('.sql') && f !== FILE)
const addsColumn = (f, t, c) => new RegExp(`alter table (if exists )?(only )?(public\\.)?"?${t}"?\\s[^;]*?add (column )?(if not exists )?"?${c}"?\\s`).test(text(f))
for (const t of TABLES) {
  for (const [c, , , , by] of LIVE[t]) {
    const adders = allMigs.filter((f) => addsColumn(f, t, c))
    if (by === 'B') ok(`${t}.${c}: no migration adds it (the baseline's)`, adders.length === 0, adders.join())
    // (that the baseline does not create it is checked in section 1)
    else ok(`${t}.${c}: added by ${by}`, adders.includes(by), adders.join() || 'no migration adds it')
  }
}
// Nothing the baseline creates is also created by a migration.
for (const n of [...Object.keys(LIVE_CONSTRAINTS), ...Object.keys(LIVE_INDEXES)]) {
  const others = allMigs.filter((f) => new RegExp(`(add constraint|create (unique )?index (concurrently )?(if not exists )?)"?${n}"?\\b`).test(text(f)))
  ok(`${n}: created by no migration but the baseline`, others.length === 0, others.join())
}

// ==== 3. production: the tables already exist in their full live shape =========================================
db = new PGlite()
await db.exec(SQL)
// Bring them to the full production shape: the migration-added columns, a constraint that a migration added and a
// production-only RLS state, then some rows.
for (const t of TABLES) {
  for (const [c, typ, nn, def, by] of LIVE[t]) {
    if (by === 'B') continue
    await db.exec(`ALTER TABLE public.${t} ADD COLUMN ${c} ${typ}${def ? ' DEFAULT ' + def : ''}${nn ? ' NOT NULL' : ''}`)
  }
}
await db.exec(`
  ALTER TABLE public.businesses ADD CONSTRAINT businesses_main_has_email CHECK (parent_business_id IS NOT NULL OR email IS NOT NULL);
  ALTER TABLE public.roles ENABLE ROW LEVEL SECURITY;
  INSERT INTO public.businesses (id, name, owner, email) VALUES ('00000000-0000-0000-0000-0000000000b1', 'Al-Jazeera', 'Owner A', 'a@x.test');
  INSERT INTO public.staff (business_id, full_name, email, status) VALUES ('00000000-0000-0000-0000-0000000000b1', 'Cashier One', 'c1@a.test', 'active');
  INSERT INTO public.roles (business_id, name, permissions) VALUES ('00000000-0000-0000-0000-0000000000b1', 'Cashier', '{"nav":["pos"]}');
  -- A row from before staff_status_check (the reason it is NOT VALID live).
  ALTER TABLE public.staff DROP CONSTRAINT staff_status_check;
  INSERT INTO public.staff (business_id, full_name, email, status) VALUES ('00000000-0000-0000-0000-0000000000b1', 'Legacy', 'old@a.test', 'archived');
  ALTER TABLE public.staff ADD CONSTRAINT staff_status_check CHECK ((status = ANY (ARRAY['active'::text, 'inactive'::text, 'invited'::text]))) NOT VALID;
`)
const prod = await catalog(db)
const rows = async () => JSON.stringify((await db.query(`select (select json_agg(b order by id) from businesses b) b, (select json_agg(s order by email) from staff s) s, (select json_agg(r order by name) from roles r) r`)).rows[0])
const rowsBefore = await rows()
try { await db.exec(SQL); ok('applies to production-shaped tables without error', true) } catch (e) { ok('applies to production-shaped tables without error', false, e.message) }
ok('...changing no column, constraint, index or RLS flag', JSON.stringify(await catalog(db)) === JSON.stringify(prod))
ok('...and no row (including one that predates staff_status_check)', (await rows()) === rowsBefore)
for (const t of TABLES) {
  const got = (await catalog(db)).cols.filter((c) => c.t === t)
  ok(`${t}: the production shape has all ${LIVE[t].length} live columns with their live definitions`,
    LIVE[t].every(([n, typ, nn, def]) => got.some((g) => g.n === n && g.typ === typ && g.nn === nn && g.def === def)) && got.length === LIVE[t].length)
}

// ==== 4. the keys and checks behave =============================================================================
db = new PGlite()
await db.exec(SQL)
const A = '00000000-0000-0000-0000-0000000000b1'
const BR = '00000000-0000-0000-0000-0000000000b3'
await db.exec(`INSERT INTO businesses (id, name, owner, email) VALUES ('${A}', 'A', 'Owner A', 'a@x.test')`)
const d = (await db.query(`select status, plan, is_platform_admin, visible_on_carefind, business_type, plan_expires_at > now() + interval '29 days' exp from businesses`)).rows[0]
ok('a new business is pending, basic, not a platform admin, listed, with a 30-day plan', d.status === 'pending' && d.plan === 'basic' && d.is_platform_admin === false && d.visible_on_carefind === true && d.exp === true, JSON.stringify(d))
await expectError('two businesses cannot share a login email', () => db.exec(`INSERT INTO businesses (name, owner, email) VALUES ('Copy', 'X', 'a@x.test')`), 'businesses_email_key')
await expectError('a business needs a name and an owner', () => db.exec(`INSERT INTO businesses (email) VALUES ('n@x.test')`), 'null value')
await expectError('a branch must point at an existing business', () => db.exec(`INSERT INTO businesses (name, owner, parent_business_id) VALUES ('B', 'X', gen_random_uuid())`), 'businesses_parent_business_id_fkey')
await db.exec(`INSERT INTO businesses (id, name, owner, parent_business_id) VALUES ('${BR}', 'A Branch', 'Owner A', '${A}')`)
ok('a branch may have no email', (await db.query(`select 1 from businesses where id = $1`, [BR])).rows.length === 1)
await db.exec(`INSERT INTO staff (business_id, full_name, email) VALUES ('${A}', 'Cashier One', 'c1@a.test')`)
const s = (await db.query(`select role, status, show_on_carefind from staff`)).rows[0]
ok('a new staff member is an active Cashier, not shown on CareFind', s.role === 'Cashier' && s.status === 'active' && s.show_on_carefind === false, JSON.stringify(s))
await expectError('a staff email belongs to one staff record', () => db.exec(`INSERT INTO staff (business_id, full_name, email) VALUES ('${BR}', 'Again', 'c1@a.test')`), 'staff_email_key')
await expectError('...also when it differs only in case, within a business', () => db.exec(`INSERT INTO staff (business_id, full_name, email) VALUES ('${A}', 'Again', 'C1@A.test')`), 'staff_business_email_key')
await expectError('a staff status must be active, inactive or invited', () => db.exec(`INSERT INTO staff (business_id, full_name, email, status) VALUES ('${A}', 'X', 'x@a.test', 'owner')`), 'staff_status_check')
await db.exec(`UPDATE staff SET invite_token_hash = 'h1' WHERE email = 'c1@a.test'; INSERT INTO staff (business_id, full_name, email, status) VALUES ('${A}', 'Invitee', 'i@a.test', 'invited')`)
await expectError('an invitation token is used by one staff record', () => db.exec(`UPDATE staff SET invite_token_hash = 'h1' WHERE email = 'i@a.test'`), 'staff_invite_token_hash_key')
await db.exec(`INSERT INTO roles (business_id, name) VALUES ('${A}', 'Senior Cashier'), ('${BR}', 'Senior Cashier')`)
ok('a role starts with no permissions, and two businesses may use the same role name', (await db.query(`select count(*)::int n from roles where permissions = '{}'::jsonb`)).rows[0].n === 2)
await expectError('one business cannot have two roles with the same name', () => db.exec(`INSERT INTO roles (business_id, name) VALUES ('${A}', 'Senior Cashier')`), 'roles_business_id_name_key')
await expectError('a business with branches cannot be deleted out from under them', () => db.exec(`DELETE FROM businesses WHERE id = '${A}'`), 'businesses_parent_business_id_fkey')
await db.exec(`DELETE FROM businesses WHERE id = '${BR}'`)
await db.exec(`DELETE FROM staff WHERE email = 'i@a.test'`)
await db.exec(`DELETE FROM businesses WHERE id = '${A}'`)
ok('deleting a business deletes its staff records (ON DELETE CASCADE)', (await db.query(`select count(*)::int n from staff`)).rows[0].n === 0)
ok('...but not its roles (roles.business_id has no foreign key, as in production)', (await db.query(`select count(*)::int n from roles`)).rows[0].n === 2)
// RLS forced with no policy: a non-owner role with full grants sees and changes nothing.
await db.exec(`CREATE ROLE api_user NOLOGIN; GRANT ALL ON businesses, staff TO api_user;
  INSERT INTO businesses (id, name, owner, email) VALUES ('${A}', 'A', 'Owner A', 'a@x.test');
  SET ROLE api_user;`)
const seen = (await db.query(`select (select count(*) from businesses)::int b, (select count(*) from staff)::int s`)).rows[0]
await expectError('until the later migrations add policies, an API role can write nothing', () => db.exec(`INSERT INTO staff (business_id, full_name, email) VALUES ('${A}', 'X', 'x@a.test')`), 'row-level security')
await db.exec('RESET ROLE')
ok('...and read nothing', seen.b === 0 && seen.s === 0, JSON.stringify(seen))

const failed = results.filter((r) => !r).length
console.log(`\n${results.length - failed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)

// Shared set-up for the Bulk SMS database suites. The tables are the live columns those migrations read (2026-12-24), and
// is_business_owner, hr_role_flag, current_business_ids and is_platform_admin follow their live definitions.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createLegacyStubs } from '../payments/fixtures/legacyFunctions.js'

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')
export const M = (name) => read(`../../../../../supabase/migrations/${name}.sql`)

export const ROLES = `
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;`

const STUBS = `
  create function public.verify_shop_payment(p_order_id uuid, p_paystack_reference text) returns text language sql as $$ select 'ok'::text $$;
  create function public.claim_payment_event(p_order_id uuid, p_payment_reference text, p_event_type text default 'charge.success', p_amount_kobo integer default null, p_metadata jsonb default '{}'::jsonb) returns text language sql as $$ select 'ok'::text $$;
  create function public.settle_card_booking(p_appointment_id uuid, p_reference text) returns text language sql as $$ select 'old'::text $$;`

const LIVE_TABLES = `
  grant usage on schema auth to anon, authenticated, service_role;
  alter table public.businesses add column if not exists status text default 'active', add column if not exists timezone text, add column if not exists parent_business_id uuid, add column if not exists is_platform_admin boolean default false;
  alter table public.staff add column if not exists full_name text, add column if not exists role text;
  alter table public.appointments add column if not exists client_id uuid, add column if not exists phone text, add column if not exists date text, add column if not exists time text,
    add column if not exists missed_at timestamptz, add column if not exists completed_at timestamptz;
  create table public.roles (id uuid primary key default gen_random_uuid(), business_id uuid, name text, permissions jsonb default '{}'::jsonb);
  create table public.clients (id uuid primary key default gen_random_uuid(), business_id uuid not null, full_name text, phone text, created_at timestamp default now(), merged_into_client_id uuid);
  create table public.sales (id uuid primary key default gen_random_uuid(), business_id uuid, client_id uuid, is_on_hold boolean, created_at timestamp default now(), status text, deleted_at timestamptz);
  create table public.debts (id uuid primary key default gen_random_uuid(), business_id uuid, client_id uuid, direction text, status text, balance numeric);
  create table public.audit_log (id uuid primary key default gen_random_uuid(), actor_id uuid, actor_type text, branch_id uuid, action text, target_type text, target_id uuid, metadata jsonb, created_at timestamptz default now());
  create table public.hospital_contact_consents (id uuid primary key default gen_random_uuid(), business_id uuid, client_id uuid, channel text, granted boolean, source text, recorded_at timestamptz default clock_timestamp());
  create table public.hospital_contact_preferences (business_id uuid, client_id uuid, do_not_contact boolean default false);
  create or replace function public.is_platform_admin() returns boolean language sql stable security definer set search_path = public as $$
    select coalesce((select is_platform_admin from businesses where lower(email) = lower(auth.email())), false) $$;
  create or replace function public.current_business_ids() returns setof uuid language sql stable security definer set search_path = public as $$
    select id from businesses where lower(email) = lower(auth.email()) or parent_business_id in (select id from businesses where lower(email) = lower(auth.email()))
    union select business_id from staff where status = 'active' and lower(email) = lower(auth.email()) $$;
  create or replace function public.is_business_owner(bid uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
    with recursive ancestry as (select b.id, b.parent_business_id, b.email, 0 as depth from public.businesses b where b.id = bid
      union all select p.id, p.parent_business_id, p.email, a.depth + 1 from public.businesses p join ancestry a on p.id = a.parent_business_id where a.depth < 10)
    select auth.uid() is not null and bid in (select public.current_business_ids()) and (exists (select 1 from ancestry a where lower(a.email) = lower(auth.email()))
      or exists (select 1 from public.staff s where s.business_id = bid and s.status = 'active' and s.role = 'Owner' and lower(s.email) = lower(auth.email()))) $$;
  create or replace function public.hr_role_flag(p_business uuid, p_flag text) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
    select auth.uid() is not null and exists (select 1 from public.staff s join public.roles r on r.business_id = s.business_id and r.name = s.role
      where s.business_id = p_business and s.status = 'active' and lower(s.email) = lower(auth.email()) and r.permissions -> p_flag = 'true'::jsonb) $$;
  create or replace function public.plan_state(p_expires_at timestamptz) returns text language sql stable as $$
    select case when p_expires_at is null or p_expires_at > now() then 'active' when p_expires_at > now() - interval '14 days' then 'grace' else 'restricted' end $$;`

// What carehub_20270465 reads from outside the SMS module: the live renew_business_plan, with the affiliate step stubbed.
const RENEW = M('carehub_20270401_affiliate_programme').match(/create or replace function public\.renew_business_plan\([\s\S]*?\$function\$;/)[0]
const WALLET_TABLES = `
  alter table public.plan_payments add column if not exists plan text, add column if not exists period_start timestamptz, add column if not exists period_end timestamptz, add column if not exists payment_method text,
    add column if not exists provider_transaction_id text, add column if not exists paid_at timestamptz;
  alter table public.businesses add column if not exists plan text;
  create or replace function public._record_affiliate_commission(p uuid) returns jsonb language sql as $$ select '{}'::jsonb $$;
  create function public.confirm_appointment(p_appointment_id uuid) returns text language sql as $$ select 'legacy'::text $$;
  ${RENEW}`

/** Set SMS_UNIFIED=1 to run the Bulk SMS suites with every business on the one business wallet. */
export const UNIFIED = process.env.SMS_UNIFIED === '1'
export const UNIFIED_WALLET = 'carehub_20270465_unified_business_wallet'

export const SMS_MIGRATIONS = ['carehub_20270423_sms_foundation', 'carehub_20270424_sms_wallet', 'carehub_20270425_sms_campaign_engine', 'carehub_20270426_sms_admin', 'carehub_20270427_sms_provider_facts', 'carehub_20270440_sms_consent_wordings', 'carehub_20270441_sms_monitoring', 'carehub_20270446_sms_wallet_pay', 'carehub_20270463_sms_automatic_access', 'carehub_20270464_sms_single_row_updates'].map(M)

const WRITERS = M('carefind_20261005_coin_writers_use_ledger')
export const ALL_SQL = [
  read('../payments/fixtures/liveSchemaSubset.sql'), STUBS,
  ...['carefind_20261003_payment_intents_foundation', 'carefind_20261004_settle_payment_intent', 'carefind_20261005_coin_ledger'].map(M),
  WRITERS,
  ...['carefind_20261005_lock_wallets_to_ledger', 'carefind_20261006_settle_plan_and_carehub_appointments', 'carefind_20261007_commission_engine', 'carefind_20261009_refund_engine',
    'carefind_20261010_central_settlement', 'carefind_20261020_wallet_spend_and_topup', 'carefind_20261030_topup_processing_fee'].map(M),
  LIVE_TABLES, read('../adr/fixtures/emailEnqueue.sql'), ...SMS_MIGRATIONS,
  WALLET_TABLES, M('carefind_20261115_business_wallet_reconciliation'), M(UNIFIED_WALLET), ...(UNIFIED ? ['select public.business_wallet_cutover(false)'] : []),
]
export const beforeFile = async (i, db) => { if (ALL_SQL[i] === WRITERS) await createLegacyStubs(db) }

/** `upTo`: leave out everything from the named migration on. */
export async function createSmsDatabase({ upTo } = {}) {
  const { PGlite } = await import('@electric-sql/pglite')
  const db = new PGlite()
  await db.exec(ROLES)
  const end = upTo ? ALL_SQL.indexOf(M(upTo)) : ALL_SQL.length
  for (let i = 0; i < end; i++) { await beforeFile(i, db); await db.exec(ALL_SQL[i]) }
  return db
}

/** Helpers over `query(sql, params) -> { rows }`, for PGlite and node-postgres alike. */
export function helpers(query, block = 1) {
  let n = 0
  const uid = () => `00000000-0000-4000-8000-${(block * 1_000_000 + ++n).toString(16).padStart(12, '0')}`
  const q = async (sql, p = []) => (await query(sql, p)).rows
  const one = async (sql, p = []) => (await q(sql, p))[0]
  const phone = () => `080${String(10_000_000 + block * 100_000 + ++n)}`

  async function business(over = {}) {
    const id = uid()
    await q(`insert into businesses (id, name, email, status, plan_expires_at) values ($1,$2,$3,$4,$5)`, [id, over.name || 'Hope Pharmacy', over.email || `owner_${n}@x.test`, over.status || 'active', over.expires || null])
    return { id, email: over.email || `owner_${n}@x.test` }
  }
  async function client(b, over = {}) {
    const id = uid()
    await q('insert into clients (id, business_id, full_name, phone, created_at) values ($1,$2,$3,$4,$5)', [id, b.id, over.name ?? `Client ${n}`, over.phone === undefined ? phone() : over.phone, over.created || new Date().toISOString()])
    return id
  }
  async function staff(b, perms) {
    const email = `staff_${++n}@x.test`
    await q('insert into roles (business_id, name, permissions) values ($1,$2,$3)', [b.id, `Role ${n}`, JSON.stringify(perms)])
    await q(`insert into staff (business_id, email, full_name, role) values ($1,$2,$3,$4)`, [b.id, email, 'Bola Staff', `Role ${n}`])
    return email
  }
  const consent = (b, ids, purpose = 'marketing', status = 'granted') => q(`insert into sms_consents (business_id, phone, client_id, purpose, status, method, source, recorded_by)
    select business_id, sms_normalize_phone(phone), id, $3, $4, 'written_form', 'Signed form', 'Test' from clients where business_id = $1 and id = any($2) and sms_normalize_phone(phone) is not null`, [b.id, ids, purpose, status])

  /** A platform ready to send in test mode, and a business with an approved sender for each route. */
  async function openPlatform() {
    await q(`update sms_providers set status = 'sandbox', base_url = 'https://api.sendozi.com', batch_size = 2, requests_per_minute = 6000 where key = 'sendozi'`)
    await q(`update sms_platform_settings set sending_enabled = true, recharge_enabled = true, pilot_only = false, default_provider = 'sendozi', promo_start = '00:00', promo_end = '23:59:59.999'`)
    for (const route of ['promotional', 'transactional']) await q(`insert into sms_prices (provider_key, route, provider_cost_kobo, provider_vat_bps, selling_price_kobo, selling_vat_bps, created_by) values ('sendozi', $1, 700, 750, 1000, 750, 'test')`, [route])
  }
  /** For tests about a route where repeating a request could send it twice. */
  const idempotent = (...routes) => q(`update sms_providers set idempotent_routes = $1 where key = 'sendozi'`, [routes])
  async function ready(b, kobo = 100_000) {
    await q(`update sms_platform_settings set pilot_business_ids = pilot_business_ids || $1::uuid`, [b.id])
    b.sender = {}
    for (const route of ['promotional', 'transactional']) b.sender[route] = (await one(`insert into sms_sender_ids (business_id, sender, route, status, provider_key, approved_at, requested_by) values ($1,'HopePharm',$2,'approved','sendozi',now(),'t') returning id`, [b.id, route])).id
    if (kobo) await q(`select _sms_wallet_post($1,'adjustment',$2,0,$3,null,null,null,'test','Opening test balance')`, [b.id, kobo, `seed_${++n}_${b.id}`])
    return b
  }
  const wallet = async (b) => { const w = await one('select available_kobo a, reserved_kobo r from _bw_sms_balances where business_id = $1', [b.id]); return { available: Number(w?.a ?? 0), reserved: Number(w?.r ?? 0) } }
  /** Business wallet money with the ledger rows that explain it (`unexplained` has none, as two live wallets do). */
  async function fund(b, kobo, { held = 0, unexplained = 0 } = {}) {
    await q('insert into business_wallets (business_id, available_balance, held_balance) values ($1,$2,$3)', [b.id, kobo + unexplained, held])
    if (kobo + held) await q(`insert into business_wallet_transactions (business_id, type, amount, reference, status) values ($1,'topup',$2,$3,'confirmed')`, [b.id, kobo + held, `ch_topup_${++n}_${b.id}`])
    return b
  }
  const businessWallet = async (b) => Number((await one('select available_balance a from business_wallets where business_id = $1', [b.id])).a)
  /** Breaks a balance the way no code path can, for the checks that must notice it. */
  async function tamper(b, kobo) {
    const table = UNIFIED ? 'business_wallets' : 'sms_wallets'
    await q(`alter table ${table} disable trigger user`)
    try { await q(`update ${table} set ${UNIFIED ? 'spendable_balance' : 'available_kobo'} = $2 where business_id = $1`, [b.id, kobo]) } finally { await q(`alter table ${table} enable trigger user`) }
  }
  return { tamper, fund, businessWallet, uid, q, one, phone, business, client, staff, consent, openPlatform, idempotent, ready, wallet }
}

/** The API server's part (render + confirm) for tests that start at the database. */
export async function draftAndConfirm(h, b, { ids, segment, purpose = 'marketing', segments = 1, schedule = null, body = 'Hello there', expected } = {}) {
  const route = purpose === 'marketing' ? 'promotional' : 'transactional'
  const seg = segment || { type: 'selected', client_ids: ids }
  const id = h.uid()
  await h.q(`insert into sms_campaigns (id, business_id, title, purpose, body, sender_id_id, segment, created_by) values ($1,$2,'Test campaign',$3,$4,$5,$6,'Test')`, [id, b.id, purpose, body, b.sender[route], JSON.stringify(seg)])
  const people = await h.q(`select phone from _sms_audience($1,$2,$3) where status = 'eligible'`, [b.id, JSON.stringify(seg), purpose])
  const rows = people.map((p) => ({ phone: p.phone, body, encoding: 'gsm7', segments }))
  const confirm = () => h.one('select sms_confirm_campaign($1,1,null,$2,$3,$4,$5) r', [id, 'Test', JSON.stringify(rows), expected ?? rows.length * segments * 1000, schedule]).then((r) => r.r)
  return { id, rows, confirm, result: await confirm() }
}

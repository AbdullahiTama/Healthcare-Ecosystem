import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { LIVE_HELPERS_SQL, read, BIZ, OTHER, OWNER, MANAGER, CASHIER, STRANGER, UID } from '../debts/debtsFixture'

// Shared PGlite fixture for the Hospital Model Phase 0 migrations (docs/architecture/Hospital-Phase-0.md):
// the live auth helpers (debtsFixture), businesses.business_type, admin_audit_log, clients and the live
// clients_phone_unique_per_business index (read live 2026-11-17), then the hospital migrations in order.
//
// BIZ is a hospital owned by OWNER with one member per preset role, plus the fixture's Manager and Cashier (roles
// rows without a nav, so no clinical modules) and a custom "Radiographer" role with Imaging ticked. OTHER is a
// pharmacy owned by STRANGER. LAB is a stand-alone laboratory.
export { BIZ, OTHER, OWNER, MANAGER, CASHIER, STRANGER }
export const LAB = 'c1000000-0000-4000-8000-000000000001'
export const RECEPTION = 'reception@hosp.ng', NURSE = 'nurse@hosp.ng', DOCTOR = 'doctor@hosp.ng', LABTECH = 'labtech@hosp.ng'
export const PHARMACIST = 'pharmacist@hosp.ng', RADIOGRAPHER = 'radio@hosp.ng', LAB_OWNER = 'owner@lab.ng', ADMIN = 'admin@carehub.ng'
export const USERS = {
  ...UID,
  [RECEPTION]: '20000000-0000-4000-8000-000000000001', [NURSE]: '20000000-0000-4000-8000-000000000002',
  [DOCTOR]: '20000000-0000-4000-8000-000000000003', [LABTECH]: '20000000-0000-4000-8000-000000000004',
  [PHARMACIST]: '20000000-0000-4000-8000-000000000005', [RADIOGRAPHER]: '20000000-0000-4000-8000-000000000006',
  [LAB_OWNER]: '20000000-0000-4000-8000-000000000007', [ADMIN]: '20000000-0000-4000-8000-000000000008',
}
export const PT = (n) => 'a1000000-0000-4000-8000-00000000000' + n
export const CL = (n) => 'c2000000-0000-4000-8000-00000000000' + n

export const MIGRATIONS = {
  baseline: read('carehub_20270123_hospital_schema_baseline.sql'),
  access: read('carehub_20270124_hospital_access.sql'),
  identity: read('carehub_20270125_hospital_identity_and_workflow.sql'),
  foundation: read('carehub_20270208_hospital_foundation.sql'),
  encounters: read('carehub_20270209_hospital_encounters.sql'),
  dropView: read('carehub_20270210_drop_patients_view.sql'),
  record: read('carehub_20270211_hospital_clinical_record.sql'),
  patientRecord: read('carehub_20270212_hospital_patient_record.sql'),
  nursing: read('carehub_20270213_hospital_nursing_consultation.sql'),
  pharmacy: read('carehub_20270214_hospital_pharmacy.sql'),
  pharmacyTighten: read('carehub_20270215_hospital_pharmacy_retire_one_step.sql'),
  orders: read('carehub_20270216_hospital_orders_results.sql'),
  radiology: read('carehub_20270217_hospital_radiology_reports.sql'),
  reportDefaults: read('carehub_20270218_hospital_default_report_templates.sql'),
  continuity: read('carehub_20270219_hospital_continuity.sql'),
  extended: read('carehub_20270220_hospital_extended_services.sql'),
}

// What carehub_20270219 uses that the hospital fixture had not needed, with the live shapes (2026-12-01):
// auth.users (the fixture's accounts); the live appointments columns it reads and writes (the fixture's table had only
// id and client_id); CareFind profiles and notifications (recipient_id references profiles); CareHub staff
// notifications; and the shared email outbox with its event catalog. enqueue_business_email_event is a stand-in with
// the live contract (carefind_20260928_email_rollout_mode_canary_and_dispatch_pause): unknown event raises, a disabled
// or paused event returns NULL, one row per (app, event_key, source_id). Its payload-schema and suppression checks are
// the email system's own (tested in packages/shared-email) and are not repeated here.
export const CONTINUITY_PREREQ_SQL = `
  create table if not exists auth.users (id uuid primary key, email text);
  insert into auth.users (id, email) select (u.value #>> '{}')::uuid, u.key from jsonb_each('${JSON.stringify(USERS)}'::jsonb) u on conflict do nothing;
  alter table appointments add column business_id uuid references businesses(id) on delete cascade, add column client_name text, add column service text,
    add column date text, add column time text, add column status text, add column staff_name text, add column notes text,
    add column created_at timestamp default now(), add column booking_type text, add column source text, add column phone text,
    add column payment_status text, add column patient_user_id uuid, add column client_email text, add column cancelled_at timestamptz;
  alter table appointments enable row level security;
  create policy "appointments of own business" on appointments for all using ((business_id in (select current_business_ids())) or is_platform_admin())
    with check ((business_id in (select current_business_ids())) or is_platform_admin());
  grant select, insert, update, delete on appointments to anon, authenticated;
  create table profiles (id uuid primary key, full_name text);
  create table notifications (id uuid primary key default gen_random_uuid(), recipient_id uuid references profiles(id) on delete cascade, actor_id uuid,
    type text, message text, link text, post_id uuid, read boolean default false, created_at timestamptz default now());
  create table staff_notifications (id uuid primary key default gen_random_uuid(), business_id uuid, staff_id uuid, is_owner boolean default false,
    kind text, title text, body text, link text, read_at timestamptz, created_at timestamptz default now());
  create table email_event_catalog (id uuid primary key default gen_random_uuid(), app text not null, event_key text not null, template_key text,
    subject_template text, from_email text, reply_to text, payload_schema jsonb, enabled boolean default true, required_for_business boolean default false,
    category text, created_at timestamptz default now(), updated_at timestamptz default now(), rollout_mode text default 'live', unique (app, event_key));
  create table email_outbox (id uuid primary key default gen_random_uuid(), to_email text, subject text, template_key text, payload jsonb,
    status text default 'pending', app text, event_key text, source_id uuid, delivered_at timestamptz, dead_at timestamptz,
    created_at timestamptz default now(), unique (app, event_key, source_id));
  create function public.enqueue_business_email_event(p_app text, p_event_key text, p_to_email text, p_payload jsonb, p_source_id uuid)
  returns uuid language plpgsql as $f$
  declare c record; v uuid;
  begin
    select * into c from public.email_event_catalog where app = p_app and event_key = p_event_key;
    if c is null then raise exception 'unknown_catalog_event'; end if;
    if not c.enabled or c.rollout_mode = 'paused' then return null; end if;
    insert into public.email_outbox (to_email, subject, template_key, payload, app, event_key, source_id)
    values (p_to_email, c.subject_template, c.template_key, p_payload, p_app, p_event_key, p_source_id)
    on conflict (app, event_key, source_id) do nothing returning id into v;
    if v is null then select id into v from public.email_outbox where app = p_app and event_key = p_event_key and source_id = p_source_id; end if;
    return v;
  end $f$;
  revoke all on function public.enqueue_business_email_event(text, text, text, jsonb, uuid) from public, anon, authenticated;
`

// What delete_clients reads (live foreign keys to clients, 2026-11-10, as clientBulkDelete.db.test.js), then the
// live client bulk delete migration itself, so the identity migration replaces the real definition.
const CLIENT_DELETE_SQL = `
  create table audit_log (id uuid primary key default gen_random_uuid(), actor_id uuid, actor_type text default 'staff', branch_id uuid, action text,
    target_type text, target_id uuid, metadata jsonb default '{}', created_at timestamptz default now());
  create table sales (id uuid primary key default gen_random_uuid(), client_id uuid references clients(id));
  create table appointments (id uuid primary key default gen_random_uuid(), client_id uuid references clients(id));
  create table debts (id uuid primary key default gen_random_uuid(), client_id uuid references clients(id) on delete set null);
  create table customer_requests (id uuid primary key default gen_random_uuid(), client_id uuid references clients(id) on delete set null);
  create table skincare_consultations (id uuid primary key default gen_random_uuid(), client_id uuid references clients(id));
  create table consultation_forms (id uuid primary key default gen_random_uuid(), client_id uuid references clients(id));
  create table client_visits (id uuid primary key default gen_random_uuid(), global_client_id uuid references clients(id) on delete cascade);
`
const CLIENT_BULK_DELETE = read('carehub_20270111_client_bulk_delete.sql')

// The stock tables the hospital pharmacy dispenses from, with the live columns it uses (products: live 2026-11-30), the
// live movement-type check and the live stock ledger (docs/architecture/stock-ledger-live-snapshot.sql, as the stock
// test suites load it). PRODUCT(n) are products of the hospital BIZ; PRODUCT(9) belongs to OTHER.
export const PRODUCT = (n) => 'd1000000-0000-4000-8000-00000000000' + n
const STOCK_SQL = `
  create table products (id uuid primary key default gen_random_uuid(), business_id uuid references businesses(id), name text not null, generic_name text,
    category text, price numeric default 0, cost_price numeric default 0, stock integer default 0, tracking_mode text not null default 'none',
    master_product_id uuid, expiry_date date, created_at timestamp default now());
  create table stock_batches (id uuid primary key default gen_random_uuid(), business_id uuid, product_id uuid, product_name text not null default '',
    batch_number text, quantity integer not null default 0, expiry_date date, status text not null default 'available', created_at timestamptz default now());
  create table stock_movements (id uuid primary key default gen_random_uuid(), business_id uuid, batch_id uuid, from_location_id uuid, to_location_id uuid,
    movement_type text not null, quantity integer not null, reason text, moved_by text, created_at timestamptz default now(), product_id uuid, source_type text,
    source_id text, source_line_id text, idempotency_key text, actor_id uuid, qty_before integer, qty_after integer,
    constraint stock_movements_type_check check (movement_type in ('opening','purchase_receipt','sale','sale_reversal','return_restock','return_writeoff',
      'adjustment','write_off','transfer','tracking_change','correction')));
  alter table products enable row level security;
  create policy "products of own business" on products for all using (business_id in (select current_business_ids())) with check (business_id in (select current_business_ids()));
  grant select, insert, update on products, stock_batches to authenticated;
  grant select on stock_movements to authenticated;
  insert into products (id, business_id, name, generic_name, category, stock, tracking_mode) values
    ('${PRODUCT(1)}', '${BIZ}', 'Artemether-Lumefantrine 20/120mg tablets', 'Artemether', 'Medicines', 30, 'none'),
    ('${PRODUCT(2)}', '${BIZ}', 'Paracetamol 500mg tablets', 'Paracetamol', 'Medicines', 5, 'none'),
    ('${PRODUCT(3)}', '${BIZ}', 'Amoxicillin 500mg capsules', 'Amoxicillin', 'Medicines', 40, 'batch_expiry'),
    ('${PRODUCT(9)}', '${OTHER}', 'Other pharmacy paracetamol', 'Paracetamol', 'Medicines', 100, 'none');
  insert into stock_batches (id, business_id, product_id, product_name, batch_number, quantity, expiry_date) values
    ('d2000000-0000-4000-8000-000000000001', '${BIZ}', '${PRODUCT(3)}', 'Amoxicillin 500mg capsules', 'AMX-1', 40, '2099-01-01');
`
const LEDGER_LIVE = readFileSync(fileURLToPath(new URL('../../../../../docs/architecture/stock-ledger-live-snapshot.sql', import.meta.url)), 'utf8')

const SETUP_SQL = `
  alter table businesses add column business_type text;
  update businesses set business_type = 'hospital' where id = '${BIZ}';
  update businesses set business_type = 'pharmacy' where id = '${OTHER}';
  insert into businesses (id, name, email, owner_name, business_type) values
    ('${LAB}', 'Lab', '${LAB_OWNER}', 'Lami', 'laboratory'),
    ('d1000000-0000-4000-8000-000000000001', 'CareHub', '${ADMIN}', 'Admin', 'pharmacy');
  update businesses set is_platform_admin = true where email = '${ADMIN}';
  -- Live: the "own business row" policy and a column UPDATE grant let the owner update their own row.
  alter table businesses enable row level security;
  create policy "own business row" on businesses for all using ((lower(email) = lower(auth.email())) or is_platform_admin());
  grant select, update on businesses to authenticated;
  grant select on staff, roles to authenticated;

  insert into staff (business_id, full_name, email, role) values
    ('${BIZ}', 'Rita Reception', '${RECEPTION}', 'Receptionist'), ('${BIZ}', 'Nkem Nurse', '${NURSE}', 'Nurse'),
    ('${BIZ}', 'Dr Dayo', '${DOCTOR}', 'Doctor'), ('${BIZ}', 'Lanre Lab', '${LABTECH}', 'Lab Technician'),
    ('${BIZ}', 'Phebe Pharm', '${PHARMACIST}', 'Pharmacist'), ('${BIZ}', 'Remi Radio', '${RADIOGRAPHER}', 'Radiographer');
  insert into roles (business_id, name, permissions) values ('${BIZ}', 'Radiographer', '{"nav": ["dashboard", "imaging", "clients"]}');

  create table admin_audit_log (id bigserial primary key, actor_admin_id uuid, action text not null, target_table text not null,
    target_id text, before jsonb, after jsonb, ip text, ua text, created_at timestamptz not null default now());

  -- clients as live (2026-11-17), its unique phone index and policy.
  create table clients (id uuid primary key default gen_random_uuid(), business_id uuid, full_name text not null, phone text,
    email text, address text, date_of_birth text, gender text, notes text, total_spend numeric default 0, visit_count integer default 0,
    created_at timestamp default now(), global_client_id uuid);
  create unique index clients_phone_unique_per_business on clients (business_id, regexp_replace(phone, '[^0-9]', '', 'g'))
    where phone is not null and btrim(phone) <> '';
  alter table clients enable row level security;
  create policy "clients of own business" on clients for all using ((business_id in (select current_business_ids())) or is_platform_admin())
    with check ((business_id in (select current_business_ids())) or is_platform_admin());
  grant select, insert, update, delete on clients to authenticated;

  -- Live EXECUTE grants on the helpers (Supabase does not keep Postgres' default PUBLIC execute).
  revoke execute on function public.current_business_ids(), public.is_business_owner(uuid), public.is_platform_admin(), public.pos_actor(uuid) from public;
  grant execute on function public.current_business_ids() to authenticated, anon, service_role;
  grant execute on function public.is_platform_admin() to authenticated, service_role;
  grant execute on function public.is_business_owner(uuid), public.pos_actor(uuid) to service_role;
`

/** Patients and clinical rows as they could be live before Phase 0 (written as the database owner). */
export const SEED_SQL = `
  insert into patients (id, business_id, reg_no, full_name, phone, date_of_birth, gender, next_of_kin, next_of_kin_phone, insurance, status) values
    ('${PT(1)}', '${BIZ}', 'REG-1', 'Ada Obi', '0801 111 1111', '1990-01-02', 'Female', 'Obi Obi', '0802', 'NHIS', 'at_doctor'),
    ('${PT(2)}', '${BIZ}', 'REG-2', 'Bayo Ade', '0803', '', 'Male', '', '', 'None', 'at_triage'),
    ('${PT(9)}', '${OTHER}', 'REG-9', 'Pharmacy Patient', '0909', '', '', '', '', '', 'at_triage');
  insert into triage (patient_id, business_id, bp, chief_complaint, allergies) values ('${PT(1)}', '${BIZ}', '120/80', 'Headache', 'Penicillin');
  insert into consultations (id, patient_id, business_id, primary_diagnosis) values ('c3000000-0000-4000-8000-000000000001', '${PT(1)}', '${BIZ}', 'Malaria');
  insert into prescriptions (id, patient_id, consultation_id, business_id, patient_name, medicines) values
    ('c4000000-0000-4000-8000-000000000001', '${PT(1)}', 'c3000000-0000-4000-8000-000000000001', '${BIZ}', 'Ada Obi', '[{"name": "Artemether"}]');
  insert into lab_requests (id, patient_id, business_id, tests) values ('c5000000-0000-4000-8000-000000000001', '${PT(1)}', '${BIZ}', '[{"name": "FBC"}]');
  insert into imaging_requests (id, patient_id, business_id, scan_type) values ('c6000000-0000-4000-8000-000000000001', '${PT(1)}', '${BIZ}', 'X-ray');
  insert into patient_messages (patient_id, business_id, message) values ('${PT(1)}', '${BIZ}', 'Seen at triage');
`

/**
 * A fresh database at the requested step: 'baseline' (live today), 'access' (+ carehub_20270124),
 * 'identity' (+ carehub_20270125), 'foundation' (+ carehub_20270208, Phase 1), 'encounters' (+ carehub_20270209, Phase 2, with the compatibility view), 'final' (+ carehub_20270210, view dropped), 'record' (+ carehub_20270211), 'patient' (+ carehub_20270212), 'nursing' (+ carehub_20270213), 'pharmacy' (+ the live stock ledger and carehub_20270214), 'pharmacyTightened' (+ carehub_20270215, the one-step dispense withdrawn), 'orders' (+ carehub_20270216, catalogues, orders and results), 'radiology' (+ carehub_20270217, radiology workflow, report templates, issued reports), 'reportDefaults' (+ carehub_20270218, default report templates in review), 'continuity' (+ CONTINUITY_PREREQ_SQL and carehub_20270219: appointments, patient communication, staff messages, tasks, queues, handover, the job), 'extended' (+ carehub_20270220: admission, beds, medication administration, discharge, procedures, referrals, registers). `seed` adds the live-like patients and clinical rows before the migrations run,
 * and `beforeIdentity` is SQL run (as the database owner) just before carehub_20270125.
 */
export async function createHospitalDb({ upTo = 'access', seed = true, beforeIdentity = '' } = {}) {
  const db = new PGlite()
  await db.exec(LIVE_HELPERS_SQL)
  await db.exec(SETUP_SQL)
  await db.exec(MIGRATIONS.baseline)
  if (seed) await db.exec(SEED_SQL)
  if (upTo === 'baseline') return db
  await db.exec(MIGRATIONS.access)
  if (upTo === 'access') return db
  await db.exec(CLIENT_DELETE_SQL)
  await db.exec(CLIENT_BULK_DELETE)
  if (beforeIdentity) await db.exec(beforeIdentity)
  await db.exec(MIGRATIONS.identity)
  if (upTo === 'identity') return db
  await db.exec(MIGRATIONS.foundation)
  if (upTo === 'foundation') return db
  await db.exec(MIGRATIONS.encounters)
  if (upTo === 'encounters') return db
  await db.exec(MIGRATIONS.dropView)
  if (upTo === 'final') return db
  await db.exec(MIGRATIONS.record)
  if (upTo === 'record') return db
  await db.exec(MIGRATIONS.patientRecord)
  if (upTo === 'patient') return db
  await db.exec(MIGRATIONS.nursing)
  if (upTo === 'nursing') return db
  await db.exec(STOCK_SQL)
  await db.exec(LEDGER_LIVE)
  await db.exec(MIGRATIONS.pharmacy)
  if (upTo === 'pharmacy') return db
  await db.exec(MIGRATIONS.pharmacyTighten)
  if (upTo === 'pharmacyTightened') return db
  await db.exec(MIGRATIONS.orders)
  if (upTo === 'orders') return db
  await db.exec(MIGRATIONS.radiology)
  if (upTo === 'radiology') return db
  await db.exec(MIGRATIONS.reportDefaults)
  if (upTo === 'reportDefaults') return db
  await db.exec(CONTINUITY_PREREQ_SQL)
  await db.exec(MIGRATIONS.continuity)
  if (upTo === 'continuity') return db
  await db.exec(MIGRATIONS.extended)
  return db
}

/** Run statements as a signed-in user (or anon when email is null) inside a rolled-back transaction. */
export function actAs(db) {
  return async function as(email, sql) {
    await db.exec('begin')
    try {
      if (email) {
        await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ sub: USERS[email], email, role: 'authenticated' })])
      }
      await db.exec(`set local role ${email ? 'authenticated' : 'anon'}`)
      const out = []
      for (const s of [].concat(sql)) out.push((await db.query(s)).rows)
      return { out }
    } catch (e) {
      return { error: e.message }
    } finally {
      await db.exec('rollback')
    }
  }
}

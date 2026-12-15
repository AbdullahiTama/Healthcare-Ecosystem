// @vitest-environment node
// CODE_AUDIT A119: CareFind service bookings (carefind_20270318_service_booking_slot), on PGlite with `appointments` AS IT IS
// LIVE (read 2026-12-15): no `service_id`, no `amount`, date and time stored as text, `source` defaulting to 'carehub', and no
// one-per-slot index. The earlier handler tests used a fake client that accepts any column, which is why they passed while
// every live booking failed. See docs/architecture/CareFind-Service-Booking.md.
import { describe, it, expect, beforeAll } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const MIGRATION = readFileSync(fileURLToPath(new URL('../../../../../supabase/migrations/carefind_20270318_service_booking_slot.sql', import.meta.url)), 'utf8')
const SIG = 'public.book_appointment_slot(uuid, uuid, date, time without time zone, text, text, integer, text, text, text)'

let db
let n = 0
const uid = () => `00000000-0000-4000-8000-${(++n + 410000).toString(16).padStart(12, '0')}`
const one = async (sql, p = []) => (await db.query(sql, p)).rows[0]
const err = async (sql, p = []) => { try { await db.query(sql, p) } catch (e) { return e } throw new Error('expected an error') }
const book = (biz, svc, date, time, fee = null, ref = null) => db.query(
  'select public.book_appointment_slot($1, $2, $3::date, $4::time, $5, $6, $7, $8, $9, $10) as id',
  [biz, svc, date, time, 'Ada Obi', '08012345678', fee, ref, 'physical', 'Back pain'])

const BIZ = uid()
const CLOSED_BIZ = uid()
const SVC = uid()
const FREE_SVC = uid()
const OFF_SVC = uid()

async function slot(service, date, time, business = BIZ) {
  return (await one('insert into service_availability (business_id, service_id, date, time) values ($1, $2, $3, $4) returning id', [business, service, date, time])).id
}

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;

    create table businesses (id uuid primary key, status text, consultation_medium text, consultation_medium_link text, visible_on_carefind boolean default true, booking_enabled boolean default true);
    create table business_services (id uuid primary key, business_id uuid references businesses(id), name text not null, price_kobo integer, is_active boolean default true);
    create table service_availability (
      id uuid primary key default gen_random_uuid(), business_id uuid, service_id uuid, date date, time time without time zone,
      status text default 'available', is_booked boolean default false, appointment_id uuid,
      created_at timestamptz default now(), updated_at timestamptz default now(), end_time text);
    -- appointments: the columns these paths touch, as they are live
    create table appointments (
      id uuid primary key default gen_random_uuid(), business_id uuid references businesses(id) on delete cascade, client_name text not null,
      client_id uuid, service text, date text, time text, status text default 'pending', staff_name text, notes text,
      created_at timestamp default now(), booking_type text default 'physical', source text default 'carehub', phone text, concern text,
      payment_status text default 'unpaid', payment_reference text, fee_amount integer, consultation_medium text, consultation_medium_link text,
      timeslot_id uuid references service_availability(id) on delete set null, client_email text);
    create unique index appointments_payment_reference_uidx on appointments (payment_reference) where payment_reference is not null;
  `)
  await db.query("insert into businesses values ($1, 'active', 'zoom', 'https://meet.example/x'), ($2, 'suspended', null, null)", [BIZ, CLOSED_BIZ])
  await db.query("insert into business_services values ($1, $4, 'Physiotherapy', 250000, true), ($2, $4, 'Blood pressure check', null, true), ($3, $4, 'Old service', 100000, false)",
    [SVC, FREE_SVC, OFF_SVC, BIZ])

  // the live function body (carehub_20260828_business_services), EXECUTE for service_role only
  await db.exec(`
    create function public.book_appointment_slot(p_business_id uuid, p_service_id uuid, p_date date, p_time time without time zone,
      p_client_name text, p_phone text, p_fee_amount integer, p_payment_reference text, p_booking_type text, p_concern text)
    returns uuid language plpgsql security definer set search_path to 'public' as $f$
    declare v_service business_services%rowtype; v_slot service_availability%rowtype; v_appointment_id uuid;
    begin
      if not exists (select 1 from businesses where id = p_business_id and status = 'active') then raise exception 'Business not found or inactive'; end if;
      select * into v_service from business_services where id = p_service_id and business_id = p_business_id and is_active = true;
      if not found then raise exception 'Service not found or inactive'; end if;
      select * into v_slot from service_availability where business_id = p_business_id and service_id = p_service_id and date = p_date and time = p_time
        and status = 'available' and is_booked = false for update;
      if not found then raise exception 'Slot not available for this service on this date/time'; end if;
      update service_availability set status = 'booked', is_booked = true where id = v_slot.id;
      insert into appointments (business_id, client_name, client_id, service, service_id, timeslot_id, date, time, status, staff_name, notes,
        booking_type, phone, concern, payment_status, fee_amount, amount, payment_reference, consultation_medium, consultation_medium_link)
      values (p_business_id, p_client_name, null, v_service.name, p_service_id, v_slot.id, p_date, p_time, 'pending', '', 'Booked via CareFind',
        p_booking_type, p_phone, p_concern, case when p_fee_amount is not null and p_fee_amount > 0 then 'unpaid' else null end,
        p_fee_amount, p_fee_amount, p_payment_reference, null, null)
      returning id into v_appointment_id;
      update service_availability set appointment_id = v_appointment_id where id = v_slot.id;
      return v_appointment_id;
    end $f$;
    revoke all on function ${SIG} from public, anon, authenticated;
    grant execute on function ${SIG} to service_role;
  `)
})

describe('A119: CareFind service booking on the live appointments shape', () => {
  it('BEFORE: the live function fails on every call (columns that do not exist) and leaves the slot open', async () => {
    const s = await slot(SVC, '2027-01-10', '09:00')
    const e = await err('select public.book_appointment_slot($1, $2, $3::date, $4::time, $5, $6, $7, $8, $9, $10)',
      [BIZ, SVC, '2027-01-10', '09:00', 'Ada Obi', '08012345678', 250000, 'bk_before', 'physical', null])
    expect(e.message).toMatch(/column "service_id" of relation "appointments" does not exist/)
    expect(await one('select status, is_booked from service_availability where id = $1', [s])).toEqual({ status: 'available', is_booked: false })
    expect(Number((await one('select count(*) c from appointments')).c)).toBe(0)
  })

  it('applies, and applies again without error', async () => {
    await db.exec(MIGRATION)
    await db.exec(MIGRATION)
    expect(await one("select count(*)::int c from information_schema.columns where table_name = 'appointments' and column_name = 'service_id'")).toEqual({ c: 1 })
    expect(await one("select count(*)::int c from information_schema.columns where table_name = 'appointments' and column_name = 'amount'")).toEqual({ c: 0 })
  })

  it('books a paid slot: one appointment in the CareFind shape, the slot booked and linked to it', async () => {
    const s = await slot(SVC, '2027-01-11', '10:00')
    const { id } = (await book(BIZ, SVC, '2027-01-11', '10:00', 250000, 'bk_paid_1')).rows[0]
    const a = await one('select * from appointments where id = $1', [id])
    expect(a).toMatchObject({
      business_id: BIZ, service: 'Physiotherapy', service_id: SVC, timeslot_id: s, date: '2027-01-11', time: '10:00', status: 'pending',
      source: 'carefind', payment_status: 'unpaid', fee_amount: 250000, payment_reference: 'bk_paid_1', booking_type: 'physical',
      concern: 'Back pain', consultation_medium: 'zoom', consultation_medium_link: 'https://meet.example/x', notes: 'Booked via CareFind',
    })
    expect(await one('select status, is_booked, appointment_id from service_availability where id = $1', [s])).toEqual({ status: 'booked', is_booked: true, appointment_id: id })
  })

  it('a free service is booked with no payment owed', async () => {
    await slot(FREE_SVC, '2027-01-11', '11:00')
    const { id } = (await book(BIZ, FREE_SVC, '2027-01-11', '11:00', null, null)).rows[0]
    expect(await one('select payment_status, fee_amount, payment_reference, source from appointments where id = $1', [id]))
      .toEqual({ payment_status: null, fee_amount: null, payment_reference: null, source: 'carefind' })
    const zero = await slot(FREE_SVC, '2027-01-11', '11:30')
    const { id: id0 } = (await book(BIZ, FREE_SVC, '2027-01-11', '11:30', 0, null)).rows[0]
    expect(await one('select payment_status, fee_amount, timeslot_id from appointments where id = $1', [id0])).toEqual({ payment_status: null, fee_amount: null, timeslot_id: zero })
  })

  it('a slot is booked once: the second booking is refused and writes nothing', async () => {
    await slot(SVC, '2027-01-12', '09:00')
    await book(BIZ, SVC, '2027-01-12', '09:00', 250000, 'bk_once_1')
    const before = Number((await one('select count(*) c from appointments')).c)
    const e = await err('select public.book_appointment_slot($1, $2, $3::date, $4::time, $5, $6, $7, $8, $9, $10)',
      [BIZ, SVC, '2027-01-12', '09:00', 'Second', '08000000000', 250000, 'bk_once_2', 'physical', null])
    expect(e.message).toBe('Slot not available for this service on this date/time')
    expect(Number((await one('select count(*) c from appointments')).c)).toBe(before)
  })

  it('a time with no slot, an inactive service, another business\'s service and a closed business are refused', async () => {
    const call = (biz, svc, time) => err('select public.book_appointment_slot($1, $2, $3::date, $4::time, $5, $6, $7, $8, $9, $10)',
      [biz, svc, '2027-01-13', time, 'Ada Obi', '08012345678', null, null, 'physical', null])
    await slot(SVC, '2027-01-13', '09:00')
    expect((await call(BIZ, SVC, '15:00')).message).toBe('Slot not available for this service on this date/time')
    await slot(OFF_SVC, '2027-01-13', '09:00')
    expect((await call(BIZ, OFF_SVC, '09:00')).message).toBe('Service not found or inactive')
    expect((await call(CLOSED_BIZ, SVC, '09:00')).message).toBe('Business not found or inactive')
    await db.query("insert into business_services values ($1, $2, 'Elsewhere', 1000, true)", [uid(), CLOSED_BIZ])
    const theirs = (await one("select id from business_services where name = 'Elsewhere'")).id
    expect((await call(BIZ, theirs, '09:00')).message).toBe('Service not found or inactive')
  })

  it('the database keeps one active appointment per slot, whoever writes it; a cancelled one frees the slot', async () => {
    const s = await slot(SVC, '2027-01-14', '09:00')
    const { id } = (await book(BIZ, SVC, '2027-01-14', '09:00', null, null)).rows[0]
    const dup = await err("insert into appointments (business_id, client_name, timeslot_id, status) values ($1, 'Other', $2, 'confirmed')", [BIZ, s])
    expect(dup.message).toMatch(/appointments_one_per_slot/)
    await db.query("update appointments set status = 'cancelled' where id = $1", [id])
    await db.query("insert into appointments (business_id, client_name, timeslot_id, status) values ($1, 'Other', $2, 'pending')", [BIZ, s])
    // CareHub may still book two clients at one time without a slot
    await db.query("insert into appointments (business_id, client_name, date, time) values ($1, 'A', '2027-01-14', '09:00'), ($1, 'B', '2027-01-14', '09:00')", [BIZ])
  })

  it('the public form sees only the open times of an active service at a listed business taking bookings', async () => {
    const DAY = '2027-01-20'
    await slot(SVC, DAY, '14:00'); await slot(SVC, DAY, '09:30'); await slot(SVC, DAY, '11:00')
    await book(BIZ, SVC, DAY, '11:00', null, null)
    await db.query("update service_availability set status = 'blocked' where service_id = $1 and date = $2 and time = '09:30'", [SVC, DAY])
    await slot(SVC, DAY, '16:00')
    const times = async (svc = SVC, biz = BIZ) => {
      await db.exec('set role anon')
      try { return (await one('select public.carefind_service_open_times($1, $2, $3::date) as t', [biz, svc, DAY])).t } finally { await db.exec('reset role') }
    }
    expect(await times()).toEqual(['14:00', '16:00'])
    await slot(OFF_SVC, DAY, '10:00')
    expect(await times(OFF_SVC)).toEqual([])
    await db.query('update businesses set booking_enabled = false where id = $1', [BIZ])
    expect(await times()).toEqual([])
    await db.query('update businesses set booking_enabled = true, visible_on_carefind = false where id = $1', [BIZ])
    expect(await times()).toEqual([])
    await db.query('update businesses set visible_on_carefind = true where id = $1', [BIZ])
    expect(await times()).toEqual(['14:00', '16:00'])
    // the table itself stays closed to the public role
    await db.exec('set role anon')
    const e = await err('select * from service_availability').finally(() => db.exec('reset role'))
    expect(e.message).toMatch(/permission denied/)
  })

  it('only the booking API (service_role) may call it', async () => {
    for (const role of ['anon', 'authenticated']) {
      expect(await one(`select has_function_privilege('${role}', '${SIG}', 'execute') as ok`)).toEqual({ ok: false })
    }
    expect(await one(`select has_function_privilege('service_role', '${SIG}', 'execute') as ok`)).toEqual({ ok: true })
    expect(await one(`select prosecdef from pg_proc where proname = 'book_appointment_slot'`)).toEqual({ prosecdef: true })
  })
})

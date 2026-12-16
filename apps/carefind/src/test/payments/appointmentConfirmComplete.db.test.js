// @vitest-environment node
// CODE_AUDIT A108: CareHub Confirm and Complete (carehub_20270315_appointment_confirm_complete), on PGlite with the payments
// harness and the appointment pieces AS THEY ARE LIVE (read 2026-12-15): no `amount` / `completed_at` / `confirmed_at` columns,
// confirm_appointment SECURITY INVOKER and not granted to `authenticated`, and the release trigger AFTER UPDATE. The shared
// fixture models both columns and a BEFORE trigger, which is why the earlier suites passed while production failed.
// See docs/architecture/CareHub-Appointments-Confirm-Complete.md.
import { describe, it, expect, beforeAll } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createLegacyStubs } from './fixtures/legacyFunctions.js'

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')
const M = (name) => read(`../../../../../supabase/migrations/${name}.sql`)
let db
let n = 0
const uid = () => `00000000-0000-4000-8000-${(++n + 310000).toString(16).padStart(12, '0')}`
const ref = (p) => `${p}_${++n}_abcdefgh`
const one = async (sql, p = []) => (await db.query(sql, p)).rows[0]
const all = async (sql, p = []) => (await db.query(sql, p)).rows
const as = async (role, who, fn) => {
  await db.exec(`set role ${role}`)
  await db.query("select set_config('request.jwt.claim.sub', $1, false), set_config('request.jwt.claim.role', $2, false), set_config('request.jwt.claim.email', $3, false)", [who?.sub || '', role, who?.email || ''])
  try { return await fn() } finally {
    await db.exec('reset role')
    await db.exec("select set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claim.role', '', false), set_config('request.jwt.claim.email', '', false)")
  }
}

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
  `)
  await db.exec(read('./fixtures/liveSchemaSubset.sql'))
  for (const m of ['carefind_20261003_payment_intents_foundation', 'carefind_20261004_settle_payment_intent', 'carefind_20261005_coin_ledger']) await db.exec(M(m))
  await createLegacyStubs(db)
  for (const m of ['carefind_20261005_coin_writers_use_ledger', 'carefind_20261005_lock_wallets_to_ledger', 'carefind_20261006_settle_plan_and_carehub_appointments',
    'carefind_20261007_commission_engine', 'carefind_20261008_commission_reconcile_first_payment', 'carefind_20261008_withdrawal_engine', 'carefind_20261009_refund_engine', 'carefind_20261010_central_settlement']) await db.exec(M(m))
  await db.exec(`
    create function public.cancel_shop_order(p_order_id uuid, p_reason text default null) returns text language sql as $$ select 'old'::text $$;
    create function public.process_shop_return(p_return_id uuid, p_action text, p_notes text default null) returns text language sql as $$ select 'old'::text $$;
  `)
  for (const m of ['carefind_20261012_shop_vendor_payouts', 'carefind_20261014_reconciliation', 'carefind_20261015_reconciliation_ops', 'carefind_20261016_reconciliation_scale',
    'carefind_20261017_engine_timeouts_and_hot_paths']) await db.exec(M(m))

  // ---- the appointment pieces as they are live -------------------------------------------------------------------------------
  await db.exec(`
    create or replace function public.is_platform_admin() returns boolean language sql stable as $$ select coalesce(nullif(current_setting('test.admin', true), '') = '1', false) $$;
    alter table public.appointments drop column if exists amount, drop column if exists completed_at;
    alter table public.appointments add column if not exists date text, add column if not exists time text;
    alter table public.businesses add column if not exists business_type text;
    create function public.hospital_is_hospital(p_business_id uuid) returns boolean language sql stable security definer set search_path = public as
      $$ select exists (select 1 from public.businesses where id = p_business_id and business_type = 'hospital') $$;

    -- live body: SECURITY INVOKER, writes a column that does not exist, EXECUTE for postgres and service_role only
    create function public.confirm_appointment(p_appointment_id uuid) returns text language plpgsql set search_path to 'public' as $$
    begin
      update appointments set status = 'confirmed', confirmed_at = now() where id = p_appointment_id and status = 'pending';
      if not found then return 'not_found_or_not_pending'; end if;
      return 'ok';
    end $$;
    grant execute on function public.confirm_appointment(uuid) to anon, authenticated, service_role;   -- revoked by 20261115, below

    -- live body (carefind_20261019_red_team_fixes F-40)
    create function public.complete_appointment_and_release(p_appointment_id uuid) returns text language plpgsql security definer set search_path to 'public' as $$
    declare v_business_id uuid; v_status text; v_fee integer; v_timeslot_id uuid;
    begin
      select business_id, status, coalesce(amount, fee_amount), timeslot_id into v_business_id, v_status, v_fee, v_timeslot_id from appointments where id = p_appointment_id for update;
      if v_business_id is null then return 'not_found'; end if;
      if not (v_business_id in (select current_business_ids()) or is_platform_admin()) then return 'forbidden'; end if;
      if v_status not in ('confirmed') then return 'not_confirmed'; end if;
      if v_fee is null or v_fee <= 0 then return 'no_fee'; end if;
      update appointments set status = 'completed', completed_at = now() where id = p_appointment_id;
      if v_timeslot_id is not null then update service_availability set is_booked = false, status = 'available', appointment_id = null where id = v_timeslot_id; end if;
      return 'ok';
    end $$;

    -- live release trigger: AFTER UPDATE, so its NEW.* assignments are discarded
    create function public.appointments_after_update() returns trigger language plpgsql security definer set search_path to 'public' as $$
    declare v_amount integer;
    begin
      if NEW.status = 'completed' and NEW.payment_status = 'paid' and NEW.released_at is null and OLD.status is distinct from 'completed' and coalesce(NEW.payment_channel, '') in ('carecoins', 'card') then
        select amount into v_amount from business_wallet_transactions where appointment_id = NEW.id and type = 'booking_credit' limit 1;
        if v_amount is not null then
          update business_wallets set held_balance = held_balance - v_amount, available_balance = available_balance + v_amount, updated_at = now() where business_id = NEW.business_id;
          insert into business_wallet_transactions (business_id, appointment_id, type, amount, reference) values (NEW.business_id, NEW.id, 'release', v_amount, null);
        end if;
        NEW.released_at := now(); NEW.dispute_until := now() + interval '72 hours';
      end if;
      return NEW;
    end $$;
    create trigger trg_appointments_release after update of status on public.appointments for each row when (new.status = 'completed') execute function public.appointments_after_update();

    -- live hospital guard (browser callers may not change a hospital booking directly)
    create function public.appointments_hospital_guard() returns trigger language plpgsql set search_path = public, pg_temp as $$
    begin
      if current_user not in ('authenticated', 'anon') or not public.hospital_is_hospital(NEW.business_id) then return NEW; end if;
      if TG_OP = 'UPDATE' and NEW.status is distinct from OLD.status then raise exception 'A hospital appointment is changed through Care Coordination.' using errcode = '42501'; end if;
      return NEW;
    end $$;
    create trigger appointments_hospital_guard before insert or update on public.appointments for each row execute function public.appointments_hospital_guard();
  `)
  // 2026-11: revokes Confirm from signed-in users (it was aimed at an older body that moved money) and adds the reconciliation
  await db.exec(M('carefind_20261115_business_wallet_reconciliation'))
}, 240_000)

// ---- helpers -----------------------------------------------------------------------------------------------------------------
const business = async (email, type = 'pharmacy') => (await one('insert into businesses (name, email, status, business_type) values ($1,$2,$3,$4) returning id', ['Biz ' + email, email, 'active', type])).id
const member = (email) => ({ sub: uid(), email })
const booking = async (b, { fee = null, status = 'pending', channel = null, paid = false } = {}) => (await one(
  `insert into appointments (business_id, client_name, source, fee_amount, payment_status, payment_reference, payment_channel, status, date, time)
   values ($1,'Ada','carehub',$2,$3,$4,$5,$6,'2027-01-10','10:00') returning id`, [b, fee, paid ? 'paid' : 'unpaid', ref('appt'), channel, status])).id
// A card booking paid through the central settlement: the business share (80%) goes on hold as this booking's booking_credit.
const paidCardBooking = async (b, fee = 1000000) => {
  const a = await booking(b, { fee })
  const reference = ref('chapp')
  await db.query(`insert into payment_intents (reference, application, purpose, business_id, entity_type, entity_id, expected_amount, metadata) values ($1,'carehub','appointment',$2,'appointment',$3,$4,'{}'::jsonb)`, [reference, b, a, fee])
  expect((await one('select settle_payment_intent($1,$2,$3,$4,$5) r', [reference, 'paystack', `T${reference}`, fee, 'NGN'])).r.outcome).toBe('settled')
  return a
}
const wallet = async (b) => one('select held_balance::int h, available_balance::int a from business_wallets where business_id = $1', [b])
// to_jsonb: before the migration the row has no confirmed_at / completed_at, and naming them would fail
const row = async (a) => (await one('select to_jsonb(t) j from appointments t where id = $1', [a])).j
const releases = async (a) => (await all(`select amount::int a from business_wallet_transactions where appointment_id = $1 and type = 'release'`, [a])).map((r) => r.a)
const confirm = (who, a) => as('authenticated', who, () => one('select confirm_appointment($1) r', [a])).then((x) => x.r)
const complete = (who, a) => as('authenticated', who, () => one('select complete_appointment_and_release($1) r', [a])).then((x) => x.r)
const setStatus = (who, a, s) => as('authenticated', who, () => db.query('update appointments set status = $2 where id = $1', [a, s]))
const hasCol = async (c) => !!(await one("select 1 x from information_schema.columns where table_name = 'appointments' and column_name = $1", [c]))

// ---- BEFORE: the live defects, reproduced ---------------------------------------------------------------------------------------
describe('BEFORE the fix (as live)', () => {
  it('Confirm is refused to signed-in staff (not granted), and would fail on confirmed_at anyway', async () => {
    const email = `b${++n}@example.com`; const b = await business(email); const a = await booking(b)
    await expect(confirm(member(email), a)).rejects.toThrow(/permission denied/)
    await expect(db.query('select confirm_appointment($1)', [a])).rejects.toThrow(/confirmed_at/)
  })

  it('Complete fails on every booking (amount does not exist)', async () => {
    const email = `b${++n}@example.com`; const b = await business(email); const a = await booking(b, { fee: 500000, status: 'confirmed' })
    await expect(complete(member(email), a)).rejects.toThrow(/amount/)
  })

  it('ATTACK: completed -> confirmed -> completed releases the booking credit twice, out of another customer\'s hold', async () => {
    const email = `b${++n}@example.com`; const b = await business(email); const me = member(email)
    const first = await paidCardBooking(b)
    await paidCardBooking(b)                                                         // a second customer's 800,000 on hold
    expect(await wallet(b)).toEqual({ h: 1600000, a: 0 })
    await setStatus(me, first, 'confirmed'); await setStatus(me, first, 'completed')
    expect((await row(first)).released_at).toBeNull()                               // the AFTER trigger's NEW.released_at was discarded
    await setStatus(me, first, 'confirmed'); await setStatus(me, first, 'completed')
    expect(await wallet(b)).toEqual({ h: 0, a: 1600000 })                           // the second customer's hold was released too
    expect(await releases(first)).toEqual([800000, 800000])
  })
})

// ---- the migration ----------------------------------------------------------------------------------------------------------
describe('apply carehub_20270315_appointment_confirm_complete', () => {
  it('applies (and the release-once index fails on the duplicate the BEFORE attack left, so that row is cleared first)', async () => {
    await expect(db.exec(M('carehub_20270315_appointment_confirm_complete'))).rejects.toThrow(/business_wallet_tx_release_once|unique|duplicate/)
    await db.exec(`delete from business_wallet_transactions where type = 'release'`)
    await db.exec(M('carehub_20270315_appointment_confirm_complete'))
    expect(await hasCol('confirmed_at')).toBe(true)
    expect(await hasCol('completed_at')).toBe(true)
    expect(await hasCol('amount')).toBe(false)
  }, 60_000)

  it('is idempotent (re-applies cleanly)', async () => {
    await db.exec(M('carehub_20270315_appointment_confirm_complete'))
  }, 60_000)
})

// ---- AFTER: Confirm and Complete ----------------------------------------------------------------------------------------------
describe('Confirm and Complete (after the fix)', () => {
  it('a member confirms a pending booking, then completes it; times are recorded', async () => {
    const email = `c${++n}@example.com`; const b = await business(email); const me = member(email)
    const a = await booking(b)
    expect(await confirm(me, a)).toBe('ok')
    expect((await row(a)).status).toBe('confirmed')
    expect((await row(a)).confirmed_at).not.toBeNull()
    expect(await complete(me, a)).toBe('ok')
    const r = await row(a)
    expect(r.status).toBe('completed')
    expect(r.completed_at).not.toBeNull()
  })

  it('a free booking (no fee) can be completed; nothing moves in the wallet', async () => {
    const email = `c${++n}@example.com`; const b = await business(email); const me = member(email)
    const a = await booking(b, { fee: null })
    expect(await confirm(me, a)).toBe('ok')
    expect(await complete(me, a)).toBe('ok')
    expect(await wallet(b)).toBeUndefined()
    expect(await releases(a)).toEqual([])
  })

  it('Confirm moves no money, even on a paid booking (the reason it was revoked in 2026-11 no longer applies)', async () => {
    const email = `c${++n}@example.com`; const b = await business(email); const me = member(email)
    const a = await paidCardBooking(b); await paidCardBooking(b)
    expect(await confirm(me, a)).toBe('ok')
    expect(await wallet(b)).toEqual({ h: 1600000, a: 0 })
    expect(await all(`select type from business_wallet_transactions where appointment_id = $1 and type <> 'booking_credit'`, [a])).toEqual([])
  })

  it('refuses out-of-order steps with a result word', async () => {
    const email = `c${++n}@example.com`; const b = await business(email); const me = member(email)
    const a = await booking(b)
    expect(await complete(me, a)).toBe('not_confirmed')
    expect(await confirm(me, a)).toBe('ok')
    expect(await confirm(me, a)).toBe('not_pending')
    expect(await confirm(me, uid())).toBe('not_found')
    expect(await complete(me, uid())).toBe('not_found')
  })

  it('refuses another business\'s booking, and anon cannot call either function', async () => {
    const b = await business(`c${++n}@example.com`); const a = await booking(b)
    const stranger = member(`s${++n}@example.com`); await business(stranger.email)
    expect(await confirm(stranger, a)).toBe('forbidden')
    await db.query("update appointments set status = 'confirmed' where id = $1", [a])
    expect(await complete(stranger, a)).toBe('forbidden')
    expect((await row(a)).status).toBe('confirmed')
    await expect(as('anon', null, () => one('select confirm_appointment($1)', [a]))).rejects.toThrow(/permission denied/)
    await expect(as('anon', null, () => one('select complete_appointment_and_release($1)', [a]))).rejects.toThrow(/permission denied/)
  })

  it('hospital bookings are left to Care Coordination', async () => {
    const email = `h${++n}@example.com`; const b = await business(email, 'hospital'); const me = member(email)
    const a = await booking(b)
    expect(await confirm(me, a)).toBe('hospital')
    await db.query("update appointments set status = 'confirmed' where id = $1", [a])
    expect(await complete(me, a)).toBe('hospital')
  })

  it('completing frees the booking\'s timeslot', async () => {
    const email = `c${++n}@example.com`; const b = await business(email); const me = member(email)
    const slot = (await one("insert into service_availability (is_booked, status) values (true, 'booked') returning id")).id
    const a = await booking(b, { status: 'confirmed' })
    await db.query('update appointments set timeslot_id = $2 where id = $1', [a, slot])
    await db.query('update service_availability set appointment_id = $2 where id = $1', [slot, a])
    expect(await complete(me, a)).toBe('ok')
    expect(await one('select is_booked, status, appointment_id from service_availability where id = $1', [slot])).toEqual({ is_booked: false, status: 'available', appointment_id: null })
  })
})

// ---- AFTER: the money --------------------------------------------------------------------------------------------------------
describe('the release (after the fix)', () => {
  it('a paid card booking: its 80% share moves from held to available once, and the release is recorded', async () => {
    const email = `m${++n}@example.com`; const b = await business(email); const me = member(email)
    const a = await paidCardBooking(b)
    expect(await confirm(me, a)).toBe('ok')
    expect(await wallet(b)).toEqual({ h: 800000, a: 0 })
    expect(await complete(me, a)).toBe('ok')
    expect(await wallet(b)).toEqual({ h: 0, a: 800000 })
    expect(await releases(a)).toEqual([800000])
    const r = await row(a)
    expect(r.released_at).not.toBeNull()                                            // recorded now, so the screen shows "Available"
    expect(new Date(r.dispute_until) - new Date(r.released_at)).toBe(72 * 3600 * 1000)
    expect(await complete(me, a)).toBe('not_confirmed')
  })

  it('ATTACK (now refused): a member cannot move a completed booking back, or set confirmed/completed directly', async () => {
    const email = `m${++n}@example.com`; const b = await business(email); const me = member(email)
    const a = await paidCardBooking(b)
    await paidCardBooking(b)
    await expect(setStatus(me, a, 'confirmed')).rejects.toThrow(/Use Confirm or Complete/)
    expect(await confirm(me, a)).toBe('ok')
    await expect(setStatus(me, a, 'completed')).rejects.toThrow(/Use Confirm or Complete/)
    expect(await complete(me, a)).toBe('ok')
    await expect(setStatus(me, a, 'confirmed')).rejects.toThrow(/completed appointment cannot be changed/)
    await expect(setStatus(me, a, 'cancelled')).rejects.toThrow(/completed appointment cannot be changed/)
    expect(await wallet(b)).toEqual({ h: 800000, a: 800000 })                      // the other customer's hold is untouched
    expect(await releases(a)).toEqual([800000])
  })

  it('even a privileged path that re-completes a booking cannot release it twice (ledger check + unique index)', async () => {
    const email = `m${++n}@example.com`; const b = await business(email); const me = member(email)
    const a = await paidCardBooking(b); await paidCardBooking(b)
    expect(await confirm(me, a)).toBe('ok'); expect(await complete(me, a)).toBe('ok')
    await db.query("update appointments set status = 'confirmed' where id = $1", [a])  // server code (not the browser) may still do this
    await db.query("update appointments set status = 'completed' where id = $1", [a])
    expect(await wallet(b)).toEqual({ h: 800000, a: 800000 })
    expect(await releases(a)).toEqual([800000])
    await expect(db.query(`insert into business_wallet_transactions (business_id, appointment_id, type, amount, status) values ($1,$2,'release',1,'confirmed')`, [b, a]))
      .rejects.toThrow(/business_wallet_tx_release_once|unique|duplicate/)
  })

  it('releases only this booking\'s own credit; a cash or unpaid booking moves nothing', async () => {
    const email = `m${++n}@example.com`; const b = await business(email); const me = member(email)
    await paidCardBooking(b)                                                         // 800,000 held for someone else
    const cash = await booking(b, { fee: 800000, channel: 'cash', paid: true })
    expect(await confirm(me, cash)).toBe('ok'); expect(await complete(me, cash)).toBe('ok')
    const unpaid = await booking(b, { fee: 800000 })
    expect(await confirm(me, unpaid)).toBe('ok'); expect(await complete(me, unpaid)).toBe('ok')
    expect(await wallet(b)).toEqual({ h: 800000, a: 0 })
    expect(await releases(cash)).toEqual([]); expect(await releases(unpaid)).toEqual([])
  })

  it('refuses to release more than is held (never drives the hold negative), and the completion rolls back', async () => {
    const email = `m${++n}@example.com`; const b = await business(email); const me = member(email)
    const a = await paidCardBooking(b)
    expect(await confirm(me, a)).toBe('ok')
    await db.query('update business_wallets set held_balance = 100 where business_id = $1', [b])  // an out-of-step wallet
    await expect(complete(me, a)).rejects.toThrow(/Held balance is below/)
    expect((await row(a)).status).toBe('confirmed')
    expect(await releases(a)).toEqual([])
    await db.query('update business_wallets set held_balance = 800000 where business_id = $1', [b])
  })

  it('cancel stays a direct update for staff', async () => {
    const email = `m${++n}@example.com`; const b = await business(email); const me = member(email)
    const a = await booking(b)
    await setStatus(me, a, 'cancelled')
    expect((await row(a)).status).toBe('cancelled')
  })

  it('reconciliation: a booking release is an internal move, so completing changes nothing reconciliation sees', async () => {
    // booking_credit rows are written 'pending' (the live column default), which reconciliation skips: a separate, pre-existing
    // gap recorded in CODE_AUDIT. What A108 owns is that the release itself adds nothing to the ledger total.
    const email = `m${++n}@example.com`; const b = await business(email); const me = member(email)
    const a = await paidCardBooking(b)
    const view = async () => (await all('select kind, balance_total::int t, ledger_total::int l from reconcile_business_wallets() where business_id = $1', [b]))
    expect(await confirm(me, a)).toBe('ok')
    const before = await view()
    expect(await complete(me, a)).toBe('ok')
    expect(await view()).toEqual(before)
    expect(await wallet(b)).toEqual({ h: 0, a: 800000 })
  })
})

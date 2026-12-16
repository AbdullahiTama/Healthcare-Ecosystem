-- =============================================================================================
-- carehub_20270315_appointment_confirm_complete  (CODE_AUDIT A108)
--
-- CareHub's Confirm and Complete buttons failed for every booking, and the payment release behind Complete could run twice.
-- Read from the live catalog 2026-12-15 (docs/architecture/CareHub-Appointments-Confirm-Complete.md §1):
--   * confirm_appointment wrote appointments.confirmed_at (no such column), ran as the caller, and was not granted to authenticated;
--   * complete_appointment_and_release read appointments.amount and wrote completed_at (neither exists) and refused free bookings;
--   * the release trigger is AFTER UPDATE but assigned NEW.released_at / NEW.dispute_until, which an AFTER trigger discards, so
--     its "release once" guard never held: completed -> confirmed -> completed (a member may UPDATE status directly) released the
--     booking credit again, out of other customers' held money;
--   * reconcile_business_wallets counted a booking 'release' row as income.
--
-- This migration:
--   1. adds confirmed_at and completed_at (the fee stays fee_amount; no 'amount' column);
--   2. rewrites confirm_appointment and complete_appointment_and_release: SECURITY DEFINER, own membership check, hospitals refused
--      (they use Care Coordination), a result word for every refusal, free bookings completable;
--   3. makes the release happen once by ledger (unique index + check), only from this booking's own credit, never below zero, and
--      records released_at / dispute_until for real;
--   4. stops browser callers setting confirmed/completed directly or moving a booking out of completed (Cancel stays direct);
--   5. treats 'release' as an internal held -> available move in reconcile_business_wallets.
--
-- Live data at writing: 15 bookings, all unpaid, no booking_credit or release rows, so no balance needs repair.
-- STATUS: written and applied live 2026-12-15 on the owner's go-ahead; rolled-back live probe passed (see the doc).
-- =============================================================================================

-- 1. ---------------------------------------------------------------------------------------------------------------------------
alter table public.appointments add column if not exists confirmed_at timestamptz;
alter table public.appointments add column if not exists completed_at timestamptz;

-- 2. ---------------------------------------------------------------------------------------------------------------------------
create or replace function public.confirm_appointment(p_appointment_id uuid)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_business_id uuid; v_status text;
begin
  select business_id, status into v_business_id, v_status from public.appointments where id = p_appointment_id for update;
  if v_business_id is null then return 'not_found'; end if;
  if not (v_business_id in (select public.current_business_ids()) or public.is_platform_admin()) then return 'forbidden'; end if;
  if public.hospital_is_hospital(v_business_id) then return 'hospital'; end if;
  if v_status is distinct from 'pending' then return 'not_pending'; end if;

  update public.appointments set status = 'confirmed', confirmed_at = now() where id = p_appointment_id;
  return 'ok';
end;
$$;

create or replace function public.complete_appointment_and_release(p_appointment_id uuid)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_business_id uuid; v_status text; v_timeslot_id uuid;
begin
  select business_id, status, timeslot_id into v_business_id, v_status, v_timeslot_id
    from public.appointments where id = p_appointment_id for update;
  if v_business_id is null then return 'not_found'; end if;
  if not (v_business_id in (select public.current_business_ids()) or public.is_platform_admin()) then return 'forbidden'; end if;
  if public.hospital_is_hospital(v_business_id) then return 'hospital'; end if;
  if v_status is distinct from 'confirmed' then return 'not_confirmed'; end if;

  -- Completing is the only step here. The AFTER UPDATE trigger releases what THIS booking's credit put on hold (card / CareCoins,
  -- paid), once. A free, cash, POS or transfer booking holds nothing on the platform, so nothing moves.
  update public.appointments set status = 'completed', completed_at = now() where id = p_appointment_id;

  if v_timeslot_id is not null then
    update public.service_availability set is_booked = false, status = 'available', appointment_id = null where id = v_timeslot_id;
  end if;
  return 'ok';
end;
$$;

revoke all on function public.confirm_appointment(uuid) from public, anon;
revoke all on function public.complete_appointment_and_release(uuid) from public, anon;
grant execute on function public.confirm_appointment(uuid) to authenticated, service_role;
grant execute on function public.complete_appointment_and_release(uuid) to authenticated, service_role;

-- 3. ---------------------------------------------------------------------------------------------------------------------------
-- One release per booking, enforced by the database whatever path completes it.
create unique index if not exists business_wallet_tx_release_once
  on public.business_wallet_transactions (appointment_id) where type = 'release';

create or replace function public.appointments_after_update()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_amount integer;
begin
  if NEW.status = 'completed' and OLD.status is distinct from 'completed'
     and NEW.payment_status = 'paid' and coalesce(NEW.payment_channel, '') in ('carecoins', 'card') then
    -- once: a booking that has already released never releases again
    if exists (select 1 from public.business_wallet_transactions where appointment_id = NEW.id and type = 'release') then
      return null;
    end if;
    -- only what this booking's own credit put on hold
    select amount into v_amount from public.business_wallet_transactions
     where appointment_id = NEW.id and type = 'booking_credit' and business_id = NEW.business_id
     order by created_at limit 1;
    if v_amount is null or v_amount <= 0 then
      return null;
    end if;

    update public.business_wallets
       set held_balance = held_balance - v_amount, available_balance = available_balance + v_amount, updated_at = now()
     where business_id = NEW.business_id and held_balance >= v_amount;
    if not found then
      raise exception 'Held balance is below this booking''s credit; the release was not made (reconcile the wallet).' using errcode = 'P0001';
    end if;

    insert into public.business_wallet_transactions (business_id, appointment_id, type, amount, reference, status)
    values (NEW.business_id, NEW.id, 'release', v_amount, 'appointment_release:' || NEW.id, 'confirmed');

    -- An AFTER trigger cannot change NEW, so record the release with its own UPDATE. It does not touch status, so the
    -- release trigger (AFTER UPDATE OF status) does not fire again.
    update public.appointments set released_at = now(), dispute_until = now() + interval '72 hours' where id = NEW.id;
  end if;
  return null;
end;
$$;

revoke all on function public.appointments_after_update() from public, anon, authenticated;

drop trigger if exists trg_appointments_release on public.appointments;
create trigger trg_appointments_release
  after update of status on public.appointments
  for each row when (new.status = 'completed')
  execute function public.appointments_after_update();

-- 4. ---------------------------------------------------------------------------------------------------------------------------
-- Browser callers (the row policy lets any member UPDATE a booking) may cancel, but confirm and complete go through the
-- functions above, and a completed booking stays completed. Server code, SECURITY DEFINER functions and hospitals (which have
-- their own guard, appointments_hospital_guard) are not affected.
create or replace function public.appointments_status_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if current_user not in ('authenticated', 'anon') or NEW.status is not distinct from OLD.status then
    return NEW;
  end if;
  if public.hospital_is_hospital(NEW.business_id) then
    return NEW;
  end if;
  if OLD.status = 'completed' then
    raise exception 'A completed appointment cannot be changed.' using errcode = '42501';
  end if;
  if NEW.status in ('confirmed', 'completed') then
    raise exception 'Use Confirm or Complete to change an appointment to %.', NEW.status using errcode = '42501';
  end if;
  return NEW;
end;
$$;

revoke all on function public.appointments_status_guard() from public, anon, authenticated;

drop trigger if exists appointments_status_guard on public.appointments;
create trigger appointments_status_guard
  before update of status on public.appointments
  for each row execute function public.appointments_status_guard();

-- 5. ---------------------------------------------------------------------------------------------------------------------------
-- A booking 'release' moves held to available and changes no total, exactly like 'shop_release'.
create or replace function public.reconcile_business_wallets()
returns table (
  business_id uuid,
  kind text,
  detail text,
  balance_total bigint,
  ledger_total bigint,
  delta bigint
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  return query
  with ledger as (
    select b.business_id,
           coalesce(sum(case when t.status is distinct from 'pending' and t.type not in ('shop_release', 'release') then t.amount else 0 end), 0)::bigint as total,
           coalesce(sum(case when t.status is distinct from 'pending' and t.type in ('shop_release', 'release') then t.amount else 0 end), 0)::bigint as released,
           count(t.id)::int as rows
      from public.business_wallets b
      left join public.business_wallet_transactions t on t.business_id = b.business_id
     group by b.business_id
  )
  select b.business_id,
         case
           when l.rows = 0 then 'no_ledger_rows'
           when (b.held_balance + b.available_balance) <> l.total then 'balance_not_derivable'
           else 'ok'
         end as kind,
         case
           when l.rows = 0 then 'Wallet holds ' || ((b.held_balance + b.available_balance)::text) || ' kobo and has no ledger row at all'
           else 'Wallet holds ' || ((b.held_balance + b.available_balance)::text) || ' kobo, ledger explains ' || l.total::text
                || ' (delta ' || ((b.held_balance + b.available_balance) - l.total)::text || ', ' || l.rows || ' rows, ' || l.released::text || ' released)'
         end as detail,
         (b.held_balance + b.available_balance)::bigint,
         l.total,
         ((b.held_balance + b.available_balance)::bigint - l.total)
    from public.business_wallets b
    join ledger l on l.business_id = b.business_id
   where l.rows = 0
      or (b.held_balance + b.available_balance) <> l.total
   order by b.business_id;
end;
$$;

revoke all on function public.reconcile_business_wallets() from public, anon, authenticated;
grant execute on function public.reconcile_business_wallets() to service_role;

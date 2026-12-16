-- CODE_AUDIT A119: CareFind bookings and the service slot lock.
--
-- STATUS: applied live 2026-12-15. Rolled-back check passed: booked in the CareFind shape (HH:MM, source carefind, fee_amount),
-- slot booked and linked, second booking and duplicate active row refused, API direct-insert row accepted, anon open times
-- correct (none with bookings off), anon/authenticated denied the booking function and the table; nothing kept.
--
-- What is wrong live (read 2026-12-15):
--   * `appointments` has no `service_id` and no `amount` column. carehub_20260828_business_services is recorded as applied
--     but those two columns are not there (timeslot_id, payment_reference and the timestamps are).
--   * book_appointment_slot inserts both columns, so it fails on every call.
--   * api/_handlers/booking.js then falls back to a direct insert that ALSO writes `service_id` and `amount`, which PostgREST
--     refuses (unknown column). Every CareFind booking has failed since; the last one live was created 2026-08-27.
--   * The function also stored the time as 'HH:MM:SS' (appointments.time is text, 'HH:MM' everywhere else) and left
--     `source` at its default 'carehub', so a CareFind service booking could not be paid with CareCoins.
--   * The one-booking-per-slot unique index of 20260828 does not exist live.
--
-- This migration:
--   1. adds appointments.service_id (the service a CareFind booking was for), indexed;
--   2. adds the unique index "one pending/confirmed appointment per service slot" (no live row has a timeslot, so it cannot
--      fail on existing data). No business/date/time index is added: CareHub staff may book two clients at one time;
--   3. rewrites book_appointment_slot with the same signature on the live columns: fee in fee_amount only, time as 'HH:MM',
--      source 'carefind', the slot row locked FOR UPDATE and marked booked in the same transaction.
--      EXECUTE stays with service_role only (the booking API); the fee is computed by the API from the service price;
--   4. adds carefind_service_open_times, the open times of a service on a day for the public booking form.
--
-- The app fix (booking.js stops writing `amount`, never falls back to an unlocked insert for a service slot) restores
-- bookings without a service on its own; bookings for a service need this migration first.
-- Rollback: drop index appointments_one_per_slot; drop function carefind_service_open_times; the previous function body is in carehub_20260828_business_services;
-- service_id can stay (nullable, nothing else reads it).
-- Tests: apps/carefind/src/test/payments/serviceBookingSlot.db.test.js. Docs: docs/architecture/CareFind-Service-Booking.md.

alter table public.appointments add column if not exists service_id uuid references public.business_services(id) on delete set null;
create index if not exists idx_appointments_service_id on public.appointments (service_id) where service_id is not null;

create unique index if not exists appointments_one_per_slot
  on public.appointments (timeslot_id) where timeslot_id is not null and status in ('pending', 'confirmed');

create or replace function public.book_appointment_slot(
  p_business_id uuid, p_service_id uuid, p_date date, p_time time without time zone,
  p_client_name text, p_phone text, p_fee_amount integer, p_payment_reference text, p_booking_type text, p_concern text)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_service business_services%rowtype;
  v_slot service_availability%rowtype;
  v_business businesses%rowtype;
  v_appointment_id uuid;
begin
  select * into v_business from businesses where id = p_business_id and status = 'active';
  if not found then
    raise exception 'Business not found or inactive';
  end if;

  select * into v_service from business_services where id = p_service_id and business_id = p_business_id and is_active = true;
  if not found then
    raise exception 'Service not found or inactive';
  end if;

  -- The slot row is the lock: a second booking for the same slot waits here, then finds it booked.
  select * into v_slot from service_availability
   where business_id = p_business_id and service_id = p_service_id and date = p_date and time = p_time
     and status = 'available' and is_booked = false
   for update;
  if not found then
    raise exception 'Slot not available for this service on this date/time';
  end if;

  update service_availability set status = 'booked', is_booked = true where id = v_slot.id;

  insert into appointments (
    business_id, client_name, client_id, service, service_id, timeslot_id,
    date, time, status, staff_name, notes, source,
    booking_type, phone, concern,
    payment_status, fee_amount, payment_reference,
    consultation_medium, consultation_medium_link
  ) values (
    p_business_id, p_client_name, null, v_service.name, p_service_id, v_slot.id,
    to_char(p_date, 'YYYY-MM-DD'), to_char(p_time, 'HH24:MI'), 'pending', '', 'Booked via CareFind', 'carefind',
    p_booking_type, p_phone, p_concern,
    case when p_fee_amount is not null and p_fee_amount > 0 then 'unpaid' else null end,
    case when p_fee_amount is not null and p_fee_amount > 0 then p_fee_amount else null end,
    p_payment_reference,
    v_business.consultation_medium, v_business.consultation_medium_link
  )
  returning id into v_appointment_id;

  update service_availability set appointment_id = v_appointment_id where id = v_slot.id;
  return v_appointment_id;
end;
$function$;

revoke all on function public.book_appointment_slot(uuid, uuid, date, time without time zone, text, text, integer, text, text, text)
  from public, anon, authenticated;
grant execute on function public.book_appointment_slot(uuid, uuid, date, time without time zone, text, text, integer, text, text, text)
  to service_role;

-- 4. The open times of a service on a day, for the public booking form. service_availability is readable only by the
--    business's own staff (RLS), so a visitor never saw a service's slots and was offered the daily slots instead, which
--    the booking API then refused. This returns only 'HH:MM' times still open, and only for an active, listed business
--    taking bookings and an active service: no appointment ids, no booked slots.
create or replace function public.carefind_service_open_times(p_business_id uuid, p_service_id uuid, p_date date)
returns text[]
language sql
stable
security definer
set search_path to 'public'
as $function$
  select coalesce(array_agg(to_char(sa.time, 'HH24:MI') order by sa.time), '{}'::text[])
    from service_availability sa
    join business_services bs on bs.id = sa.service_id and bs.business_id = sa.business_id and bs.is_active = true
    join businesses b on b.id = sa.business_id and b.status = 'active' and b.visible_on_carefind is not false and b.booking_enabled = true
   where sa.business_id = p_business_id and sa.service_id = p_service_id and sa.date = p_date
     and sa.status = 'available' and sa.is_booked = false;
$function$;

revoke all on function public.carefind_service_open_times(uuid, uuid, date) from public;
grant execute on function public.carefind_service_open_times(uuid, uuid, date) to anon, authenticated, service_role;

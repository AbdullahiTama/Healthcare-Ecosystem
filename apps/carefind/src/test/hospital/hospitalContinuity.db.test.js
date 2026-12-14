// @vitest-environment node
// Continuity of care and communication (carehub_20270219), on PGlite with the real migrations and roles:
// appointment state transitions; patient messages with consent, preferences, the SMS gap, duplicates, failures and
// retries, and no clinical content; staff messages and who may send or read them; task ownership and overdue
// escalation; work queues; structured handover; and the job's monitoring.
// Time is moved by shifting stored times back as the database owner (the functions only ever compare with now()).
// docs/architecture/Hospital-Continuity-and-Communication.md
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { createHospitalDb, BIZ, OTHER, OWNER, CASHIER, STRANGER, RECEPTION, NURSE, DOCTOR, LABTECH, RADIOGRAPHER, PT, USERS } from './hospitalFixture'
import { actor, j } from './reportsFixture'

vi.setConfig({ testTimeout: 60000, hookTimeout: 240000 })

const uid = (email) => USERS[email]
const lit = (s) => `'${String(s).replace(/'/g, "''")}'`
const inHours = (h) => new Date(Date.now() + h * 3600 * 1000).toISOString()
// Soon, but still today in Lagos (UTC+1, no daylight saving): arrival refuses an appointment on a later day, so
// "in 30 minutes" failed every night from 23:30 to midnight. Capped one second before Lagos midnight.
const soonTodayInLagos = () => {
  const lagosNow = new Date(Date.now() + 3600 * 1000)
  const lagosMidnight = Date.UTC(lagosNow.getUTCFullYear(), lagosNow.getUTCMonth(), lagosNow.getUTCDate() + 1) - 3600 * 1000
  return new Date(Math.min(Date.now() + 0.5 * 3600 * 1000, lagosMidnight - 1000)).toISOString()
}
const one = async (act, who, sql) => {
  const r = await act(who, sql)
  if (r.error) throw new Error(r.error)
  return r.rows[0]
}
const tick = async (act) => (await one(act, null, `select hospital_continuity_tick('${BIZ}') r`)).r

let db, act, doctorStaff, chi, bayo

beforeAll(async () => {
  db = await createHospitalDb({ upTo: 'continuity' })
  act = actor(db)
  doctorStaff = (await one(act, null, `select id from staff where email = '${DOCTOR}'`)).id
  bayo = (await one(act, null, `select client_id from encounters where id = '${PT(2)}'`)).client_id
  // A patient with no open visit, an email address and a CareFind account.
  chi = (await one(act, null, `insert into clients (business_id, full_name, phone, email) values ('${BIZ}', 'Chi Eze', '08055501234', 'chi@example.com') returning id`)).id
  await act(null, `insert into profiles (id, full_name) values ('30000000-0000-4000-8000-000000000001', 'Chi Eze')`)
  await act(null, `update businesses set name = 'Lifecare Hospital' where id = '${BIZ}'`)
  await act(null, `update consultations set primary_diagnosis = 'Malaria' where patient_id = '${PT(1)}'`)
})

const book = (who, client, details) => act(who, `select hospital_book_appointment('${BIZ}', '${client}', ${j(details)}) r`)

describe('appointments: booking, moving, cancelling, arrival, check-in, missed, follow-up', () => {
  it('reception or a doctor books; nobody else; never in the past or on a clinician who is busy', async () => {
    expect((await book(NURSE, bayo, { starts_at: inHours(48), clinician_staff_id: doctorStaff })).error).toMatch(/Only reception or a doctor/)
    expect((await book(CASHIER, bayo, { starts_at: inHours(48), clinician_staff_id: doctorStaff })).error).toMatch(/Only reception or a doctor/)
    expect((await book(RECEPTION, bayo, { starts_at: inHours(-2), clinician_staff_id: doctorStaff })).error).toMatch(/in the past/)
    expect((await book(RECEPTION, bayo, { starts_at: inHours(48) })).error).toMatch(/department or the clinician/)
    const a = (await book(RECEPTION, bayo, { starts_at: inHours(48), clinician_staff_id: doctorStaff, duration_minutes: 20 })).rows[0].r
    expect(a).toMatchObject({ status: 'confirmed', visit_type: 'outpatient', clinician_name: 'Dr Dayo', duration_minutes: 20 })
    expect(a.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect((await book(DOCTOR, chi, { starts_at: inHours(48), clinician_staff_id: doctorStaff })).error).toMatch(/already has an appointment at that time/)
    const ev = await act(null, `select event, to_status from appointment_events where appointment_id = '${a.id}'`)
    expect(ev.rows).toEqual([{ event: 'booked', to_status: 'confirmed' }])
  })

  it('the lifecycle cannot be written through the API; an online request can still be made', async () => {
    const a = (await one(act, null, `select id from appointments where client_id = '${bayo}' order by created_at desc limit 1`)).id
    expect((await act(RECEPTION, `update appointments set status = 'completed' where id = '${a}'`)).error).toMatch(/changed through Care Coordination/)
    expect((await act(RECEPTION, `insert into appointments (business_id, client_id, status) values ('${BIZ}', '${bayo}', 'confirmed')`)).error)
      .toMatch(/booked through Care Coordination/)
    const req = await act(RECEPTION, `insert into appointments (business_id, client_name, phone, status, service) values ('${BIZ}', 'Web Patient', '0809', 'pending', 'Consultation') returning id`)
    expect(req.error).toBeUndefined()
    const reqId = req.rows[0].id
    expect((await act(RECEPTION, `select hospital_confirm_appointment('${reqId}', null, ${j({ starts_at: inHours(72), clinician_staff_id: doctorStaff })})`)).error)
      .toMatch(/Link the request to the patient/)
    const c = (await one(act, RECEPTION, `select hospital_confirm_appointment('${reqId}', '${chi}', ${j({ starts_at: inHours(72), clinician_staff_id: doctorStaff })}) r`)).r
    expect(c).toMatchObject({ status: 'confirmed', client_id: chi })
    // Another business type is untouched by the guard.
    expect((await act(null, `insert into appointments (business_id, status) values ('${OTHER}', 'completed')`)).error).toBeUndefined()
  })

  it('moving needs a reason, counts, and replaces the notices that no longer apply', async () => {
    const a = (await one(act, null, `select id from appointments where client_id = '${bayo}' and status = 'confirmed' order by created_at limit 1`)).id
    expect((await act(RECEPTION, `select hospital_reschedule_appointment('${a}', ${j({ starts_at: inHours(50) })}, '')`)).error).toMatch(/Say why/)
    const r = (await one(act, RECEPTION, `select hospital_reschedule_appointment('${a}', ${j({ starts_at: inHours(50) })}, 'Patient asked') r`)).r
    expect(r.reschedule_count).toBe(1)
    const m = await act(null, `select purpose, status from hospital_communications where appointment_id = '${a}' order by created_at`)
    expect(m.rows).toEqual([{ purpose: 'appointment_booked', status: 'cancelled' }, { purpose: 'appointment_changed', status: 'scheduled' }])
    expect((await act(RECEPTION, `select hospital_mark_arrived('${a}')`)).error).toMatch(/later day/)
  })

  it('arrival and check-in open the visit; the appointment completes when the visit closes', async () => {
    const a = (await one(act, RECEPTION, `select hospital_book_appointment('${BIZ}', '${chi}', ${j({ starts_at: soonTodayInLagos(), clinician_staff_id: doctorStaff })}) r`)).r
    expect((await act(NURSE, `select hospital_mark_arrived('${a.id}')`)).error).toMatch(/cannot change this appointment/)
    expect((await one(act, RECEPTION, `select hospital_mark_arrived('${a.id}') r`)).r.status).toBe('arrived')
    const c = (await one(act, RECEPTION, `select hospital_check_in_appointment('${a.id}') r`)).r
    expect(c).toMatchObject({ status: 'checked_in' })
    const enc = await act(null, `select status, source, attending_staff_id from encounters where id = '${c.encounter_id}'`)
    expect(enc.rows).toEqual([{ status: 'at_triage', source: 'appointment', attending_staff_id: doctorStaff }])
    expect((await act(RECEPTION, `select hospital_cancel_appointment('${a.id}', 'Changed mind')`)).error).toMatch(/can no longer be cancelled/)
    await act(null, `update encounters set status = 'discharged', closed_at = now() where id = '${c.encounter_id}'`)
    const done = await act(null, `select status from appointments where id = '${a.id}'`)
    expect(done.rows).toEqual([{ status: 'completed' }])
    const ev = await act(null, `select event from appointment_events where appointment_id = '${a.id}' order by created_at`)
    expect(ev.rows.map((x) => x.event)).toEqual(['booked', 'arrived', 'checked_in', 'completed'])
  })

  it('missed only after the grace period; outreach is scheduled; booking again cancels the outreach', async () => {
    const a = (await one(act, RECEPTION, `select hospital_book_appointment('${BIZ}', '${chi}', ${j({ starts_at: inHours(5), clinician_staff_id: doctorStaff })}) r`)).r
    await act(null, `update appointments set starts_at = now() - interval '10 minutes' where id = '${a.id}'`)
    expect((await act(RECEPTION, `select hospital_mark_missed('${a.id}')`)).error).toMatch(/grace period \(30 minutes\)/)
    await act(null, `update appointments set starts_at = now() - interval '2 hours' where id = '${a.id}'`)
    expect((await one(act, RECEPTION, `select hospital_mark_missed('${a.id}') r`)).r.status).toBe('missed')
    const m = await act(null, `select status from hospital_communications where appointment_id = '${a.id}' and purpose = 'missed_outreach'`)
    expect(m.rows).toEqual([{ status: 'scheduled' }])
    const again = (await one(act, RECEPTION, `select hospital_book_appointment('${BIZ}', '${chi}', ${j({ starts_at: inHours(30), clinician_staff_id: doctorStaff, rebooked_from_id: a.id })}) r`)).r
    expect(again.status).toBe('confirmed')
    expect((await one(act, null, `select hospital_comm_dispatch(id) s from hospital_communications where appointment_id = '${a.id}' and purpose = 'missed_outreach'`)).s)
      .toBe('cancelled')
    // The job marks an unattended appointment missed by itself.
    const b = (await one(act, RECEPTION, `select hospital_book_appointment('${BIZ}', '${bayo}', ${j({ starts_at: inHours(6), clinician_staff_id: doctorStaff })}) r`)).r
    await act(null, `update appointments set starts_at = now() - interval '3 hours' where id = '${b.id}'`)
    const run = await tick(act)
    expect(run.counts.missed.missed).toBeGreaterThanOrEqual(1)
    expect((await one(act, null, `select status from appointments where id = '${b.id}'`)).status).toBe('missed')
  })

  it('a follow-up appointment follows the earlier visit, once', async () => {
    const fu = (await one(act, null, `insert into follow_ups (patient_id, business_id, follow_up_date, clinic, reason, status)
                                       values ('${PT(1)}', '${BIZ}', to_char(current_date + 7, 'YYYY-MM-DD'), 'Medicine', 'Review', 'booked') returning id`)).id
    const ada = (await one(act, null, `select client_id from encounters where id = '${PT(1)}'`)).client_id
    expect((await book(RECEPTION, bayo, { starts_at: inHours(160), clinician_staff_id: doctorStaff, follow_up_id: fu })).error).toMatch(/not this patient/)
    const a = (await one(act, DOCTOR, `select hospital_book_appointment('${BIZ}', '${ada}', ${j({ starts_at: inHours(160), clinician_staff_id: doctorStaff, follow_up_id: fu })}) r`)).r
    expect(a).toMatchObject({ visit_type: 'follow_up', previous_encounter_id: PT(1), follow_up_id: fu })
    expect((await book(RECEPTION, ada, { starts_at: inHours(170), clinician_staff_id: doctorStaff, follow_up_id: fu })).error).toMatch(/already has an appointment/)
  })
})

describe('patient messages: consent, preferences, channels, duplicates, failures, retries, no clinical content', () => {
  let appt
  beforeAll(async () => {
    appt = (await one(act, RECEPTION, `select hospital_book_appointment('${BIZ}', '${chi}', ${j({ starts_at: inHours(100), clinician_staff_id: doctorStaff, service: 'Malaria review' })}) r`)).r
  })
  const notice = () => one(act, null, `select * from hospital_communications where appointment_id = '${appt.id}' and purpose = 'appointment_booked'`)

  it('without consent nothing is sent', async () => {
    const m = await notice()
    expect((await one(act, null, `select hospital_comm_dispatch('${m.id}') s`)).s).toBe('skipped')
    expect((await notice()).status_reason).toMatch(/No channel with the patient's consent/)
  })

  it('only reception records consent; it is kept with who, when and how', async () => {
    expect((await act(NURSE, `select record_contact_consent('${chi}', 'email', true, 'in_person')`)).error).toMatch(/do not have access/)
    expect((await act(RECEPTION, `select record_contact_consent('${chi}', 'email', true, 'somehow')`)).error).toMatch(/how the patient gave/)
    const p = (await one(act, RECEPTION, `select record_contact_consent('${chi}', 'email', true, 'in_person', 'Signed form') r`)).r
    expect(p.consent).toEqual({ sms: false, email: true, in_app: false })
    expect(p.current[0]).toMatchObject({ channel: 'email', granted: true, source: 'in_person', recorded_by_name: 'Rita Reception' })
    expect(p.channels.email.contact).toBe('c•••@example.com')
    expect((await act(null, `update hospital_contact_consents set granted = false`)).error).toMatch(/cannot be changed|immutable|cannot/i)
  })

  it('sends by email with fixed wording only: no diagnosis, service, department or clinician', async () => {
    const m = await notice()
    expect((await act(RECEPTION, `select retry_hospital_communication('${m.id}')`)).error).toBeUndefined()
    expect((await one(act, null, `select hospital_comm_dispatch('${m.id}') s`)).s).toBe('sent')
    const out = await one(act, null, `select o.payload from email_outbox o join hospital_communication_attempts t on t.email_outbox_id = o.id where t.communication_id = '${m.id}'`)
    expect(out.payload.facility_name).toBe('Lifecare Hospital')
    expect(out.payload.message).toMatch(/^Lifecare Hospital: your appointment is booked for /)
    for (const secret of ['Malaria', 'review', 'Dr Dayo', 'Medicine']) expect(out.payload.message).not.toContain(secret)
    const bodies = (await act(null, `select p, hospital_comm_body(p, 'Lifecare Hospital', '+234 801', now()) b from unnest(array['appointment_booked', 'appointment_changed',
      'appointment_cancelled', 'appointment_reminder', 'missed_outreach', 'post_consultation', 'post_discharge', 'review_reminder']) p`)).rows
    for (const b of bodies) {
      expect(b.b.length).toBeLessThanOrEqual(320)
      expect(b.b).not.toMatch(/%|\{|\}/)
    }
  })

  it('no function takes free text for a patient message', async () => {
    const fns = (await act(null, `select p.proname, pg_get_function_identity_arguments(p.oid) a from pg_proc p
                                   where p.proname ~ '(communication|_comm_|_contact_)' and has_function_privilege('authenticated', p.oid, 'execute')`)).rows
    // Callable by signed-in users: reading, retrying and stopping messages, and contact settings. None takes a message text.
    expect(fns.map((f) => f.proname).sort()).toEqual(['cancel_hospital_communication', 'hospital_communication_issues', 'hospital_contact_profile',
      'hospital_patient_communications', 'record_contact_consent', 'retry_hospital_communication', 'set_contact_preferences'])
  })

  it('duplicates: the job schedules each reminder once, however often it runs', async () => {
    await act(null, `update appointments set starts_at = now() + interval '20 hours' where id = '${appt.id}'`)
    await tick(act)
    await tick(act)
    const r = await act(null, `select count(*)::int n from hospital_communications where appointment_id = '${appt.id}' and purpose = 'appointment_reminder'`)
    expect(r.rows).toEqual([{ n: 1 }])
    expect((await one(act, null, `select hospital_comm_schedule('${BIZ}', '${chi}', 'appointment_reminder',
      'appointment_reminder:${appt.id}:' || extract(epoch from (select starts_at from appointments where id = '${appt.id}'))::bigint, now(), now(), null, '${appt.id}', null) id`)).id).toBeNull()
    const sent = await act(null, `select count(*)::int n from email_outbox`)
    await tick(act)
    expect((await act(null, `select count(*)::int n from email_outbox`)).rows).toEqual(sent.rows)
  })

  it('preferences: channel order; SMS is recorded as not configured and the next allowed channel is used', async () => {
    expect((await act(RECEPTION, `select set_contact_preferences('${chi}', array['sms', 'sms'], false)`)).error).toMatch(/each once/)
    await one(act, RECEPTION, `select set_contact_preferences('${chi}', array['sms', 'email'], false) r`)
    await one(act, RECEPTION, `select record_contact_consent('${chi}', 'sms', true, 'phone') r`)
    const id = (await one(act, null, `select hospital_comm_schedule('${BIZ}', '${chi}', 'post_consultation', 'test:pref', now(), now(), null, null, null) id`)).id
    expect((await one(act, null, `select hospital_comm_dispatch('${id}') s`)).s).toBe('sent')
    const tries = (await act(null, `select channel, outcome, code from hospital_communication_attempts where communication_id = '${id}' order by created_at`)).rows
    expect(tries).toEqual([{ channel: 'sms', outcome: 'skipped', code: 'sms_not_configured' }, { channel: 'email', outcome: 'sent', code: null }])
  })

  it('in-app: delivered to the CareFind account linked by the patient\'s own booking, with consent', async () => {
    await act(null, `insert into appointments (business_id, client_id, status, patient_user_id) values ('${BIZ}', '${chi}', 'pending', '30000000-0000-4000-8000-000000000001')`)
    await one(act, RECEPTION, `select record_contact_consent('${chi}', 'in_app', true, 'portal') r`)
    await one(act, RECEPTION, `select set_contact_preferences('${chi}', array['in_app', 'email'], false) r`)
    const id = (await one(act, null, `select hospital_comm_schedule('${BIZ}', '${chi}', 'post_discharge', 'test:inapp', now(), now(), null, null, null) id`)).id
    expect((await one(act, null, `select hospital_comm_dispatch('${id}') s`)).s).toBe('delivered')
    const n = await act(null, `select type, message from notifications where recipient_id = '30000000-0000-4000-8000-000000000001'`)
    expect(n.rows).toEqual([{ type: 'hospital_message', message: expect.stringMatching(/^Lifecare Hospital: we hope you are recovering well/) }])
  })

  it('a withdrawn consent applies to messages already scheduled; do-not-contact cancels them', async () => {
    const id = (await one(act, null, `select hospital_comm_schedule('${BIZ}', '${chi}', 'post_discharge', 'test:withdraw', now(), now(), null, null, null) id`)).id
    for (const ch of ['in_app', 'email', 'sms']) await one(act, RECEPTION, `select record_contact_consent('${chi}', '${ch}', false, 'phone', 'Withdrawn') r`)
    expect((await one(act, null, `select hospital_comm_dispatch('${id}') s`)).s).toBe('skipped')
    await one(act, RECEPTION, `select record_contact_consent('${chi}', 'email', true, 'written') r`)
    const id2 = (await one(act, null, `select hospital_comm_schedule('${BIZ}', '${chi}', 'post_discharge', 'test:dnc', now() + interval '1 hour', now(), null, null, null) id`)).id
    await one(act, RECEPTION, `select set_contact_preferences('${chi}', array['email'], true) r`)
    expect((await one(act, null, `select status, status_reason from hospital_communications where id = '${id2}'`)))
      .toEqual({ status: 'cancelled', status_reason: 'Patient asked not to be contacted' })
    await one(act, RECEPTION, `select set_contact_preferences('${chi}', array['email'], false) r`)
  })

  it('failures: retried with backoff, then failed after the last attempt; reception can try once more', async () => {
    await act(null, `update email_event_catalog set event_key = 'hospital_patient_message_off' where event_key = 'hospital_patient_message'`)
    const id = (await one(act, null, `select hospital_comm_schedule('${BIZ}', '${chi}', 'post_discharge', 'test:fail', now(), now(), null, null, null) id`)).id
    expect((await one(act, null, `select hospital_comm_dispatch('${id}') s`)).s).toBe('retry_wait')
    let m = await one(act, null, `select attempts, next_attempt_at > now() + interval '14 minutes' later, status_reason from hospital_communications where id = '${id}'`)
    expect(m).toEqual({ attempts: 1, later: true, status_reason: 'Email could not be queued' })
    expect((await one(act, null, `select hospital_comm_dispatch('${id}') s`)).s).toBe('retry_wait')
    expect((await one(act, null, `select attempts from hospital_communications where id = '${id}'`)).attempts).toBe(1)
    for (const n of [2, 3]) {
      await act(null, `update hospital_communications set next_attempt_at = now() - interval '1 minute' where id = '${id}'`)
      await tick(act)
      expect((await one(act, null, `select attempts from hospital_communications where id = '${id}'`)).attempts).toBe(n)
    }
    m = await one(act, null, `select status, failed_at is not null failed from hospital_communications where id = '${id}'`)
    expect(m).toEqual({ status: 'failed', failed: true })
    const tries = await act(null, `select outcome, code from hospital_communication_attempts where communication_id = '${id}'`)
    expect(tries.rows.every((t) => t.outcome === 'failed' && /unknown_catalog_event/.test(t.code))).toBe(true)
    expect((await act(NURSE, `select retry_hospital_communication('${id}')`)).error).toMatch(/Only reception/)
    await act(null, `update email_event_catalog set event_key = 'hospital_patient_message' where event_key = 'hospital_patient_message_off'`)
    await one(act, RECEPTION, `select retry_hospital_communication('${id}') r`)
    await tick(act)
    expect((await one(act, null, `select status, attempts, max_attempts from hospital_communications where id = '${id}'`)))
      .toEqual({ status: 'sent', attempts: 4, max_attempts: 4 })
  })

  it('the outbox decides: delivered, or a dead letter fails the attempt and the message is retried', async () => {
    const ids = []
    for (const k of ['test:deliver', 'test:dead']) {
      const id = (await one(act, null, `select hospital_comm_schedule('${BIZ}', '${chi}', 'post_discharge', '${k}', now(), now(), null, null, null) id`)).id
      await one(act, null, `select hospital_comm_dispatch('${id}') s`)
      ids.push(id)
    }
    const outbox = (id) => `(select email_outbox_id from hospital_communication_attempts where communication_id = '${id}' and channel = 'email')`
    await act(null, `update email_outbox set status = 'sent', delivered_at = now() where id = ${outbox(ids[0])}`)
    await act(null, `update email_outbox set status = 'dead', dead_at = now() where id = ${outbox(ids[1])}`)
    await tick(act)
    expect((await one(act, null, `select status from hospital_communications where id = '${ids[0]}'`)).status).toBe('delivered')
    expect((await one(act, null, `select status, status_reason from hospital_communications where id = '${ids[1]}'`))).toEqual({ status: 'retry_wait', status_reason: 'Email dead' })
  })

  it('the job writes review reminders and post-discharge messages once, and post-consultation messages only when switched on', async () => {
    const enc = (await one(act, null, `insert into encounters (business_id, client_id, reg_no, full_name, status, encounter_type, closed_at)
                                       values ('${BIZ}', '${chi}', 'REG-77', '', 'discharged', 'inpatient', now() - interval '25 hours') returning id`)).id
    const out = (await one(act, null, `insert into encounters (business_id, client_id, reg_no, full_name, status, encounter_type, closed_at)
                                       values ('${BIZ}', '${chi}', 'REG-78', '', 'discharged', 'outpatient', now() - interval '25 hours') returning id`)).id
    await act(null, `insert into consultations (patient_id, business_id, status, primary_diagnosis) values ('${out}', '${BIZ}', 'completed', 'Typhoid')`)
    const fu = (await one(act, null, `insert into follow_ups (patient_id, business_id, follow_up_date, status)
                                       values ('${enc}', '${BIZ}', to_char((now() at time zone 'Africa/Lagos')::date + 1, 'YYYY-MM-DD'), 'booked') returning id`)).id
    await tick(act)
    await tick(act)
    const rows = (await act(null, `select purpose, count(*)::int n, min(body) body from hospital_communications
                                    where patient_id in ('${enc}', '${out}') or follow_up_id = '${fu}' group by purpose order by purpose`)).rows
    expect(rows.map((r) => [r.purpose, r.n])).toEqual([['post_discharge', 1], ['review_reminder', 1]])
    expect(rows.find((r) => r.purpose === 'review_reminder').body).toMatch(/you are due for a review around/)
    for (const r of rows) expect(r.body).not.toMatch(/Typhoid|Malaria/)
  })

  it('reception sees what needs attention and can stop a message', async () => {
    const issues = (await one(act, RECEPTION, `select hospital_communication_issues('${BIZ}') r`)).r
    expect(issues.items.some((i) => i.status === 'retry_wait')).toBe(true)
    // Patients who agreed to no channel are expected not to be messaged: counted, not listed as needing attention.
    expect(issues.counts.skipped).toBeGreaterThanOrEqual(1)
    expect(issues.items.some((i) => i.status_reason === "No channel with the patient's consent")).toBe(false)
    expect((await act(DOCTOR, `select hospital_communication_issues('${BIZ}')`)).error).toMatch(/Only reception/)
    const id = (await one(act, null, `select hospital_comm_schedule('${BIZ}', '${chi}', 'post_discharge', 'test:stop', now() + interval '1 day', now(), null, null, null) id`)).id
    expect((await act(RECEPTION, `select cancel_hospital_communication('${id}', '')`)).error).toMatch(/Say why/)
    expect((await one(act, RECEPTION, `select cancel_hospital_communication('${id}', 'Spoke to the patient') r`)).r.status).toBe('cancelled')
  })
})

describe('staff messages: participants only, clinical members only, never the record', () => {
  let thread
  it('a doctor writes to a nurse about a patient; the nurse reads and replies; others cannot read', async () => {
    const s = (await one(act, DOCTOR, `select send_care_message('${BIZ}', array['${uid(NURSE)}']::uuid[], 'Please recheck the temperature at 4pm.', '${PT(1)}') r`)).r
    thread = s.thread_id
    const inbox = (await one(act, NURSE, `select hospital_care_inbox('${BIZ}') r`)).r
    expect(inbox[0]).toMatchObject({ thread_id: thread, unread: 1, patient_name: 'Ada Obi', reg_no: 'REG-1' })
    expect((await one(act, NURSE, `select hospital_care_thread('${thread}') r`)).r[0].body).toBe('Please recheck the temperature at 4pm.')
    expect((await one(act, NURSE, `select hospital_care_inbox('${BIZ}') r`)).r[0].unread).toBe(0)
    await one(act, NURSE, `select send_care_message('${BIZ}', null, 'Done, 37.2.', null, '${s.id}') r`)
    expect((await one(act, DOCTOR, `select hospital_care_thread('${thread}') r`)).r.map((m) => m.body)).toEqual(['Please recheck the temperature at 4pm.', 'Done, 37.2.'])
    expect((await act(LABTECH, `select hospital_care_thread('${thread}')`)).error).toMatch(/not part of this conversation/)
    expect((await act(LABTECH, `select count(*)::int n from hospital_care_messages`)).rows).toEqual([{ n: 0 }])
    expect((await act(LABTECH, `select send_care_message('${BIZ}', null, 'Me too', null, '${s.id}')`)).error).toMatch(/only in a conversation you are part of/)
    expect((await act(null, `select count(*)::int n from hospital_audit_events where subject_type = 'care_message'`)).rows).toEqual([{ n: 2 }])
  })

  it('unauthorised messaging is refused', async () => {
    const send = (who, to, pt = null) => act(who, `select send_care_message('${BIZ}', array['${to}']::uuid[], 'Hello', ${pt ? `'${pt}'` : 'null'})`)
    expect((await send(CASHIER, uid(NURSE))).error).toMatch(/Only clinical members/)
    expect((await send(DOCTOR, uid(CASHIER))).error).toMatch(/Every recipient must be a clinical member/)
    expect((await send(DOCTOR, uid(STRANGER))).error).toMatch(/Every recipient must be a clinical member/)
    expect((await send(DOCTOR, uid(DOCTOR))).error).toMatch(/not to yourself/)
    expect((await send(DOCTOR, uid(NURSE), PT(9))).error).toMatch(/do not have access to that patient/)
    expect((await act(DOCTOR, `select send_care_message('${BIZ}', array['${uid(NURSE)}']::uuid[], ${lit('x'.repeat(2001))})`)).error).toMatch(/2,000/)
    // Department scope: a recipient without the visit's department cannot be told about that patient.
    const unit = (await one(act, null, `insert into hospital_units (business_id, kind, name) values ('${BIZ}', 'department', 'Medicine') returning id`)).id
    await act(null, `update encounters set unit_id = '${unit}' where id = '${PT(1)}'`)
    await act(null, `insert into hospital_facility_settings (business_id, restrict_to_assigned_units) values ('${BIZ}', true)
                     on conflict (business_id) do update set restrict_to_assigned_units = true`)
    await act(null, `insert into hospital_staff_assignments (business_id, staff_id, unit_id) values ('${BIZ}', '${doctorStaff}', '${unit}')`)
    expect((await send(DOCTOR, uid(NURSE), PT(1))).error).toMatch(/recipient does not have access/)
    await act(null, `update hospital_facility_settings set restrict_to_assigned_units = false where business_id = '${BIZ}'`)
  })

  it('messages cannot be edited or deleted', async () => {
    expect((await act(null, `update hospital_care_messages set body = 'changed'`)).error).toBeTruthy()
    expect((await act(null, `delete from hospital_care_messages`)).error).toBeTruthy()
  })
})

describe('tasks: ownership and overdue escalation', () => {
  let task
  it('a clinical member creates a task for a colleague; only clinical members can own one', async () => {
    expect((await act(CASHIER, `select create_hospital_task('${BIZ}', ${j({ title: 'x', due_at: inHours(1) })})`)).error).toMatch(/Only clinical members/)
    expect((await act(DOCTOR, `select create_hospital_task('${BIZ}', ${j({ title: 'x', due_at: inHours(1), owner_user_id: uid(CASHIER) })})`)).error)
      .toMatch(/owned by a clinical member/)
    expect((await act(DOCTOR, `select create_hospital_task('${BIZ}', ${j({ title: 'x', due_at: inHours(-1) })})`)).error).toMatch(/not in the past/)
    task = (await one(act, DOCTOR, `select create_hospital_task('${BIZ}', ${j({ title: 'Repeat blood pressure', due_at: inHours(2), owner_user_id: uid(NURSE), priority: 'high', patient_id: PT(1) })}) r`)).r
    expect(task).toMatchObject({ owner_name: 'Nkem Nurse', status: 'open', priority: 'high', patient_name: 'Ada Obi', created_by_me: true })
    expect((await act(null, `select kind, title from staff_notifications where kind = 'task'`)).rows).toEqual([{ kind: 'task', title: 'New task: Repeat blood pressure' }])
  })

  it('only the owner starts and completes, with a note; only the creator (or an administrator) cancels', async () => {
    expect((await act(DOCTOR, `select update_hospital_task('${task.id}', 'start')`)).error).toMatch(/Only the task's owner/)
    expect((await act(RADIOGRAPHER, `select hospital_task_detail('${task.id}')`)).error).toBeUndefined() // a clinical member with the visit in scope
    expect((await one(act, NURSE, `select update_hospital_task('${task.id}', 'start') r`)).r.status).toBe('in_progress')
    expect((await act(NURSE, `select update_hospital_task('${task.id}', 'cancel', 'Not needed')`)).error).toMatch(/Only whoever created the task/)
    expect((await act(NURSE, `select update_hospital_task('${task.id}', 'complete', '')`)).error).toMatch(/Write what was done/)
    const done = (await one(act, NURSE, `select update_hospital_task('${task.id}', 'complete', 'BP 128/82') r`)).r
    expect(done).toMatchObject({ status: 'completed', completion_note: 'BP 128/82' })
    expect((await act(NURSE, `select update_hospital_task('${task.id}', 'complete', 'again')`)).error).toMatch(/already completed/)
    const ev = (await one(act, DOCTOR, `select hospital_task_detail('${task.id}') r`)).r.events.map((e) => e.event)
    expect(ev).toEqual(['created', 'started', 'completed'])
  })

  it('a task without a patient is private to its owner, creator and administrators; reassigning needs a note', async () => {
    const t = (await one(act, DOCTOR, `select create_hospital_task('${BIZ}', ${j({ title: 'Call the lab', due_at: inHours(3), owner_user_id: uid(NURSE) })}) r`)).r
    expect((await act(RADIOGRAPHER, `select hospital_task_detail('${t.id}')`)).error).toMatch(/do not have access/)
    expect((await act(RADIOGRAPHER, `select update_hospital_task('${t.id}', 'reassign', 'mine', '${uid(RADIOGRAPHER)}')`)).error).toMatch(/do not have access/)
    expect((await act(NURSE, `select update_hospital_task('${t.id}', 'reassign', '', '${uid(LABTECH)}')`)).error).toMatch(/Say why/)
    const r = (await one(act, NURSE, `select update_hospital_task('${t.id}', 'reassign', 'Lab knows best', '${uid(LABTECH)}') r`)).r
    expect(r).toMatchObject({ owner_name: 'Lanre Lab', status: 'open' })
    expect((await act(OWNER, `select hospital_task_list('${BIZ}', 'all') r`)).rows[0].r.some((x) => x.id === t.id)).toBe(true)
    expect((await act(NURSE, `select hospital_task_list('${BIZ}', 'all')`)).error).toMatch(/Only a hospital administrator/)
  })

  it('overdue: the owner is told at the due time, the leads (or the Owner) later; each level once', async () => {
    const t = (await one(act, DOCTOR, `select create_hospital_task('${BIZ}', ${j({ title: 'Chase X-ray', due_at: inHours(1), owner_user_id: uid(NURSE) })}) r`)).r
    const notes = async () => (await act(null, `select is_owner, title from staff_notifications where kind = 'task_overdue' order by created_at`)).rows
    await act(null, `update hospital_tasks set due_at = now() - interval '5 minutes' where id = '${t.id}'`)
    await tick(act)
    await tick(act)
    expect(await notes()).toEqual([{ is_owner: false, title: 'Overdue task: Chase X-ray' }])
    await act(null, `update hospital_tasks set due_at = now() - interval '2 hours' where id = '${t.id}'`)
    await tick(act)
    await tick(act)
    expect(await notes()).toEqual([{ is_owner: false, title: 'Overdue task: Chase X-ray' }, { is_owner: true, title: 'Overdue task escalated: Chase X-ray' }])
    expect((await one(act, null, `select escalation_level from hospital_tasks where id = '${t.id}'`)).escalation_level).toBe(2)
    const q = (await one(act, NURSE, `select hospital_work_queues('${BIZ}') r`)).r
    expect(q.my_tasks.overdue).toBeGreaterThanOrEqual(1)
  })
})

describe('work queues', () => {
  it('each member sees the queues their modules allow', async () => {
    const doc = (await one(act, DOCTOR, `select hospital_work_queues('${BIZ}') r`)).r
    expect(Object.keys(doc).sort()).toEqual(['follow_up_actions', 'modules', 'my_tasks', 'outstanding_orders', 'pending_consultations', 'unreviewed_results', 'unsigned_notes'])
    expect(doc.pending_consultations.items.some((x) => x.reg_no === 'REG-1')).toBe(true)
    const rec = (await one(act, RECEPTION, `select hospital_work_queues('${BIZ}') r`)).r
    expect(Object.keys(rec).sort()).toEqual(['follow_up_actions', 'modules', 'my_tasks'])
    expect(Object.keys(rec.follow_up_actions.by_kind)).toEqual(expect.arrayContaining(['missed_appointment']))
    const lab = (await one(act, LABTECH, `select hospital_work_queues('${BIZ}') r`)).r
    expect(Object.keys(lab).sort()).toEqual(['modules', 'my_tasks', 'outstanding_orders'])
    expect((await act(CASHIER, `select hospital_work_queues('${BIZ}')`)).error).toMatch(/Only clinical members/)
  })
})

describe('handover: structured, given, acknowledged by the receiver', () => {
  let h
  it('a nurse hands over to a doctor; entries need the situation and what to do', async () => {
    expect((await act(RECEPTION, `select create_handover('${BIZ}', ${j({ shift: 'night', to_user_id: uid(DOCTOR) })})`)).error).toMatch(/Only nurses and doctors/)
    expect((await act(NURSE, `select create_handover('${BIZ}', ${j({ shift: 'night', to_user_id: uid(LABTECH) })})`)).error).toMatch(/another nurse or doctor/)
    h = (await one(act, NURSE, `select create_handover('${BIZ}', ${j({ shift: 'night', to_user_id: uid(DOCTOR), summary: 'Quiet night' })}) r`)).r
    expect((await act(NURSE, `select give_handover('${h.id}')`)).error).toMatch(/at least one patient/)
    expect((await act(NURSE, `select save_handover_item('${h.id}', ${j({ patient_id: PT(1), situation: 'Febrile' })})`)).error).toMatch(/situation and what the receiver/)
    const d = (await one(act, NURSE, `select save_handover_item('${h.id}', ${j({ patient_id: PT(1), situation: 'Febrile 38.4', background: 'Day 2',
      assessment: 'Improving', recommendation: 'Review at 6am', risk: 'watch', task_title: 'Review Ada at 6am', task_due_at: inHours(6) })}) r`)).r
    expect(d.items).toHaveLength(1)
    expect((await act(DOCTOR, `select save_handover_item('${h.id}', ${j({ patient_id: PT(2), situation: 'x', recommendation: 'y' })})`)).error).toMatch(/Only whoever is giving/)
  })

  it('given: frozen, the receiver gets the tasks; only the receiver acknowledges, once', async () => {
    const g = (await one(act, NURSE, `select give_handover('${h.id}') r`)).r
    expect(g.status).toBe('given')
    expect(g.items[0].task_id).toBeTruthy()
    expect((await one(act, null, `select owner_user_id, source from hospital_tasks where id = '${g.items[0].task_id}'`))).toEqual({ owner_user_id: uid(DOCTOR), source: 'handover' })
    expect((await act(NURSE, `select save_handover_item('${h.id}', ${j({ patient_id: PT(2), situation: 'x', recommendation: 'y' })})`)).error).toMatch(/cannot be changed/)
    expect((await act(null, `update hospital_handover_items set situation = 'edited'`)).error).toMatch(/cannot be changed/)
    expect((await act(NURSE, `select acknowledge_handover('${h.id}')`)).error).toMatch(/Only the person the handover is for/)
    expect((await one(act, DOCTOR, `select acknowledge_handover('${h.id}', 'Will review') r`)).r.status).toBe('acknowledged')
    expect((await act(DOCTOR, `select acknowledge_handover('${h.id}')`)).error).toMatch(/once/)
    expect((await act(LABTECH, `select hospital_handover_list('${BIZ}')`)).error).toMatch(/Only nurses, doctors/)
    expect((await one(act, DOCTOR, `select hospital_handover_list('${BIZ}') r`)).r[0]).toMatchObject({ id: h.id, status: 'acknowledged', item_count: 1 })
  })
})

describe('the job: settings, monitoring and failure reporting', () => {
  it('the continuity settings are checked like any workflow setting', async () => {
    const draft = (def) => act(OWNER, `select hospital_config_create_draft('${BIZ}', 'workflow', 'continuity', ${j(def)}, 't') ->> 'id' id`)
    const approve = async (def) => {
      const id = (await draft(def)).rows[0].id
      return act(OWNER, `select hospital_config_transition('${id}', 'approve')`)
    }
    expect((await approve({ sms_provider: 'x' })).error).toMatch(/The continuity settings are/)
    expect((await approve({ max_attempts: 50 })).error).toMatch(/whole number in its range/)
    expect((await approve({ missed_outreach: 'yes' })).error).toMatch(/on or off/)
    const id = (await draft({ reminder_hours_before: 2, max_attempts: 5 })).rows[0].id
    await one(act, OWNER, `select hospital_config_transition('${id}', 'approve') r`)
    await one(act, OWNER, `select hospital_config_transition('${id}', 'activate') r`)
    expect((await one(act, null, `select hospital_continuity_settings('${BIZ}') r`)).r).toMatchObject({ reminder_hours_before: 2, max_attempts: 5, retry_minutes: 15 })
  })

  it('every run is recorded; a failing step is reported and the other steps still run', async () => {
    await act(null, `alter table email_outbox rename to email_outbox_gone`)
    const run = await tick(act)
    await act(null, `alter table email_outbox_gone rename to email_outbox`)
    expect(run.status).toBe('partial')
    expect(run.counts.email_sync).toBe('failed')
    expect(run.counts.tasks).toEqual(expect.objectContaining({ level_1: expect.any(Number) }))
    const health = (await one(act, RECEPTION, `select hospital_continuity_health('${BIZ}') r`)).r
    expect(health).toMatchObject({ scheduled: false, sms_configured: false, stale: false })
    expect(health.failed_runs_24h).toBeGreaterThanOrEqual(1)
    expect(health.last_errors.some((e) => e.step === 'email_sync')).toBe(true)
    expect((await act(NURSE, `select hospital_continuity_health('${BIZ}')`)).error).toMatch(/Only reception and hospital administrators/)
  })

  it('only a configurer runs it by hand, for their own hospital; signed-in users cannot call the job', async () => {
    expect((await act(RECEPTION, `select run_hospital_continuity('${BIZ}')`)).error).toMatch(/Only the owner or a hospital administrator/)
    expect((await act(STRANGER, `select run_hospital_continuity('${BIZ}')`)).error).toMatch(/Only the owner or a hospital administrator/)
    expect((await one(act, OWNER, `select run_hospital_continuity('${BIZ}') r`)).r.status).toBe('ok')
    expect((await act(OWNER, `select hospital_continuity_tick()`)).error).toMatch(/permission denied/)
    expect((await act(OWNER, `select hospital_comm_dispatch(gen_random_uuid())`)).error).toMatch(/permission denied/)
  })
})

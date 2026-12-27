// @vitest-environment node
// carehub_20270435 on the hospital database: booking a machine without overlap, the appointment kept in step, and private
// image files (issued upload path, audited opening, no public read). Real functions, policies and triggers, as real roles.
import { describe, it, expect, beforeAll } from 'vitest'
import { createDiagnosticsDb, BIZ, OWNER, j } from './diagnosticsFixture'
import { read } from '../debts/debtsFixture'
import { DOCTOR, LABTECH, NURSE, RADIOGRAPHER, RECEPTION, STRANGER, CL, USERS } from './hospitalFixture'

const STORAGE = `
  create schema if not exists storage;
  grant usage on schema storage to anon, authenticated, service_role;
  create table if not exists storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  create table if not exists storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid, owner_id text,
    created_at timestamptz default now(), metadata jsonb, unique (bucket_id, name));
  alter table storage.objects enable row level security;
  grant select, insert, update, delete on storage.objects to anon, authenticated, service_role;`
let t, xray, scanner, broken
const DAY = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10)
const at = (h, m = 0) => `${DAY}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+01:00`
const request = async (client = 1) => (await t.one(RECEPTION, `select create_diagnostic_request('${BIZ}', '${CL(client)}', null, array['${xray}']::uuid[], ${j({ referred_by: 'Dr Outside', referring_facility: 'City Clinic' })})`)).imaging_request_ids[0]
const book = (id, when, eq = scanner, mins = 'null') => t.act(RADIOGRAPHER, `select schedule_imaging('${id}', '${when}', null, null, ${eq ? `'${eq}'` : 'null'}, ${mins})`)
const row = async (sql) => (await t.db.query(sql)).rows[0]
const appt = (id) => row(`select a.* from appointments a join imaging_requests r on r.appointment_id = a.id where r.id = '${id}'`)

beforeAll(async () => {
  t = await createDiagnosticsDb([STORAGE, read('carehub_20270435_imaging_operations.sql')])
  for (let n = 1; n <= 8; n++) await t.db.exec(`insert into clients (id, business_id, full_name, phone) values ('${CL(n)}', '${BIZ}', 'Client ${n}', '0803000000${n}') on conflict (id) do nothing`)
  xray = await t.service({ kind: 'imaging', code: 'chest_xray', name: 'Chest X-ray', modality: 'X-ray', price: 8000, duration_minutes: 20 })
  const equip = (name, kind = 'imaging') => t.one(OWNER, `select (save_diagnostic_equipment('${BIZ}', ${j({ kind, name, location: 'Room 2' })})).id`)
  scanner = await equip('X-ray 1'); broken = await equip('X-ray 2')
  await t.one(RADIOGRAPHER, `select (record_equipment_event('${broken}', ${j({ event: 'fault', status: 'out_of_service', note: 'Tube' })})).id`)
})

describe('booking a machine', () => {
  it('uses the price list\'s length and refuses an overlap on the same machine only', async () => {
    const [a, b, c] = [await request(1), await request(2), await request(3)]
    const r = await book(a, at(10)); expect(r.error).toBeUndefined()
    expect(await row(`select duration_minutes, scheduled_location, equipment_id, modality from imaging_requests where id = '${a}'`)).toEqual({ duration_minutes: 20, scheduled_location: 'Room 2', equipment_id: scanner, modality: 'X-ray' })
    expect((await book(b, at(10, 19))).error).toMatch(/X-ray 1 is already booked at .*Choose another time or machine/)
    expect((await book(b, at(9, 50))).error).toMatch(/already booked/)
    expect((await book(b, at(9, 40))).error).toBeUndefined() // ends as the next starts
    expect((await book(c, at(10, 20))).error).toBeUndefined()
    expect((await book(a, at(10, 5))).error).toMatch(/already booked/) // moving into the next one
    expect((await book(a, at(10), scanner, 15)).error).toBeUndefined() // its own slot is not a conflict
    expect(await t.one(RADIOGRAPHER, `select imaging_equipment_day('${scanner}', '${DAY}')`)).toHaveLength(3)
    expect(Object.keys((await t.one(RADIOGRAPHER, `select imaging_equipment_day('${scanner}', '${DAY}')`))[0]).sort()).toEqual(['minutes', 'request_id', 'starts_at'])
    expect(await t.one(NURSE, `select imaging_equipment_day('${scanner}', '${DAY}')`)).toEqual([])
    for (const id of [a, b, c]) await t.one(RADIOGRAPHER, `select cancel_imaging('${id}', 'test over')::text`)
    expect((await book(await request(1), at(10))).error).toBeUndefined() // cancelled bookings free the machine
  })
  it('refuses a machine out of service, another service\'s, a bad length, and other people', async () => {
    const id = await request(4)
    expect((await book(id, at(12), broken)).error).toMatch(/X-ray 2 is not in service/)
    const centrifuge = await t.one(OWNER, `select (save_diagnostic_equipment('${BIZ}', ${j({ kind: 'lab', name: 'Centrifuge' })})).id`)
    expect((await book(id, at(12), centrifuge)).error).toMatch(/Choose imaging equipment/)
    expect((await book(id, at(12), scanner, 2)).error).toMatch(/5 to 480/)
    for (const who of [RECEPTION, LABTECH, DOCTOR, STRANGER, null]) expect((await t.act(who, `select schedule_imaging('${id}', '${at(12)}')`)).error).toBeTruthy()
    expect((await t.act(RADIOGRAPHER, `select schedule_imaging('${id}', '${at(12)}', 'Room 9', 'Fast')`)).error).toBeUndefined() // the earlier form still works
    expect((await row(`select equipment_id from imaging_requests where id = '${id}'`)).equipment_id).toBeNull()
  })
})

describe('the appointment behind a booking', () => {
  it('is made, moved, completed and cancelled with the examination, and never names the scan', async () => {
    const id = await request(5)
    await book(id, at(14)); const first = await appt(id)
    expect(first).toMatchObject({ status: 'confirmed', service: 'Imaging examination', source: 'imaging', time: '14:00', date: DAY, duration_minutes: 20, client_id: CL(5) })
    expect(JSON.stringify(first)).not.toMatch(/X-ray/)
    await book(id, at(15)); const moved = await appt(id)
    expect(moved).toMatchObject({ id: first.id, time: '15:00', reschedule_count: 1 })
    expect((await t.act(RECEPTION, `select hospital_cancel_appointment('${first.id}', 'x y z')`)).error).toMatch(/Imaging moves or cancels it/)
    expect((await t.act(RECEPTION, `select hospital_reschedule_appointment('${first.id}', ${j({ starts_at: at(16) })}, 'why')`)).error).toBeTruthy()
    expect((await appt(id)).time).toBe('15:00')
    await t.one(RADIOGRAPHER, `select perform_imaging('${id}')::text`)
    expect((await appt(id)).status).toBe('completed')
    const other = await request(6); await book(other, at(17))
    await t.one(RADIOGRAPHER, `select cancel_imaging('${other}', 'Patient declined')::text`)
    expect(await appt(other)).toMatchObject({ status: 'cancelled', cancel_reason: 'Cancelled in Imaging' })
  })
  it('can be marked arrived by reception, not checked in as a second visit; other appointments are untouched', async () => {
    const id = await request(7)
    const now = new Date(Date.now() + 60000).toISOString()
    expect((await book(id, now)).error).toBeUndefined()
    const a = await appt(id)
    expect((await t.act(RECEPTION, `select hospital_check_in_appointment('${a.id}')`)).error).toBeTruthy()
    await t.one(RECEPTION, `select hospital_mark_arrived('${a.id}')::text`)
    expect((await appt(id)).status).toBe('arrived')
    await t.db.exec(`insert into appointments (id, business_id, client_name, status) values ('e9000000-0000-4000-8000-000000000001', '${BIZ}', 'Walk', 'confirmed')`)
    await t.db.exec(`update appointments set status = 'cancelled' where id = 'e9000000-0000-4000-8000-000000000001'`)
  })
})

describe('files', () => {
  let id, slot
  const slotFor = (who, req = id, type = 'image/png', size = 1000, name = '../chest.png') => t.act(who, `select imaging_file_slot('${req}', '${name}', '${type}', ${size}) s`)
  const upload = (who, path, meta = { size: 1000, mimetype: 'image/png' }) => t.act(who, `insert into storage.objects (bucket_id, name, owner_id, metadata) values ('imaging-files', '${path}', '${USERS[who]}', ${j(meta)})`)
  const seen = (who) => t.one(who, `select count(*)::int from storage.objects where bucket_id = 'imaging-files'`)
  const open = (who, f) => t.act(who, `select open_imaging_file('${f}') o`)

  it('the bucket is private and refuses scripts', async () => {
    const b = await row(`select public, allowed_mime_types from storage.buckets where id = 'imaging-files'`)
    expect(b.public).toBe(false)
    expect(b.allowed_mime_types.join()).not.toMatch(/svg|html/)
  })
  it('are uploaded only by imaging, after the examination, to the path just issued', async () => {
    id = await request(8)
    expect((await slotFor(RADIOGRAPHER)).error).toMatch(/once the examination has been performed/)
    await t.one(RADIOGRAPHER, `select perform_imaging('${id}')::text`)
    for (const who of [DOCTOR, NURSE, STRANGER, LABTECH]) expect((await slotFor(who)).error).toMatch(/Only imaging/)
    expect((await slotFor(RADIOGRAPHER, id, 'image/svg+xml')).error).toMatch(/JPEG, PNG/)
    expect((await slotFor(RADIOGRAPHER, id, 'image/png', 52428801)).error).toMatch(/50 MB/)
    slot = (await slotFor(RADIOGRAPHER)).rows[0].s
    expect(slot.path).toBe(`${BIZ}/${id}/${slot.id}.png`)
    expect((await t.act(RADIOGRAPHER, `select imaging_file_finish('${slot.id}')`)).error).toMatch(/did not arrive/)
    expect((await upload(DOCTOR, slot.path)).error).toMatch(/row-level security/)
    expect((await upload(RADIOGRAPHER, `${BIZ}/${id}/anything.png`)).error).toMatch(/row-level security/)
    expect((await upload(RADIOGRAPHER, slot.path)).error).toBeUndefined()
    expect((await t.one(RADIOGRAPHER, `select imaging_file_finish('${slot.id}')`)).status).toBe('ready')
    expect((await t.one(RADIOGRAPHER, `select imaging_files_of('${id}')`))[0]).toMatchObject({ file_name: '.._chest.png', size_bytes: 1000 })
  })
  it('a file that is not what it was said to be is refused', async () => {
    const s = (await slotFor(RADIOGRAPHER)).rows[0].s
    await upload(RADIOGRAPHER, s.path, { size: 10, mimetype: 'application/pdf' })
    expect((await t.act(RADIOGRAPHER, `select imaging_file_finish('${s.id}')`)).error).toMatch(/not of the kind/)
  })
  it('open only through the audited function, for two minutes, for that person', async () => {
    await t.db.exec('delete from imaging_files where status = \'pending\'')
    expect(await seen(RADIOGRAPHER)).toBe(0)
    expect((await open(DOCTOR, slot.id)).error).toMatch(/do not have access/) // not released yet
    for (const who of [NURSE, STRANGER, LABTECH, null]) expect((await open(who, slot.id)).error).toBeTruthy()
    expect((await open(RADIOGRAPHER, slot.id)).rows[0].o.path).toBe(slot.path)
    expect(await seen(RADIOGRAPHER)).toBe(1)
    expect(await seen(DOCTOR)).toBe(0)
    expect(await row(`select count(*)::int n from imaging_file_access where file_id = '${slot.id}'`)).toEqual({ n: 1 })
    expect((await row(`select count(*)::int n from hospital_audit_events where subject_type = 'imaging_file' and event = 'view'`)).n).toBe(1)
    expect((await t.act(RADIOGRAPHER, 'select * from imaging_file_access')).error).toMatch(/permission denied/)
    await t.db.exec('alter table imaging_file_access disable trigger diagnostic_history_guard; update imaging_file_access set opened_at = now() - interval \'3 minutes\'; alter table imaging_file_access enable trigger diagnostic_history_guard')
    expect(await seen(RADIOGRAPHER)).toBe(0)
  })
  it('are never replaced or deleted; removal needs a reason and stays on record', async () => {
    await open(RADIOGRAPHER, slot.id)
    expect((await t.act(RADIOGRAPHER, `delete from storage.objects where name = '${slot.path}' returning id`)).rows).toEqual([])
    expect((await t.act(RADIOGRAPHER, `select remove_imaging_file('${slot.id}', ' ')`)).error).toMatch(/Say why/)
    await t.act(RADIOGRAPHER, `select remove_imaging_file('${slot.id}', 'Wrong patient')`)
    expect((await t.one(RADIOGRAPHER, `select imaging_files_of('${id}')`))[0]).toMatchObject({ removed_reason: 'Wrong patient' })
    expect((await open(RADIOGRAPHER, slot.id)).error).toMatch(/do not have access/)
    expect(await seen(RADIOGRAPHER)).toBe(0)
    expect(await row(`select count(*)::int n from storage.objects where name = '${slot.path}'`)).toEqual({ n: 1 })
  })
})

it('the worklist shows the reference, referral, machine and payment, to imaging only', async () => {
  const id = await request(1); await book(id, at(20))
  const x = (await t.one(RADIOGRAPHER, `select diagnostic_imaging_extras('${BIZ}')`))[id]
  expect(x).toMatchObject({ referred_by: 'Dr Outside', referring_facility: 'City Clinic', equipment: 'X-ray 1', duration_minutes: 20, default_minutes: 20, billing: 'unpaid', files: 0 })
  expect(x.reference).toMatch(/^DX-/)
  for (const who of [RECEPTION, DOCTOR, STRANGER]) expect(await t.one(who, `select diagnostic_imaging_extras('${BIZ}')`)).toEqual({})
})

it('merging two client records moves the scan and its charge; a record with a booking is refused, as with any appointment', async () => {
  await t.db.exec(`insert into clients (id, business_id, full_name, phone) values ('${CL(9)}', '${BIZ}', 'Client Nine', '08030000099') on conflict (id) do nothing`)
  const id = await request(9)
  const merge = () => t.act(OWNER, `select hospital_resolve_duplicate('${BIZ}', '${CL(3)}', '${CL(9)}', 'merged', 'Same person')::text`)
  const billed = async (client) => (await t.one(OWNER, `select diagnostic_billing('${BIZ}')`)).filter((c) => c.client_id === client).map((c) => c.id)
  const charge = (await row(`select id from diagnostic_charges where imaging_request_id = '${id}'`)).id
  expect((await merge()).error).toMatch(/open visit/)
  await t.db.exec(`update encounters set status = 'discharged' where id = (select patient_id from imaging_requests where id = '${id}')`)
  expect((await merge()).error).toBeUndefined()
  expect(await billed(CL(3))).toContain(charge)
  expect(await billed(CL(9))).toEqual([])
  const other = await request(4); await book(other, at(21))
  expect((await t.act(OWNER, `select hospital_resolve_duplicate('${BIZ}', '${CL(3)}', '${CL(4)}', 'merged', 'Same person')::text`)).error).toMatch(/also used for appointments/)
  expect((await appt(other)).client_id).toBe(CL(4))
})

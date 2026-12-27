// @vitest-environment node
// carehub_20270438 on the hospital database: descriptions, machines per scan, equipment details, sample site and condition,
// referral status, the person booked, arrival and start, files on results and equipment, and the paged laboratory queue.
import { describe, it, expect, beforeAll } from 'vitest'
import { createDiagnosticsDb, BIZ, OWNER, j } from './diagnosticsFixture'
import { read } from '../debts/debtsFixture'
import { DOCTOR, LABTECH, NURSE, RADIOGRAPHER, RECEPTION, STRANGER, CL, USERS } from './hospitalFixture'
import { STORAGE } from './storageFixture'

let t, scan, tests, m1, m2
const row = async (sql) => (await t.db.query(sql)).rows[0]
const at = (mins) => new Date(Date.now() + mins * 60000).toISOString()
const order = (client, services, details = {}) => t.one(RECEPTION, `select create_diagnostic_request('${BIZ}', '${CL(client)}', null, array[${services.map((s) => `'${s}'`)}]::uuid[], ${j(details)})`)
const items = async (r) => (await t.db.query(`select id from lab_order_items where lab_request_id = '${r.lab_request_id}' order by line_no`)).rows.map((x) => x.id)
const book = (id, when, { eq = m1, staff = null } = {}) => t.act(RADIOGRAPHER, `select schedule_imaging('${id}', '${when}', null, null, '${eq}', 15, ${staff ? `'${staff}'` : 'null'})`)
const extra = async (id) => (await t.one(RADIOGRAPHER, `select diagnostic_imaging_extras('${BIZ}')`))[id]
const queue = (args = '', who = LABTECH) => t.one(who, `select diagnostic_lab_queue('${BIZ}'${args})`)
const collect = (ids, site = null) => t.one(LABTECH, `select collect_specimen(array[${ids.map((x) => `'${x}'`)}]::uuid[], 'Blood', null, ${site ? `'${site}'` : 'null'})`)
const enter = (id, reason = null) => t.one(LABTECH, `select record_lab_results('${id}', ${j({ result: 'Seen' })}, ${reason ? `'${reason}'` : 'null'})::text`)
const release = async (id) => { await t.one(OWNER, `select validate_lab_results(array['${id}']::uuid[])::text`); if ((await row(`select status from lab_order_items where id = '${id}'`)).status === 'validated') await t.one(LABTECH, `select release_lab_results(array['${id}']::uuid[])::text`) }
const slot = (who, kind, id) => t.act(who, `select diagnostic_file_slot('${kind}', '${id}', 'a.png', 'image/png', 1000) s`)
async function addFile(who, kind, id) {
  const r = await slot(who, kind, id); if (r.error) return r
  const s = r.rows[0].s
  const up = await t.act(who, `insert into storage.objects (bucket_id, name, owner_id, metadata) values ('imaging-files', '${s.path}', '${USERS[who]}', '{"size":1000,"mimetype":"image/png"}')`)
  if (up.error) return up
  const done = await t.act(who, `select imaging_file_finish('${s.id}')`)
  return done.error ? done : { id: s.id, path: s.path }
}
const files = (who, kind, id) => t.one(who, `select diagnostic_files_of('${kind}', '${id}')`)

beforeAll(async () => {
  t = await createDiagnosticsDb([STORAGE, read('carehub_20270437_imaging_operations.sql'), read('carehub_20270438_diagnostic_details.sql')])
  for (let n = 1; n <= 9; n++) await t.db.exec(`insert into clients (id, business_id, full_name, phone) values ('${CL(n)}', '${BIZ}', 'Client ${n}', '0803000000${n}') on conflict (id) do nothing`)
  const eq = (name, kind = 'imaging', more = {}) => t.one(OWNER, `select (save_diagnostic_equipment('${BIZ}', ${j({ kind, name, ...more })})).id`)
  m1 = await eq('Scanner 1'); m2 = await eq('Scanner 2')
  scan = await t.service({ kind: 'imaging', code: 'pelvis', name: 'Pelvic scan', modality: 'Ultrasound', price: 9000, duration_minutes: 20 })
  tests = [await t.service({ kind: 'lab', code: 'film', name: 'Blood film', price: 1000 }), await t.service({ kind: 'lab', code: 'stool', name: 'Stool microscopy', price: 800 })]
}, 120000)

it('a saved price or machine keeps the new details when an earlier screen saves it without them', async () => {
  const save = (d) => t.one(OWNER, `select to_jsonb(save_diagnostic_service('${BIZ}', ${j({ id: scan, kind: 'imaging', name: 'Pelvic scan', price: 9000, duration_minutes: 20, modality: 'Ultrasound', ...d })}))`)
  const lab = await t.one(OWNER, `select (save_diagnostic_equipment('${BIZ}', ${j({ kind: 'lab', name: 'Centrifuge' })})).id`)
  expect(await save({ description: 'Womb and ovaries', equipment_ids: [m1, lab] })).toMatchObject({ description: 'Womb and ovaries', equipment_ids: [m1] })
  expect(await save({})).toMatchObject({ description: 'Womb and ovaries', equipment_ids: [m1] })
  const eq = (d) => t.one(OWNER, `select to_jsonb(save_diagnostic_equipment('${BIZ}', ${j({ id: m1, name: 'Scanner 1', ...d })}))`)
  expect(await eq({ manufacturer: 'Acme', installed_on: '2024-02-01', service_provider: 'FixIt Ltd' })).toMatchObject({ manufacturer: 'Acme', installed_on: '2024-02-01', service_provider: 'FixIt Ltd' })
  expect(await eq({ model: 'X' })).toMatchObject({ manufacturer: 'Acme', model: 'X' })
  expect((await t.act(OWNER, `select save_diagnostic_equipment('${BIZ}', ${j({ id: m1, name: 'Scanner 1', installed_on: 'soon' })})`)).error).toMatch(/details and dates/)
})

describe('imaging', () => {
  it('is booked only on a machine that does the scan, for an active member of imaging', async () => {
    const id = (await order(1, [scan], { priority: 'urgent' })).imaging_request_ids[0]
    expect((await row(`select priority from imaging_requests where id = '${id}'`)).priority).toBe('urgent')
    expect((await book(id, at(30), { eq: m2 })).error).toMatch(/Pelvic scan is done on: Scanner 1/)
    const people = await t.one(RADIOGRAPHER, `select imaging_staff('${BIZ}')`)
    expect(people).toEqual([expect.objectContaining({ name: 'Remi Radio' })])
    for (const who of [RECEPTION, STRANGER]) expect(await t.one(who, `select imaging_staff('${BIZ}')`)).toEqual([])
    const nurse = (await row(`select id from staff where email = '${NURSE}'`)).id
    expect((await book(id, at(30), { staff: nurse })).error).toMatch(/active member of imaging/)
    expect((await book(id, at(30), { staff: people[0].id })).error).toBeUndefined()
    expect(await extra(id)).toMatchObject({ staff_name: 'Remi Radio', machine_ids: [m1], arrived_at: null, started_at: null })
    expect((await t.act(RADIOGRAPHER, `select schedule_imaging('${id}', '${at(40)}', 'Room 1', null)`)).error).toBeUndefined() // the first form still works
  })
  it('arrival is one fact in Imaging and Appointments; starting needs no new status; rebooking clears both', async () => {
    const id = (await order(2, [scan])).imaging_request_ids[0]
    const step = (who, s) => t.act(who, `select imaging_progress('${id}', '${s}')`)
    await book(id, at(60 * 48)); expect((await step(RADIOGRAPHER, 'arrived')).error).toMatch(/later day/)
    await book(id, at(1))
    for (const who of [RECEPTION, DOCTOR, NURSE, STRANGER, null]) expect((await step(who, 'arrived')).error).toBeTruthy()
    expect((await step(RADIOGRAPHER, 'started')).error).toBeUndefined()
    const appt = () => row(`select a.status, r.exam_status from appointments a join imaging_requests r on r.appointment_id = a.id where r.id = '${id}'`)
    expect(await appt()).toEqual({ status: 'arrived', exam_status: 'scheduled' })
    expect(await extra(id)).toMatchObject({ arrived_at: expect.any(String), started_at: expect.any(String), started_by: 'Remi Radio' })
    const n = () => row(`select count(*)::int n from imaging_exam_events where imaging_request_id = '${id}' and event in ('patient_arrived', 'examination_started')`)
    await step(RADIOGRAPHER, 'started'); expect(await n()).toEqual({ n: 2 })
    expect((await book(id, at(2))).error).toBeUndefined()
    expect(await extra(id)).toMatchObject({ arrived_at: null, started_at: null })
    expect((await appt()).status).toBe('confirmed')
    const { appointment_id: ap } = await row(`select appointment_id from imaging_requests where id = '${id}'`) // reception cannot read scans
    await t.one(RECEPTION, `select hospital_mark_arrived('${ap}')::text`)
    expect((await extra(id)).arrived_at).toBeTruthy()
    await t.one(RADIOGRAPHER, `select perform_imaging('${id}')::text`)
    expect((await step(RADIOGRAPHER, 'started')).error).toMatch(/performed and cannot be started/)
  })
  it('a doctor does not see the names of files before the report is released', async () => {
    const id = (await order(3, [scan])).imaging_request_ids[0]
    await t.one(RADIOGRAPHER, `select perform_imaging('${id}')::text`)
    const f = await addFile(RADIOGRAPHER, 'imaging', id); expect(f.error).toBeUndefined()
    expect(await files(RADIOGRAPHER, 'imaging', id)).toHaveLength(1)
    expect(await t.one(RADIOGRAPHER, `select imaging_files_of('${id}')`)).toHaveLength(1)
    expect(await files(DOCTOR, 'imaging', id)).toEqual([])
  })
})

it('a referral has a date and a status with reasons, on record', async () => {
  const r = await order(4, tests.slice(0, 1), { referred_by: 'Dr Outside', referred_on: '2026-01-05' })
  const set = (who, s, f = null, n = null) => t.act(who, `select set_referral_status('${r.id}', '${s}', ${f ? `'${f}'` : 'null'}, ${n ? `'${n}'` : 'null'}) s`)
  const shown = async () => (await queue(`, null, '${r.reference}'`)).rows[0].extra
  expect(await shown()).toMatchObject({ request_id: r.id, referred_on: '2026-01-05', referral_status: 'received' })
  expect((await set(LABTECH, 'sent_on')).error).toMatch(/facility the client was sent to/)
  expect((await set(LABTECH, 'declined')).error).toMatch(/why the referral was declined/)
  expect((await set(LABTECH, 'lost')).error).toMatch(/Choose the referral/)
  for (const who of [NURSE, STRANGER, null]) expect((await set(who, 'accepted')).error).toBeTruthy()
  expect((await set(LABTECH, 'sent_on', 'Teaching Hospital', 'No reagent')).rows[0].s).toMatchObject({ referral_status: 'sent_on', receiving_facility: 'Teaching Hospital', referral_status_by: expect.any(String) })
  expect((await set(RECEPTION, 'accepted')).rows[0].s).toMatchObject({ referral_status: 'accepted', receiving_facility: null })
  expect((await row(`select count(*)::int n from hospital_audit_events where detail ->> 'op' = 'referral'`)).n).toBe(2)
  const walkIn = await order(5, tests.slice(0, 1))
  expect((await t.act(LABTECH, `select set_referral_status('${walkIn.id}', 'accepted')`)).error).toMatch(/was not referred/)
  for (const d of ['2999-01-01', 'yesterday-ish']) expect((await t.act(RECEPTION, `select create_diagnostic_request('${BIZ}', '${CL(5)}', null, array['${tests[0]}']::uuid[], ${j({ referred_on: d })})`)).error).toMatch(/referral date/)
})

describe('samples and laboratory files', () => {
  let r, a, b
  it('a sample keeps where it was taken and its condition on receipt, and neither can be rewritten', async () => {
    r = await order(6, tests); [a, b] = await items(r)
    const s = await collect([a], 'Left arm')
    await t.one(LABTECH, `select receive_specimen('${s.specimen_id}', 'Good')::text`)
    const d = await t.one(LABTECH, `select hospital_lab_request_detail('${r.lab_request_id}')`)
    expect(d.specimens[0]).toMatchObject({ collection_site: 'Left arm', received_condition: 'Good' })
    await expect(t.db.exec(`update lab_specimens set collection_site = 'Right arm' where id = '${s.specimen_id}'`)).rejects.toThrow(/cannot be changed/)
    expect((await t.act(LABTECH, `select collect_specimen(array['${b}']::uuid[], 'Stool')`)).error).toBeUndefined() // the first form still works
  })
  it('files come before validation; a doctor gets them with the release, and an amendment\'s with its own', async () => {
    for (const who of [DOCTOR, NURSE, RECEPTION, STRANGER, RADIOGRAPHER, null]) expect((await slot(who, 'lab', a)).error).toBeTruthy()
    const f = await addFile(LABTECH, 'lab', a); expect(f.error).toBeUndefined()
    const open = (who, id = f.id) => t.act(who, `select open_imaging_file('${id}') o`)
    const seen = (who, path) => t.one(who, `select count(*)::int from storage.objects where name = '${path}'`)
    expect((await open(DOCTOR)).error).toMatch(/do not have access/)
    expect(await files(DOCTOR, 'lab', a)).toEqual([])
    await enter(a)
    const late = (await slot(LABTECH, 'lab', a)).rows[0].s // issued before validation, finished after
    await t.act(LABTECH, `insert into storage.objects (bucket_id, name, owner_id, metadata) values ('imaging-files', '${late.path}', '${USERS[LABTECH]}', '{"size":1000,"mimetype":"image/png"}')`)
    await release(a)
    expect((await t.act(LABTECH, `select imaging_file_finish('${late.id}')`)).error).toMatch(/before the result is validated/)
    expect((await slot(LABTECH, 'lab', a)).error).toMatch(/amend the result first/)
    expect(await files(DOCTOR, 'lab', a)).toHaveLength(1)
    const mine = async () => (await t.one(DOCTOR, `select hospital_lab_item_json('${a}', true)`).catch(async () => (await row(`select hospital_lab_item_json('${a}', true) x`)).x)).files
    expect(await mine()).toBe(1)
    expect(await seen(DOCTOR, f.path)).toBe(0)
    expect((await open(DOCTOR)).rows[0].o.path).toBe(f.path)
    expect(await seen(DOCTOR, f.path)).toBe(1)
    for (const who of [NURSE, RECEPTION, STRANGER]) expect((await open(who)).error).toBeTruthy()

    await enter(a, 'Repeated')
    const g = await addFile(LABTECH, 'lab', a); expect(g.error).toBeUndefined()
    expect(await files(DOCTOR, 'lab', a)).toHaveLength(1); expect(await mine()).toBe(1)
    expect((await open(DOCTOR, g.id)).error).toMatch(/do not have access/)
    await release(a)
    expect(await files(DOCTOR, 'lab', a)).toHaveLength(2)
    expect((await t.act(DOCTOR, `select remove_imaging_file('${f.id}', 'x')`)).error).toMatch(/Only the staff/)
    expect((await t.act(LABTECH, `select remove_imaging_file('${f.id}', 'Wrong patient')`)).error).toBeUndefined()
    expect(await files(DOCTOR, 'lab', a)).toHaveLength(1); expect(await files(LABTECH, 'lab', a)).toHaveLength(2)
    expect((await row(`select count(*)::int n from lab_order_events where item_id = '${a}' and event in ('file_added', 'file_removed')`)).n).toBe(3)
  })
  it('equipment documents are for that service\'s staff and the owner', async () => {
    const f = await addFile(OWNER, 'equipment', m1); expect(f.error).toBeUndefined()
    expect(await files(RADIOGRAPHER, 'equipment', m1)).toHaveLength(1)
    for (const who of [LABTECH, DOCTOR, RECEPTION, STRANGER]) { expect(await files(who, 'equipment', m1)).toEqual([]); expect((await t.act(who, `select open_imaging_file('${f.id}')`)).error).toBeTruthy() }
    await expect(t.db.exec(`update imaging_files set lab_order_item_id = '${a}' where id = '${f.id}'`)).rejects.toThrow(/subject_check/)
  })
})

describe('the laboratory queue', () => {
  it('is split by step, searched, filtered and paged in the database, for the laboratory only', async () => {
    const r = await order(7, tests, { priority: 'urgent' }); const [a] = await items(r)
    const all = await queue()
    expect(all.rows[0].id).toBe(r.lab_request_id) // urgent first
    expect(all.total).toBe(all.counts.pending); expect(all.total).toBeGreaterThan(2); expect(all.charges).toBe(true)
    const pages = [(await queue(`, 'pending', null, null, null, 1, 0`)).rows, (await queue(`, 'pending', null, null, null, 1, 1`)).rows].map((x) => x.map((y) => y.id))
    expect(pages.flat()).toEqual(all.rows.slice(0, 2).map((x) => x.id))
    expect((await queue(`, 'pending', null, 'urgent'`)).total).toBe(1)
    expect((await queue(`, 'pending', 'client 7'`)).rows.map((x) => x.id)).toEqual([r.lab_request_id])
    expect((await queue(`, 'pending', 'stool MICRO', null, 'unpaid'`)).total).toBeGreaterThan(0)
    expect((await queue(`, 'pending', null, null, 'paid'`)).total).toBe(0)
    expect((await queue(`, 'pending', '%'`)).total).toBe(0) // no wildcards
    const s = await collect([a])
    expect((await queue(`, 'specimens', '${s.accession_no}'`)).total).toBe(1)
    await t.one(LABTECH, `select reject_specimen('${s.specimen_id}', 'Clotted')::text`)
    expect((await queue(`, 'rejected'`)).rows.map((x) => x.id)).toEqual([r.lab_request_id])
    for (const id of await items(r)) await t.one(LABTECH, `select cancel_lab_item('${id}', 'Left')::text`)
    expect((await queue(`, 'cancelled'`)).rows.map((x) => x.id)).toEqual([r.lab_request_id])
    expect((await queue(`, 'done'`)).rows.map((x) => x.id)).not.toContain(r.lab_request_id)
    for (const who of [DOCTOR, NURSE, RECEPTION, STRANGER]) expect(await queue('', who)).toEqual({ rows: [], total: 0, counts: {}, charges: false })
  })
  it('shows what the earlier worklist and extras show', async () => {
    const old = await t.one(LABTECH, `select hospital_lab_worklist('${BIZ}', 30)`)
    const extras = await t.one(LABTECH, `select diagnostic_lab_extras('${BIZ}')`)
    const now = (await queue(`, null, null, null, null, null`)).rows
    expect(now.map((x) => x.id).sort()).toEqual(old.map((x) => x.id).sort())
    for (const { extra, ...x } of now) { expect(x).toEqual(old.find((o) => o.id === x.id)); if (extras[x.id]) expect(extra).toEqual(extras[x.id]) }
  })
})

it('no new function can be run without signing in, and the internal ones by nobody', async () => {
  const fns = (await t.db.query(`select p.oid::regprocedure::text f, has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') u, p.prosecdef d,
     coalesce(array_to_string(p.proconfig, ','), '') c from pg_proc p where pronamespace = 'public'::regnamespace and proname in ('set_referral_status', 'diagnostic_referral', 'diagnostic_referral_date', 'imaging_staff',
     'schedule_imaging', 'collect_specimen', 'receive_specimen', 'imaging_progress', 'diagnostic_file_subject', 'diagnostic_file_kind', 'diagnostic_file_note', 'diagnostic_file_slot', 'diagnostic_files_of', 'imaging_file_slot',
     'imaging_files_of', 'imaging_file_finish', 'open_imaging_file', 'remove_imaging_file', 'diagnostic_lab_billing', 'diagnostic_lab_extra', 'diagnostic_lab_extras', 'diagnostic_lab_queue', 'diagnostic_imaging_extras')`)).rows
  expect(fns).toHaveLength(23) // one form of each
  expect(fns.filter((x) => x.a)).toEqual([])
  expect(fns.filter((x) => !x.c.includes('search_path'))).toEqual([])
  expect(fns.filter((x) => !x.u).map((x) => x.f.split('(')[0]).sort()).toEqual(['diagnostic_file_kind', 'diagnostic_file_note', 'diagnostic_file_subject', 'diagnostic_lab_billing', 'diagnostic_lab_extra', 'diagnostic_referral', 'diagnostic_referral_date'])
})

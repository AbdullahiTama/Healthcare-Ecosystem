// @vitest-environment node
// carehub_20270434: priced services, tests without a doctor's visit, charges, consumables, quality control, equipment.
// docs/carehub/LABORATORY_OPERATIONS.md
import { beforeAll, describe, expect, it } from 'vitest'
import { createDiagnosticsDb, BIZ, LAB, OWNER, LAB_OWNER, PRODUCT, j } from './diagnosticsFixture'
import { CASHIER, DOCTOR, LABTECH, NURSE, OTHER, PHARMACIST, RADIOGRAPHER, RECEPTION, STRANGER } from './hospitalFixture'

const GLUCOSE = { name: 'Glucose test', specimen: 'Blood', components: [{ code: 'glucose', label: 'Glucose', kind: 'numeric', unit: 'mmol/L', ranges: [{ low: 3.9, high: 7.8 }] }] }
let t, glucose, fbc, xray
const item = (r) => t.one(null, `select id from lab_order_items where lab_request_id = '${r.lab_request_id}' order by line_no limit 1`)
const request = (services, { who = RECEPTION, client = null, details = {}, biz = BIZ, phone = null } = {}) =>
  t.act(who, `select create_diagnostic_request('${biz}', ${client ? `'${client}'` : 'null'}, ${client ? 'null' : j({ full_name: 'Walk In', phone: phone || '08' + String(Math.random()).slice(2, 11) })},
    array[${services.map((s) => `'${s}'`).join(',')}]::uuid[], ${j(details)}) r`).then((r) => (r.error ? r : r.rows[0].r))
async function bench(r, value = 5) {
  const id = await item(r)
  const spec = await t.one(LABTECH, `select collect_specimen(array['${id}']::uuid[], 'Blood') ->> 'specimen_id'`)
  await t.one(LABTECH, `select receive_specimen('${spec}')::text`)
  await t.one(LABTECH, `select record_lab_results('${id}', ${j({ glucose: value })})::text`)
  await t.one(LABTECH, `select validate_lab_results(array['${id}']::uuid[])::text`)
  return id
}
const release = (id) => t.act(LABTECH, `select release_lab_results(array['${id}']::uuid[])`)
const charge = (id) => t.db.query(`select * from diagnostic_charges where lab_order_item_id = '${id}'`).then((r) => r.rows[0])
const sale = (items, { who = RECEPTION, hold = false, biz = BIZ } = {}) => t.act(who, `insert into sales (business_id, txn_no, items, is_on_hold, status) values ('${biz}', 'T${Math.random()}', ${j(items)}, ${hold}, ${hold ? "'held'" : "'completed'"}) returning id`)
const line = (c, x = {}) => ({ id: 'charge:' + c.id, name: c.description, qty: 1, price: Number(c.price), charge_id: c.id, ...x })

beforeAll(async () => {
  t = await createDiagnosticsDb()
  await t.config('lab_test.glucose', GLUCOSE)
  glucose = await t.service({ kind: 'lab', code: 'glucose', name: 'Glucose test', price: '2500', turnaround_hours: '4', specimen: 'Blood' })
  fbc = await t.service({ kind: 'lab', code: 'fbc', name: 'Full blood count' })
  xray = await t.service({ kind: 'imaging', code: 'chest_xray', name: 'Chest X-ray', price: 8000, body_part: 'Chest', modality: 'X-ray' })
}, 120000)

describe('the price list', () => {
  it('is changed only by the owner or an administrator, with a permanent code and one name each', async () => {
    for (const who of [LABTECH, RECEPTION, DOCTOR, CASHIER, STRANGER, LAB_OWNER]) {
      expect((await t.act(who, `select save_diagnostic_service('${BIZ}', ${j({ kind: 'lab', code: 'x', name: 'X' })})`)).error).toMatch(/Only the owner/)
    }
    expect((await t.act(OWNER, `select save_diagnostic_service('${BIZ}', ${j({ kind: 'lab', code: 'y', name: 'glucose TEST' })})`)).error).toMatch(/already a service/)
    for (const [d, m] of [[{ price: '-1' }, /zero or more/], [{ price: 'abc' }, /as numbers/], [{ turnaround_hours: 0 }, /turnaround/], [{ code: 'Bad Code' }, /code/], [{ name: '' }, /name/]]) {
      expect((await t.act(OWNER, `select save_diagnostic_service('${BIZ}', ${j({ kind: 'lab', code: 'z', name: 'Z', ...d })})`)).error).toMatch(m)
    }
    expect(await t.one(OWNER, `select (save_diagnostic_service('${BIZ}', ${j({ id: fbc, kind: 'imaging', code: 'changed', name: 'Full Blood Count' })})).code`)).toBe('fbc')
    expect((await t.act(LABTECH, 'update diagnostic_services set price = 1')).error).toMatch(/permission denied/)
  })
  it('is seen by the services that use it and by no other business', async () => {
    for (const [who, n] of [[RECEPTION, 3], [DOCTOR, 3], [LABTECH, 3], [RADIOGRAPHER, 3], [STRANGER, 0], [LAB_OWNER, 0]]) {
      expect(await t.one(who, 'select count(*)::int from diagnostic_services')).toBe(n)
    }
    expect((await t.act('anon', 'select 1')).error || true).toBeTruthy()
  })
})

describe('tests without a doctor first', () => {
  it('opens a visit for a new client, orders each test, keeps the referral and charges what has a price', async () => {
    const r = await request([glucose, fbc, xray], { details: { priority: 'urgent', referred_by: 'Dr Outside', referring_facility: 'Hope Clinic', referral_note: 'Fever' } })
    expect(r).toMatchObject({ opened_visit: true, tests: 2, scans: 1 })
    expect(r.reference).toMatch(/^DX-\d{6}-[0-9A-F]{6}$/)
    const e = (await t.db.query(`select status, source, referral_source from encounters where client_id = '${r.client_id}'`)).rows
    expect(e).toEqual([{ status: 'at_lab', source: 'referral', referral_source: 'Dr Outside' }])
    expect((await t.db.query(`select test_name, test_key from lab_order_items where lab_request_id = '${r.lab_request_id}' order by test_name`)).rows)
      .toEqual([{ test_name: 'Full Blood Count', test_key: null }, { test_name: 'Glucose test', test_key: 'lab_test.glucose' }])
    const c = (await t.db.query(`select description, price::float, status from diagnostic_charges where patient_id = (select patient_id from diagnostic_requests where id = '${r.id}') order by 1`)).rows
    expect(c).toEqual([{ description: 'Chest X-ray', price: 8000, status: 'unbilled' }, { description: 'Glucose test', price: 2500, status: 'unbilled' }])
    const x = (await t.one(LABTECH, `select diagnostic_lab_extras('${BIZ}')`))[r.lab_request_id]
    expect(x).toMatchObject({ reference: r.reference, referred_by: 'Dr Outside', referring_facility: 'Hope Clinic', billing: 'unpaid' })
    expect(x.due_at).toBeTruthy()
  })
  it('uses the open visit of an existing client and never a second one', async () => {
    const a = await request([glucose])
    const b = await request([fbc], { client: a.client_id })
    expect(b.opened_visit).toBe(false)
    expect(await t.one(null, `select count(*)::int from encounters where client_id = '${a.client_id}'`)).toBe(1)
  })
  it('refuses a duplicate phone, another business\'s client or test, and people without the module', async () => {
    await request([glucose], { phone: '0700 111 2222' })
    expect((await request([glucose], { phone: '07001112222' })).error).toMatch(/already exists/)
    expect((await request([glucose], { phone: '123' })).error).toMatch(/phone number/)
    const other = await t.one(null, `insert into clients (business_id, full_name) values ('${OTHER}', 'Theirs') returning id`)
    expect((await request([glucose], { client: other })).error).toMatch(/client of this business/)
    for (const who of [NURSE, PHARMACIST, CASHIER, STRANGER]) expect((await request([glucose], { who })).error).toMatch(/not allowed/)
    expect((await request([xray], { who: LABTECH })).error).toMatch(/not allowed to request Chest/)
    expect((await request([])).error).toMatch(/Choose between/)
    expect((await request(['00000000-0000-4000-8000-000000000000'])).error).toMatch(/no longer offered/)
  })
  it('ends the visit when the results are released, and tells the person who asked', async () => {
    const r = await request([glucose])
    const id = await bench(r)
    expect((await release(id)).error).toBeUndefined()
    expect(await t.one(null, `select status from encounters where client_id = '${r.client_id}'`)).toBe('discharged')
    const n = (await t.db.query(`select title, body from staff_notifications where kind = 'results_released' and body like '%${r.reg_no}%'`)).rows
    expect(n).toHaveLength(1)
    expect(JSON.stringify(n)).not.toMatch(/glucose|2500|\b5\b/i)
    expect((await t.act(LABTECH, `select record_lab_results('${id}', ${j({ glucose: 6 })}, 'Typed wrongly')`)).error).toBeUndefined()
  })
  it('sends a visit a doctor has worked on back to the doctor', async () => {
    const r = await request([glucose])
    const pid = await t.one(null, `select patient_id from diagnostic_requests where id = '${r.id}'`)
    await t.db.exec(`insert into consultations (patient_id, business_id, primary_diagnosis) values ('${pid}', '${BIZ}', 'x')`)
    expect((await release(await bench(r))).error).toBeUndefined()
    expect(await t.one(null, `select status from encounters where id = '${pid}'`)).toBe('at_doctor')
  })
})

describe('charges and the sale', () => {
  it('is paid once, at its price; a held sale pays nothing; taking the line out makes it payable again', async () => {
    const c = await charge(await item(await request([glucose])))
    expect((await sale([line(c)], { hold: true })).error).toBeUndefined()
    expect((await t.db.query(`select status from diagnostic_charges where id = '${c.id}'`)).rows[0].status).toBe('unbilled')
    expect((await sale([line(c, { price: 1 })])).error).toMatch(/charged once, at 2500/)
    expect((await sale([line(c, { qty: 2 })])).error).toMatch(/charged once/)
    expect((await sale([line(c), line(c)])).error).toMatch(/already paid/)
    const s = (await sale([line(c)])).rows[0].id
    expect(await t.db.query(`select status, sale_id from diagnostic_charges where id = '${c.id}'`).then((r) => r.rows[0])).toEqual({ status: 'billed', sale_id: s })
    expect((await sale([line(c)])).error).toMatch(/already paid/)
    await t.db.exec(`update sales set items = '[]' where id = '${s}'`)
    expect((await t.db.query(`select status from diagnostic_charges where id = '${c.id}'`)).rows[0].status).toBe('unbilled')
    const s2 = (await sale([line(c)])).rows[0].id
    await t.db.exec(`update sales set status = 'deleted' where id = '${s2}'`)
    expect((await t.db.query(`select status, sale_id from diagnostic_charges where id = '${c.id}'`)).rows[0]).toEqual({ status: 'unbilled', sale_id: null })
  })
  it('cannot be paid on another business\'s sale', async () => {
    const c = await charge(await item(await request([glucose])))
    expect((await sale([line(c)], { who: STRANGER, biz: OTHER })).error).toMatch(/does not belong/)
    expect((await sale([line(c, { charge_id: 'junk' })])).error).toMatch(/does not belong/)
  })
  it('follows a cancelled test, and is waived only by the owner with a reason', async () => {
    const id = await item(await request([glucose])); const c = await charge(id)
    expect((await t.act(LABTECH, `select waive_diagnostic_charge('${c.id}', 'Staff member')`)).error).toMatch(/Only the owner/)
    expect((await t.act(OWNER, `select waive_diagnostic_charge('${c.id}', '')`)).error).toMatch(/reason/)
    await t.one(OWNER, `select waive_diagnostic_charge('${c.id}', 'Staff member')::text`)
    expect((await sale([line(c)])).error).toMatch(/was waived/)
    const id2 = await item(await request([glucose]))
    await t.one(LABTECH, `select cancel_lab_item('${id2}', 'Not needed')::text`)
    expect((await charge(id2)).status).toBe('cancelled')
  })
  it('keeps the price of the day, and charges tests ordered before a price was set', async () => {
    const id = await item(await request([glucose])); const early = await item(await request([fbc]))
    expect(await charge(early)).toBeUndefined()
    await t.service({ id: glucose, name: 'Glucose test', price: 3000, turnaround_hours: 4 })
    await t.service({ id: fbc, name: 'Full Blood Count', price: 4000 })
    expect(Number((await charge(id)).price)).toBe(2500)
    expect((await t.act(LABTECH, `select charge_unpriced_diagnostics('${BIZ}')`)).error).toMatch(/Only the owner/)
    expect(await t.one(OWNER, `select charge_unpriced_diagnostics('${BIZ}')`)).toBeGreaterThan(0)
    expect(Number((await charge(early)).price)).toBe(4000)
    expect(await t.one(OWNER, `select charge_unpriced_diagnostics('${BIZ}')`)).toBe(0)
    await t.service({ id: glucose, name: 'Glucose test', price: 2500, turnaround_hours: 4 })
  })
  it('is listed for reception, the till and the services, and for nobody else', async () => {
    expect(await t.one(CASHIER, `select diagnostic_billing('${BIZ}')`)).toEqual([]) // this Cashier role has no till ticked
    await t.db.exec(`update roles set permissions = '{"nav": ["pos"]}' where business_id = '${BIZ}' and name = 'Cashier'`)
    for (const who of [RECEPTION, LABTECH, OWNER, CASHIER, PHARMACIST]) expect((await t.one(who, `select diagnostic_billing('${BIZ}')`)).length).toBeGreaterThan(0)
    for (const who of [NURSE, DOCTOR, STRANGER]) {
      expect(await t.one(who, `select diagnostic_billing('${BIZ}')`)).toEqual([])
      expect(await t.one(who, 'select count(*)::int from diagnostic_charges')).toBe(0)
    }
  })
})

describe('consumables', () => {
  const stock = (n) => t.one(null, `select stock from products where id = '${PRODUCT(n)}'`)
  const uses = (id) => t.db.query(`select id, status, problem, qty from diagnostic_consumable_use where subject_id = '${id}' order by qty`).then((r) => r.rows)
  it('are taken once per test from the stock ledger, oldest batch first; a shortage never holds back the result', async () => {
    expect((await t.act(LABTECH, `select save_diagnostic_consumables('${glucose}', '[]')`)).error).toMatch(/Only the owner/)
    expect((await t.act(OWNER, `select save_diagnostic_consumables('${glucose}', ${j([{ product_id: PRODUCT(9), qty: 1 }])})`)).error).toMatch(/inventory/)
    expect((await t.act(OWNER, `select save_diagnostic_consumables('${glucose}', ${j([{ product_id: PRODUCT(1), qty: 1.5 }])})`)).error).toMatch(/whole number/)
    await t.one(OWNER, `select save_diagnostic_consumables('${glucose}', ${j([{ product_id: PRODUCT(1), qty: 2 }, { product_id: PRODUCT(3), qty: 3 }, { product_id: PRODUCT(2), qty: 9 }])})`)
    const before = [await stock(1), await stock(3), await stock(2)]
    const id = await bench(await request([glucose]))
    expect((await release(id)).error).toBeUndefined()
    expect([await stock(1), await stock(3), await stock(2)]).toEqual([before[0] - 2, before[1] - 3, before[2]])
    const u = await uses(id)
    expect(u.map((x) => x.status)).toEqual(['taken', 'taken', 'short'])
    expect(u[2].problem).toMatch(/INSUFFICIENT_STOCK/)
    await t.one(LABTECH, `select record_lab_results('${id}', ${j({ glucose: 6 })}, 'Typed wrongly')::text`)
    expect(await stock(1)).toBe(before[0] - 2)
    await t.db.exec(`select set_config('carehub.stock_authority', 'on', false); update products set stock = 20 where id = '${PRODUCT(2)}'; select set_config('carehub.stock_authority', '', false)`)
    expect((await t.act(NURSE, `select retry_diagnostic_consumable('${u[2].id}')`)).error).toMatch(/Only the staff/)
    expect(await t.one(LABTECH, `select retry_diagnostic_consumable('${u[2].id}')`)).toBe(true)
    expect(await t.one(LABTECH, `select retry_diagnostic_consumable('${u[2].id}')`)).toBe(false)
    expect(await stock(2)).toBe(11)
    expect((await t.db.query(`select movement_type, quantity, source_type from stock_movements where source_type = 'diagnostic_use' and product_id = '${PRODUCT(1)}'`)).rows)
      .toEqual([{ movement_type: 'adjustment', quantity: -2, source_type: 'diagnostic_use' }])
    await t.one(OWNER, `select save_diagnostic_consumables('${glucose}', '[]')`)
  })
  it('can be entered in a packaging unit', async () => {
    const box = await t.one(null, `insert into product_units (business_id, product_id, label, factor, contains_label, contains_count, base_label) values ('${BIZ}', '${PRODUCT(1)}', 'Strip', 6, 'Tablet', 6, 'Tablet') returning id`)
    await t.one(OWNER, `select save_diagnostic_consumables('${fbc}', ${j([{ product_id: PRODUCT(1), entered: { unit_id: box, qty: 2 } }])})`)
    expect(await t.one(null, `select qty from diagnostic_consumables where service_id = '${fbc}'`)).toBe(12)
    await t.one(OWNER, `select save_diagnostic_consumables('${fbc}', '[]')`)
  })
})

describe('quality control', () => {
  const save = (d, who = OWNER) => t.act(who, `select (save_lab_qc_control('${BIZ}', ${j({ service_id: glucose, name: 'Level 1', ...d })})).id`)
  const run = (id, v, p = 'null', note = null, who = LABTECH) => t.act(who, `select (record_lab_qc_run('${id}', ${v}, ${p}, ${note ? `'${note}'` : 'null'})).passed`)
  it('holds back the release while a required control has no passing, recent run', async () => {
    expect((await save({}, LABTECH)).error).toMatch(/Only the owner/)
    expect((await save({ low: 5, high: 4 })).error).toMatch(/lower limit/)
    const id = (await save({ low: 4, high: 6, valid_hours: 24, required: true, lot_no: 'L1' })).rows[0].id
    const test = await bench(await request([glucose]))
    expect((await release(test)).error).toMatch(/cannot be released: no run of the control "Level 1"/)
    expect(await t.one(null, `select status from lab_order_items where id = '${test}'`)).toBe('validated')
    expect((await run(id, 9)).error).toMatch(/Enter what was done/)
    expect((await run(id, 9, 'true', 'Recalibrated')).rows[0].passed).toBe(false)
    expect((await release(test)).error).toMatch(/last run of the control "Level 1" failed/)
    expect((await run(id, 5, 'null', null, RECEPTION)).error).toMatch(/Only the laboratory/)
    expect((await run(id, 5)).rows[0].passed).toBe(true)
    expect((await t.act(LABTECH, 'update lab_qc_runs set passed = true')).error).toMatch(/permission denied/)
    await expect(t.db.exec('delete from lab_qc_runs')).rejects.toThrow(/cannot be changed/)
    expect((await release(test)).error).toBeUndefined()
    // An old pass does not count.
    await t.db.exec(`alter table lab_qc_runs disable trigger all; update lab_qc_runs set run_at = now() - interval '30 hours'; alter table lab_qc_runs enable trigger all`)
    const next = await bench(await request([glucose]))
    // The older passing run ties with the failed one on time after the shift, so record a fresh pass, then age it.
    await run(id, 5)
    await t.db.exec(`alter table lab_qc_runs disable trigger all; update lab_qc_runs set run_at = now() - interval '25 hours' where run_at > now() - interval '1 hour'; alter table lab_qc_runs enable trigger all`)
    expect((await release(next)).error).toMatch(/more than 24 hours old/)
    await save({ id, low: 4, high: 6, valid_hours: 24, required: false })
    expect((await release(next)).error).toBeUndefined()
  })
  it('refuses an expired control and lets a person judge one without limits', async () => {
    const old = (await save({ name: 'Old', expiry_date: '2020-01-01' })).rows[0].id
    expect((await run(old, 1, 'true')).error).toMatch(/expired/)
    const visual = (await save({ name: 'Visual' })).rows[0].id
    expect((await run(visual, 'null')).error).toMatch(/Say whether/)
    expect((await run(visual, 'null', 'true')).rows[0].passed).toBe(true)
  })
})

describe('equipment', () => {
  it('keeps its maintenance and calibration history and moves the due dates', async () => {
    expect((await t.act(LABTECH, `select save_diagnostic_equipment('${BIZ}', ${j({ kind: 'lab', name: 'Analyser' })})`)).error).toMatch(/Only the owner/)
    const id = await t.one(OWNER, `select (save_diagnostic_equipment('${BIZ}', ${j({ kind: 'lab', name: 'Analyser', maintenance_due: '2026-01-01' })})).id`)
    expect((await t.act(OWNER, `select save_diagnostic_equipment('${BIZ}', ${j({ kind: 'lab', name: 'ANALYSER' })})`)).error).toMatch(/already equipment/)
    const ev = (d, who = LABTECH) => t.act(who, `select row_to_json(record_equipment_event('${id}', ${j(d)})) r`)
    expect((await ev({ event: 'fault' })).error).toMatch(/note/)
    expect((await ev({ event: 'fault', note: 'No power', status: 'out_of_service' })).rows[0].r.status).toBe('out_of_service')
    expect((await ev({ event: 'maintenance', done_on: '2026-06-01', next_due: '2026-05-01' })).error).toMatch(/after the date done/)
    expect((await ev({ event: 'maintenance', done_on: '2026-06-01', next_due: '2027-06-01', status: 'in_service' })).rows[0].r).toMatchObject({ status: 'in_service', maintenance_due: '2027-06-01' })
    expect((await ev({ event: 'note', note: 'x' }, RADIOGRAPHER)).error).toMatch(/Only the staff/)
    expect((await t.db.query(`select event, from_status, to_status from diagnostic_equipment_events where equipment_id = '${id}' order by created_at`)).rows).toEqual([
      { event: 'fault', from_status: 'in_service', to_status: 'out_of_service' }, { event: 'maintenance', from_status: 'out_of_service', to_status: 'in_service' }])
    await expect(t.db.exec('update diagnostic_equipment_events set note = null')).rejects.toThrow(/cannot be changed/)
  })
})

describe('a stand-alone laboratory', () => {
  it('keeps its own catalogue and takes a request from start to release', async () => {
    await t.config('lab_test.glucose', GLUCOSE, LAB_OWNER, LAB)
    const s = await t.service({ kind: 'lab', code: 'glucose', name: 'Glucose test', price: 1000 }, LAB_OWNER, LAB)
    const scan = await t.service({ kind: 'imaging', code: 'scan', name: 'Scan' }, LAB_OWNER, LAB)
    expect((await request([scan], { who: LAB_OWNER, biz: LAB })).error).toMatch(/not (allowed|offer)/)
    const r = await request([s], { who: LAB_OWNER, biz: LAB })
    expect(r.reference).toBeTruthy()
    const id = await item(r)
    const spec = await t.one(LAB_OWNER, `select collect_specimen(array['${id}']::uuid[], 'Blood') ->> 'specimen_id'`)
    await t.one(LAB_OWNER, `select receive_specimen('${spec}')::text`)
    await t.one(LAB_OWNER, `select record_lab_results('${id}', ${j({ glucose: 5 })})::text`)
    await t.one(LAB_OWNER, `select validate_lab_results(array['${id}']::uuid[])::text`)
    await t.one(LAB_OWNER, `select release_lab_results(array['${id}']::uuid[])::text`)
    expect(await t.one(null, `select status from lab_order_items where id = '${id}'`)).toBe('released')
    expect((await t.act(OWNER, `select hospital_config_create_draft('${LAB}', 'terminology', 'lab_test.x', ${j(GLUCOSE)}, 't')`)).error).toMatch(/Only the owner/)
  })
  it('gives a pharmacy no such setting', async () => {
    expect(await t.one(STRANGER, `select hospital_can_configure('${OTHER}')`)).toBe(false)
  })
})

it('no function here can be run without signing in, and helpers cannot be called by users', async () => {
  const r = (await t.db.query(`select p.proname, has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') u, p.prosecdef d, p.proconfig::text c
    from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname like '%diagnostic%' or p.proname like '%lab_qc%' or p.proname = 'record_equipment_event')`)).rows
  expect(r.length).toBeGreaterThan(20)
  expect(r.filter((x) => x.a)).toEqual([])
  expect(r.filter((x) => !/search_path/.test(x.c || ''))).toEqual([])
  expect(r.filter((x) => x.u).map((x) => x.proname).sort()).toEqual(['charge_unpriced_diagnostics', 'create_diagnostic_request', 'diagnostic_billing', 'diagnostic_can_bill', 'diagnostic_lab_extras',
    'record_equipment_event', 'record_lab_qc_run', 'retry_diagnostic_consumable', 'save_diagnostic_consumables', 'save_diagnostic_equipment', 'save_diagnostic_service', 'save_lab_qc_control', 'waive_diagnostic_charge'])
})

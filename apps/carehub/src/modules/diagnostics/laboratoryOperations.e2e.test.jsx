// @vitest-environment node
// End to end (carehub_20270436, 20270438): the real laboratory screens, through the real repositories, to the real SQL functions,
// policies and triggers on an in-memory Postgres, signed in as the real roles. A stand-alone laboratory sets up its
// price list, a control, equipment and consumables, takes a request from a client who walks in, and sees the charge;
// the release waits for quality control. docs/carehub/LABORATORY_OPERATIONS.md
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest'
import { createDiagnosticsDb } from '../../../../carefind/src/test/hospital/diagnosticsFixture.js'
import { read } from '../../../../carefind/src/test/debts/debtsFixture.js'
import { STORAGE } from '../../../../carefind/src/test/hospital/storageFixture.js'
import { BIZ, OWNER, LABTECH, PRODUCT, USERS } from '../../../../carefind/src/test/hospital/hospitalFixture.js'
import { installDom, createE2E, screenHelpers } from '../hospital/results/e2eHarness.js'

vi.mock('../../services/supabase', () => ({ sbFetch: vi.fn(), getPatientMessages: vi.fn(async () => []), addPatientMessage: vi.fn(async () => ({})) }))
vi.setConfig({ testTimeout: 120000, hookTimeout: 240000 })

let db, act, e2e, ui, Workspace, LabWorkspace, MemoryRouter, repository, hospitalRepository
const q = async (text) => (await db.query(text)).rows
const text = () => ui.state.host.textContent
const tab = (name) => [...ui.state.host.querySelectorAll('[role="tab"]')].find((b) => b.textContent.startsWith(name))
const $ = (id) => document.getElementById(id)
const labelled = (l) => document.querySelector(`[aria-label="${l}"]`)
const choose = (el, value) => act(async () => {
  Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set.call(el, value)
  el.dispatchEvent(new window.Event('change', { bubbles: true }))
})
async function open(who, perms = { nav: ['lab', 'pos'] }) {
  e2e.signIn(who)
  await ui.mount(
    <MemoryRouter>
      <Workspace kind='lab' businessId={BIZ} perms={perms} products={[{ id: PRODUCT(1), name: 'Test strips', category: 'Consumables', stock: 5 }]} repository={repository} hospitalRepository={hospitalRepository}>
        <LabWorkspace businessId={BIZ} staffName='Lanre Lab' repository={hospitalRepository} diagnostics={repository} />
      </Workspace>
    </MemoryRouter>)
  await ui.until(() => tab('Queue'), 'the sections')
}

beforeAll(async () => {
  installDom()
  ;({ act } = await import('react'))
  const { createRoot } = await import('react-dom/client')
  ;({ MemoryRouter } = await import('react-router-dom'))
  ;({ default: Workspace } = await import('./DiagnosticsWorkspace.jsx'))
  ;({ default: LabWorkspace } = await import('../hospital/results/LabWorkspace.jsx'))
  const { createHospitalRepository } = await import('../hospital/repositories/index.js')
  const { createDiagnosticsRepository } = await import('./repository.js')
  ui = screenHelpers(act, createRoot)
  db = (await createDiagnosticsDb([STORAGE, read('carehub_20270437_imaging_operations.sql'), read('carehub_20270438_diagnostic_details.sql')])).db
  e2e = await createE2E({ database: db, users: USERS })
  repository = createDiagnosticsRepository(e2e.transport)
  hospitalRepository = createHospitalRepository(e2e.transport)
})
afterEach(() => ui.unmount())

describe('laboratory operations end to end', () => {
  it('the owner sets up the price list, a control, equipment and consumables', async () => {
    await open(OWNER)
    await ui.click(tab('Tests and prices'))
    await ui.until(() => ui.button('Add 10 common tests'), 'the offer of common tests')
    await ui.click(ui.button('Add 10 common tests'))
    await ui.until(() => tab('Tests and prices') && text().includes('Malaria Parasite Test'), 'the added tests')
    expect(await q(`select count(*)::int n, count(price)::int priced from diagnostic_services where business_id = '${BIZ}'`)).toEqual([{ n: 10, priced: 0 }])
    await ui.click(labelled('Edit Malaria Parasite Test'))
    await ui.type($('svc-price'), '1500')
    await ui.type($('svc-turnaround'), '2')
    await ui.type($('svc-prep'), 'None needed')
    await ui.click(ui.button('Save'))
    await ui.until(() => text().includes('₦1,500'), 'the price')

    await ui.click(tab('Quality control'))
    await ui.until(() => ui.button('New control'), 'quality control')
    await ui.click(ui.button('New control'))
    const [{ id }] = await q(`select id from diagnostic_services where code = 'malaria'`)
    await choose($('qc-test'), id)
    await ui.type($('qc-name'), 'Level 1')
    await ui.type($('qc-low'), '1'); await ui.type($('qc-high'), '3')
    await ui.click($('qc-req'))
    await ui.click(ui.button('Save'))
    await ui.until(() => text().includes('Not run yet'), 'the control')

    await ui.click(tab('Equipment'))
    await ui.until(() => ui.button('New equipment'), 'equipment')
    await ui.click(ui.button('New equipment'))
    await ui.type($('eq-name'), 'Microscope'); await ui.type($('eq-maint'), '2020-01-01')
    await ui.click(ui.button('Save'))
    await ui.until(() => text().includes('Maintenance overdue'), 'the overdue mark')
    await ui.click(labelled('Record work on Microscope'))
    await ui.type($('ev-next'), '2099-01-01')
    await ui.click([...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === 'Record'))
    await ui.until(() => !text().includes('Maintenance overdue') && text().includes('2099-01-01'), 'the next date')
    await ui.click(labelled('History and documents of Microscope'))
    await ui.until(() => text().includes('next 2099-01-01'), 'the history')

    await ui.click(tab('Consumables'))
    await ui.until(() => $('cons-service'), 'consumables')
    await choose($('cons-service'), id)
    await ui.type($('cons-find'), 'strips')
    await ui.click(ui.button('Test strips'))
    await ui.click(ui.button('Save'))
    await ui.until(() => labelled('Consumables')?.textContent.includes('Malaria Parasite Test'), 'the consumables')
    expect(await q(`select qty::int from diagnostic_consumables where service_id = '${id}'`)).toEqual([{ qty: 1 }])
  })

  it('a client walks in: one request, one charge, no doctor; release waits for quality control', async () => {
    await open(LABTECH, { nav: ['lab'] })
    await ui.click(tab('Tests and prices'))
    await ui.until(() => text().includes('Only the owner'), 'the price list read-only')
    expect(ui.button('New test')).toBeUndefined()

    await ui.click(tab('New request'))
    await ui.until(() => ui.button('Send request'), 'the form')
    await ui.click(ui.button('New client'))
    await ui.type($('nr-name'), 'Zainab Walk'); await ui.type($('nr-phone'), '08030009999')
    const [{ id }] = await q(`select id from diagnostic_services where code = 'malaria'`)
    await ui.click($(`nr-s-${id}`))
    await ui.type($('nr-ref'), 'Dr Outside')
    await ui.click(ui.button('Send request'))
    await ui.until(() => text().includes('To pay'), 'the sent request')
    expect(text()).toContain('None needed')
    expect(ui.button('Take payment')).toBeUndefined() // no till on this role
    expect(await q(`select c.price::int, c.status from diagnostic_charges c`)).toEqual([{ price: 1500, status: 'unbilled' }])

    await ui.click(tab('Billing'))
    await ui.until(() => text().includes('Zainab Walk') && text().includes('₦1,500'), 'the charge')
    expect(labelled('Waive Malaria Parasite Test for Zainab Walk')).toBeNull()

    await ui.click(tab('Queue'))
    await ui.until(() => text().includes('Referred by Dr Outside'), 'the queue')
    expect(text()).toContain('Not paid')
    const [{ reference }] = await q('select reference from diagnostic_requests')
    expect(tab('Pending orders').textContent).toBe('Pending orders (2)') // with the fixture's own order
    await ui.type($('lab-q'), 'nobody')
    await ui.until(() => text().includes('matches your search'), 'the empty search')
    await ui.click(tab('Release')) // a scanned label is found from any queue
    await ui.type($('lab-q'), reference)
    await act(async () => { $('lab-q').form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })) })
    await ui.until(() => ui.card('Malaria Parasite Test'), 'the scanned request')

    // Through the bench functions to validated, then release from the queue's own function: refused, run recorded, released.
    const [{ id: item }] = await q('select id from lab_order_items order by created_at desc limit 1')
    const run = (sql) => e2e.sqlAs(LABTECH, sql)
    await ui.click(labelled('Select Malaria Parasite Test'))
    await ui.click(ui.button('Collect specimen'))
    await ui.type($('collect-type'), 'Blood'); await ui.type($('collect-site'), 'Left arm')
    await ui.click(ui.button('Record collection'))
    await ui.until(() => ui.button('Receive'), 'the specimen')
    await ui.click(ui.button('Receive'))
    await ui.click(ui.button('Record receipt'))
    await ui.until(() => text().includes('from Left arm') && text().includes('condition: Good'), 'the site and condition')
    await ui.until(() => labelled('Add files for Malaria Parasite Test'), 'the files of the test')
    await run(`select record_lab_results('${item}', '{"result":"Not seen"}')::text`)
    expect(await q(`select stock from products where id = '${PRODUCT(1)}'`)).toEqual([{ stock: 29 }]) // one strip
    await run(`select validate_lab_results(array['${item}']::uuid[])::text`)
    await expect(hospitalRepository.releaseLabResults([item])).rejects.toThrow(/Malaria Parasite Test cannot be released: .*Record a passing run first/)

    ui.unmount(); await open(LABTECH)
    await ui.click(tab('Quality control'))
    await ui.until(() => labelled('Record a run of Level 1'), 'the control')
    await ui.click(labelled('Record a run of Level 1'))
    await ui.type($('run-value'), '2')
    await ui.click([...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === 'Record'))
    await ui.until(() => text().includes('Passed'), 'the passing run')
    await hospitalRepository.releaseLabResults([item])
    expect(await q(`select status from lab_order_items where id = '${item}'`)).toEqual([{ status: 'released' }])
  })

  it('the owner waives a charge with a reason; it leaves the list for good', async () => {
    await open(OWNER)
    await ui.click(tab('Billing'))
    await ui.until(() => labelled('Take payment from Zainab Walk'), 'the charge and the till')
    await ui.click(labelled('Waive Malaria Parasite Test for Zainab Walk'))
    await ui.click(ui.button('Waive charge'))
    expect(text() + document.body.textContent).toContain('Enter the reason.')
    await ui.type($('waive-reason'), 'Staff member')
    await ui.click(ui.button('Waive charge'))
    await ui.until(() => text().includes('Nothing to pay.'), 'an empty list')
    expect(await q('select status, waived_reason from diagnostic_charges')).toEqual([{ status: 'waived', waived_reason: 'Staff member' }])
  })
})

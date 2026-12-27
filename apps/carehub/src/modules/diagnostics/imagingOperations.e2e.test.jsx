// @vitest-environment node
// End to end (carehub_20270437, 20270438): the real imaging screens, through the real repositories, to the real SQL functions,
// policies and triggers, as the real roles. A referred client gets a request, a machine without overlap, an appointment,
// and an image file that only the audited opening lets anyone read. Storage is the policies' real table; only the HTTP
// calls to it are replaced. docs/carehub/IMAGING_OPERATIONS.md
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest'
import { createDiagnosticsDb } from '../../../../carefind/src/test/hospital/diagnosticsFixture.js'
import { read } from '../../../../carefind/src/test/debts/debtsFixture.js'
import { BIZ, OWNER, RADIOGRAPHER, RECEPTION, USERS } from '../../../../carefind/src/test/hospital/hospitalFixture.js'
import { installDom, createE2E, screenHelpers } from '../hospital/results/e2eHarness.js'

vi.mock('../../services/supabase', () => ({ sbFetch: vi.fn(), getPatientMessages: vi.fn(async () => []), addPatientMessage: vi.fn(async () => ({})) }))
vi.setConfig({ testTimeout: 120000, hookTimeout: 240000 })

let db, act, e2e, ui, Workspace, ImagingWorkspace, MemoryRouter, repository, hospitalRepository
const q = async (text) => (await db.query(text)).rows
const text = () => ui.state.host.textContent
const tab = (name) => [...ui.state.host.querySelectorAll('[role="tab"]')].find((b) => b.textContent.startsWith(name))
const $ = (id) => document.getElementById(id)
const labelled = (l) => document.querySelector(`[aria-label="${l}"]`)
const choose = (el, value) => act(async () => {
  Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set.call(el, value)
  el.dispatchEvent(new window.Event('change', { bubbles: true }))
})
const DAY = new Date(Date.now() + 20 * 864e5).toISOString().slice(0, 10)
async function open() {
  await ui.mount(
    <MemoryRouter>
      <Workspace kind='imaging' businessId={BIZ} perms={{ nav: ['imaging'] }} products={[]} repository={repository} hospitalRepository={hospitalRepository}>
        <ImagingWorkspace businessId={BIZ} staffName='Remi Radio' repository={hospitalRepository} diagnostics={repository} />
      </Workspace>
    </MemoryRouter>)
  await ui.until(() => tab('Worklist'), 'the sections')
}
async function bookOn(name, when) {
  await ui.until(() => labelled(`Open the examination for ${name}`), 'the worklist')
  await ui.click(labelled(`Open the examination for ${name}`))
  await ui.until(() => ui.button('Book'), 'the examination')
  await ui.click(ui.button('Book'))
  await ui.until(() => $('rx-machine')?.options.length === 2 && $('rx-staff')?.options.length === 2, 'the machine that does the scan and the staff')
  await ui.type($('rx-when'), when)
  await choose($('rx-machine'), $('rx-machine').options[1].value)
  await choose($('rx-staff'), $('rx-staff').options[1].value)
}

beforeAll(async () => {
  installDom()
  ;({ act } = await import('react'))
  const { createRoot } = await import('react-dom/client')
  ;({ MemoryRouter } = await import('react-router-dom'))
  ;({ default: Workspace } = await import('./DiagnosticsWorkspace.jsx'))
  ;({ default: ImagingWorkspace } = await import('../hospital/results/ImagingWorkspace.jsx'))
  const { createHospitalRepository } = await import('../hospital/repositories/index.js')
  const { createDiagnosticsRepository } = await import('./repository.js')
  ui = screenHelpers(act, createRoot)
  const t = await createDiagnosticsDb([`create schema if not exists storage; grant usage on schema storage to authenticated;
    create table if not exists storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table if not exists storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner_id text, metadata jsonb, unique (bucket_id, name));
    alter table storage.objects enable row level security; grant select, insert, update, delete on storage.objects to authenticated;`, read('carehub_20270437_imaging_operations.sql'), read('carehub_20270438_diagnostic_details.sql')])
  db = t.db
  const service = await t.service({ kind: 'imaging', code: 'pelvic_scan', name: 'Pelvic scan', modality: 'Ultrasound', price: 12000, duration_minutes: 30 })
  await t.one(OWNER, `select (save_diagnostic_equipment('${BIZ}', '{"kind":"imaging","name":"Ultrasound 1"}')).id`)
  const bad = await t.one(OWNER, `select (save_diagnostic_equipment('${BIZ}', '{"kind":"imaging","name":"Ultrasound 2"}')).id`)
  await t.one(RADIOGRAPHER, `select (record_equipment_event('${bad}', '{"event":"status","status":"maintenance"}')).id`)
  for (const [n, name] of [[1, 'Zainab Ref'], [2, 'Yemi Ref']]) await t.one(RECEPTION, `select create_diagnostic_request('${BIZ}', null, '{"full_name":"${name}","phone":"0803111000${n}"}', array['${service}']::uuid[], '{"referred_by":"Dr Outside","referring_facility":"City Clinic"}')`)
  e2e = await createE2E({ database: db, users: USERS })
  repository = createDiagnosticsRepository(e2e.transport, {
    upload: (path, file, type) => e2e.sqlAs(RADIOGRAPHER, `insert into storage.objects (bucket_id, name, owner_id, metadata) values ('imaging-files', '${path}', '${USERS[RADIOGRAPHER]}', '{"size": ${file.size}, "mimetype": "${type}"}')`),
    sign: async (path) => { const r = await e2e.sqlAs(RADIOGRAPHER, `select name from storage.objects where name = '${path}'`); if (!r.length) throw new Error('Could not open the file'); return 'https://files.test/' + r[0].name },
  })
  hospitalRepository = createHospitalRepository(e2e.transport)
  e2e.signIn(RADIOGRAPHER)
})
afterEach(() => ui.unmount())

describe('imaging operations end to end', () => {
  it('the owner names the machines of a scan and records a machine\'s maker and papers', async () => {
    e2e.signIn(OWNER)
    await open()
    await ui.click(tab('Scans and prices'))
    await ui.until(() => labelled('Edit Pelvic scan'), 'the price list')
    await ui.click(labelled('Edit Pelvic scan'))
    await ui.until(() => labelled('Machines that can do it')?.querySelectorAll('input').length === 2, 'the machines')
    await ui.type($('svc-description'), 'Womb, ovaries and bladder')
    await ui.click(labelled('Machines that can do it').querySelector('input'))
    await ui.click(ui.button('Save'))
    await ui.until(() => text().includes('on Ultrasound 1') && text().includes('Womb, ovaries and bladder'), 'the saved details')
    await ui.click(tab('Equipment'))
    await ui.until(() => labelled('Edit Ultrasound 1'), 'the equipment')
    await ui.click(labelled('Edit Ultrasound 1'))
    await ui.type($('eq-manufacturer'), 'Acme'); await ui.type($('eq-installed'), '2024-02-01'); await ui.type($('eq-provider'), 'FixIt Ltd')
    await ui.click(ui.button('Save'))
    await ui.until(() => text().includes('Acme · installed 2024-02-01 · serviced by FixIt Ltd'), 'the maker')
    await ui.click(labelled('History and documents of Ultrasound 1'))
    await ui.until(() => labelled('Add files for Ultrasound 1'), 'the documents')
    e2e.signIn(RADIOGRAPHER)
  })

  it('books a machine once, keeps the appointment, and shows referral and payment', async () => {
    await open()
    await ui.until(() => text().includes('Referred by Dr Outside, City Clinic') && text().includes('Not paid'), 'the referral and payment')
    await bookOn('Zainab Ref', `${DAY}T10:00`)
    expect($('rx-minutes').value).toBe('30')
    await ui.until(() => text().includes('Free all that day.'), 'the free day')
    await ui.click(ui.button('Save booking'))
    await ui.until(() => text().includes('Machine: Ultrasound 1 · 30 minutes'), 'the booking')
    expect(text()).toContain('With: Remi Radio')
    await ui.click(ui.button('Update referral'))
    await choose($('ref-status'), 'declined')
    await ui.click(ui.button('Save'))
    expect(document.body.textContent).toContain('Enter why the referral was declined.')
    await choose($('ref-status'), 'accepted')
    await ui.click(ui.button('Save'))
    await ui.until(() => labelled('Referral').textContent.includes('AcceptedUpdated by Remi Radio'), 'the referral\'s status')
    await ui.click(ui.button('Patient arrived'))
    await ui.until(() => document.body.textContent.includes('booked for a later day'), 'the refusal of an early arrival')
    expect(await q(`select service, status, duration_minutes from appointments`)).toEqual([{ service: 'Imaging examination', status: 'confirmed', duration_minutes: 30 }])
    await ui.click(labelled('Back to the worklist'))

    await bookOn('Yemi Ref', `${DAY}T10:15`)
    await ui.until(() => text().includes('Taken that day:'), 'the taken time')
    await ui.click(ui.button('Save booking'))
    await ui.until(() => document.body.textContent.includes('Ultrasound 1 is already booked at'), 'the refusal')
    expect(await q(`select count(*)::int n from imaging_requests where exam_status = 'scheduled'`)).toEqual([{ n: 1 }])
  })

  it('keeps a file privately: real content checked, opened through the record, removed with a reason', async () => {
    await open()
    await ui.until(() => labelled('Open the examination for Zainab Ref'), 'the worklist')
    await ui.click(labelled('Open the examination for Zainab Ref'))
    await ui.until(() => ui.button('Performed now'), 'the examination')
    expect(ui.button('Add files')).toBeUndefined()
    await db.exec(`update imaging_requests set scheduled_for = now() where exam_status = 'scheduled'`)
    await ui.click(ui.button('Patient arrived'))
    await ui.until(() => !ui.button('Patient arrived') && text().includes('Arrived:'), 'the arrival')
    expect(await q('select status from appointments')).toEqual([{ status: 'arrived' }])
    await ui.click(ui.button('Start examination'))
    await ui.until(() => document.querySelector('[aria-current="step"]')?.textContent === 'In progress', 'the examination in progress')
    await ui.click(ui.button('Performed now'))
    await ui.until(() => ui.button('Add files'), 'the files')
    expect(await q('select status from appointments')).toEqual([{ status: 'completed' }])
    const add = async (...files) => { const el = labelled('Choose images or files'); Object.defineProperty(el, 'files', { value: files, configurable: true }); await act(async () => { el.dispatchEvent(new window.Event('change', { bubbles: true })) }) }
    await add(new File(['<svg/>'], 'fake.png', { type: 'image/png' }))
    await ui.until(() => document.body.textContent.includes('fake.png is not a JPEG'), 'the refusal')
    await add(new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10])], 'view.png', { type: 'image/png' }))
    await ui.until(() => labelled('Open view.png'), 'the file')
    const replace = vi.fn()
    window.open = vi.fn(() => ({ location: { replace }, close: vi.fn() }))
    await ui.click(labelled('Open view.png'))
    await ui.until(() => replace.mock.calls.length, 'the link')
    expect(replace.mock.calls[0][0]).toMatch(/^https:\/\/files\.test\/.*\.png$/)
    expect(await q('select user_name from imaging_file_access')).toHaveLength(1)
    await ui.click(labelled('Remove view.png'))
    await ui.type($('file-reason'), 'Wrong patient')
    await ui.click(ui.button('Remove file'))
    await ui.until(() => text().includes('removed by') && text().includes('Wrong patient'), 'the removal')
    expect(await q('select count(*)::int n from storage.objects')).toEqual([{ n: 1 }])
  })
})

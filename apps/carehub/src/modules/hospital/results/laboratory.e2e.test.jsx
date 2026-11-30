// @vitest-environment node
// End to end (carehub_20270216): the real Laboratory workspace and the doctor's results panel, through the real
// hospital repository, to the real SQL functions, policies and triggers of the migrations, on an in-memory Postgres
// (PGlite, the CareFind hospital fixture), signed in as the real roles. Nothing between the screen and the database is
// mocked except the transport (a PostgREST-style call becomes a SQL call as the signed-in user) and the message
// thread. A doctor orders; the laboratory collects, receives, enters a critical value, validates and releases through
// the screen; the doctor sees it only then, and acknowledges it with the action taken; the database holds the trail.
// Runs on the full migration chain (carehub_20270217 included). docs/architecture/Hospital-Laboratory.md
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest'
import { BIZ, OWNER, DOCTOR, LABTECH, NURSE, PT } from '../../../../../carefind/src/test/hospital/hospitalFixture.js'
import { installDom, createE2E, screenHelpers } from './e2eHarness.js'

vi.mock('../../../services/supabase', () => ({ sbFetch: vi.fn(), getPatientMessages: vi.fn(async () => []), addPatientMessage: vi.fn(async () => ({})) }))
vi.setConfig({ testTimeout: 120000, hookTimeout: 240000 })

const GLUCOSE = { name: 'Glucose test', specimen: 'Blood', components: [
  { code: 'glucose', label: 'Glucose', kind: 'numeric', unit: 'u/L', ranges: [{ sex: 'any', low: 10, high: 20, critical_low: 5, critical_high: 40 }] },
] } // arbitrary numbers for the test, not clinical values

let db, act, LabWorkspace, VisitResults, createHospitalRepository, e2e, ui

beforeAll(async () => {
  installDom()
  const React = await import('react')
  ;({ act } = React)
  const { createRoot } = await import('react-dom/client')
  ;({ default: LabWorkspace } = await import('./LabWorkspace.jsx'))
  ;({ VisitResults } = await import('./ResultsReview.jsx'))
  ;({ createHospitalRepository } = await import('../repositories/index.js'))
  ui = screenHelpers(act, createRoot)
  e2e = await createE2E()
  db = e2e.db
  const [{ id }] = await e2e.sqlAs(OWNER, `select (hospital_config_create_draft('${BIZ}', 'terminology', 'lab_test.glucose', '${JSON.stringify(GLUCOSE)}', 'e2e') ->> 'id') id`)
  await e2e.sqlAs(OWNER, `select hospital_config_transition('${id}', 'approve')`)
  await e2e.sqlAs(OWNER, `select hospital_config_transition('${id}', 'activate')`)
  e2e.signIn(null)
})
afterEach(() => ui.unmount())

describe('laboratory end to end: order → specimen → result → validation → release → review', () => {
  it('runs the whole workflow through the real screens and database, with the trail', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const repo = createHospitalRepository(e2e.transport)

    // The doctor orders the test in the consultation (the database function the Doctor screen calls).
    e2e.signIn(DOCTOR)
    const consult = await repo.completeConsultation({ patientId: PT(1), consultation: { presenting_complaint: 'Fever', primary_diagnosis: 'Fever under investigation', management_plan: 'Investigate' },
      medicines: [], lab: { tests: [{ key: 'lab_test.glucose' }], priority: 'urgent', notes: 'Fasting' }, imaging: [] })
    expect(consult.status).toBe('at_lab')

    // A nurse cannot open the laboratory's request (the screen would show the refusal).
    e2e.signIn(NURSE)
    await expect(repo.labRequestDetail((await repo.labWorklist(BIZ))[0]?.id || '00000000-0000-4000-8000-000000000000')).rejects.toThrow(/do not have access/)

    // The laboratory works through its screen.
    e2e.signIn(LABTECH)
    await ui.mount(<LabWorkspace businessId={BIZ} staffName='Lanre Lab' repository={repo} />)
    await ui.until(() => ui.state.host.textContent.includes('Ada Obi'), 'the worklist')
    const openButton = [...ui.state.host.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Open the tests for Ada Obi' && b.closest('li')?.textContent.includes('Glucose test'))
    await ui.click(openButton)
    await ui.until(() => ui.card('Glucose test'), 'the request')
    expect(ui.card('Patient context').textContent).toContain('female')
    expect(ui.card('Patient context').textContent).toContain('Fasting')

    await ui.click(ui.card('Glucose test').querySelector('input[type="checkbox"]'))
    await ui.click(ui.button('Collect specimen (1)'))
    expect(document.getElementById('collect-type').value).toBe('Blood')
    await ui.click(ui.button('Record collection'))
    await ui.until(() => ui.card('Specimens'), 'the specimen')
    expect(ui.card('Specimens').textContent).toContain('Collected, not yet received')

    await ui.click(ui.button('Receive', ui.card('Specimens')))
    await ui.until(() => ui.card('Specimens').textContent.includes('Received'), 'receipt')
    const itemId = (await db.query(`select id from lab_order_items where test_key = 'lab_test.glucose'`)).rows[0].id
    await ui.until(() => document.getElementById(`res-${itemId}-glucose`), 'the result form')
    await ui.type(document.getElementById(`res-${itemId}-glucose`), '4')
    expect(ui.card('Glucose test').textContent).toContain('Critically low')
    await ui.type(document.getElementById(`res-${itemId}-comment`), 'Repeated on a second analyser')
    await ui.click(ui.button('Save results', ui.card('Glucose test')))
    await ui.until(() => ui.card('Glucose test')?.textContent.includes('Completed'), 'completed')

    // Not visible to the doctor until validated and released.
    e2e.signIn(DOCTOR)
    const before = await repo.visitResults(PT(1))
    expect(before.lab.find((l) => l.test_name === 'Glucose test')).toMatchObject({ status: 'completed', entries: [] })

    e2e.signIn(LABTECH)
    await ui.click(ui.card('Glucose test').querySelector('input[type="checkbox"]'))
    await ui.click(ui.button('Validate (1)'))
    await ui.until(() => ui.card('Glucose test')?.textContent.includes('Validated'), 'validated')
    await ui.click(ui.card('Glucose test').querySelector('input[type="checkbox"]'))
    await ui.click(ui.button('Release (1)'))
    await ui.until(() => ui.card('Glucose test')?.textContent.includes('Released'), 'released')
    ui.unmount()

    // The doctor sees the released critical result and acknowledges it with the action taken.
    e2e.signIn(DOCTOR)
    const toast = vi.fn()
    await ui.mount(<VisitResults patientId={PT(1)} repository={repo} toast={toast} />)
    await ui.until(() => ui.state.host.textContent.includes('Critically low'), 'the released result')
    expect(ui.state.host.textContent).toContain('4 u/L')
    expect(ui.state.host.textContent).toContain('Repeated on a second analyser')
    await ui.click(ui.button('Acknowledge'))
    expect(toast).toHaveBeenCalledWith('A critical result needs a note of the action taken.', { type: 'warning' })
    await ui.type(document.getElementById(`note-${itemId}`), 'Called patient back; treated')
    await ui.click(ui.button('Acknowledge'))
    await ui.until(() => toast.mock.calls.some(([m]) => m === 'Acknowledged.'), 'the acknowledgement')

    // The database holds the whole trail.
    const trail = (await db.query(`select string_agg(coalesce(from_status, '-') || '>' || to_status, ',' order by created_at) t from lab_order_events where item_id = $1 and event = 'status'`, [itemId])).rows[0].t
    expect(trail).toBe('->requested,requested>collected,collected>completed,completed>validated,validated>released,released>reviewed')
    const alert = (await db.query(`select status, (select string_agg(event, ',' order by created_at) from critical_result_events e where e.alert_id = a.id) ev from critical_result_alerts a where item_id = $1`, [itemId])).rows[0]
    expect(alert).toEqual({ status: 'acknowledged', ev: 'notified,viewed,acknowledged' })
    const audit = (await db.query(`select string_agg(event || ':' || subject_type, ',' order by at) e from hospital_audit_events where subject_type in ('lab_specimen', 'lab_result', 'lab_request', 'result_acknowledgement')`)).rows[0].e
    expect(audit).toContain('create:lab_specimen')
    expect(audit).toContain('approve:lab_result')
    expect(audit).toContain('release:lab_request')
    expect(audit).toContain('sign:result_acknowledgement')
  })
})


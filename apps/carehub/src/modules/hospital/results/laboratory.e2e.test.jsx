// @vitest-environment node
// End to end (carehub_20270216): the real Laboratory workspace and the doctor's results panel, through the real
// hospital repository, to the real SQL functions, policies and triggers of the migrations, on an in-memory Postgres
// (PGlite, the CareFind hospital fixture), signed in as the real roles. Nothing between the screen and the database is
// mocked except the transport (a PostgREST-style call becomes a SQL call as the signed-in user) and the message
// thread. A doctor orders; the laboratory collects, receives, enters a critical value, validates and releases through
// the screen; the doctor sees it only then, and acknowledges it with the action taken; the database holds the trail.
// docs/architecture/Hospital-Laboratory.md
//
// The test runs in the node environment (PGlite needs it) with a DOM made here, so the screens render as in jsdom.
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest'
import { JSDOM } from 'jsdom'
import { createHospitalDb, BIZ, OWNER, DOCTOR, LABTECH, NURSE, PT, USERS } from '../../../../../carefind/src/test/hospital/hospitalFixture.js'

vi.mock('../../../services/supabase', () => ({ sbFetch: vi.fn(), getPatientMessages: vi.fn(async () => []), addPatientMessage: vi.fn(async () => ({})) }))
vi.setConfig({ testTimeout: 120000, hookTimeout: 240000 })

const GLUCOSE = { name: 'Glucose test', specimen: 'Blood', components: [
  { code: 'glucose', label: 'Glucose', kind: 'numeric', unit: 'u/L', ranges: [{ sex: 'any', low: 10, high: 20, critical_low: 5, critical_high: 40 }] },
] } // arbitrary numbers for the test, not clinical values

let db, React, act, createRoot, LabWorkspace, VisitResults, createHospitalRepository
let user = null
let host, root

/** PostgREST-style rpc calls become SQL calls on PGlite as the signed-in user, typed from pg_proc; errors read as sbFetch's. */
async function transport(path, options = {}) {
  const m = /^rpc\/([a-z_]+)$/.exec(path)
  if (!m) throw new Error(`Supabase error (404): only rpc calls are routed in this test (${path})`)
  const fn = m[1]
  const args = options.body ? JSON.parse(options.body) : {}
  const meta = (await db.query(`select p.proargnames n, (select array_agg(format_type(t, null) order by o) from unnest(p.proargtypes) with ordinality u(t, o)) ty, p.proretset set
                                  from pg_proc p join pg_namespace s on s.oid = p.pronamespace and s.nspname = 'public' where p.proname = $1 order by p.pronargs desc limit 1`, [fn])).rows[0]
  if (!meta) throw new Error(`Supabase error (404): no function ${fn}`)
  const names = meta.n || []
  const types = meta.ty || []
  const parts = []; const params = []
  for (const [k, v] of Object.entries(args)) {
    const i = names.indexOf(k)
    if (i < 0) throw new Error(`Supabase error (400): ${fn} has no argument ${k}`)
    const t = types[i]
    params.push(v == null ? null : t === 'jsonb' ? JSON.stringify(v) : Array.isArray(v) ? `{${v.join(',')}}` : String(v))
    parts.push(`${k} => $${params.length}::${t}`)
  }
  await db.exec('begin')
  try {
    if (user) await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ sub: USERS[user], email: user, role: 'authenticated' })])
    await db.exec(`set local role ${user ? 'authenticated' : 'anon'}`)
    const res = await db.query(`select * from public.${fn}(${parts.join(', ')})`, params)
    await db.exec('commit')
    return meta.set ? res.rows : res.rows[0]?.[fn]
  } catch (e) {
    await db.exec('rollback')
    throw new Error(`Supabase error (400): ${e.message}`)
  }
}
async function sql(email, text) {
  user = email
  await db.exec('begin')
  try {
    await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ sub: USERS[email], email, role: 'authenticated' })])
    await db.exec('set local role authenticated')
    const r = await db.query(text)
    await db.exec('commit')
    return r.rows
  } catch (e) { await db.exec('rollback'); throw e }
}

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)) })
const until = async (check, what) => {
  for (let i = 0; i < 100; i++) { if (check()) return; await settle() }
  throw new Error(`Timed out waiting for ${what}. Screen: ${host.textContent.slice(0, 600)}`)
}
const button = (text, scope = document) => [...scope.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith(text))
const card = (name) => host.querySelector(`[aria-label="${name}"]`)
const click = async (el) => { await act(async () => { el.click() }); await settle() }
async function type(el, value) {
  const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
    el.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
}
async function mount(element) {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(element) })
  await settle()
}

beforeAll(async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/', pretendToBeVisual: true })
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  for (const k of Object.getOwnPropertyNames(dom.window)) {
    if (!(k in globalThis)) { try { globalThis[k] = dom.window[k] } catch { /* read-only global */ } }
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  React = await import('react')
  ;({ act } = React)
  ;({ createRoot } = await import('react-dom/client'))
  ;({ default: LabWorkspace } = await import('./LabWorkspace.jsx'))
  ;({ VisitResults } = await import('./ResultsReview.jsx'))
  ;({ createHospitalRepository } = await import('../repositories/index.js'))

  db = await createHospitalDb({ upTo: 'orders' })
  const [{ id }] = await sql(OWNER, `select (hospital_config_create_draft('${BIZ}', 'terminology', 'lab_test.glucose', '${JSON.stringify(GLUCOSE)}', 'e2e') ->> 'id') id`)
  await sql(OWNER, `select hospital_config_transition('${id}', 'approve')`)
  await sql(OWNER, `select hospital_config_transition('${id}', 'activate')`)
  user = null
})
afterEach(() => { if (root) act(() => root.unmount()); host?.remove() })

describe('laboratory end to end: order → specimen → result → validation → release → review', () => {
  it('runs the whole workflow through the real screens and database, with the trail', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const repo = createHospitalRepository(transport)

    // The doctor orders the test in the consultation (the database function the Doctor screen calls).
    user = DOCTOR
    const consult = await repo.completeConsultation({ patientId: PT(1), consultation: { presenting_complaint: 'Fever', primary_diagnosis: 'Fever under investigation', management_plan: 'Investigate' },
      medicines: [], lab: { tests: [{ key: 'lab_test.glucose' }], priority: 'urgent', notes: 'Fasting' }, imaging: [] })
    expect(consult.status).toBe('at_lab')

    // A nurse cannot open the laboratory's request (the screen would show the refusal).
    user = NURSE
    await expect(repo.labRequestDetail((await repo.labWorklist(BIZ))[0]?.id || '00000000-0000-4000-8000-000000000000')).rejects.toThrow(/do not have access/)

    // The laboratory works through its screen.
    user = LABTECH
    await mount(<LabWorkspace businessId={BIZ} staffName='Lanre Lab' repository={repo} />)
    await until(() => host.textContent.includes('Ada Obi'), 'the worklist')
    const openButton = [...host.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Open the tests for Ada Obi' && b.closest('li')?.textContent.includes('Glucose test'))
    await click(openButton)
    await until(() => card('Glucose test'), 'the request')
    expect(card('Patient context').textContent).toContain('female')
    expect(card('Patient context').textContent).toContain('Fasting')

    await click(card('Glucose test').querySelector('input[type="checkbox"]'))
    await click(button('Collect specimen (1)'))
    expect(document.getElementById('collect-type').value).toBe('Blood')
    await click(button('Record collection'))
    await until(() => card('Specimens'), 'the specimen')
    expect(card('Specimens').textContent).toContain('Collected, not yet received')

    await click(button('Receive', card('Specimens')))
    await until(() => card('Specimens').textContent.includes('Received'), 'receipt')
    const itemId = (await db.query(`select id from lab_order_items where test_key = 'lab_test.glucose'`)).rows[0].id
    await until(() => document.getElementById(`res-${itemId}-glucose`), 'the result form')
    await type(document.getElementById(`res-${itemId}-glucose`), '4')
    expect(card('Glucose test').textContent).toContain('Critically low')
    await type(document.getElementById(`res-${itemId}-comment`), 'Repeated on a second analyser')
    await click(button('Save results', card('Glucose test')))
    await until(() => card('Glucose test')?.textContent.includes('Completed'), 'completed')

    // Not visible to the doctor until validated and released.
    user = DOCTOR
    const before = await repo.visitResults(PT(1))
    expect(before.lab.find((l) => l.test_name === 'Glucose test')).toMatchObject({ status: 'completed', entries: [] })

    user = LABTECH
    await click(card('Glucose test').querySelector('input[type="checkbox"]'))
    await click(button('Validate (1)'))
    await until(() => card('Glucose test')?.textContent.includes('Validated'), 'validated')
    await click(card('Glucose test').querySelector('input[type="checkbox"]'))
    await click(button('Release (1)'))
    await until(() => card('Glucose test')?.textContent.includes('Released'), 'released')
    act(() => root.unmount()); host.remove(); root = null

    // The doctor sees the released critical result and acknowledges it with the action taken.
    user = DOCTOR
    const toast = vi.fn()
    await mount(<VisitResults patientId={PT(1)} repository={repo} toast={toast} />)
    await until(() => host.textContent.includes('Critically low'), 'the released result')
    expect(host.textContent).toContain('4 u/L')
    expect(host.textContent).toContain('Repeated on a second analyser')
    await click(button('Acknowledge'))
    expect(toast).toHaveBeenCalledWith('A critical result needs a note of the action taken.', { type: 'warning' })
    await type(document.getElementById(`note-${itemId}`), 'Called patient back; treated')
    await click(button('Acknowledge'))
    await until(() => toast.mock.calls.some(([m]) => m === 'Acknowledged.'), 'the acknowledgement')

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


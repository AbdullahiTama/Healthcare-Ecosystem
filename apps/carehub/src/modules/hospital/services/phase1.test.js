// Hospital Model Phase 1: pure rules for the access answer, triage, imaging links, departments and Hospital Setup.
import { describe, it, expect } from 'vitest'
import { hospitalAccessFrom, triageVitals, reportUrlProblem, safeReportHref, departmentOptions, hospitalErrorMessage } from './index.js'
import { serviceStates, unitProblem, unitTree, unitPath, parentChoices, assignableUnits, auditEventText } from './setup.js'

describe('hospitalAccessFrom', () => {
  it('reads the database answer, and anything malformed as no answer (the registry then decides)', () => {
    expect(hospitalAccessFrom({ modules: ['triage', 3], can_configure: true })).toEqual({ modules: ['triage'], canConfigure: true, services: [] })
    expect(hospitalAccessFrom([{ modules: [], can_configure: 'yes' }])).toEqual({ modules: [], canConfigure: false, services: [] })
    // The extended services the hospital provides (carehub_20270220).
    expect(hospitalAccessFrom({ modules: ['doctor'], can_configure: false, services: ['inpatient', 7] })).toEqual({ modules: ['doctor'], canConfigure: false, services: ['inpatient'] })
    expect(hospitalAccessFrom(null)).toBeUndefined()
    expect(hospitalAccessFrom({ can_configure: true })).toBeUndefined()
  })
})

describe('triage and imaging inputs', () => {
  it('maps Triage\'s form to the vitals the database takes, trimmed, with no nurse name', () => {
    expect(triageVitals({ temp: ' 37.2 ', complaint: 'Headache', nurseName: 'typed' })).toEqual({
      weight: '', height: '', bp: '', pulse: '', temperature: '37.2', rr: '', spo2: '', blood_sugar: '', chief_complaint: 'Headache', allergies: '',
    })
  })
  it('accepts only https report links and never renders another scheme', () => {
    expect(reportUrlProblem('')).toBe('')
    expect(reportUrlProblem('https://pacs.example/1')).toBe('')
    expect(reportUrlProblem('javascript:alert(1)')).toMatch(/https/)
    expect(reportUrlProblem('http://x')).toMatch(/https/)
    expect(safeReportHref(' https://pacs.example/1 ')).toBe('https://pacs.example/1')
    expect(safeReportHref('javascript:alert(1)')).toBe('')
    expect(safeReportHref('JaVaScRiPt:alert(1)')).toBe('')
  })
})

describe('departmentOptions', () => {
  it('uses the configured units with their ids when there are any, else the built-in names', () => {
    expect(departmentOptions([], ['General OPD'])).toEqual({ configured: false, options: ['General OPD'] })
    expect(departmentOptions([{ id: 'u1', name: 'Medicine', kind: 'department' }, { id: 'u2', name: 'Front desk', kind: 'service_point' }], ['General OPD']))
      .toEqual({ configured: true, options: [{ value: 'u1', label: 'Medicine' }, { value: 'u2', label: 'Front desk (service point)' }] })
  })
})

describe('hospitalErrorMessage (Phase 1 messages)', () => {
  it('shows the new database messages as they are and maps refusals and duplicates to plain words', () => {
    const e = (m) => ({ message: 'Supabase error (400): ' + m })
    expect(hospitalErrorMessage(e('This patient is not waiting for triage (at doctor).'), 'x')).toBe('This patient is not waiting for triage (at doctor).')
    expect(hospitalErrorMessage(e('A bed must be placed in a ward or a room.'), 'x')).toBe('A bed must be placed in a ward or a room.')
    expect(hospitalErrorMessage(e('new row violates row-level security policy for table "hospital_units"'), 'x')).toMatch(/do not have permission/)
    expect(hospitalErrorMessage(e('duplicate key value violates unique constraint "hospital_units_sibling_name_key"'), 'x')).toMatch(/already one with that name/)
    expect(hospitalErrorMessage(e('relation "x" does not exist'), 'fallback')).toBe('fallback')
  })
})

describe('Hospital Setup rules', () => {
  const units = [
    { id: 'm', parent_id: null, kind: 'department', name: 'Medicine', active: true },
    { id: 'w', parent_id: 'm', kind: 'ward', name: 'Ward A', active: true },
    { id: 'b', parent_id: 'w', kind: 'bed', name: 'Bed 1', active: true },
    { id: 'c', parent_id: null, kind: 'department', name: 'Cardiology', active: false },
  ]
  it('a service without a row is on', () => {
    expect(serviceStates([{ service: 'laboratory', enabled: false }, { service: 'unknown', enabled: false }]))
      .toEqual({ outpatient: true, pharmacy: true, laboratory: false, radiology: true })
  })
  it('mirrors the database\'s unit rules', () => {
    expect(unitProblem({ kind: 'bed', name: 'B2', parentId: '' }, units)).toMatch(/ward or a room/)
    expect(unitProblem({ kind: 'bed', name: 'B2', parentId: 'm' }, units)).toMatch(/ward or a room/)
    expect(unitProblem({ kind: 'room', name: 'R', parentId: 'b' }, units)).toMatch(/inside a bed/)
    expect(unitProblem({ kind: 'ward', name: ' ward a ', parentId: 'm' }, units)).toMatch(/already one/)
    expect(unitProblem({ kind: 'ward', name: '', parentId: '' }, units)).toMatch(/name/)
    expect(unitProblem({ kind: 'bed', name: 'Bed 2', parentId: 'w' }, units)).toBe('')
    expect(parentChoices('bed', units).map((u) => u.id)).toEqual(['w'])
    expect(parentChoices('ward', units).map((u) => u.id)).toEqual(['m', 'w'])
  })
  it('lays units out as a tree with paths; only active assignable kinds can take staff', () => {
    expect(unitTree(units).map((u) => [u.name, u.depth])).toEqual([['Cardiology', 0], ['Medicine', 0], ['Ward A', 1], ['Bed 1', 2]])
    expect(unitPath('b', units)).toBe('Medicine › Ward A › Bed 1')
    expect(assignableUnits(units).map((u) => u.id)).toEqual(['m', 'w'])
  })
  it('describes an audit event without clinical content', () => {
    expect(auditEventText({ event: 'config_change', subject_type: 'hospital_units', detail: { op: 'update', changed: ['name', 'active'] } }))
      .toEqual({ what: 'Setup changed', subject: 'a department, ward or bed', extra: 'update · changed name, active' })
    expect(auditEventText({ event: 'permission_change', subject_type: 'staff', detail: { op: 'update', role: 'Doctor', previous_role: 'Nurse' } }).extra)
      .toBe('update · role Doctor (was Nurse)')
    expect(auditEventText({ event: 'view', subject_type: 'encounter', detail: {} })).toEqual({ what: 'Viewed a record', subject: 'a visit', extra: '' })
  })
})

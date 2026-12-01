// @vitest-environment node
// Hospital Model Phase 1 (docs/architecture/Hospital-Phase-1-Foundation.md): the hospital modules stay inside the
// Hospital Model, the navigation follows the database's own answer, and the role presets agree with the database.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { getNavItems, getModulesForType, rolesForType, ROLES, HOSPITAL_SCOPED, MODULES } from '../permissions'

const ids = (items) => items.map(([id]) => id)
const ALL_TYPES = ['skincare', 'pharmacy', 'dental', 'optical', 'wellness', 'hospital', 'manufacturer_importer', 'wholesale', 'clinic',
  'laboratory', 'aesthetic', 'spa', 'cosmetics', 'haircare', 'other']

describe('business-model boundary of the hospital modules', () => {
  it('only hospitals get the clinical modules and Hospital Setup; laboratories only the lab bench', () => {
    for (const type of ALL_TYPES) {
      const mods = ids(getModulesForType(type)).filter((id) => HOSPITAL_SCOPED.has(id))
      if (type === 'hospital') expect(mods.sort()).toEqual([...HOSPITAL_SCOPED].sort())
      else if (type === 'laboratory') expect(mods).toEqual(['lab'])
      else expect(mods, type).toEqual([])
    }
  })

  it('an Owner of a clinic or pharmacy is never offered a hospital screen, even with every role key granted', () => {
    const custom = { Everything: { nav: Object.keys(MODULES) } }
    for (const type of ['clinic', 'pharmacy', 'dental', 'other']) {
      expect(ids(getNavItems('Owner', type)).filter((id) => HOSPITAL_SCOPED.has(id))).toEqual([])
      expect(ids(getNavItems('Everything', type, custom)).filter((id) => HOSPITAL_SCOPED.has(id))).toEqual([])
    }
  })
})

describe('navigation follows the database (hospital_my_access)', () => {
  it('without the database answer, the role registry decides (unchanged behaviour)', () => {
    expect(ids(getNavItems('Owner', 'hospital'))).toEqual(expect.arrayContaining(['reception', 'lab', 'imaging', 'hospital-setup']))
  })

  it('a service the facility switched off disappears for the Owner too', () => {
    const nav = ids(getNavItems('Owner', 'hospital', {}, { hospitalAccess: { modules: ['reception', 'triage', 'doctor', 'rx_inbox', 'imaging'], canConfigure: true } }))
    expect(nav).not.toContain('lab')
    expect(nav).toContain('imaging')
    expect(nav).toContain('hospital-setup')
    // Non-hospital modules are untouched by the hospital answer.
    expect(nav).toContain('pos')
  })

  it('a module the database refuses is hidden even if the role grants it; nothing the role lacks is added', () => {
    expect(ids(getNavItems('Doctor', 'hospital', {}, { hospitalAccess: { modules: [], canConfigure: false } }))).not.toContain('doctor')
    expect(ids(getNavItems('Nurse', 'hospital', {}, { hospitalAccess: { modules: ['triage', 'doctor'], canConfigure: true } })))
      .not.toContain('doctor')
    expect(ids(getNavItems('Nurse', 'hospital', {}, { hospitalAccess: { modules: ['triage', 'doctor'], canConfigure: true } })))
      .not.toContain('hospital-setup')
  })

  it('Hospital Setup follows can_configure', () => {
    expect(ids(getNavItems('Hospital Administrator', 'hospital', {}, { hospitalAccess: { modules: [], canConfigure: true } }))).toContain('hospital-setup')
    expect(ids(getNavItems('Hospital Administrator', 'hospital', {}, { hospitalAccess: { modules: [], canConfigure: false } }))).not.toContain('hospital-setup')
  })
})

describe('hospital roles', () => {
  it('every role offered to a hospital has a preset, and only the right one sees each clinical screen', () => {
    for (const role of rolesForType('hospital')) expect(ROLES[role], role).toBeDefined()
    expect(ids(getNavItems('Radiographer', 'hospital'))).toEqual(expect.arrayContaining(['imaging']))
    expect(ids(getNavItems('Radiographer', 'hospital'))).not.toContain('doctor')
    const admin = ids(getNavItems('Hospital Administrator', 'hospital'))
    expect(admin).toContain('hospital-setup')
    for (const clinical of ['reception', 'triage', 'doctor', 'rx_inbox', 'lab', 'imaging', 'clients']) expect(admin).not.toContain(clinical)
    expect(ROLES['Hospital Administrator'].canManageStaff).toBe(false)
  })

  it('the presets agree with the database (hospital_role_nav in carehub_20270208)', () => {
    const sql = readFileSync(fileURLToPath(new URL('../../../../../supabase/migrations/carehub_20270208_hospital_foundation.sql', import.meta.url)), 'utf8')
    const body = sql.match(/FUNCTION public\.hospital_role_nav[\s\S]*?\$\$;/)[0]
    const sqlMap = Object.fromEntries([...body.matchAll(/WHEN '([^']+)'\s+THEN ARRAY\[([^\]]*)\]/g)]
      .map(([, role, list]) => [role, [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort()]))
    const jsMap = Object.fromEntries(Object.entries(ROLES)
      .filter(([role]) => role !== 'Owner')
      .map(([role, p]) => [role, p.nav.filter((id) => HOSPITAL_SCOPED.has(id)).sort()])
      .filter(([, mods]) => mods.length > 0))
    expect(sqlMap).toEqual(jsMap)
  })
})

describe('Patient Records (patient and encounter foundation)', () => {
  it('is offered at hospitals to anyone with a clinical module, follows the database when it answers, and is never role-granted', () => {
    expect(ids(getNavItems('Owner', 'hospital'))).toContain('patient-records')
    for (const role of ['Receptionist', 'Nurse', 'Doctor', 'Lab Technician', 'Radiographer']) expect(ids(getNavItems(role, 'hospital')), role).toContain('patient-records')
    expect(ids(getNavItems('Cashier', 'hospital'))).not.toContain('patient-records')
    expect(ids(getNavItems('Doctor', 'hospital', {}, { hospitalAccess: { modules: [], canConfigure: false } }))).not.toContain('patient-records')
    expect(ids(getNavItems('Cashier', 'hospital', {}, { hospitalAccess: { modules: ['reception'], canConfigure: false } }))).toContain('patient-records')
    for (const type of ['clinic', 'pharmacy', 'laboratory']) expect(ids(getNavItems('Owner', type)), type).not.toContain('patient-records')
    expect(MODULES['patient-records'].access).toBe('hospital-clinical')
  })
})

describe('extended services (carehub_20270220): shown only where the service is on, to the modules that use it', () => {
  const EXT = ['inpatient', 'procedures', 'referrals', 'chronic-care']
  const nav = (role, access) => ids(getNavItems(role, 'hospital', {}, access ? { hospitalAccess: access } : {})).filter((id) => EXT.includes(id))
  it('hidden without the database answer, and while the services are off (the default)', () => {
    expect(nav('Owner')).toEqual([])
    expect(nav('Owner', { modules: ['reception', 'triage', 'doctor'], canConfigure: true, services: [] })).toEqual([])
  })
  it('each follows its own service and the person\'s modules', () => {
    const on = ['inpatient', 'procedures', 'referrals', 'chronic_care']
    expect(nav('Doctor', { modules: ['doctor'], canConfigure: false, services: on })).toEqual(EXT)
    expect(nav('Receptionist', { modules: ['reception'], canConfigure: false, services: on })).toEqual(EXT)
    expect(nav('Nurse', { modules: ['triage'], canConfigure: false, services: on })).toEqual(['inpatient', 'procedures', 'chronic-care'])
    expect(nav('Lab Technician', { modules: ['lab'], canConfigure: false, services: on })).toEqual([])
    expect(nav('Doctor', { modules: ['doctor'], canConfigure: false, services: ['referrals'] })).toEqual(['referrals'])
  })
  it('never offered outside a hospital, and never granted by a role', () => {
    for (const id of EXT) expect(MODULES[id].access).toBe('hospital-service')
    const custom = { Everything: { nav: Object.keys(MODULES) } }
    expect(ids(getNavItems('Everything', 'clinic', custom)).filter((id) => EXT.includes(id))).toEqual([])
  })
})

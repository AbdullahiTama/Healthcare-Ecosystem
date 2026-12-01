// Report template services (carehub_20270217): scope keys, the starting layout, block editing, the logo rule, version
// groups and the four-eyes rule, and uploads. docs/architecture/Hospital-Radiology-and-Reports.md
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { templateKey, parseTemplateKey, defaultTemplate, newBlock, moveItem, logoProblem, templateGroups, isAuthor, parseTemplateFile, templateFileName, fieldOptions } from './reportTemplates'

const U = '0f0f0f0f-0000-4000-8000-000000000001'
const FIELDS = [{ key: 'patient.full_name', label: 'Patient name', kind: 'value' }, { key: 'report.findings', label: 'Findings', kind: 'text' },
  { key: 'result.test', label: 'Test', kind: 'column' }]

describe('report template services', () => {
  it('names the scope of a template: the report type, optionally one department', () => {
    expect(templateKey('radiology')).toBe('report.radiology')
    expect(templateKey('laboratory', U)).toBe(`report.laboratory.unit.${U}`)
    expect(parseTemplateKey(`report.laboratory.unit.${U}`)).toEqual({ type: 'laboratory', unitId: U })
    expect(parseTemplateKey('report.radiology')).toEqual({ type: 'radiology', unitId: null })
    expect(parseTemplateKey('report.billing')).toBeNull()
  })

  it('starts from a layout that already has the content every report must show', () => {
    const r = defaultTemplate('radiology')
    const used = (d, t) => d.blocks.filter((b) => b.type === t).flatMap((b) => (b.fields || []).map((f) => f.field).concat(b.field || []))
    expect(r.report_type).toBe('radiology')
    expect(used(r, 'fields')).toEqual(expect.arrayContaining(['patient.full_name', 'patient.patient_id']))
    expect(used(r, 'text')).toEqual(expect.arrayContaining(['report.findings', 'report.impression']))
    expect(used(r, 'signatures')).toEqual(expect.arrayContaining(['report.verified_by', 'report.released_at']))
    const l = defaultTemplate('laboratory')
    expect(l.blocks.find((b) => b.type === 'results_table').columns.map((c) => c.field)).toEqual(expect.arrayContaining(['result.test', 'result.value']))
    expect(used(l, 'signatures')).toEqual(expect.arrayContaining(['report.validated_by', 'report.released_at']))
  })

  it('adds and moves blocks with approved fields only', () => {
    expect(fieldOptions(FIELDS, 'text')).toEqual([{ value: 'report.findings', label: 'Findings' }])
    expect(newBlock('text', FIELDS)).toEqual({ type: 'text', field: 'report.findings' })
    expect(newBlock('fields', FIELDS).fields).toEqual([{ field: 'patient.full_name' }])
    expect(newBlock('static', FIELDS)).toEqual({ type: 'static', text: '' })
    expect(moveItem(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c'])
    expect(moveItem(['a', 'b', 'c'], 0, -1)).toEqual(['a', 'b', 'c'])
    expect(moveItem(['a', 'b', 'c'], 2, 1)).toEqual(['a', 'b', 'c'])
  })

  it('accepts only a small PNG or JPEG logo', () => {
    expect(logoProblem(null)).toMatch(/Choose an image/)
    expect(logoProblem({ type: 'image/svg+xml', size: 100 })).toMatch(/PNG or JPEG/)
    expect(logoProblem({ type: 'image/png', size: 200 * 1024 })).toMatch(/too large/)
    expect(logoProblem({ type: 'image/jpeg', size: 50 * 1024 })).toBe('')
  })

  it('groups versions by scope and knows who may not approve', () => {
    const rows = [
      { id: 'a', config_key: 'report.radiology', version: 1, status: 'active' },
      { id: 'b', config_key: 'report.radiology', version: 2, status: 'in_review', mine: true },
      { id: 'c', config_key: `report.radiology.unit.${U}`, version: 1, status: 'draft' },
      { id: 'd', config_key: 'triage_scale', version: 1, status: 'active' },
    ]
    const g = templateGroups(rows)
    expect(g.map((x) => [x.key, x.active?.id || null, x.review?.id || null, x.draft?.id || null])).toEqual([
      ['report.radiology', 'a', 'b', null], [`report.radiology.unit.${U}`, null, null, 'c']])
    expect(isAuthor(rows[1])).toBe(true)
    expect(isAuthor(rows[0])).toBe(false)
  })

  it('reads an uploaded template of the right type, and names downloads', () => {
    expect(parseTemplateFile(JSON.stringify(defaultTemplate('radiology')), 'radiology').title).toBe('Radiology report')
    expect(() => parseTemplateFile('{oops', 'radiology')).toThrow(/not valid JSON/)
    expect(() => parseTemplateFile('[1]', 'radiology')).toThrow(/not a report template/)
    expect(() => parseTemplateFile(JSON.stringify(defaultTemplate('laboratory')), 'radiology')).toThrow(/laboratory template, not a radiology/)
    expect(templateFileName(`report.radiology.unit.${U}`, 3)).toBe(`report.radiology.unit.${U}-v3.json`)
  })
})

// carehub_20270218 seeds every hospital's default templates from a copy of defaultTemplate(); the copy must not drift.
describe('the seeded default templates (carehub_20270218)', () => {
  it('hold exactly the starting layout the designer offers', () => {
    const sql = readFileSync(resolve(__dirname, '../../../../../../supabase/migrations/carehub_20270218_hospital_default_report_templates.sql'), 'utf8')
    const seeded = Object.fromEntries([...sql.matchAll(/\('report\.(laboratory|radiology)', '(\{.*\})'::jsonb\)/g)].map((m) => [m[1], JSON.parse(m[2])]))
    expect(Object.keys(seeded).sort()).toEqual(['laboratory', 'radiology'])
    expect(seeded.laboratory).toEqual(defaultTemplate('laboratory'))
    expect(seeded.radiology).toEqual(defaultTemplate('radiology'))
  })
})

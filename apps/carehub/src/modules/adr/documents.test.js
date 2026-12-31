// The ADR documents (NAFDAC case, combined export, PV analytics): what each says, and that reporter-typed text,
// organisation names and reaction terms stay text in the preview and on paper.
import { describe, it, expect } from 'vitest'
import { adrCaseDocument, adrBulkDocument, adrAnalyticsDocument, BULK_PDF_CAP } from './documents'
import { renderDocumentHtml } from '../../lib/documents/html'

const REPORT = { report_id: 'r1', report_number: 'ADR-2026-000001', module_type: 'community_pharmacy', status: 'submitted', report_source: 'public', reporter_name: 'Dr Ada' }
const AT = new Date('2026-12-14T10:00:00Z')

describe('adrCaseDocument', () => {
  it('names the file after the report number; says what was not recorded instead of leaving gaps', () => {
    const doc = adrCaseDocument({ report: REPORT }, { orgName: 'Corner Chemist' })
    expect(doc.fileName).toBe('adr-2026-000001.pdf')
    expect(doc.brand.name).toBe('Corner Chemist')
    const html = renderDocumentHtml(doc)
    expect(html).toContain('Suspect products: none recorded.')
    expect(html).toContain('Concomitant medications: none recorded.')
    expect(html).toContain('Dr Ada')
    expect(adrCaseDocument({ report: null })).toBeNull()
  })

  it('numbers several products and reactions; one stands alone', () => {
    const doc = adrCaseDocument({ report: REPORT, products: [{ product_brand_name: 'A' }, { product_brand_name: 'B' }], reactions: [{ reaction_description: 'Rash' }] })
    const titles = doc.blocks.map((b) => b.title).filter(Boolean)
    expect(titles).toContain('Suspect product 1')
    expect(titles).toContain('Suspect product 2')
    expect(titles.some((t) => / 1$/.test(t) && !t.startsWith('Suspect'))).toBe(false)
  })
})

describe('adrBulkDocument', () => {
  it('keeps to the cap and says how many more there are', () => {
    const cases = Array.from({ length: 3 }, (_, i) => ({ report: { ...REPORT, report_id: 'r' + i, report_number: 'ADR-2026-00000' + i } }))
    const html = renderDocumentHtml(adrBulkDocument({ cases, cap: 2, orgName: 'Acme', generatedAt: AT }))
    expect(html).toContain('2 of 3 selected')
    expect(html).toContain('1 further case is available')
    expect(BULK_PDF_CAP).toBe(200)
  })
})

describe('adrAnalyticsDocument', () => {
  it('escapes the organisation, the filters, the period and the reaction terms (the old print window did not)', () => {
    const html = renderDocumentHtml(adrAnalyticsDocument({
      figures: { total: 9, serious: 0, outcomes: { '<i>recovered</i>': 4 }, terms: [{ label: '<img src=x onerror=alert(1)>', count: 4 }, { label: 'Rash', suppressed: true }] },
      filtersLabel: '<b>f</b>', periodLabel: '<u>p</u>', orgName: '<script>alert(1)</script>', generatedAt: AT,
    }))
    for (const raw of ['<img src=x', '<script>alert', '<b>f</b>', '<u>p</u>', '<i>recovered']) expect(html).not.toContain(raw)
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html).toContain('suppressed for privacy')
    expect(html).toContain('n = 9')
    expect(html).toMatch(/Serious<\/td><td>0</)
  })

  it('says when there is nothing to show', () => {
    const html = renderDocumentHtml(adrAnalyticsDocument({ figures: { total: 0 }, generatedAt: AT }))
    expect(html).toContain('Outcomes: no data.')
    expect(html).toContain('Most reported reactions: no data.')
  })
})

describe('the fields of NAFDAC’s form in the document', () => {
  it('shows them, with an age never assumed to be in years', () => {
    const html = (report, rest = {}) => renderDocumentHtml(adrCaseDocument({ report: { ...REPORT, ...report }, ...rest }))
    const full = html({ patient_age: 6, patient_age_unit: 'month', reaction_country: 'NG', case_narrative_summary: 'Told in full', additional_comments: 'One more thing' }, {
      products: [{ product_brand_name: 'A', duration_value: 3, duration_unit: 'day', action_taken: 'stopped' }],
      meds: [{ name: 'B', dose: '1', manufacturer: 'Maker', batch_lot_number: 'L9' }],
      reactions: [{ reaction_description: 'Rash', end_date: '2026-02-03' }],
    })
    for (const t of ['6 months', 'Nigeria', 'Told in full', 'One more thing', '3 days', 'Stopped taking the medicine', 'Batch L9', '2026-02-03']) expect(full).toContain(t)
    expect(html({ patient_age: 6 })).toContain('6 (unit not recorded)')
  })
})

import { describe, it, expect } from 'vitest'
import { toBusinessExportRow, toBusinessCsv, toLedgerCsv, BUSINESS_EXPORT_COLUMNS } from '../carefindhubExports.js'

describe('carefindhubExports', () => {
  it('maps business to export row with required columns', () => {
    const r = toBusinessExportRow({ name:'Acme', owner:'John Doe', owner_name:'John Doe', email:'owner@acme.ng', owner_email:'owner@acme.ng', category:'pharmacy', business_type:'pharmacy', state:'Lagos', plan:'growth', status:'active', created_at:'2026-01-15T10:00:00Z' })
    expect(r.business_name).toBe('Acme')
    expect(r.owner_name).toBe('John Doe')
    expect(r.owner_email).toBe('owner@acme.ng')
    expect(r.category).toBe('pharmacy')
    expect(r.state).toBe('Lagos')
    expect(r.plan).toBe('growth')
    expect(r.status).toBe('active')
    expect(r.date_onboarded).toBe('2026-01-15')
  })
  it('produces CSV with header', () => {
    const csv = toBusinessCsv([{ name:'A', owner:'O', email:'e@a', state:'Lagos', category:'pharmacy', plan:'basic', status:'pending', created_at:'2026-02-01T00:00:00Z' }])
    expect(csv.split('\n')[0]).toBe(BUSINESS_EXPORT_COLUMNS.map(c=>c.label).join(','))
    expect(csv).toContain('A')
  })
  it('escapes csv values', () => {
    const csv = toBusinessCsv([{ name:'A, B', owner:'O"Test', email:'e@a', state:'Lagos', category:'pharmacy', plan:'basic', status:'pending', created_at:'2026-02-01T00:00:00Z' }])
    expect(csv).toContain('"A, B"')
    expect(csv).toContain('"O""Test"')
  })
  it('ledger csv balances', () => {
    const lines = [{ date:'2026-01-01', description:'Sale', type:'wallet', amount: 100 }, { date:'2026-01-02', description:'Payout', type:'payout', amount: -30 }]
    const csv = toLedgerCsv({ name:'Test' }, lines)
    expect(csv).toContain('100.00')
    expect(csv).toContain('70.00')
  })
})

describe('safe CSV for admin exports', async () => {
  const { csvCell, toCsv, recordToCsv, fileSlug } = await import('../carefindhubExports.js')

  it('neutralises spreadsheet formulas in typed text', () => {
    expect(csvCell('=HYPERLINK("http://x","click")')).toBe('"\'=HYPERLINK(""http://x"",""click"")"')
    expect(csvCell('+2348012345678')).toBe('+2348012345678')
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)")
    expect(csvCell('-cmd')).toBe("'-cmd")
    expect(csvCell('\tx')).toBe("'\tx")
  })

  it('keeps numbers numeric and empty values empty', () => {
    expect(csvCell(-30)).toBe('-30')
    expect(csvCell('-30.00')).toBe('-30.00')
    expect(csvCell(null)).toBe('')
    expect(csvCell(undefined)).toBe('')
    expect(csvCell(0)).toBe('0')
  })

  it('quotes commas, quotes and line breaks', () => {
    expect(csvCell('a\r\nb')).toBe('"a\r\nb"')
    expect(csvCell('Lagos, Ikeja')).toBe('"Lagos, Ikeja"')
  })

  it('builds a CSV from keys or getters', () => {
    const csv = toCsv([{ label: 'Name', key: 'name' }, { label: 'Area', get: (r) => r.areas.join('; ') }], [{ name: 'Ada', areas: ['Ikeja', 'Yaba'] }])
    expect(csv).toBe('Name,Area\nAda,Ikeja; Yaba')
  })

  it('exports one record as field/value pairs', () => {
    expect(recordToCsv([['Name', 'Ada'], ['Phone', '=1+1']])).toBe("Field,Value\nName,Ada\nPhone,'=1+1")
  })

  it('makes file-name-safe slugs', () => {
    expect(fileSlug('Ada Pharmacy / Lekki!')).toBe('ada-pharmacy-lekki')
    expect(fileSlug('')).toBe('record')
  })
})

describe('ledger statement document', async () => {
  const { ledgerStatementDocument, withRunningBalance } = await import('../carefindhubExports.js')
  const { renderDocumentHtml } = await import('../documents/html.js')
  const lines = [{ date: '2026-01-01', description: 'Sale <b>', type: 'wallet', amount: 100 }, { date: '2026-01-02', description: 'Payout', type: 'payout', amount: -30 }]

  it('keeps the running balance in one place', () => {
    expect(withRunningBalance(lines).map((l) => l.balance)).toEqual([100, 70])
    expect(withRunningBalance(null)).toEqual([])
  })
  it('draws every line with its balance and the closing balance, escaped, with no script', () => {
    const doc = ledgerStatementDocument({ type: 'business', name: 'Acme <Ltd>' }, lines, { generatedAt: '2026-12-14T10:00:00Z' })
    expect(doc.fileName).toBe('statement-acme-ltd-2026-12-14.pdf')
    const html = renderDocumentHtml(doc)
    for (const t of ['Acme &lt;Ltd&gt;', 'Sale &lt;b&gt;', '100.00', '-30.00', 'Closing balance: 70.00']) expect(html).toContain(t)
    expect(html).not.toContain('<script')
  })
  it('says when there are no transactions', () => {
    expect(renderDocumentHtml(ledgerStatementDocument({ type: 'agent', full_name: 'Bola' }, []))).toContain('No transactions.')
  })
})

import { describe, it, expect } from 'vitest'
import { csvCell } from './adminHelpers.js'

describe('csvCell', () => {
  it('quotes values and doubles embedded quotes', () => {
    expect(csvCell('Ada "the" Admin')).toBe('"Ada ""the"" Admin"')
    expect(csvCell(null)).toBe('""')
    expect(csvCell(42)).toBe('"42"')
  })
  it.each(['=HYPERLINK("http://x")', '+1+1', '-2+3', '@SUM(A1)', '\tx'])('opens %s as text, not a formula', (v) => {
    expect(csvCell(v).startsWith(`"'`)).toBe(true)
  })
})

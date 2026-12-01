// Markup and margin (owner review 2026-12-01, item 6).
import { describe, it, expect } from 'vitest'
import { markupPct, marginPct, priceForMarkup, formatPct } from './pricingMath'

describe('markupPct: (selling − cost) ÷ cost × 100', () => {
  it("the owner's example: cost ₦1,350, selling ₦1,800 → 33.33%", () => {
    expect(markupPct(1800, 1350)).toBe(33.33)
  })
  it('other values', () => {
    expect(markupPct(1500, 1000)).toBe(50)
    expect(markupPct(2000, 1000)).toBe(100)
    expect(markupPct(1000, 1000)).toBe(0)
    expect(markupPct(800, 1000)).toBe(-20)
    expect(markupPct(0, 1000)).toBe(-100)
  })
  it('no cost, or no selling price, is not a figure', () => {
    expect(markupPct(1000, null)).toBeNull()
    expect(markupPct(1000, 0)).toBeNull()
    expect(markupPct(1000, '')).toBeNull()
    expect(markupPct(null, 500)).toBeNull()
    expect(markupPct('', 500)).toBeNull()
  })
  it('accepts numbers as text', () => {
    expect(markupPct('1800', '1350')).toBe(33.33)
  })
})

describe('marginPct: (selling − cost) ÷ selling × 100', () => {
  it("the owner's example is 25% margin, not the same as its 33.33% markup", () => {
    expect(marginPct(1800, 1350)).toBe(25)
    expect(marginPct(1800, 1350)).not.toBe(markupPct(1800, 1350))
  })
  it('a loss is negative; no cost or no selling price is not a figure', () => {
    expect(marginPct(1000, 1200)).toBe(-20)
    expect(marginPct(1000, null)).toBeNull()
    expect(marginPct(0, 100)).toBeNull()
  })
})

describe('priceForMarkup', () => {
  it('cost × (1 + markup)', () => {
    expect(priceForMarkup(1350, 33.33)).toBe(1799.96)
    expect(priceForMarkup(1000, 50)).toBe(1500)
    expect(markupPct(priceForMarkup(820, 50), 820)).toBe(50)
  })
})

describe('formatPct', () => {
  it('up to 2 decimals', () => {
    expect(formatPct(33.333)).toBe('33.33%')
    expect(formatPct(40)).toBe('40%')
    expect(formatPct(-20)).toBe('-20%')
    expect(formatPct(null)).toBe('Not set')
  })
})

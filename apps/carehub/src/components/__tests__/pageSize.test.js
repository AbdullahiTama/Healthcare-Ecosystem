// Rows per page for the shared DataTable (owner review 2026-12-01, item 2): the pure rules behind the control.
import { describe, it, expect } from 'vitest'
import { PAGE_SIZE_OPTIONS, ALL_ROWS, MAX_CUSTOM_PAGE_SIZE, parsePageSize, pageWindow, pageAfterResize, pageSizeChoice } from '@care-ecosystem/design-system/components/ui/pageSize'

describe('page size options', () => {
  it('offers 25, 50, 100 and 200', () => {
    expect(PAGE_SIZE_OPTIONS).toEqual([25, 50, 100, 200])
  })
})

describe('parsePageSize (custom rows per page)', () => {
  it('accepts a whole number from 1 to the maximum, with spaces around it', () => {
    expect(parsePageSize('30')).toEqual({ ok: true, value: 30 })
    expect(parsePageSize(' 1 ')).toEqual({ ok: true, value: 1 })
    expect(parsePageSize(String(MAX_CUSTOM_PAGE_SIZE))).toEqual({ ok: true, value: MAX_CUSTOM_PAGE_SIZE })
  })

  it('refuses empty, zero, negative, fractional, exponent and text input instead of rounding it', () => {
    for (const bad of ['', '   ', null, undefined, '0', '-5', '25.5', '1e3', 'abc', '30 rows']) {
      const r = parsePageSize(bad)
      expect(r.ok, String(bad)).toBe(false)
      expect(r.error).toMatch(/\w/)
    }
  })

  it('refuses more than the maximum and points to All', () => {
    const r = parsePageSize(String(MAX_CUSTOM_PAGE_SIZE + 1))
    expect(r.ok).toBe(false)
    expect(r.error).toContain('All')
  })
})

describe('pageWindow', () => {
  it('slices whole pages and a short last page', () => {
    expect(pageWindow(120, 0, 50)).toEqual({ pageCount: 3, page: 0, start: 0, end: 50 })
    expect(pageWindow(120, 2, 50)).toEqual({ pageCount: 3, page: 2, start: 100, end: 120 })
  })

  it('shows the last page for a page that no longer exists', () => {
    expect(pageWindow(60, 5, 25)).toEqual({ pageCount: 3, page: 2, start: 50, end: 60 })
  })

  it('All is one page holding every row', () => {
    expect(pageWindow(5000, 3, ALL_ROWS)).toEqual({ pageCount: 1, page: 0, start: 0, end: 5000 })
  })

  it('an empty list is one empty page', () => {
    expect(pageWindow(0, 0, 25)).toEqual({ pageCount: 1, page: 0, start: 0, end: 0 })
  })
})

describe('pageAfterResize keeps the first row on screen', () => {
  it('row 51 (page 3 at 25) is on page 2 at 50 and on page 1 at 100', () => {
    expect(pageAfterResize(2, 25, 50, 300)).toBe(1)
    expect(pageAfterResize(2, 25, 100, 300)).toBe(0)
  })

  it('going smaller moves to the page that starts with the same row', () => {
    expect(pageAfterResize(1, 100, 25, 300)).toBe(4)
  })

  it('All is always the first (only) page, and leaving All starts at the first page', () => {
    expect(pageAfterResize(4, 25, ALL_ROWS, 300)).toBe(0)
    expect(pageAfterResize(0, ALL_ROWS, 50, 300)).toBe(0)
  })
})

describe('pageSizeChoice', () => {
  it('maps a size to the select value', () => {
    expect(pageSizeChoice(50)).toBe('50')
    expect(pageSizeChoice(ALL_ROWS)).toBe('all')
    expect(pageSizeChoice(30)).toBe('custom')
  })
})

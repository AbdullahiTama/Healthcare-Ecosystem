import { describe, it, expect, vi } from 'vitest'
import { fetchPurchasePage, purchaseListTotal } from './listPaging'

const LIST = Array.from({ length: 1234 }, (_, i) => ({ id: i }))
const server = () => vi.fn(async ({ offset, limit }) => LIST.slice(offset, offset + Math.min(limit, 1000)))

describe('fetchPurchasePage', () => {
  it('reads one page at the chosen size with the right offset', async () => {
    const get = server()
    const r = await fetchPurchasePage(get, { page: 2, size: 50 })
    expect(r.start).toBe(100)
    expect(r.rows.map((x) => x.id)).toEqual(LIST.slice(100, 150).map((x) => x.id))
    expect(get).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledWith({ offset: 100, limit: 50 })
  })

  it('reads a page larger than one request in chunks', async () => {
    const get = server()
    const r = await fetchPurchasePage(get, { page: 0, size: 1200, chunk: 500 })
    expect(r.rows).toHaveLength(1200)
    expect(get.mock.calls.map((c) => c[0])).toEqual([{ offset: 0, limit: 500 }, { offset: 500, limit: 500 }, { offset: 1000, limit: 200 }])
  })

  it('All reads every row, chunk by chunk, until a short chunk', async () => {
    const get = server()
    const r = await fetchPurchasePage(get, { page: 3, size: 'all', chunk: 500 })
    expect(r.start).toBe(0)
    expect(r.rows).toHaveLength(1234)
    expect(get).toHaveBeenCalledTimes(3)
  })

  it('a last page shorter than the size stops without asking again', async () => {
    const get = server()
    const r = await fetchPurchasePage(get, { page: 6, size: 200 })
    expect(r.rows).toHaveLength(34)
    expect(get).toHaveBeenCalledTimes(1)
  })
})

describe('purchaseListTotal', () => {
  it('uses the counted total while pages are full', () => {
    expect(purchaseListTotal({ rows: LIST.slice(0, 50), start: 0, size: 50, counted: 1234 })).toBe(1234)
  })
  it('a short page ends the list, whatever the count says', () => {
    expect(purchaseListTotal({ rows: LIST.slice(0, 34), start: 1200, size: 50, counted: 5000 })).toBe(1234)
  })
  it('All is the rows read', () => {
    expect(purchaseListTotal({ rows: LIST, start: 0, size: 'all', counted: 9 })).toBe(1234)
  })
  it('never less than the rows already seen', () => {
    expect(purchaseListTotal({ rows: LIST.slice(0, 50), start: 100, size: 50, counted: 20 })).toBe(150)
  })
})

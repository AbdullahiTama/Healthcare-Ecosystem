// The requisition document: what it shows, and that supplier, product and note text stays text in the preview and
// the printout (the old print window wrote them into the page as raw HTML).
import { describe, it, expect } from 'vitest'
import { requisitionDocument, requisitionItems, parseQty } from './requisitionDocument'
import { renderDocumentHtml } from '../../lib/documents/html'

const NOW = new Date('2026-12-14T10:00:00Z')
const BRAND = { name: 'Pharm Tama', address: '1 Marina', city: 'Lagos', phone: '0801' }
const REQ = { supplier_name: 'MedSupply', status: 'draft', note: 'urgent', created_at: '2026-12-03T09:00:00Z',
  items: [{ product_name: 'Panadol', quantity: '10', cost: 500, unit: 'pack' }, { product_name: 'Brufen', quantity: '1,200', cost: '', unit: 'tab' }, { product_name: '  ', quantity: '1', cost: 5 }] }

describe('requisitionDocument', () => {
  it('lists the saved lines with quantity, unit cost and total; lines with no cost say Not set and are out of the total', () => {
    const d = requisitionDocument(REQ, BRAND, { now: NOW })
    expect(d.title).toBe('Requisition')
    expect(d.fileName).toBe('requisition-medsupply-2026-12-03.pdf')
    expect(d.brand.name).toBe('Pharm Tama')
    expect(d.subject).toEqual([['Supplier', 'MedSupply'], ['Date', expect.stringContaining('2026')], ['Status', 'Draft']])
    const table = d.blocks.find((b) => b.type === 'table')
    expect(table.rows).toEqual([[1, 'Panadol', '10 pack', '₦500', '₦5,000'], [2, 'Brufen', '1,200 tab', 'Not set', 'Not set']])
    expect(d.blocks).toContainEqual({ type: 'fields', rows: [['Grand total', '₦5,000']] })
    expect(d.blocks.some((b) => b.type === 'text' && /1 item has no unit cost yet/.test(b.text))).toBe(true)
    expect(d.blocks).toContainEqual({ type: 'fields', title: 'Notes', rows: [['Note', 'urgent']] })
  })

  it('a requisition with no items says so; no note, no notes', () => {
    const d = requisitionDocument({ supplier_name: 'X', status: 'sent', items: '[]' }, BRAND, { now: NOW })
    expect(d.blocks.some((b) => b.text === 'This requisition has no items.')).toBe(true)
    expect(d.subject[2]).toEqual(['Status', 'Sent'])
    expect(d.fileName).toBe('requisition-x-2026-12-14.pdf')
    const html = renderDocumentHtml(d)
    expect(html).not.toContain('Notes')
  })

  it('supplier, product and note are text, never markup or script', () => {
    const evil = '<img src=x onerror=alert(1)>'
    const html = renderDocumentHtml(requisitionDocument({ supplier_name: evil, note: '<script>alert(2)</script>', status: 'draft',
      items: [{ product_name: '<b>Panadol</b>', quantity: '1', cost: 1 }] }, BRAND, { now: NOW }))
    expect(html).not.toContain('<img src=x')
    expect(html).not.toContain('<script>alert')
    expect(html).not.toContain('<b>Panadol')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html).toContain('&lt;b&gt;Panadol&lt;/b&gt;')
  })

  it('reads legacy string items, and anything unreadable as no items', () => {
    expect(requisitionItems({ items: '[{"product_name":"A"}]' })).toEqual([{ product_name: 'A' }])
    expect(requisitionItems({ items: 'not json' })).toEqual([])
    expect(requisitionItems({ items: '{"a":1}' })).toEqual([])
    expect(requisitionItems(null)).toEqual([])
    expect(parseQty('1,200')).toBe(1200)
    expect(parseQty('abc')).toBe(0)
  })
})

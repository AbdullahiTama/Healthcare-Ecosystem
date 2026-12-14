// Demand: open records can be edited, and deleted (after a confirmation) by the Owner or a role allowed to delete;
// fulfilled and sent records show a lock instead. The database enforces the same rules
// (carehub_20270305_demand_edit_delete); here the page is driven as a user would.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const repo = vi.hoisted(() => ({
  getOutOfStock: vi.fn(), getCustomerRequests: vi.fn(), getRequisitions: vi.fn(),
  addOutOfStock: vi.fn(), updateOutOfStock: vi.fn(), addCustomerRequest: vi.fn(), updateCustomerRequest: vi.fn(),
  addRequisition: vi.fn(), editRequisition: vi.fn(), updateRequisition: vi.fn(), deleteRecord: vi.fn(),
}))
vi.mock('./repositories', () => ({ demandRepository: repo }))
vi.mock('../../hooks/queries', () => ({ useClients: () => ({ data: [{ id: 'c1', full_name: 'Ada', phone: '0801' }], isLoading: false, isError: false }) }))

import Demand from './Demand.jsx'
import { typeConfirmWord } from '../../test/confirmWord'

const OUT = [
  { id: 'o1', business_id: 'b', product_id: 'p1', product_name: 'Amoxil 500mg', quantity_needed: '20 packs', target_price: 1200, notes: '', status: 'pending', created_at: '2026-12-01' },
  { id: 'o2', business_id: 'b', product_id: 'p1', product_name: 'Septrin', quantity_needed: '5', status: 'fulfilled', created_at: '2026-11-01' },
]
const REQUESTS = [
  { id: 'r1', business_id: 'b', client_id: 'c1', client_name: 'Ada', phone: '0801', product_name: 'Vitamin C', quantity: '1', status: 'open', created_at: '2026-12-02' },
  { id: 'r2', business_id: 'b', client_name: 'Bola', product_name: 'Zinc', status: 'fulfilled', created_at: '2026-11-02' },
]
const REQS = [
  { id: 'q1', business_id: 'b', supplier_name: 'MedSupply', note: 'urgent', status: 'draft', created_at: '2026-12-03', items: [{ product_name: 'Panadol', quantity: '10', cost: 500, unit: 'pack' }] },
  { id: 'q2', business_id: 'b', supplier_name: 'PharmaDirect', status: 'sent', created_at: '2026-11-03', items: [{ product_name: 'Brufen', quantity: '2', cost: null, unit: 'unit' }] },
]

let host, root
// No real PDF or device here: the requisition preview's actions are stand-ins.
const DOC_ACTIONS = { createPdf: vi.fn(async () => new Blob(['%PDF-1.7'], { type: 'application/pdf' })), save: vi.fn(async () => 'saved'), share: vi.fn(async () => 'shared'), print: vi.fn(() => 'opened'), canShare: () => true }
async function render(role = 'Owner', perms = { canDelete: true }) {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root.render(<Demand brand={{ id: 'b', name: 'Pharm' }} role={role} perms={perms} products={[{ id: 'p1', name: 'Amoxil 500mg' }]} documentActions={DOC_ACTIONS} />) })
  await act(async () => {})
}
const all = (sel) => [...document.body.querySelectorAll(sel)]
const button = (label) => all('button').find((b) => b.getAttribute('aria-label') === label || b.textContent.trim() === label)
const click = async (el) => { expect(el).toBeTruthy(); await act(async () => { el.click() }); await act(async () => {}) }
const byLabel = (t) => {
  const label = all('label').find((l) => l.textContent.trim().startsWith(t))
  return label && document.getElementById(label.htmlFor)
}
const setValue = async (el, value) => {
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const text = () => document.body.textContent
const tab = (name) => all('button').find((b) => b.textContent.trim() === name)

beforeEach(() => {
  vi.clearAllMocks()
  repo.getOutOfStock.mockResolvedValue(OUT)
  repo.getCustomerRequests.mockResolvedValue(REQUESTS)
  repo.getRequisitions.mockResolvedValue(REQS)
  repo.updateOutOfStock.mockResolvedValue([{}])
  repo.updateCustomerRequest.mockResolvedValue([{}])
  repo.editRequisition.mockResolvedValue('q1')
  repo.deleteRecord.mockResolvedValue({ deleted: 'x' })
})
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

describe('Demand: edit and delete', () => {
  it('open records offer Edit and Delete; fulfilled ones are locked with the reason', async () => {
    await render()
    expect(button('Edit Amoxil 500mg')).toBeTruthy()
    expect(button('Delete Amoxil 500mg')).toBeTruthy()
    expect(button('Edit Septrin')).toBeUndefined()
    expect(button('Delete Septrin')).toBeUndefined()
    expect(all('[role="img"]').map((e) => e.getAttribute('aria-label'))).toEqual(['Fulfilled: kept as history, so it can no longer be edited or deleted.'])
  })

  it('deleting asks first; cancelling deletes nothing; confirming deletes and reloads', async () => {
    await render()
    await click(button('Delete Amoxil 500mg'))
    expect(text()).toContain('Delete Amoxil 500mg from the out-of-stock book?')
    expect(text()).toContain('This cannot be undone.')
    await click(button('Cancel'))
    expect(repo.deleteRecord).not.toHaveBeenCalled()

    await click(button('Delete Amoxil 500mg'))
    const confirm = all('button').filter((b) => b.textContent.trim() === 'Delete' && !b.getAttribute('aria-label')).pop()
    // A delete cannot be undone, so one tap does nothing until DELETE is typed.
    expect(confirm.disabled).toBe(true)
    await act(async () => typeConfirmWord('DELETE'))
    await click(confirm)
    expect(repo.deleteRecord).toHaveBeenCalledWith('out_of_stock', 'o1')
    expect(repo.getOutOfStock).toHaveBeenCalledTimes(2)
    expect(text()).toContain('Amoxil 500mg removed from the out-of-stock book.')
  })

  it('a role without the delete permission can edit but sees no Delete', async () => {
    await render('Manager', { canDelete: false })
    expect(button('Edit Amoxil 500mg')).toBeTruthy()
    expect(button('Delete Amoxil 500mg')).toBeUndefined()
  })

  it('editing an out-of-stock entry opens the form filled in and saves the changes to that entry', async () => {
    await render()
    await click(button('Edit Amoxil 500mg'))
    expect(text()).toContain('Edit Out-of-Stock Item')
    const qty = byLabel('Quantity Needed')
    expect(qty.value).toBe('20 packs')
    await setValue(qty, '30 packs')
    await click(button('Save Changes'))
    expect(repo.updateOutOfStock).toHaveBeenCalledWith('o1', {
      product_id: 'p1', product_name: 'Amoxil 500mg', quantity_needed: '30 packs', target_price: 1200, supplier_notes: '', notes: '',
    })
    expect(repo.addOutOfStock).not.toHaveBeenCalled()
    expect(text()).toContain('Amoxil 500mg updated.')
  })

  it('editing a customer request saves to that request', async () => {
    await render()
    await click(tab('Customer Requests'))
    expect(button('Edit the request for Zinc')).toBeUndefined()
    await click(button('Edit the request for Vitamin C'))
    expect(text()).toContain('Edit Customer Request')
    await setValue(byLabel('Quantity'), '3 packs')
    await click(button('Save Changes'))
    expect(repo.updateCustomerRequest).toHaveBeenCalledWith('r1', { client_id: 'c1', client_name: 'Ada', phone: '0801', product_name: 'Vitamin C', quantity: '3 packs', notes: '' })
  })

  it('editing a draft requisition replaces it through update_requisition; a sent one is locked', async () => {
    await render()
    await click(tab('Requisitions'))
    expect(button('Edit the requisition to PharmaDirect')).toBeUndefined()
    expect(all('[role="img"]').map((e) => e.getAttribute('aria-label'))).toContain('Sent to the supplier: kept as history, so it can no longer be edited or deleted.')
    await click(button('Edit the requisition to MedSupply'))
    expect(text()).toContain('Edit Requisition')
    await setValue(byLabel('Supplier Name'), 'MedSupply Ltd')
    await click(button('Save Changes'))
    expect(repo.editRequisition).toHaveBeenCalledWith({
      id: 'q1', supplier_name: 'MedSupply Ltd', note: 'urgent', items: [{ product_name: 'Panadol', quantity: '10', cost: 500, unit: 'pack' }],
    })
    expect(repo.addRequisition).not.toHaveBeenCalled()
  })

  it('when the record was fulfilled meanwhile, the refusal is explained and the list refreshed', async () => {
    repo.deleteRecord.mockRejectedValue(new Error('Supabase error (400): DEMAND_LOCKED: this record is fulfilled'))
    await render()
    await click(button('Delete Amoxil 500mg'))
    await act(async () => typeConfirmWord('DELETE'))
    await click(all('button').filter((b) => b.textContent.trim() === 'Delete' && !b.getAttribute('aria-label')).pop())
    expect(text()).toContain('kept as history and cannot be changed or deleted')
    expect(repo.getOutOfStock).toHaveBeenCalledTimes(2)
  })
})

describe('Demand: requisition document (Part D)', () => {
  it('View shows the requisition in full first; nothing is printed or saved until chosen', async () => {
    const open = vi.spyOn(window, 'open')
    await render()
    await click(tab('Requisitions'))
    await click(button('Requisition to MedSupply: view, print, save or share'))
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    const frame = document.body.querySelector('iframe[title^="Preview of Requisition"]')
    expect(frame.getAttribute('sandbox')).toBe('')
    const html = frame.getAttribute('srcdoc')
    for (const t of ['MedSupply', 'Panadol', '10 pack', '₦5,000', 'urgent', 'Pharm']) expect(html).toContain(t)
    expect(open).not.toHaveBeenCalled()
    expect(DOC_ACTIONS.print).not.toHaveBeenCalled()
    expect(DOC_ACTIONS.save).not.toHaveBeenCalled()
    await click(button('Save PDF'))
    expect(DOC_ACTIONS.save).toHaveBeenCalledWith(expect.any(Blob), 'requisition-medsupply-2026-12-03.pdf')
    await click(button('Print'))
    expect(DOC_ACTIONS.print).toHaveBeenCalledWith(html)
    open.mockRestore()
  })

  it('a supplier name typed as markup is shown as text in the preview', async () => {
    repo.getRequisitions.mockResolvedValue([{ ...REQS[0], supplier_name: '<img src=x onerror=alert(1)>' }])
    await render()
    await click(tab('Requisitions'))
    await click(button('Requisition to <img src=x onerror=alert(1)>: view, print, save or share'))
    const html = document.body.querySelector('iframe[title^="Preview of Requisition"]').getAttribute('srcdoc')
    expect(html).not.toContain('<img src=x')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
  })
})

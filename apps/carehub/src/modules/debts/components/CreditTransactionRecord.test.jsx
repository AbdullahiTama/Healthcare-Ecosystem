// A customer's credit transaction opened under their account (owner brief 2026-12-17): the full record, the person
// who collected the products shown apart from the account holder, and Print, Save PDF and Share from the transaction.
// Nothing is shown for a transaction recorded without recipient details; the account and its balances are untouched.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const SIG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const h = vi.hoisted(() => ({ activity: null, sales: [], signature: null, saleError: null }))
vi.mock('../repositories', () => ({
  debtRepository: {},
  accountPaymentRepository: {
    getReceivableAccounts: vi.fn(async () => ({ available: true, rows: [] })),
    getReceivableActivity: vi.fn(async () => h.activity),
    recordAccountPayment: vi.fn(),
  },
}))
vi.mock('../../pos/repositories', () => ({
  paymentRepository: {},
  saleRepository: {
    getByIds: vi.fn(async (_b, ids) => { if (h.saleError) throw h.saleError; return h.sales.filter((s) => ids.includes(s.id)) }),
    getRecipientSignature: vi.fn(async () => { if (h.signature instanceof Error) throw h.signature; return h.signature }),
  },
}))

import ReceivableAccountProfile from './ReceivableAccountProfile'
import { accountPaymentRepository } from '../repositories'
import { saleRepository } from '../../pos/repositories'

const BLOB = new Blob(['%PDF-1.4'], { type: 'application/pdf' })
const brand = { id: 'biz', name: 'Tama Pharmacy', phone: '0803 000 0000' }
const account = { account_key: 'client:c1', client_id: 'c1', name: 'Ibrahim Musa', phone: '0803 111 2222', linked: true, txn_count: 2, open_count: 2, credit_total: 4300, paid_total: 1000, outstanding: 3300 }
let host, root, actions
const settle = async () => { for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 15)) }) }
const doc = () => document.body
const click = async (el) => { await act(async () => { el.click() }); await settle() }
const txnButton = (label) => [...doc().querySelectorAll('ul[aria-label="Transactions"] button')].find((b) => b.textContent.includes(label))
const record = () => doc().querySelector('[data-testid="credit-transaction-record"]')

async function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  actions = { createPdf: vi.fn(async () => BLOB), save: vi.fn(async () => 'downloaded'), share: vi.fn(async () => 'shared'), print: vi.fn(() => 'opened'), canShare: vi.fn(() => true) }
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => {
    root.render(<QueryClientProvider client={qc}><ReceivableAccountProfile brandId='biz' brand={brand} account={account} showToast={vi.fn()} onClose={() => {}} documentActions={actions} /></QueryClientProvider>)
  })
  await settle()
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'info').mockImplementation(() => {})
  h.saleError = null
  h.signature = SIG
  h.activity = {
    transactions: [
      { id: 'd1', kind: 'credit_sale', sale_id: 's1', txn_no: 'TXN-104', date: '2026-12-10T09:30:00', items: [{ name: 'Amoxicillin 500mg', qty: 2, price: 1500, total: 3000 }], subtotal: 3000, discount: 0, refunded: 0, amount: 3000, paid: 1000, balance: 2000, client_id: 'c1', party_name: 'Ibrahim Musa' },
      { id: 'd2', kind: 'credit_sale', sale_id: 's2', txn_no: 'TXN-090', date: '2026-11-02T12:00:00', items: [{ name: 'Paracetamol', qty: 1, price: 500, total: 500 }], subtotal: 500, discount: 0, refunded: 0, amount: 500, paid: 0, balance: 500, client_id: 'c1', party_name: 'Ibrahim Musa' },
      { id: 'd3', kind: 'debt', description: 'Balance carried over', date: '2026-10-01T10:00:00', items: [], amount: 800, paid: 0, balance: 800 },
    ],
    payments: [{ id: 'p1', source: 'sale', debt_id: 'd1', sale_id: 's1', txn_no: 'TXN-104', at: '2026-12-10T09:30:00Z', paid_on: '2026-12-10', amount: 1000, method: 'Cash', staff_name: 'Hauwa', balance_after: 2000, note: 'Deposit' }],
  }
  h.sales = [
    { id: 's1', created_at: '2026-12-10T09:30:00Z', staff_name: 'Hauwa', payment_method: 'Credit', client_name: 'Ibrahim Musa', subtotal: 3000, discount: 0, total: 3000, amount_paid: 1000, balance: 2000, recipient_name: 'Tama Sani', recipient_note: 'Collected for his father', recipient_signed: true },
    // recorded before recipient details existed: nothing to show, nothing assumed
    { id: 's2', created_at: '2026-11-02T12:00:00Z', staff_name: 'Hauwa', payment_method: 'Credit', client_name: 'Ibrahim Musa', subtotal: 500, discount: 0, total: 500, amount_paid: 0, balance: 500, recipient_name: null, recipient_note: null, recipient_signed: false },
  ]
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ''; vi.restoreAllMocks() })

describe('a credit transaction opened under the customer account', () => {
  it('shows when, by whom and how it stands, and who collected the products with their signature', async () => {
    await mount()
    expect(accountPaymentRepository.getReceivableActivity).toHaveBeenCalledWith('biz', 'client:c1')
    expect(saleRepository.getByIds).not.toHaveBeenCalled()   // read only when a transaction is opened
    await click(txnButton('Sale TXN-104'))
    expect(saleRepository.getByIds).toHaveBeenCalledWith('biz', ['s1'])
    expect(saleRepository.getRecipientSignature).toHaveBeenCalledWith('biz', 's1')
    const text = record().textContent
    for (const s of ['Cashier / staff', 'Hauwa', 'Payment method', 'Credit', 'Part paid', '₦3,000', '₦1,000', '₦2,000']) expect(text).toContain(s)
    const r = doc().querySelector('[data-testid="recipient-details"]')
    expect(r.textContent).toContain('Tama Sani')
    expect(r.textContent).toContain('Collected for his father')
    expect(r.textContent).toContain('Ibrahim Musa')       // the account holder, named apart
    expect(r.querySelector('img').getAttribute('src')).toBe(SIG)
    expect(r.querySelector('img').getAttribute('alt')).toMatch(/Signature of Tama Sani/)
    // the account itself is unchanged: its products table and balance are still the account's
    expect(doc().querySelector('table[aria-label="Items of Sale TXN-104"]').textContent).toContain('Amoxicillin 500mg')
  })

  it('Print, save or share opens the whole record and saves it as a PDF of this transaction', async () => {
    await mount()
    await click(txnButton('Sale TXN-104'))
    await click(doc().querySelector('button[aria-label="Print, save or share Sale TXN-104"]'))
    expect(actions.createPdf).toHaveBeenCalledTimes(1)
    const printed = actions.createPdf.mock.calls[0][0]
    expect(printed.title).toBe('Credit transaction')
    expect(printed.brand.name).toBe('Tama Pharmacy')
    expect(printed.blocks.find((b) => b.title === 'Recipient details').rows).toEqual([['Received by', 'Tama Sani'], ['Note', 'Collected for his father']])
    expect(printed.blocks.find((b) => b.type === 'signatures').items[0].image).toBe(SIG)
    expect(printed.blocks.find((b) => b.title === 'Payments').rows).toHaveLength(1)
    await click([...doc().querySelectorAll('button')].find((b) => b.textContent.trim() === 'Save PDF'))
    expect(actions.save).toHaveBeenCalledWith(BLOB, 'credit-transaction-txn-104-2026-12-10.pdf')
    await click([...doc().querySelectorAll('button')].find((b) => b.textContent.trim() === 'Share'))
    expect(actions.share).toHaveBeenCalledWith(BLOB, 'credit-transaction-txn-104-2026-12-10.pdf', 'Credit transaction')
  })

  it('shows no recipient for a sale recorded without one, and never asks for a signature it does not have', async () => {
    await mount()
    await click(txnButton('Sale TXN-090'))
    expect(doc().querySelector('[data-testid="recipient-details"]')).toBeNull()
    expect(record().textContent).toContain('No recipient details were recorded with this sale.')
    expect(saleRepository.getRecipientSignature).not.toHaveBeenCalled()
    await click(doc().querySelector('button[aria-label="Print, save or share Sale TXN-090"]'))
    const printed = actions.createPdf.mock.calls[0][0]
    expect(printed.blocks.some((b) => b.title === 'Recipient details' || b.type === 'signatures')).toBe(false)
  })

  it('a hand-recorded debt has no sale to read, and can still be printed', async () => {
    await mount()
    await click(txnButton('Balance carried over'))
    expect(saleRepository.getByIds).not.toHaveBeenCalled()
    expect(record().textContent).toContain('Unpaid (on credit)')
    expect(record().textContent).not.toContain('No recipient details')
    await click(doc().querySelector('button[aria-label="Print, save or share Balance carried over"]'))
    expect(actions.createPdf.mock.calls[0][0].blocks[0].rows).toContainEqual(['Reference', 'Balance carried over'])
  })

  it('says when the details could not be loaded, and tries again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    h.saleError = new Error('Network error')
    await mount()
    await click(txnButton('Sale TXN-104'))
    expect(doc().textContent).toContain("We couldn't load this transaction's details.")
    h.saleError = null
    await click([...doc().querySelectorAll('button')].find((b) => /try again|retry/i.test(b.textContent)))
    expect(doc().querySelector('[data-testid="recipient-details"]').textContent).toContain('Tama Sani')
  })

  it('keeps the name and note when the signature cannot be read, and offers to try again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    h.signature = new Error('Network error')
    await mount()
    await click(txnButton('Sale TXN-104'))
    const r = doc().querySelector('[data-testid="recipient-details"]')
    expect(r.textContent).toContain('Tama Sani')
    expect(r.querySelector('[role="alert"]')).not.toBeNull()
    expect(r.querySelector('img')).toBeNull()
    h.signature = SIG
    await click([...r.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Try again'))
    expect(doc().querySelector('[data-testid="recipient-details"] img').getAttribute('src')).toBe(SIG)
  })
})

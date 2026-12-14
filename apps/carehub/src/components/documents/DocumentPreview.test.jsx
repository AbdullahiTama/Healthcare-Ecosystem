// The document preview as the person uses it: the whole document first, then Print, Save PDF or Share, nothing
// before they choose; each outcome said in words and recorded once it happened.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import DocumentPreview from './DocumentPreview.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const DOC = {
  title: 'Patient Clinical Report', fileName: 'clinical-report-pt-00012.pdf', brand: { name: 'Pharm' },
  subject: [['Patient', 'Ada Obi']], generatedAt: '2026-12-14T10:00:00Z',
  blocks: [{ type: 'heading', text: 'Allergies' }, { type: 'fields', rows: [['Drug', 'Penicillin']] }],
}
const BLOB = new Blob(['%PDF-1.4'], { type: 'application/pdf' })

let host, root
const all = (sel) => [...document.body.querySelectorAll(sel)]
const button = (text) => all('button').find((b) => b.textContent.trim() === text)
const hasText = (t) => document.body.textContent.includes(t)
const flush = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)) }) }

function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function fakeActions(overrides = {}) {
  return {
    createPdf: vi.fn(async () => BLOB),
    save: vi.fn(async () => 'downloaded'),
    share: vi.fn(async () => 'shared'),
    print: vi.fn(() => 'opened'),
    canShare: vi.fn(() => true),
    ...overrides,
  }
}

async function render(props) {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root.render(<DocumentPreview show onClose={() => {}} document={DOC} {...props} />) })
  await flush()
}

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })
afterEach(async () => {
  await act(async () => { root?.unmount() })
  host?.remove()
  vi.restoreAllMocks()
})

describe('DocumentPreview', () => {
  it('shows the whole document first in a sandboxed frame and does nothing until an action is chosen', async () => {
    const pdf = deferred()
    const actions = fakeActions({ createPdf: vi.fn(() => pdf.promise) })
    await render({ actions })
    const frame = document.body.querySelector('iframe')
    expect(frame.getAttribute('sandbox')).toBe('')
    expect(frame.getAttribute('title')).toBe('Preview of Patient Clinical Report')
    expect(frame.getAttribute('srcdoc')).toContain('Penicillin')
    expect(hasText('Preparing the PDF…')).toBe(true)
    expect(button('Save PDF').disabled).toBe(true)
    expect(button('Share').disabled).toBe(true)
    // Print does not need the PDF.
    expect(button('Print').disabled).toBe(false)
    expect(actions.save).not.toHaveBeenCalled()
    expect(actions.print).not.toHaveBeenCalled()
    expect(actions.share).not.toHaveBeenCalled()
    await act(async () => { pdf.resolve(BLOB) })
    await flush()
    expect(button('Save PDF').disabled).toBe(false)
    expect(button('Share').disabled).toBe(false)
    expect(actions.createPdf).toHaveBeenCalledWith(DOC)
  })

  it('saves the PDF with its file name, says where it went and records the step', async () => {
    const actions = fakeActions()
    const onAction = vi.fn()
    await render({ actions, onAction })
    await act(async () => { button('Save PDF').click() })
    await flush()
    expect(actions.save).toHaveBeenCalledWith(BLOB, 'clinical-report-pt-00012.pdf')
    expect(hasText('The PDF was saved to your downloads.')).toBe(true)
    expect(onAction).toHaveBeenCalledWith('saved')
  })

  it('records nothing when the person cancels, and says the save failed when it did', async () => {
    const onAction = vi.fn()
    const actions = fakeActions({ save: vi.fn(async () => 'cancelled') })
    await render({ actions, onAction })
    await act(async () => { button('Save PDF').click() })
    await flush()
    expect(hasText('Nothing was saved or sent.')).toBe(true)
    actions.save.mockRejectedValueOnce(new Error('disk full'))
    await act(async () => { button('Save PDF').click() })
    await flush()
    expect(hasText('The PDF could not be saved. Try again.')).toBe(true)
    expect(onAction).not.toHaveBeenCalled()
  })

  it('shares the PDF where the device can, and explains when this browser cannot', async () => {
    const onAction = vi.fn()
    const actions = fakeActions()
    await render({ actions, onAction })
    await act(async () => { button('Share').click() })
    await flush()
    expect(actions.share).toHaveBeenCalledWith(BLOB, 'clinical-report-pt-00012.pdf', 'Patient Clinical Report')
    expect(hasText('The PDF was shared.')).toBe(true)
    expect(onAction).toHaveBeenCalledWith('shared')

    await act(async () => { root.unmount() })
    host.remove()
    await render({ actions: fakeActions({ canShare: () => false }) })
    expect(button('Share').disabled).toBe(true)
    expect(button('Share').getAttribute('aria-describedby')).toBe('document-share-note')
    expect(hasText('Sharing files is not available in this browser. Save the PDF, then attach it')).toBe(true)
  })

  it('prints the same document it shows, only when Print is chosen', async () => {
    const onAction = vi.fn()
    const actions = fakeActions()
    await render({ actions, onAction })
    await act(async () => { button('Print').click() })
    await flush()
    expect(actions.print).toHaveBeenCalledWith(document.body.querySelector('iframe').getAttribute('srcdoc'))
    expect(hasText('The print dialog was opened.')).toBe(true)
    expect(onAction).toHaveBeenCalledWith('printed')

    actions.print.mockReturnValueOnce('blocked')
    onAction.mockClear()
    await act(async () => { button('Print').click() })
    await flush()
    expect(hasText('Your browser blocked the print window.')).toBe(true)
    expect(onAction).not.toHaveBeenCalled()
  })

  it('offers to try again when the PDF cannot be made, and still prints', async () => {
    const actions = fakeActions({ createPdf: vi.fn().mockRejectedValueOnce(new Error('font')).mockResolvedValue(BLOB) })
    await render({ actions })
    expect(document.body.querySelector('[role="alert"]').textContent).toContain('The PDF could not be made')
    expect(button('Save PDF').disabled).toBe(true)
    expect(button('Print').disabled).toBe(false)
    await act(async () => { button('Try again').click() })
    await flush()
    expect(actions.createPdf).toHaveBeenCalledTimes(2)
    expect(button('Save PDF').disabled).toBe(false)
  })

  it('never shows a failed audit step as a failed action', async () => {
    const onAction = vi.fn(async () => { throw new Error('offline') })
    await render({ actions: fakeActions(), onAction })
    await act(async () => { button('Save PDF').click() })
    await flush()
    expect(hasText('The PDF was saved to your downloads.')).toBe(true)
    expect(console.error).toHaveBeenCalledWith('Documents: recording the saved step failed:', 'offline')
  })

  describe('a prepared document (its own layout, PDF and printer, as a receipt)', () => {
    const prepared = (over = {}) => ({
      title: 'Receipt', fileName: 'receipt-txn-1.pdf', html: '<!DOCTYPE html><html><body><p>TOTAL ₦1,500</p></body></html>',
      createPdf: vi.fn(async () => BLOB), print: vi.fn(async () => 'printed'), ...over,
    })

    it('shows its own page, makes its own PDF and saves it under its own name', async () => {
      const doc = prepared()
      const actions = fakeActions()
      await render({ document: undefined, prepared: doc, actions })
      const frame = document.body.querySelector('iframe')
      expect(frame.getAttribute('srcdoc')).toBe(doc.html)
      expect(frame.getAttribute('title')).toBe('Preview of Receipt')
      expect(doc.createPdf).toHaveBeenCalledTimes(1)
      expect(actions.createPdf).not.toHaveBeenCalled()
      expect(doc.print).not.toHaveBeenCalled()
      await act(async () => { button('Save PDF').click() })
      await flush()
      expect(actions.save).toHaveBeenCalledWith(BLOB, 'receipt-txn-1.pdf')
    })

    it('prints with its own printer, waiting for it, and records the step once sent', async () => {
      const sent = deferred()
      const doc = prepared({ print: vi.fn(() => sent.promise) })
      const actions = fakeActions()
      const onAction = vi.fn()
      await render({ document: undefined, prepared: doc, actions, onAction })
      await act(async () => { button('Print').click() })
      expect(doc.print).toHaveBeenCalledWith(doc.html)
      expect(actions.print).not.toHaveBeenCalled()
      expect(all('button').find((b) => b.textContent.trim() === 'Printing…').getAttribute('aria-busy')).toBe('true')
      expect(button('Save PDF').disabled).toBe(true)
      await act(async () => { sent.resolve('printed') })
      await flush()
      expect(hasText('Sent to the printer.')).toBe(true)
      expect(onAction).toHaveBeenCalledWith('printed')
    })

    it('says when it could not print, and records nothing', async () => {
      const doc = prepared({ print: vi.fn(async () => { throw new Error('usb') }) })
      const onAction = vi.fn()
      await render({ document: undefined, prepared: doc, actions: fakeActions(), onAction })
      await act(async () => { button('Print').click() })
      await flush()
      expect(hasText('The document could not be printed. Try again.')).toBe(true)
      expect(onAction).not.toHaveBeenCalled()
      expect(button('Print').disabled).toBe(false)
    })
  })
})

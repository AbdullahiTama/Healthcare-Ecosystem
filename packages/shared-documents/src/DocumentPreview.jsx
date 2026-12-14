import { useEffect, useMemo, useRef, useState } from 'react'
import { Download, Printer, Share2 } from 'lucide-react'
import { theme } from '@care-ecosystem/design-system'
import { Modal, Button } from '@care-ecosystem/design-system/components/ui'
import { renderDocumentHtml } from './html.js'
import { createDocumentPdf } from './pdf.js'
import { canShareFiles, pdfFile, printHtml, savePdf, sharePdf } from './fileActions.js'

const { gray600, danger, success, border } = theme

const FAILED = {
  save: 'The PDF could not be saved. Try again.',
  share: 'The PDF could not be shared. Try again, or save it and attach it.',
  print: 'The document could not be printed. Try again.',
}

// The apps' primary and secondary buttons (CareHub's TealBtn and GhostBtn are these).
const TealBtn = (props) => <Button variant='primary' size='md' {...props} />
const GhostBtn = (props) => <Button variant='ghost' size='sm' {...props} />

const defaultActions = (product) => ({ createPdf: (doc) => createDocumentPdf(doc, { product }), save: savePdf, share: sharePdf, print: printHtml, canShare: canShareFiles })

// What each outcome means to the person, and which audit step it is (onAction).
const OUTCOMES = {
  saved: ['The PDF was saved to your device.', 'saved'],
  downloaded: ['The PDF was saved to your downloads.', 'saved'],
  shared: ['The PDF was shared.', 'shared'],
  opened: ['The print dialog was opened.', 'printed'],
  printed: ['Sent to the printer.', 'printed'],
  fellback: ['The printer could not be used, so the print dialog was opened instead.', 'printed'],
  cancelled: ['Nothing was saved or sent.', null],
  blocked: ['Your browser blocked the print window. Allow pop-ups for this site and try again.', null],
  unsupported: ['This browser cannot share files. Save the PDF, then attach it in WhatsApp, email or another app.', null],
}

// A printable document shown in full first, then Print, Save PDF or Share, chosen by the person. Nothing prints,
// downloads or shares before that (Platform Development Update, Part D). The PDF is made as the preview opens, so
// Save and Share answer the tap at once.
//   document  the document (lib/documents/model.js), drawn as HTML and PDF here; or
//   prepared  a document already prepared elsewhere (a receipt, with its own layout and printer):
//             { title, fileName, html, createPdf: () => Promise<Blob>, print?: (html) => outcome | Promise<outcome> }
//   onAction  called with 'saved' | 'printed' | 'shared' once that happened (for the audit trail); its failure is
//             logged, never shown as the action failing
//   actions   the PDF and device actions (tests replace them)
//   product   the app showing it ('CareHub', 'CareFind'): the footer and the PDF's creator. Each app binds it once
//             (its components/documents/DocumentPreview.jsx), so no document carries the other app's name.
export default function DocumentPreview({ show, onClose, document: model, prepared, onAction = () => {}, actions, product = '' }) {
  const a = { ...defaultActions(product), ...actions }
  const doc = useMemo(() => prepared || (model ? { title: model.title, fileName: model.fileName, html: renderDocumentHtml(model, { product }), model } : null), [prepared, model, product])
  const html = doc?.html || ''
  const [pdf, setPdf] = useState({ status: 'idle', blob: null })
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState(null)
  const createPdf = useRef(a.createPdf)
  createPdf.current = a.createPdf

  useEffect(() => {
    if (!show || !doc) return undefined
    let live = true
    setPdf({ status: 'building', blob: null })
    Promise.resolve()
      .then(() => (doc.model ? createPdf.current(doc.model) : doc.createPdf()))
      .then((blob) => { if (live) setPdf({ status: 'ready', blob }) })
      .catch((e) => {
        console.error('Documents: the PDF could not be made:', e?.message)
        if (live) setPdf({ status: 'error', blob: null })
      })
    return () => { live = false }
  }, [show, doc, attempt])

  useEffect(() => { if (!show) setMessage(null) }, [show])

  if (!doc) return null
  const fileName = doc.fileName || 'document.pdf'
  const shareable = pdf.status === 'ready' && a.canShare(pdfFile(pdf.blob, fileName))

  function settle(outcome) {
    const [text, step] = OUTCOMES[outcome] || ['Done.', null]
    setMessage({ tone: step ? 'success' : outcome === 'cancelled' ? 'muted' : 'error', text })
    if (step) {
      Promise.resolve().then(() => onAction(step)).catch((e) => console.error('Documents: recording the ' + step + ' step failed:', e?.message))
    }
  }

  async function run(kind, fn) {
    if (busy) return
    setBusy(kind)
    setMessage(null)
    try {
      settle(await fn())
    } catch (e) {
      console.error('Documents: ' + kind + ' failed:', e?.message)
      setMessage({ tone: 'error', text: e?.userMessage || FAILED[kind] })
    } finally {
      setBusy('')
    }
  }

  const print = () => run('print', () => (doc.print || a.print)(html))
  const save = () => run('save', () => a.save(pdf.blob, fileName))
  const share = () => run('share', () => a.share(pdf.blob, fileName, doc.title))

  const pdfNotReady = pdf.status !== 'ready'
  const btn = { flex: '1 1 140px', padding: '12px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }
  const footer = (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}>
      <div role='group' aria-label='What to do with this document' style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <GhostBtn onClick={print} disabled={Boolean(busy)} aria-busy={busy === 'print' || undefined} style={btn}><Printer size={15} aria-hidden='true' /> {busy === 'print' ? 'Printing…' : 'Print'}</GhostBtn>
        <TealBtn onClick={save} disabled={pdfNotReady || Boolean(busy)} aria-busy={busy === 'save' || undefined} style={btn}>
          <Download size={15} aria-hidden='true' /> {busy === 'save' ? 'Saving…' : 'Save PDF'}
        </TealBtn>
        <GhostBtn onClick={share} disabled={pdfNotReady || !shareable || Boolean(busy)} aria-busy={busy === 'share' || undefined}
          aria-describedby={pdf.status === 'ready' && !shareable ? 'document-share-note' : undefined} style={btn}>
          <Share2 size={15} aria-hidden='true' /> {busy === 'share' ? 'Sharing…' : 'Share'}
        </GhostBtn>
      </div>
      {pdf.status === 'building' && <div role='status' style={{ fontSize: 12, color: gray600 }}>Preparing the PDF…</div>}
      {pdf.status === 'error' && (
        <div role='alert' style={{ fontSize: 12, color: danger, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          The PDF could not be made, so it cannot be saved or shared yet. Print still works.
          <GhostBtn onClick={() => setAttempt((n) => n + 1)}>Try again</GhostBtn>
        </div>
      )}
      {pdf.status === 'ready' && !shareable && (
        <div id='document-share-note' style={{ fontSize: 12, color: gray600 }}>
          Sharing files is not available in this browser. Save the PDF, then attach it in WhatsApp, email or another app.
        </div>
      )}
      <div aria-live='polite' style={{ fontSize: 12.5, fontWeight: 600, color: message?.tone === 'error' ? danger : message?.tone === 'success' ? success : gray600, minHeight: message ? undefined : 0 }}>
        {message?.text || ''}
      </div>
    </div>
  )

  return (
    <Modal show={show} onClose={onClose} title={doc.title} wide footer={footer}>
      <iframe title={'Preview of ' + doc.title} srcDoc={html} sandbox=''
        style={{ width: '100%', height: 'min(68vh, 900px)', border: `1px solid ${border}`, borderRadius: 8, background: 'white', display: 'block' }} />
    </Modal>
  )
}

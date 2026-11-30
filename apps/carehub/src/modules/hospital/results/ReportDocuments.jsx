import { useEffect, useRef, useState } from 'react'
import { FileText, Printer, X } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Card, GhostBtn, TealBtn, Pill, Loading, ErrorState } from '../../../components/ui'
import { hospitalErrorMessage } from '../services'
import { shortTime } from '../services/radiology'
import { useLoad, muted } from '../nursing/shared'

// Issued report documents (carehub_20270217): the list for an examination, a lab request, a visit or a patient, and
// the viewer. A document is shown and printed exactly as it was issued: its stored HTML, never rebuilt from the
// template or the data. The HTML is shown in a sandboxed frame without scripts (and carries its own content security
// policy); printing first records the print (the first is a "print", later ones a "reprint") and then prints that
// same document. "Save as PDF" is the browser's print destination. docs/architecture/Hospital-Radiology-and-Reports.md

const { navy, border } = theme
const TYPE_LABEL = { radiology: 'Radiology report', laboratory: 'Laboratory report' }

/**
 * The documents (rows from hospital_issued_reports or a detail's `documents`), each viewable and printable.
 * canIssue / onIssue: offer "Issue report" for released results that have no current document.
 */
export function ReportDocuments({ docs = [], repository, toast, canIssue = false, onIssue = null, title = 'Report documents', emptyText = '' }) {
  const [openId, setOpenId] = useState(null)
  const [busy, setBusy] = useState(false)
  async function issue() {
    setBusy(true)
    try { await onIssue(); toast('Report issued.') } catch (e) {
      console.error('[Reports] issue failed', e)
      toast(hospitalErrorMessage(e, 'Could not issue the report. Nothing was changed; please try again.'), { type: 'error' })
    }
    setBusy(false)
  }
  return (
    <Card style={{ padding: '12px 16px', display: 'grid', gap: 8 }} aria-busy={busy}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <div style={{ fontWeight: 800, color: navy }}>{title}</div>
        {canIssue && onIssue && <TealBtn onClick={issue} disabled={busy}>{busy ? 'Issuing…' : 'Issue report'}</TealBtn>}
      </div>
      {docs.length === 0 && <div style={muted}>{emptyText || 'No report document has been issued yet. One is issued when results are released and the hospital has an active report template.'}</div>}
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 6 }}>
        {docs.map((d) => (
          <li key={d.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center', borderTop: `1px solid ${border}`, paddingTop: 6 }}>
            <div style={{ fontSize: 13, color: navy }}>
              <FileText size={14} aria-hidden='true' style={{ verticalAlign: 'middle' }} /> <strong>{d.report_no}</strong> · {d.title || TYPE_LABEL[d.report_type] || 'Report'}
              <div style={muted}>Issued {shortTime(d.issued_at)}{d.reg_no ? ` · visit ${d.reg_no}` : ''} · template version {d.template_version}</div>
            </div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              {d.superseded && <Pill label='Superseded' type='gray' />}
              <GhostBtn onClick={() => setOpenId(openId === d.id ? null : d.id)} aria-expanded={openId === d.id} aria-label={`View report ${d.report_no}`}>
                {openId === d.id ? 'Close' : 'View'}
              </GhostBtn>
            </div>
          </li>
        ))}
      </ul>
      {openId && <ReportViewer reportId={openId} repository={repository} toast={toast} onClose={() => setOpenId(null)} />}
    </Card>
  )
}

/** One issued document, as issued: the stored HTML in a sandboxed frame, with print (recorded first). */
export function ReportViewer({ reportId, repository, toast, onClose }) {
  const load = useLoad(() => repository.issuedReport(reportId), reportId, { label: 'Reports' })
  const frame = useRef(null)
  const heading = useRef(null)
  const [printing, setPrinting] = useState(false)
  useEffect(() => { if (load.status === 'ready') heading.current?.focus() }, [load.status])
  if (load.status === 'loading') return <Loading />
  if (load.status === 'error') return <ErrorState message={load.error} onRetry={load.reload} />
  const r = load.data || {}

  async function print() {
    setPrinting(true)
    try {
      const out = await repository.printReport(reportId)
      // The stored document is printed; the record of the print came first. (Both come from the same stored row.)
      const win = frame.current?.contentWindow
      if (win && typeof win.print === 'function') { win.focus(); win.print() }
      toast(out?.event === 'reprint' ? `Reprint ${out.print_no} recorded: the report prints exactly as issued.` : 'Print recorded.')
    } catch (e) {
      console.error('[Reports] print failed', e)
      toast(hospitalErrorMessage(e, 'Could not record the print, so nothing was printed. Please try again.'), { type: 'error' })
    }
    setPrinting(false)
  }

  return (
    <section aria-labelledby={`report-${reportId}-title`} style={{ display: 'grid', gap: 8, marginTop: 6 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <div>
          <h3 id={`report-${reportId}-title`} ref={heading} tabIndex={-1} style={{ margin: 0, fontSize: 15, color: navy }}>{r.title || TYPE_LABEL[r.report_type]} {r.report_no}</h3>
          <div style={muted}>
            Issued {shortTime(r.issued_at)} by {r.issued_by_name || 'CareHub'} · template version {r.template_version}
            {r.author_name ? ` · reported by ${r.author_name}` : ''}{r.verifier_name ? ` · ${r.report_type === 'laboratory' ? 'validated' : 'verified'} by ${r.verifier_name}` : ''}
          </div>
          <div style={muted}>Content fingerprint {String(r.content_hash || '').slice(0, 16)}… (unchanged since issue)</div>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <TealBtn onClick={print} disabled={printing} aria-label={`Print or save as PDF report ${r.report_no}`}><Printer size={14} aria-hidden='true' /> {printing ? 'Preparing…' : 'Print / Save as PDF'}</TealBtn>
          <GhostBtn onClick={onClose} aria-label='Close the report'><X size={14} aria-hidden='true' /></GhostBtn>
        </div>
      </div>
      {r.superseded_by && <div role='note' style={{ ...muted, color: theme.amber || '#b45309' }}>A newer version of this report was issued after the result was amended. This one is kept as it was issued.</div>}
      <div style={muted}>To save a PDF, choose “Save as PDF” as the printer.</div>
      <iframe ref={frame} title={`Report ${r.report_no}`} sandbox='allow-same-origin allow-modals' srcDoc={r.html || ''}
        style={{ width: '100%', height: '70vh', minHeight: 360, border: `1px solid ${border}`, borderRadius: theme.radius.md, background: 'white' }} />
    </section>
  )
}

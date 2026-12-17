import { useCallback, useEffect, useMemo, useState } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { ArrowLeft, FileDown, Receipt as ReceiptIcon } from 'lucide-react'
import { useAuth } from '../providers/AuthProvider'
import { useSettings } from '../hooks/queries'
import { saleRepository } from '../modules/pos/repositories'
import { receiptContent, saleToReceipt } from '../modules/pos/receiptPrint'
import ReceiptPreview from '../modules/pos/ReceiptPreview'
import { Loading, Empty, ErrorState } from '../components/ui'

const GRAY = '#5B6B63'
const line = <div style={{ borderTop: '1px dashed #999', margin: '8px 0' }} />

// One row of the receipt, as receiptContent describes it (the printed receipt draws the same rows).
function Row({ row }) {
  const bold = row.bold === 'row'
  return (
    <>
      <div style={{ color: bold ? undefined : GRAY, fontWeight: bold ? 800 : undefined, fontSize: row.big ? 15 : undefined }}>{row.label}</div>
      <div style={{ textAlign: 'right', fontWeight: bold || row.bold === 'value' ? 800 : undefined, fontSize: row.big ? 15 : undefined }}>{row.value}</div>
    </>
  )
}
const rows = (list) => (
  <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '3px 6px', fontSize: 13 }}>
    {list.map((r, i) => <Row key={i} row={r} />)}
  </div>
)

// Read-only receipt lookup reached by scanning the QR printed on a receipt. The QR encodes /receipt/:txn_no; this page
// shows the sale to the signed-in business (tenant-scoped by business_id) so a pharmacist can verify, reprint or
// handle a return without digging through the POS history. The receipt is read as every reprint reads it
// (saleToReceipt) with the business's receipt settings, and "Print, save or share" shows the receipt itself first.
//   receiptActions: DocumentPreview's PDF and device actions (tests replace them)
export default function ReceiptPage({ receiptActions } = {}) {
  const { id } = useParams()
  const { auth } = useAuth()
  const navigate = useNavigate()
  const businessId = auth?.brand?.id
  const { data: settings } = useSettings(businessId)
  const [state, setState] = useState({ loading: true, error: null, sale: null })
  const [attempt, setAttempt] = useState(0)
  const [previewing, setPreviewing] = useState(false)

  const load = useCallback(async (cancelled) => {
    if (!businessId) { setState({ loading: false, error: 'auth', sale: null }); return }
    setState({ loading: true, error: null, sale: null })
    try {
      const sale = await saleRepository.getById(businessId, id)
      if (cancelled()) return
      setState({ loading: false, error: sale ? null : 'notfound', sale: sale || null })
    } catch (e) {
      if (cancelled()) return
      console.error('Receipt lookup failed:', e?.message)
      setState({ loading: false, error: 'error', sale: null })
    }
  }, [id, businessId])

  useEffect(() => {
    let cancelled = false
    load(() => cancelled)
    return () => { cancelled = true }
  }, [load, attempt])

  const receipt = useMemo(() => (state.sale ? saleToReceipt(state.sale) : null), [state.sale])
  const c = receipt ? receiptContent({ receipt, business: auth?.brand || {}, settings: settings || {} }) : null

  return (
    <div style={{ minHeight: '100vh', background: '#F7F5EF', fontFamily: 'system-ui, -apple-system, sans-serif', padding: 16 }}>
      <div style={{ maxWidth: 480, margin: '0 auto' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
          <button onClick={() => navigate(-1)} aria-label='Go back'
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: 'none', border: 'none', color: '#0E6F5A', cursor: 'pointer', fontWeight: 700, fontSize: 13, minHeight: 44 }}>
            <ArrowLeft size={16} aria-hidden='true' /> Back
          </button>
          {receipt && (
            <button onClick={() => setPreviewing(true)}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: '#0E6F5A', color: 'white', border: 'none', borderRadius: 10, padding: '8px 14px', fontWeight: 700, fontSize: 13, cursor: 'pointer', minHeight: 44 }}>
              <FileDown size={15} aria-hidden='true' /> Print, save or share
            </button>
          )}
        </div>

        {state.loading && <Loading text='Loading receipt…' />}
        {state.error === 'auth' && <Empty icon={<ReceiptIcon size={40} strokeWidth={1.5} />} title='Sign in to view this receipt' />}
        {state.error === 'notfound' && (
          <Empty icon={<ReceiptIcon size={40} strokeWidth={1.5} />} title='Receipt not found' description='This receipt may belong to another business or no longer exists.' />
        )}
        {state.error === 'error' && <ErrorState message='The receipt could not be loaded. Check your connection and try again.' onRetry={() => setAttempt((n) => n + 1)} />}

        {c && (
          <section aria-label={'Receipt ' + receipt.id} style={{ background: 'white', borderRadius: 14, border: '1px solid #ECEAE0', padding: 20 }}>
            <div style={{ textAlign: 'center', marginBottom: 12 }}>
              <div style={{ fontWeight: 800, fontSize: 18, color: '#0B4A3E' }}>{c.header.name || 'Receipt'}</div>
              {c.header.lines.filter(Boolean).map((l, i) => <div key={i} style={{ fontSize: 12, color: GRAY }}>{l}</div>)}
            </div>
            {line}
            {rows(c.meta)}
            {line}
            {c.items.map((it, idx) => (
              <div key={idx} style={{ marginBottom: 6 }}>
                <div style={{ wordBreak: 'break-word', overflowWrap: 'anywhere', fontSize: 13 }}>{it.name}</div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '0 6px', marginTop: 1 }}>
                  <div style={{ color: GRAY, fontSize: 12 }}>{it.qtyPrice}</div>
                  <div style={{ textAlign: 'right', fontWeight: 700, fontSize: 13 }}>{it.total}</div>
                </div>
              </div>
            ))}
            {line}
            {rows(c.totals)}
            {line}
            {rows(c.payment)}
            {/* Who collected the products, when recorded (the image of a signature is on the printed receipt). */}
            {c.recipient && (
              <div data-testid='receipt-recipient'>
                {line}
                <div style={{ fontWeight: 800, fontSize: 12, letterSpacing: 1, color: '#0B4A3E', marginBottom: 4 }}>{c.recipient.heading}</div>
                {rows(c.recipient.rows)}
              </div>
            )}
          </section>
        )}
      </div>
      <ReceiptPreview receipt={previewing ? receipt : null} business={auth?.brand} settings={settings} actions={receiptActions} onClose={() => setPreviewing(false)} />
    </div>
  )
}

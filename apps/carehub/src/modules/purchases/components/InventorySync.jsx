import { useState } from 'react'
import { AlertTriangle, RefreshCw, CheckCircle } from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { purchaseRepository } from '../repositories'
import { usePendingInventorySync, invalidateAfterPurchaseStock } from '../hooks'
import { isMissingObject, refusalMessage } from '../../../lib/dbErrors'
import { fmtDate } from '../../../lib/utils'
import { theme } from '../../../styles/theme'
import { GhostBtn, TealBtn, Textarea } from '../../../components/ui'

const { navy, gray500, gray600, gray100, danger, warning, warningBg, success, tealMist, tealDeep } = theme

// Purchases recorded before purchases became one database transaction (carehub_20270406) could be saved while some
// of their lines never reached Inventory. These components show such lines and offer:
//   * Retry inventory sync: the database receives only the missing lines, each under its original key, so a line
//     already in stock is never added twice (sync_purchase_inventory);
//   * Already added by hand: the person followed the old advice ("Add their stock from Inventory"); the lines are
//     recorded as dismissed, with a reason, and stop being offered (dismiss_purchase_inventory_sync).
// The app never retries on its own: only a person can know whether the stock was added by hand meanwhile.

const UPDATE_NEEDED = 'Retrying needs the latest CareHub database update. Until it is applied, open the purchase with Edit and save it: that adds the missing stock.'
const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's')

// The missing lines of one purchase, with the two actions. `lines` are the missing lines
// ([{ line_id, name, qty }]); `onChanged(result)` runs after either action succeeds (result.products holds the
// products as stored now, for the shared catalogue).
export function InventorySyncLines({ purchaseId, lines, canRetry = true, onChanged, showToast }) {
  const queryClient = useQueryClient()
  const [busy, setBusy] = useState(null) // 'retry' | 'dismiss' | null
  const [failed, setFailed] = useState({}) // line_id -> reason, from the last retry
  const [error, setError] = useState('')
  const [dismissing, setDismissing] = useState(false)
  const [reason, setReason] = useState('')
  const [confirmed, setConfirmed] = useState(false)

  async function retry() {
    if (busy) return
    setBusy('retry'); setError('')
    try {
      const r = await purchaseRepository.retryInventorySync(purchaseId)
      const received = r?.received || []
      const fails = r?.failed || []
      setFailed(Object.fromEntries(fails.map(f => [f.line_id, f.reason])))
      console.info('[purchases] inventory sync retried', { purchaseId, received: received.length, failed: fails.length })
      invalidateAfterPurchaseStock(queryClient)
      onChanged?.(r)
      const added = received.filter(x => x.status === 'received').map(x => x.qty + ' × ' + x.name)
      if (fails.length) showToast?.((added.length ? 'Added to Inventory: ' + added.join(', ') + '. ' : '') + 'Not added: ' + fails.map(f => f.name).join(', ') + ' (see why below).', { type: 'warning', duration: 10000 })
      else showToast?.(added.length ? 'Added to Inventory: ' + added.join(', ') + '.' : 'Nothing was missing: this purchase\'s stock is all in Inventory.', { type: 'success' })
    } catch (e) {
      console.error('[purchases] inventory sync retry failed:', purchaseId, e?.message)
      setError(isMissingObject(e) ? UPDATE_NEEDED : refusalMessage(e, 'Could not add the stock. Check your connection and try again: nothing is added twice.'))
    }
    setBusy(null)
  }

  async function dismiss() {
    if (busy) return
    const why = reason.trim()
    if (why.length < 3) { setError('Say how this stock was added (at least 3 characters).'); return }
    if (!confirmed) { setError('Tick the box to confirm this stock is already in Inventory.'); return }
    setBusy('dismiss'); setError('')
    try {
      const r = await purchaseRepository.dismissInventorySync(purchaseId, { lineIds: lines.map(l => l.line_id), reason: why })
      console.info('[purchases] inventory sync dismissed', { purchaseId, lines: (r?.dismissed || []).length })
      invalidateAfterPurchaseStock(queryClient)
      onChanged?.(r)
      showToast?.('Marked as already in Inventory. These lines will not be offered again.', { type: 'success' })
      setDismissing(false)
    } catch (e) {
      console.error('[purchases] inventory sync dismiss failed:', purchaseId, e?.message)
      setError(isMissingObject(e) ? UPDATE_NEEDED : refusalMessage(e, 'Could not save that. Check your connection and try again.'))
    }
    setBusy(null)
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, border: `1px solid ${gray100}`, borderRadius: theme.radius.md, background: 'white' }}>
        {lines.map((l, i) => {
          // The reason from the last retry, else the one the save reported (the previous recording path).
          const why = String(failed[l.line_id] || l.reason || '').trim().replace(/\.+$/, '')
          return (
          <li key={l.line_id} style={{ padding: '8px 12px', borderTop: i ? `1px solid ${gray100}` : 'none', fontSize: 13 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
              <span style={{ color: navy, fontWeight: 600, overflowWrap: 'anywhere' }}>{l.name}</span>
              <span style={{ color: gray600, whiteSpace: 'nowrap' }}>{Number(l.qty) || 0} units not in stock</span>
            </div>
            {why && <div role='alert' style={{ fontSize: 12, color: danger, marginTop: 2 }}>Not added: {why}.</div>}
          </li>
          )
        })}
      </ul>
      {error && <div role='alert' style={{ fontSize: 12.5, color: danger }}>{error}</div>}
      {canRetry ? (
        dismissing ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 10, borderRadius: theme.radius.md, background: 'white', border: `1px solid ${gray100}` }}>
            <Textarea label='How was this stock added?' value={reason} onChange={setReason} rows={2} maxLength={300} required
              placeholder='For example: added by hand in Inventory on 2 December' />
            <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12.5, color: navy, cursor: 'pointer' }}>
              <input type='checkbox' checked={confirmed} onChange={e => setConfirmed(e.target.checked)} style={{ width: 18, height: 18, marginTop: 1, accentColor: tealDeep }} />
              <span>I checked Inventory: this stock is already there, so it must not be added again.</span>
            </label>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <GhostBtn onClick={() => { setDismissing(false); setError('') }} disabled={!!busy}>Cancel</GhostBtn>
              <TealBtn onClick={dismiss} disabled={!!busy} aria-busy={busy === 'dismiss'}>{busy === 'dismiss' ? 'Saving…' : 'Mark as already in Inventory'}</TealBtn>
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <TealBtn onClick={retry} disabled={!!busy} aria-busy={busy === 'retry'} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <RefreshCw size={14} aria-hidden='true' /> {busy === 'retry' ? 'Adding stock…' : 'Retry inventory sync'}
            </TealBtn>
            <GhostBtn onClick={() => { setDismissing(true); setError('') }} disabled={!!busy}>Already added by hand</GhostBtn>
          </div>
        )
      ) : (
        <div style={{ fontSize: 12, color: gray600 }}>Ask the Owner, the person who recorded this purchase, or someone allowed to edit purchases or stock to add it.</div>
      )}
    </div>
  )
}

// On the Purchases page: every purchase whose stock is not all in Inventory, asked for when the page opens. Shows
// nothing while loading, when there are none, or when the database does not offer the check yet.
export function PendingInventorySync({ brandId, onChanged, showToast, onOpenPurchase }) {
  const pending = usePendingInventorySync(brandId)
  const [open, setOpen] = useState(false)
  if (pending.isError) {
    if (!isMissingObject(pending.error)) {
      return (
        <div role='status' style={{ fontSize: 12, color: gray500, marginBottom: 12 }}>
          Could not check whether every purchase&apos;s stock reached Inventory. <button type='button' onClick={() => pending.refetch()} style={{ border: 'none', background: 'none', color: tealDeep, fontWeight: 700, cursor: 'pointer', padding: 0 }}>Check again</button>
        </div>
      )
    }
    return null
  }
  const rows = Array.isArray(pending.data) ? pending.data : []
  if (!rows.length) return null
  const lineCount = rows.reduce((s, r) => s + (Number(r.missing) || 0), 0)
  return (
    <section aria-label='Stock not yet in Inventory' style={{ padding: '12px 16px', marginBottom: 16, borderRadius: theme.radius.md, background: warningBg, border: `1px solid ${warning}` }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <AlertTriangle size={18} color={warning} aria-hidden='true' style={{ flexShrink: 0 }} />
        <div style={{ flex: 1, minWidth: 200 }}>
          <div style={{ fontSize: 13, fontWeight: 800, color: theme.amberText }}>{plural(rows.length, 'purchase')} with stock not yet in Inventory</div>
          <div style={{ fontSize: 12, color: gray600, marginTop: 2 }}>
            {plural(lineCount, 'line')} did not reach Inventory when {rows.length === 1 ? 'it was' : 'they were'} recorded. Retry to add {lineCount === 1 ? 'it' : 'them'} now, or mark {lineCount === 1 ? 'it' : 'them'} as already added if someone added the stock by hand.
          </div>
        </div>
        <GhostBtn onClick={() => setOpen(o => !o)} aria-expanded={open}>{open ? 'Hide' : 'Review'}</GhostBtn>
      </div>
      {open && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14, marginTop: 12 }}>
          {rows.map(r => (
            <div key={r.purchase_id} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', fontSize: 13 }}>
                <button type='button' onClick={() => onOpenPurchase?.(r.purchase_id)}
                  style={{ border: 'none', background: 'none', padding: 0, font: 'inherit', fontWeight: 800, color: navy, cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: 3 }}>
                  {r.supplier_name || 'Supplier'}
                </button>
                <span style={{ color: gray600 }}>Supplied {r.supply_date ? fmtDate(r.supply_date) : fmtDate(r.created_at)}</span>
              </div>
              <InventorySyncLines purchaseId={r.purchase_id} lines={r.lines || []} canRetry={r.can_retry !== false} onChanged={onChanged} showToast={showToast} />
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

// After a purchase is recorded: what reached Inventory, line by line, with batch and expiry.
export function RecordedPurchaseSummary({ result, onView, onClose }) {
  if (!result) return null
  const received = result.received || []
  const units = received.reduce((s, l) => s + (Number(l.qty) || 0), 0)
  return (
    <section aria-label='Purchase recorded' aria-live='polite' style={{ padding: '12px 16px', marginBottom: 16, borderRadius: theme.radius.md, background: tealMist, border: `1px solid ${tealDeep}` }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap' }}>
        <CheckCircle size={18} color={success} aria-hidden='true' style={{ flexShrink: 0, marginTop: 1 }} />
        <div style={{ flex: 1, minWidth: 200 }}>
          <div style={{ fontSize: 13, fontWeight: 800, color: navy }}>
            {result.replayed ? 'This purchase was already recorded' : 'Purchase recorded'}{result.supplier ? ' from ' + result.supplier : ''}: {plural(units, 'unit')} of {plural(received.length, 'line')} added to Inventory
          </div>
          {result.replayed && <div style={{ fontSize: 12, color: gray600, marginTop: 2 }}>The connection dropped after it was saved, so it was not recorded again. Use Edit on the purchase for any change made since.</div>}
          {received.length > 0 && (
            <ul style={{ listStyle: 'none', margin: '8px 0 0', padding: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
              {received.map(l => (
                <li key={l.lineId} style={{ fontSize: 12.5, color: navy }}>
                  <strong>{l.qty} × {l.name}</strong>
                  {l.createdProduct && <span style={{ color: gray600 }}> (new product)</span>}
                  {(l.batch || l.expiry) && <span style={{ color: gray600 }}> · {[l.batch && 'Batch ' + l.batch, l.expiry && 'Expires ' + fmtDate(l.expiry)].filter(Boolean).join(' · ')}</span>}
                </li>
              ))}
            </ul>
          )}
          {(result.notes || []).map((n, i) => <div key={i} style={{ fontSize: 12, color: gray600, marginTop: 4 }}>{n}</div>)}
          {received.some(l => l.batch || l.expiry) && <div style={{ fontSize: 12, color: gray600, marginTop: 4 }}>Batches and expiry dates are in Stock &amp; Batches.</div>}
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          {onView && <GhostBtn onClick={onView}>View purchase</GhostBtn>}
          <GhostBtn onClick={onClose} aria-label='Dismiss purchase summary'>Close</GhostBtn>
        </div>
      </div>
    </section>
  )
}

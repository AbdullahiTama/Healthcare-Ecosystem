import { useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, CheckCircle } from 'lucide-react'
import { Modal, GhostBtn, TealBtn, Inp, ConfirmDialog } from '../../components/ui'
import { Pager } from '@care-ecosystem/design-system/components/ui'
import { theme } from '../../styles/theme'
import { fmt, fmtDate } from '../../lib/utils'
import { formatPct } from '../../lib/pricingMath'
import { intentKey } from '../../lib/intentKey'
import { isMissingObject, refusalMessage } from '../../lib/dbErrors'
import { purchaseRepository } from '../purchases/repositories'
import { pricingRepository } from './repository'
import { SKIP_LABEL, TIER_LABEL, markupError, originLabel } from './markup'

const { navy, gray400, gray500, gray600, gray50, border, danger, dangerBg, warning, warningBg, success, tealDeep, tealMist } = theme
const field = { width: '100%', minHeight: 40, padding: '8px 10px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: 13, color: navy, background: 'white', boxSizing: 'border-box' }
const legend = { padding: 0, marginBottom: 6, fontSize: 12, fontWeight: 700, color: gray600 }
const th = { textAlign: 'left', padding: '8px 10px', fontSize: 11, fontWeight: 800, color: gray500, whiteSpace: 'nowrap', borderBottom: `1px solid ${border}` }
const td = { padding: '8px 10px', fontSize: 12.5, color: gray600, borderBottom: `1px solid ${border}` }
const right = { textAlign: 'right', whiteSpace: 'nowrap' }
const count = (n) => (Number(n) || 0).toLocaleString('en-NG')

function Choice({ name, checked, onChange, title, desc }) {
  return (
    <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', flex: '1 1 200px', padding: '10px 12px', borderRadius: theme.radius.md, border: `1px solid ${checked ? tealDeep : border}`, background: checked ? tealMist : 'white', cursor: 'pointer' }}>
      <input type='radio' name={name} checked={checked} onChange={onChange} style={{ width: 18, height: 18, marginTop: 1, accentColor: tealDeep, flexShrink: 0 }} />
      <span style={{ fontSize: 13, fontWeight: 700, color: navy }}>{title}{desc && <span style={{ display: 'block', fontSize: 12, fontWeight: 400, color: gray500, marginTop: 2 }}>{desc}</span>}</span>
    </label>
  )
}

// Bulk price update (carehub_20270456): choose, preview, confirm, done. The database works out both the preview and the
// update, writes it all or not at all, and refuses it if a cost or price moved since the preview. `purchase` opens it on
// one purchase's products.
export default function BulkPriceUpdateModal({ brand, purchase = null, onClose, onApplied }) {
  const [choice, setChoice] = useState({ tier: 'retail', pct: '', scope: purchase ? 'purchase' : 'all', purchaseId: purchase?.id || '', excludeManual: true })
  const [touched, setTouched] = useState(false)
  const [preview, setPreview] = useState(null)
  const [show, setShow] = useState('update')
  const [page, setPage] = useState(0)
  const [size, setSize] = useState(50)
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)
  // One reference per preview: confirming twice, or again after a lost answer, updates once.
  const requestKey = useRef(null)
  const set = (k, v) => { setChoice((c) => ({ ...c, [k]: v })); setError('') }

  const purchases = useQuery({
    queryKey: ['bulk-price-purchases', brand.id],
    enabled: choice.scope === 'purchase' && !purchase,
    queryFn: () => purchaseRepository.getPage(brand.id, { limit: 50 }),
  })
  const pctError = markupError(choice.pct)
  const needsPurchase = choice.scope === 'purchase' && !choice.purchaseId
  const tierName = TIER_LABEL[choice.tier].toLowerCase()

  const explain = (e) => isMissingObject(e)
    ? 'Bulk price update becomes available once the latest database update is applied. Nothing was changed.'
    : refusalMessage(new Error(String(e?.message || '').replace('PRICES_CHANGED: ', '')), 'Could not complete this. Nothing was changed; please try again.')

  async function runPreview() {
    setTouched(true)
    if (busy || pctError || needsPurchase) return
    setBusy(true); setError('')
    try {
      const p = await pricingRepository.previewBulk(brand.id, choice)
      requestKey.current = intentKey('bulk-price')
      setPreview(p); setPage(0); setShow(p.counts.update > 0 ? 'update' : 'skipped')
    } catch (e) {
      console.error('[pricing] bulk preview failed:', e?.message)
      setError(explain(e))
    }
    setBusy(false)
  }

  async function apply() {
    if (busy) return
    setConfirming(false); setBusy(true); setError('')
    try {
      const r = await pricingRepository.applyBulk(brand.id, choice, { fingerprint: preview.fingerprint, requestKey: requestKey.current })
      console.info('[pricing] bulk update applied', { id: r.id, updated: r.updated, replayed: r.replayed })
      setResult(r)
      onApplied?.(r)
    } catch (e) {
      console.error('[pricing] bulk update failed:', e?.message)
      if (String(e?.message).includes('PRICES_CHANGED')) setPreview(null)
      // An answer lost on the way may still have been applied: the same reference is kept, so pressing again is safe.
      setError(/^Supabase error|^Session/.test(e?.message || '') || isMissingObject(e) ? explain(e) : 'CareHub did not answer. Check your connection and press Update again: the same update is never applied twice.')
    }
    setBusy(false)
  }

  const counts = preview?.counts || {}
  const skipped = (preview?.rows || []).filter((r) => r.status !== 'update')
  const rows = show === 'update' ? (preview?.rows || []).filter((r) => r.status === 'update') : skipped
  const visible = size === 'all' ? rows : rows.slice(page * size, (page + 1) * size)
  const scopeText = choice.scope === 'all' ? 'all products in Inventory' : 'the products of one purchase'

  const footer = result ? <TealBtn onClick={onClose} style={{ flex: 1, padding: 12 }}>Done</TealBtn> : preview ? <>
    <GhostBtn onClick={() => { setPreview(null); setError('') }} disabled={busy} style={{ flex: 1, padding: 12 }}>Back</GhostBtn>
    <TealBtn onClick={() => setConfirming(true)} disabled={busy || !counts.update} aria-busy={busy} style={{ flex: 2, padding: 12 }}>
      {busy ? 'Updating…' : counts.update ? `Update ${count(counts.update)} price${counts.update === 1 ? '' : 's'}` : 'Nothing to update'}
    </TealBtn>
  </> : <>
    <GhostBtn onClick={onClose} style={{ flex: 1, padding: 12 }}>Cancel</GhostBtn>
    <TealBtn onClick={runPreview} disabled={busy} aria-busy={busy} style={{ flex: 2, padding: 12 }}>{busy ? 'Working it out…' : 'Preview'}</TealBtn>
  </>

  return (
    <>
      <Modal show onClose={onClose} title='Bulk price update' size={preview && !result ? 'xl' : 'lg'} preventBackdropClose={busy} footer={footer}>
        {error && (
          <div role='alert' style={{ display: 'flex', gap: 8, padding: '10px 12px', marginBottom: 12, borderRadius: theme.radius.md, background: dangerBg, border: `1px solid ${danger}`, color: danger, fontSize: 13 }}>
            <AlertTriangle size={15} aria-hidden='true' style={{ flexShrink: 0, marginTop: 1 }} /> <span>{error}</span>
          </div>
        )}
        {result ? (
          <div role='status' style={{ display: 'flex', gap: 10, fontSize: 14, color: navy, lineHeight: 1.6 }}>
            <CheckCircle size={20} color={success} aria-hidden='true' style={{ flexShrink: 0, marginTop: 1 }} />
            <span><strong>{count(result.updated)} {tierName} price{result.updated === 1 ? '' : 's'} updated</strong> to cost + {formatPct(choice.pct)}. Each change is in the product's history, with the old price. Your default markups did not change.</span>
          </div>
        ) : !preview ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <fieldset style={{ border: 'none', margin: 0, padding: 0 }}>
              <legend style={legend}>Which price</legend>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <Choice name='tier' checked={choice.tier === 'retail'} onChange={() => set('tier', 'retail')} title='Retail' />
                <Choice name='tier' checked={choice.tier === 'wholesale'} onChange={() => set('tier', 'wholesale')} title='Wholesale' />
              </div>
            </fieldset>
            <Inp label='Markup on cost (%)' type='number' inputMode='decimal' min='0' value={choice.pct} onChange={(v) => set('pct', v)} placeholder='e.g. 40'
              error={touched ? pctError : undefined} helperText='New price = cost + this percentage, rounded up to the next naira' style={{ maxWidth: 320 }} />
            {purchase ? (
              <div style={{ fontSize: 13, color: gray600 }}>Products: the ones in the purchase from <strong style={{ color: navy }}>{purchase.supplier_name || 'this supplier'}</strong> only.</div>
            ) : (
              <fieldset style={{ border: 'none', margin: 0, padding: 0 }}>
                <legend style={legend}>Which products</legend>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  <Choice name='scope' checked={choice.scope === 'all'} onChange={() => set('scope', 'all')} title='All of Inventory' desc='Every product with a cost price' />
                  <Choice name='scope' checked={choice.scope === 'purchase'} onChange={() => set('scope', 'purchase')} title='One purchase' desc='Only the products received in it' />
                </div>
                {choice.scope === 'purchase' && (
                  <div style={{ marginTop: 8 }}>
                    <label htmlFor='bulk-price-purchase' style={{ ...legend, display: 'block' }}>Purchase</label>
                    <select id='bulk-price-purchase' value={choice.purchaseId} onChange={(e) => set('purchaseId', e.target.value)} disabled={purchases.isLoading} aria-invalid={touched && needsPurchase} style={field}>
                      <option value=''>{purchases.isLoading ? 'Loading purchases…' : 'Choose a purchase'}</option>
                      {(purchases.data || []).map((p) => <option key={p.id} value={p.id}>{[p.supply_date && fmtDate(p.supply_date), p.supplier_name, String(p.product_name || '').slice(0, 60)].filter(Boolean).join(' · ')}</option>)}
                    </select>
                    {purchases.isError && <div role='alert' style={{ fontSize: 12, color: danger, marginTop: 4 }}>Purchases could not be loaded. <button type='button' onClick={() => purchases.refetch()} style={{ border: 'none', background: 'none', color: tealDeep, fontWeight: 700, cursor: 'pointer', padding: 0 }}>Try again</button></div>}
                    {touched && needsPurchase && <div role='alert' style={{ fontSize: 12, color: danger, marginTop: 4 }}>Choose a purchase</div>}
                  </div>
                )}
              </fieldset>
            )}
            <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 13, color: navy, cursor: 'pointer' }}>
              <input type='checkbox' checked={choice.excludeManual} onChange={(e) => set('excludeManual', e.target.checked)} style={{ width: 18, height: 18, accentColor: tealDeep, flexShrink: 0 }} />
              <span><strong>Exclude manually adjusted prices</strong>
                <span style={{ display: 'block', fontSize: 12, color: gray500, marginTop: 2 }}>Also keeps prices set before CareHub recorded how a price was set. Untick to include them.</span></span>
            </label>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ fontSize: 13, color: gray600 }}><strong style={{ color: navy }}>{TIER_LABEL[choice.tier]} price, cost + {formatPct(preview.pct)}</strong>, for {scopeText}. Nothing has changed yet.</div>
            <dl aria-label='What this update covers' style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 8, margin: 0 }}>
              {[['Products checked', preview.total - (counts.service || 0)], ['Will be updated', counts.update], ['Left out', skipped.length], ['No valid cost', counts.missing_cost],
                ['Set by hand', preview.manual_prices], ...(preview.unknown_prices ? [['Origin not recorded', preview.unknown_prices]] : [])].map(([label, n]) => (
                <div key={label} style={{ padding: '8px 10px', border: `1px solid ${border}`, borderRadius: theme.radius.md }}>
                  <dt style={{ fontSize: 11, color: gray500, fontWeight: 700 }}>{label}</dt>
                  <dd style={{ margin: '2px 0 0', fontSize: 16, fontWeight: 900, color: navy }}>{count(n)}</dd>
                </div>
              ))}
            </dl>
            {!choice.excludeManual && preview.manual_prices + preview.unknown_prices > 0 && (
              <div role='note' style={{ padding: '8px 12px', borderRadius: theme.radius.md, background: warningBg, border: `1px solid ${warning}`, fontSize: 12.5, color: theme.amberText }}>
                Hand-set prices are included and will be replaced. The old prices stay in each product's history.
              </div>
            )}
            <div role='group' aria-label='Products shown' style={{ display: 'flex', gap: 6 }}>
              {[['update', `Will be updated (${count(counts.update)})`], ['skipped', `Left out (${count(skipped.length)})`]].map(([k, label]) => (
                <button key={k} type='button' aria-pressed={show === k} onClick={() => { setShow(k); setPage(0) }}
                  style={{ minHeight: 36, padding: '6px 12px', borderRadius: theme.radius.full, border: `1px solid ${show === k ? tealDeep : border}`, background: show === k ? tealMist : 'white', color: show === k ? tealDeep : gray600, fontWeight: 700, fontSize: 12.5, cursor: 'pointer' }}>{label}</button>
              ))}
            </div>
            {rows.length === 0 ? <div style={{ padding: 16, fontSize: 13, color: gray500 }}>{show === 'update' ? 'No price would change with these choices.' : 'No product is left out.'}</div> : (
              <div style={{ overflowX: 'auto', border: `1px solid ${border}`, borderRadius: theme.radius.md }}>
                <table aria-label='Price preview' style={{ width: '100%', borderCollapse: 'collapse', minWidth: 520 }}>
                  <thead style={{ background: gray50 }}><tr>
                    <th scope='col' style={th}>Product</th><th scope='col' style={{ ...th, ...right }}>Cost price</th><th scope='col' style={{ ...th, ...right }}>Existing price</th>
                    <th scope='col' style={{ ...th, ...right }}>New price</th><th scope='col' style={th}>{show === 'update' ? 'Existing price was' : 'Why'}</th>
                  </tr></thead>
                  <tbody>{visible.map((r) => (
                    <tr key={r.id}>
                      <td style={{ ...td, color: navy, fontWeight: 700, minWidth: 180, overflowWrap: 'anywhere' }}>{r.name}</td>
                      <td style={{ ...td, ...right }}>{Number(r.cost) > 0 ? fmt(r.cost) : 'Not set'}</td>
                      <td style={{ ...td, ...right }}>{Number(r.old) > 0 ? fmt(r.old) : 'Not set'}</td>
                      <td style={{ ...td, ...right, fontWeight: 800, color: r.status === 'update' ? navy : gray400 }}>{r.status === 'update' ? fmt(r.new) : 'No change'}</td>
                      <td style={td}>{r.status === 'update' ? (Number(r.old) > 0 ? originLabel(r.origin) : 'Not set') : SKIP_LABEL[r.status]}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            )}
            <Pager total={rows.length} page={page} size={size} onPageChange={setPage} onSizeChange={(n, p) => { setSize(n); setPage(p) }} />
          </div>
        )}
      </Modal>
      <ConfirmDialog show={confirming} onClose={() => setConfirming(false)} onConfirm={apply} title={`Update ${count(counts.update)} ${tierName} price${counts.update === 1 ? '' : 's'}?`}
        consequence={`They become cost + ${formatPct(preview?.pct ?? choice.pct)}. All of them change together, or none do. The till uses the new prices at once.`} confirmLabel='Update prices' />
    </>
  )
}

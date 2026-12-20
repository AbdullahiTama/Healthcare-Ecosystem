import { Loader2, RefreshCw, Search } from 'lucide-react'
import { theme } from '../../styles/theme'

// The prompt on Stock Validation: CareFind listings whose stock nobody has confirmed in the last week
// (carefindStockCheck.js). Adds them to the count; saving the count confirms them on CareFind, even unchanged.
//   check:        useCarefindStockCheck(...)
//   products:     the business's products as this screen has them (a listing not among them cannot be added)
//   onCount ids:  product ids already on the worksheet
//   onAdd(list):  add these products to the worksheet
// Nothing is shown when every listing is confirmed: a count is not only about CareFind.

const { navy, gray500, warning, warningBg, tealDeep, tealMist, border } = theme
const SPIN_CSS = '.cf-check-spin{animation:cf-check-spin .8s linear infinite}@keyframes cf-check-spin{to{transform:rotate(360deg)}}@media (prefers-reduced-motion: reduce){.cf-check-spin{animation:none}}'
const btn = (color) => ({ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 14px', minHeight: 40, borderRadius: theme.radius.md, border: `1px solid ${color}`, background: 'white', color, fontWeight: 700, fontSize: 13, cursor: 'pointer' })

// One tap adds at most this many: a business can have over a thousand listings to check (1,556 on 2026-12-20), and a
// count is done shelf by shelf. Never-confirmed listings come first, then the oldest figure.
export const BATCH = 50
const checkedTime = (l) => (l.stock_checked_at ? new Date(l.stock_checked_at).getTime() || 0 : -Infinity)

export const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`

export default function CarefindStockCheckBanner({ check, products = [], onCount = [], onAdd }) {
  if (!check) return null

  if (check.status === 'loading' && check.listings.length === 0) {
    return (
      <div role="status" aria-live="polite" style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 14, padding: '8px 12px', borderRadius: theme.radius.md, background: tealMist, color: tealDeep, fontSize: 12, fontWeight: 700 }}>
        <Loader2 size={14} className="cf-check-spin" aria-hidden="true" /> Checking which CareFind listings need a stock check…
        <style>{SPIN_CSS}</style>
      </div>
    )
  }

  if (check.status === 'error') {
    return (
      <div role="alert" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 14, padding: '10px 14px', borderRadius: theme.radius.md, background: 'white', border: `1px solid ${border}`, color: gray500, fontSize: 13 }}>
        <span style={{ flex: 1, minWidth: 200 }}>We couldn't check which CareFind listings need a stock check. Your count still works.</span>
        <button type="button" onClick={check.reload} style={btn(tealDeep)}><RefreshCw size={13} aria-hidden="true" /> Try again</button>
      </div>
    )
  }

  const due = check.listings
  if (due.length === 0) return null

  const byId = new Map(products.map((p) => [p.id, p]))
  const onSheet = new Set(onCount)
  const addable = [...due].sort((a, b) => checkedTime(a) - checkedTime(b)).map((l) => byId.get(l.id)).filter((p) => p && !onSheet.has(p.id))
  const toAdd = addable.slice(0, BATCH)
  const alreadyOn = due.filter((l) => onSheet.has(l.id)).length

  return (
    <section aria-labelledby="cf-check-title" style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center', marginBottom: 16, padding: '12px 14px', borderRadius: theme.radius.md, background: warningBg, border: `1px solid ${warning}` }}>
      <Search size={18} color={warning} aria-hidden="true" style={{ flexShrink: 0 }} />
      <div style={{ flex: 1, minWidth: 220 }}>
        <h3 id="cf-check-title" style={{ margin: 0, fontSize: 14, fontWeight: 800, color: navy }}>
          {plural(due.length, 'product on CareFind needs', 'products on CareFind need')} a stock check
        </h3>
        <p style={{ margin: '4px 0 0', fontSize: 12.5, color: gray500, lineHeight: 1.45 }}>
          No stock check in the last 7 days, so patients see "Stock not confirmed" or "Last recorded in stock", and these
          products show below confirmed ones in CareFind search. Count them and save: a count that finds the stock was
          right still confirms it.{addable.length > BATCH ? ` They are added ${BATCH} at a time, never-confirmed and oldest first.` : ''}
          {alreadyOn > 0 && toAdd.length === 0 ? ' They are all on this count: save it to confirm them.' : ''}
        </p>
      </div>
      {toAdd.length > 0 && (
        <button type="button" onClick={() => onAdd(toAdd)} style={{ ...btn(navy), borderColor: warning }}>
          {addable.length > BATCH ? `Add the next ${BATCH} to this count`
            : `Add ${toAdd.length === due.length ? (due.length === 1 ? 'it' : 'them') : plural(toAdd.length, 'product', 'products')} to this count`}
        </button>
      )}
    </section>
  )
}

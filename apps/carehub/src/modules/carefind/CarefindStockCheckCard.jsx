import { Link } from 'react-router-dom'
import { Check, Loader2, RefreshCw, Search } from 'lucide-react'
import { theme } from '../../styles/theme'
import { Card } from '../../components/ui'
import { useCarefindStockCheck } from '../stock-management/useCarefindStockCheck'
import { plural } from '../stock-management/CarefindStockCheckBanner'

// CareFind Profile: how many listed products have no stock check in the last week (stock-management/
// carefindStockCheck.js), with the way to fix it: count them in Stock Validation, where the same prompt adds them.
//   canOpenStock: the person may open Stock Management (a staff member without it is told who can do it instead).

const { navy, gray500, warning, success, tealDeep, tealMist } = theme
export const STOCK_VALIDATION_PATH = '/dashboard/inventory?tab=validation'

export default function CarefindStockCheckCard({ businessId, canOpenStock = true }) {
  const check = useCarefindStockCheck(businessId)

  let body
  if (check.status === 'loading' && check.listings.length === 0) {
    body = (
      <div role="status" aria-live="polite" style={{ display: 'flex', alignItems: 'center', gap: 8, color: tealDeep, fontSize: 13, fontWeight: 700 }}>
        <Loader2 size={15} aria-hidden="true" /> Checking when your listed stock was last confirmed…
      </div>
    )
  } else if (check.status === 'error') {
    body = (
      <div role="alert" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 13, color: gray500 }}>
        <span style={{ flex: 1, minWidth: 200 }}>We couldn't check when your listed stock was last confirmed.</span>
        <button type="button" onClick={check.reload} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 14px', minHeight: 40, borderRadius: theme.radius.md, border: `1px solid ${tealDeep}`, background: 'white', color: tealDeep, fontWeight: 700, fontSize: 13, cursor: 'pointer' }}>
          <RefreshCw size={13} aria-hidden="true" /> Try again
        </button>
      </div>
    )
  } else if (check.listings.length === 0) {
    body = (
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: navy }}>
        <Check size={16} color={success} aria-hidden="true" /> Every listed product with stock was confirmed in the last 7 days.
      </div>
    )
  } else {
    const n = check.listings.length
    body = (
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <h2 style={{ margin: 0, fontSize: 15, fontWeight: 800, color: navy }}>
            {plural(n, 'listed product needs', 'listed products need')} a stock check
          </h2>
          <p style={{ margin: '4px 0 0', fontSize: 12.5, color: gray500, lineHeight: 1.45 }}>
            Patients see "Stock not confirmed" or "Last recorded in stock" for these, and they show below confirmed
            listings in CareFind search. A sale, a purchase received or a saved stock count confirms a product for 7 days.
          </p>
        </div>
        {canOpenStock ? (
          <Link to={STOCK_VALIDATION_PATH} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 14px', minHeight: 40, boxSizing: 'border-box', borderRadius: theme.radius.md, background: tealDeep, color: 'white', fontWeight: 700, fontSize: 13, textDecoration: 'none' }}>
            Count them in Stock Validation
          </Link>
        ) : (
          <p style={{ margin: 0, fontSize: 12.5, color: gray500, maxWidth: 260 }}>Ask someone who manages stock to count them in Stock Validation.</p>
        )}
      </div>
    )
  }

  const due = check.status === 'ready' && check.listings.length > 0
  return (
    <Card style={{ marginBottom: 20, padding: '14px 16px', borderLeft: `4px solid ${due ? warning : tealMist}` }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 700, color: gray500, marginBottom: 8 }}>
        <Search size={12} aria-hidden="true" /> Stock confirmation on CareFind
      </div>
      {body}
    </Card>
  )
}

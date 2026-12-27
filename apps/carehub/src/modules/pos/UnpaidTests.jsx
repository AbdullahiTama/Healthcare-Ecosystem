import { useEffect, useState } from 'react'
import { theme } from '../../styles/theme'
import { fmt } from '../../lib/utils'
import { diagnosticsRepository } from '../diagnostics/repository'
import { chargeLine } from '../diagnostics/service'

const CLINICAL = ['hospital', 'laboratory']

// At a hospital or laboratory, the tests and scans the chosen customer has not paid for, to add to the sale. Nothing is
// shown for other businesses, for a walk-in, or when there is nothing to pay.
export default function UnpaidTests({ businessId, businessType, customerId, cart, onAdd, repository = diagnosticsRepository }) {
  const [rows, setRows] = useState([])
  const on = CLINICAL.includes(businessType) && !!customerId
  useEffect(() => {
    setRows([])
    if (!on) return undefined
    let live = true
    repository.billing(businessId, 'unbilled').then((all) => { if (live) setRows((all || []).filter((c) => c.client_id === customerId)) })
      .catch((e) => console.warn('[pos] unpaid tests could not be loaded', e?.message || e))
    return () => { live = false }
  }, [on, businessId, customerId, repository])
  const due = rows.filter((c) => !cart.some((l) => l.charge_id === c.id))
  if (!on || !due.length) return null
  const total = due.reduce((n, c) => n + Number(c.price), 0)
  return (
    <div role='status' data-testid='pos-unpaid-tests' style={{ padding: '6px 14px', background: theme.tealMist, color: theme.tealDeep, fontSize: 12, fontWeight: 600, lineHeight: 1.45, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexShrink: 0 }}>
      <span>{due.length === 1 ? `${due[0].description} is` : `${due.length} tests are`} not paid: {fmt(total)}.</span>
      <button type='button' onClick={() => onAdd(due.map(chargeLine))} style={{ background: 'none', border: 'none', color: theme.tealDeep, fontWeight: 800, fontSize: 12, cursor: 'pointer', textDecoration: 'underline', flexShrink: 0, minHeight: 28 }}>Add to sale</button>
    </div>
  )
}

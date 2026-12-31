import { useState } from 'react'
import { useQuery, keepPreviousData } from '@tanstack/react-query'
import { theme } from '../../styles/theme'
import { GhostBtn } from '../../components/ui'
import { fmt } from '../../lib/utils'
import { formatPct } from '../../lib/pricingMath'
import { businessDateTime } from '../../lib/businessDay'
import { pricingRepository } from './repository'
import { TIER_LABEL, originLabel } from './markup'

const { navy, gray500, gray600, gray50, border, danger, tealDeep } = theme
const PAGE = 10
const th = { textAlign: 'left', padding: '8px 10px', fontSize: 11, fontWeight: 800, color: gray500, whiteSpace: 'nowrap', borderBottom: `1px solid ${border}` }
const td = { padding: '8px 10px', fontSize: 12.5, color: gray600, borderBottom: `1px solid ${border}` }
const SOURCE = { inventory: 'Inventory', purchase: 'Purchase', bulk: 'Bulk price update', catalogue: 'Head office catalogue' }
const money = (v) => (Number(v) > 0 ? fmt(v) : 'Not set')

// A product's price changes (product_price_history, carehub_20270456): old, new, how, by whom. Closed until opened; hidden
// on a database without it. Cost rows come back only for people who may see costs.
export default function PriceHistory({ businessId, product }) {
  const [open, setOpen] = useState(false)
  const [page, setPage] = useState(0)
  const query = useQuery({
    queryKey: ['price-history', businessId, product?.id, page],
    enabled: open && !!businessId && !!product?.id,
    placeholderData: keepPreviousData,
    queryFn: () => pricingRepository.getHistory(businessId, product.id, { limit: PAGE, offset: page * PAGE }),
  })
  const d = query.data
  const box = { padding: '10px 12px', border: `1px solid ${border}`, borderRadius: theme.radius.md, fontSize: 12.5, color: gray600 }
  const how = (r) => r.tier === 'cost' ? SOURCE[r.source] || r.source : originLabel(r.origin) + (r.markup_pct != null ? ` (cost + ${formatPct(r.markup_pct)})` : r.origin === 'manual' && r.source !== 'inventory' ? ` (${SOURCE[r.source] || r.source})` : '')
  return (
    <section aria-label={`Price changes of ${product?.name || 'this product'}`} style={{ marginBottom: 14 }}>
      <button type='button' onClick={() => setOpen((v) => !v)} aria-expanded={open} style={{ border: 'none', background: 'none', padding: '4px 0', marginBottom: 6, cursor: 'pointer', fontSize: 13, fontWeight: 800, color: navy }}>
        {open ? '▾' : '▸'} Price changes{d?.total ? ` (${d.total})` : ''}
      </button>
      {!open ? null : query.isLoading ? <div style={box} role='status'>Loading price changes…</div> : query.isError ? (
        <div style={box} role='alert'><span style={{ color: danger }}>Price changes could not be loaded.</span>{' '}
          <button type='button' onClick={() => query.refetch()} style={{ border: 'none', background: 'none', color: tealDeep, fontWeight: 700, cursor: 'pointer', padding: 0 }}>Try again</button></div>
      ) : d?.available === false ? <div style={box}>Price changes are recorded once the latest database update is applied.</div> : (
        <>
          <div style={{ fontSize: 12.5, color: gray600, marginBottom: 6 }}>
            Retail now: <strong style={{ color: navy }}>{Number(product.price) > 0 ? originLabel(d.retail_origin) : 'Not set'}</strong> · Wholesale now: <strong style={{ color: navy }}>{Number(product.wholesale_price) > 0 ? originLabel(d.wholesale_origin) : 'Not set'}</strong>
          </div>
          {d.rows.length === 0 ? <div style={box}>No price change recorded yet.</div> : (
            <div style={{ overflowX: 'auto', border: `1px solid ${border}`, borderRadius: theme.radius.md }}>
              <table aria-label='Price changes' style={{ width: '100%', borderCollapse: 'collapse', minWidth: 560 }}>
                <thead style={{ background: gray50 }}><tr>{['Date', 'Price', 'From', 'To', 'How', 'Staff'].map((h) => <th key={h} scope='col' style={th}>{h}</th>)}</tr></thead>
                <tbody>{d.rows.map((r) => (
                  <tr key={r.id}>
                    <td style={{ ...td, whiteSpace: 'nowrap' }}>{businessDateTime(r.created_at)}</td>
                    <td style={td}>{TIER_LABEL[r.tier]}</td>
                    <td style={td}>{money(r.old_price)}</td>
                    <td style={{ ...td, fontWeight: 700, color: navy }}>{money(r.new_price)}</td>
                    <td style={td}>{how(r)}</td>
                    <td style={td}>{r.actor_name || '—'}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
          {d.total > PAGE && (
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, marginTop: 8 }}>
              <GhostBtn onClick={() => setPage((p) => Math.max(0, p - 1))} disabled={page === 0}>Previous</GhostBtn>
              <GhostBtn onClick={() => setPage((p) => p + 1)} disabled={(page + 1) * PAGE >= d.total}>Next</GhostBtn>
            </div>
          )}
        </>
      )}
    </section>
  )
}

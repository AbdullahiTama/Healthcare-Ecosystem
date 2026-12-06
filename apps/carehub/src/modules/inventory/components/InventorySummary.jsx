import { useId } from 'react'
import { Package, Boxes, Wallet, Tag, TrendingUp, Percent, Lock, Info } from 'lucide-react'
import { StatCard } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { useBreakpoint } from '../../../hooks/useBreakpoint'
import { fmt } from '../../../lib/utils'
import { formatPct } from '../../../lib/pricingMath'

const { navy, gray500, gray600, border, tealDeep } = theme

// `costState`: what the cost-based figures (stock value at cost, gross profit, margin) can show:
//   shown        the Owner or a role with "See cost prices", with costs loaded from the server
//   restricted   a role without "See cost prices": the rows carry no costs (Cost-Price-Access.md), so nothing is worked out
//   unavailable  the saved offline copy is on screen: it never holds costs, so a figure would read as if stock were free

const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`

// A figure in a tile, sized to fit it on one line: the font is the tile's width divided by the figure's length (about
// 0.62em per character at this weight), between 14px and `max` (26px; a compact phone tile's value size, 21px). The outer
// span is the size container (`cqi`). A browser without container units ignores the size and wraps instead, so a
// nine-figure value never runs out of its tile.
export const FIGURE_MAX = 26
export const FIGURE_MAX_COMPACT = theme.type.h1.size
const Figure = ({ children, max = FIGURE_MAX }) => {
  const chars = Math.max(String(children).length, 4)
  return (
    <span style={{ display: 'block', containerType: 'inline-size' }}>
      <span style={{ display: 'block', fontSize: `clamp(14px, calc(100cqi / ${(chars * 0.62).toFixed(2)}), ${max}px)`, overflowWrap: 'anywhere' }}>{children}</span>
    </span>
  )
}

// The six stock-position indicators, always on screen under the search box (Inventory-Stock-Position.md). They describe
// the products the list shows: with a search or filter applied, the scope line says so.
// `stats`: computeInventoryStats(shown list). `shownCount` / `totalCount`: products listed / in the catalog.
// `onShowExpired`: select the Expired alert so the products left out of the valuation are listed.
export default function InventorySummary({ stats, costState = 'shown', shownCount, totalCount, onShowExpired }) {
  const uid = useId()
  const headingId = uid + '-heading'
  const { productCount, stockQuantity, costValue, salesValue, grossProfit, margin, markup, missingCost, missingPrice, onCareFind, unavailable } = stats
  const filtered = shownCount !== totalCount
  const costsShown = costState === 'shown'
  // On a phone the six tiles are compact and always two to a row (three rows), instead of full-size tiles that drop to
  // one column on a narrow phone (six rows, more than a screen before the list).
  const { isMobile: compact } = useBreakpoint()
  const figureMax = compact ? FIGURE_MAX_COMPACT : FIGURE_MAX

  const hiddenTile = (icon, label) => (
    <StatCard compact={compact} icon={icon} label={label}
      value={<span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 17, color: gray500 }}><Lock size={16} aria-hidden='true' /> {costState === 'restricted' ? 'Restricted' : 'Not available'}</span>}
      sub={costState === 'restricted' ? 'Needs "See cost prices"' : 'Costs are not saved on this device: reconnect'} />
  )

  // What the valuation left out, in words (expired and held stock, figures below zero), and missing prices.
  const notes = []
  if (unavailable.expiredProducts > 0) {
    notes.push(
      <span key='expired'>
        {plural(unavailable.expiredUnits, 'expired unit')} in {plural(unavailable.expiredProducts, 'product')}{costsShown ? ` (${fmt(unavailable.expiredCostValue)} at cost)` : ''} not counted.{' '}
        {onShowExpired && <button type='button' onClick={onShowExpired} style={{ border: 'none', background: 'transparent', padding: 0, color: tealDeep, fontWeight: 700, fontSize: 'inherit', cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: 2 }}>Show expired</button>}
      </span>,
    )
  }
  if (unavailable.quarantinedProducts > 0) notes.push(<span key='held'>{plural(unavailable.quarantinedUnits, 'unit')} in {plural(unavailable.quarantinedProducts, 'product')} on hold not counted.</span>)
  if (unavailable.negativeProducts > 0) notes.push(<span key='negative'>{plural(unavailable.negativeProducts, 'product')} show stock below zero and count as 0: correct them with a stock count.</span>)

  return (
    <section aria-labelledby={headingId} style={{ marginBottom: '16px' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: '6px 10px', flexWrap: 'wrap', marginBottom: '10px' }}>
        <h2 id={headingId} style={{ margin: 0, fontSize: '14px', fontWeight: 800, color: navy }}>Stock position</h2>
        <span data-testid='summary-scope' style={{ fontSize: '12.5px', color: gray600 }}>
          {filtered
            ? `${shownCount.toLocaleString()} of ${plural(totalCount, 'product')}, as filtered`
            : `All ${plural(totalCount, 'product')}`}
        </span>
      </div>

      {/* Six tiles: 6 across on a laptop, 3 on a tablet, 2 on a phone (compact, at any phone width). */}
      <div data-testid='summary-tiles' data-compact={compact ? 'true' : undefined}
        style={{ display: 'grid', gridTemplateColumns: compact ? 'repeat(2, minmax(0, 1fr))' : 'repeat(auto-fit, minmax(min(100%, 155px), 1fr))', gap: compact ? '8px' : '10px' }}>
        <StatCard compact={compact} icon={<Package />} label='Total Products' value={productCount.toLocaleString()}
          sub={`${onCareFind.toLocaleString()} listed on CareFind`} />
        <StatCard compact={compact} icon={<Boxes />} label='Total Stock Quantity' value={<Figure max={figureMax}>{stockQuantity.toLocaleString()}</Figure>}
          sub='Available units' />
        {costsShown
          ? <StatCard compact={compact} icon={<Wallet />} label='Total Stock Value (Cost Price)' value={<Figure max={figureMax}>{fmt(costValue)}</Figure>}
              tone={missingCost > 0 ? 'warning' : undefined}
              sub={missingCost > 0 ? `${plural(missingCost, 'product')} with no cost price` : 'Available units × cost price'} />
          : hiddenTile(<Wallet />, 'Total Stock Value (Cost Price)')}
        <StatCard compact={compact} icon={<Tag />} label='Potential Sales Value' value={<Figure max={figureMax}>{fmt(salesValue)}</Figure>}
          tone={missingPrice > 0 ? 'warning' : undefined}
          sub={missingPrice > 0 ? `${plural(missingPrice, 'product')} with no selling price` : 'Available units × selling price'} />
        {costsShown
          ? <StatCard compact={compact} icon={<TrendingUp />} label='Expected Gross Profit' value={<Figure max={figureMax}>{(grossProfit < 0 ? '-' : '') + fmt(Math.abs(grossProfit))}</Figure>}
              tone={grossProfit < 0 ? 'danger' : undefined}
              sub='Potential sales − stock value' />
          : hiddenTile(<TrendingUp />, 'Expected Gross Profit')}
        {costsShown
          ? <StatCard compact={compact} icon={<Percent />} label='Expected Profit Margin (%)' value={margin === null ? '—' : formatPct(margin)}
              tone={margin !== null && margin < 0 ? 'danger' : undefined}
              sub={margin === null ? 'No available stock to value' : `Of potential sales · markup ${formatPct(markup)}`} />
          : hiddenTile(<Percent />, 'Expected Profit Margin (%)')}
      </div>

      {notes.length > 0 && (
        <p style={{ display: 'flex', alignItems: 'flex-start', gap: 8, margin: '10px 0 0', padding: '8px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, background: 'white', fontSize: '12.5px', color: gray600 }}>
          <Info size={14} aria-hidden='true' style={{ flexShrink: 0, marginTop: 2 }} />
          <span style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 10px' }}>{notes}</span>
        </p>
      )}
    </section>
  )
}

import { useEffect, useId, useRef } from 'react'
import { X } from 'lucide-react'
import { theme } from '../styles/theme'
import { useT, useText } from '../i18n/LanguageContext.jsx'

const SORT_OPTIONS = [
  { value: 'popular', label: 'Popular' },
  { value: 'newest', label: 'Newest' },
  { value: 'price_asc', label: 'Price ↑' },
  { value: 'price_desc', label: 'Price ↓' },
  { value: 'rating', label: 'Rating' },
  // label: English; the sheet shows ui.filter.sort.<value> in the reader's language.
]

// The Search page's filter sheet. `scope` says which results the sheet can change, so it never offers a control that
// does nothing:
//   'shop'      MED Market: sale type, price, category, stock confirmed this week, Rx only, sort (Shop applies them all)
//   'products'  medicine search: sale type only (search_carefind_products takes the sale type; nothing else here)
// A dialog: focus moves into it on open and back to what opened it on close; Escape closes it.
// How many of the filters this scope offers are set away from their defaults (the Filters badge and "Clear all").
export function filterSheetActiveCount(scope, { saleType, priceMin, priceMax, category, showRxOnly, confirmedOnly, sort }) {
  const saleSet = saleType !== 'all'
  if (scope !== 'shop') return saleSet ? 1 : 0
  return [saleSet, priceMin !== '', priceMax !== '', category !== 'all', showRxOnly, confirmedOnly, sort !== 'popular'].filter(Boolean).length
}

export default function FilterSheet({
  open,
  onClose,
  scope = 'shop',
  saleType,
  onSaleTypeChange,
  priceMin,
  onPriceMinChange,
  priceMax,
  onPriceMaxChange,
  category,
  onCategoryChange,
  categories = [],
  showRxOnly,
  onShowRxOnlyChange,
  confirmedOnly = false,
  onConfirmedOnlyChange,
  sort,
  onSortChange,
  onClear,
}) {
  const t = useT()
  const text = useText()
  const overlayRef = useRef(null)
  const sheetRef = useRef(null)
  const closeRef = useRef(null)
  const ids = useId()
  const shop = scope === 'shop'
  // The latest onClose, read through a ref: the effect below runs once per opening, not on every render (Search passes
  // an inline function, which would otherwise pull focus back to the close button while someone types a price).
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    if (!open) return
    const opener = document.activeElement
    const handleKey = (e) => { if (e.key === 'Escape') onCloseRef.current() }
    document.addEventListener('keydown', handleKey)
    document.body.style.overflow = 'hidden'
    closeRef.current?.focus()
    return () => {
      document.removeEventListener('keydown', handleKey)
      document.body.style.overflow = ''
      if (opener && typeof opener.focus === 'function' && document.contains(opener)) opener.focus()
    }
  }, [open])

  if (!open) return null

  const activeCount = filterSheetActiveCount(scope, { saleType, priceMin, priceMax, category, showRxOnly, confirmedOnly, sort })
  const heading = { display: 'block', fontSize: 13, fontWeight: 800, color: theme.navy, marginBottom: 10, padding: 0 }

  return (
    <div
      ref={overlayRef}
      onClick={(e) => { if (e.target === overlayRef.current) onClose() }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 200,
        background: 'rgba(0,0,0,0.4)',
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'center',
        animation: 'fs-fade-in 0.2s ease',
      }}
    >
      <style>{`
        @keyframes fs-fade-in { from { opacity: 0; } to { opacity: 1; } }
        @keyframes fs-slide-up { from { transform: translateY(100%); } to { transform: translateY(0); } }
      `}</style>
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${ids}-title`}
        style={{
          width: '100%',
          maxWidth: 480,
          maxHeight: '80vh',
          background: '#fff',
          borderRadius: '20px 20px 0 0',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          animation: 'fs-slide-up 0.25s ease',
        }}
      >
        {/* Drag handle */}
        <div style={{ display: 'flex', justifyContent: 'center', padding: '10px 0 0' }}>
          <div style={{ width: 40, height: 4, borderRadius: 2, background: theme.border }} />
        </div>

        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 20px 8px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <h2 id={`${ids}-title`} style={{ margin: 0, fontSize: 16, fontWeight: 800, color: theme.navy }}>{shop ? t('ui.common.filters') : t('ui.filter.medicines')}</h2>
            {activeCount > 0 && (
              <span aria-label={`${activeCount} active`} style={{ fontSize: 11, fontWeight: 700, color: '#fff', background: theme.tealDeep, borderRadius: 999, padding: '2px 8px', lineHeight: '16px' }}>{activeCount}</span>
            )}
          </div>
          <button ref={closeRef} type="button" onClick={onClose} aria-label={text('ui.filter.close')} style={{ width: 40, height: 40, borderRadius: 999, border: `1px solid ${theme.border}`, background: '#fff', display: 'grid', placeItems: 'center', cursor: 'pointer' }}>
            <X size={16} color={theme.textMid} />
          </button>
        </div>

        {/* Scrollable content */}
        <div style={{ flex: 1, overflowY: 'auto', padding: '0 20px 20px', display: 'flex', flexDirection: 'column', gap: 20 }}>
          {/* Sale Type */}
          <section>
            <h3 id={`${ids}-sale`} style={heading}>{t('ui.filter.saleType')}</h3>
            <div role="group" aria-labelledby={`${ids}-sale`} style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {['all', 'retail', 'wholesale', 'distributor'].map(s => (
                <button key={s} type="button" aria-pressed={saleType === s} onClick={() => onSaleTypeChange(s)}
                  style={{
                    padding: '8px 16px', borderRadius: 999, fontSize: 13, fontWeight: 700, cursor: 'pointer', minHeight: 40,
                    border: `2px solid ${saleType === s ? theme.tealDeep : theme.border}`,
                    background: saleType === s ? theme.tealDeep : '#fff',
                    color: saleType === s ? '#fff' : theme.textMid,
                  }}>
                  {t(`ui.filter.sale.${s}`)}
                </button>
              ))}
            </div>
          </section>

          {shop && (<>
          {/* Price Range */}
          <fieldset style={{ border: 'none', margin: 0, padding: 0, minWidth: 0 }}>
            <legend style={heading}>{t('ui.filter.priceRange')}</legend>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', minWidth: 0 }}>
              <input
                placeholder={text('ui.filter.minPlaceholder')}
                value={priceMin}
                onChange={(e) => onPriceMinChange(e.target.value)}
                inputMode="numeric"
                aria-label={text('ui.filter.minLabel')}
                style={{ flex: 1, minWidth: 0, width: 0, padding: '10px 12px', borderRadius: 10, border: `1px solid ${theme.border}`, fontSize: 13, minHeight: 44, boxSizing: 'border-box' }}
              />
              <span style={{ color: theme.textMid, fontSize: 13 }}>to</span>
              <input
                placeholder={text('ui.filter.maxPlaceholder')}
                value={priceMax}
                onChange={(e) => onPriceMaxChange(e.target.value)}
                inputMode="numeric"
                aria-label={text('ui.filter.maxLabel')}
                style={{ flex: 1, minWidth: 0, width: 0, padding: '10px 12px', borderRadius: 10, border: `1px solid ${theme.border}`, fontSize: 13, minHeight: 44, boxSizing: 'border-box' }}
              />
            </div>
          </fieldset>

          {/* Category */}
          {categories.length > 1 && (
            <section>
              <label htmlFor={`${ids}-category`} style={heading}>{t('ui.filter.category')}</label>
              <select
                id={`${ids}-category`}
                value={category}
                onChange={(e) => onCategoryChange(e.target.value)}
                style={{ width: '100%', padding: '10px 12px', borderRadius: 10, border: `1px solid ${theme.border}`, fontSize: 13, minHeight: 44, background: '#fff' }}
              >
                {categories.map(c => <option key={c} value={c}>{c === 'all' ? text('ui.filter.allCategories') : c}</option>)}
              </select>
            </section>
          )}

          {/* Toggles */}
          <section style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {/* Only where it filters (MED Market): left out when no handler is given. */}
            {onConfirmedOnlyChange && (
              <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10, fontSize: 13, color: theme.navy, minHeight: 44, cursor: 'pointer' }}>
                <input type="checkbox" checked={confirmedOnly} onChange={(e) => onConfirmedOnlyChange(e.target.checked)} aria-describedby="filter-confirmed-help"
                  style={{ width: 18, height: 18, accentColor: theme.tealDeep, marginTop: 1, flexShrink: 0 }} />
                <span>
                  {t('ui.search.stockConfirmed')}
                  <span id="filter-confirmed-help" style={{ display: 'block', fontSize: 12, color: theme.textMid, marginTop: 2 }}>
                    {t('ui.filter.stockHelp')}
                  </span>
                </span>
              </label>
            )}
            <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13, color: theme.navy, minHeight: 44, cursor: 'pointer' }}>
              <input type="checkbox" checked={showRxOnly} onChange={(e) => onShowRxOnlyChange(e.target.checked)}
                style={{ width: 18, height: 18, accentColor: theme.tealDeep }} />
              {t('ui.filter.rxOnly')}
            </label>
          </section>

          {/* Sort */}
          <section>
            <label htmlFor={`${ids}-sort`} style={heading}>{t('ui.filter.sortBy')}</label>
            <select
              id={`${ids}-sort`}
              value={sort}
              onChange={(e) => onSortChange(e.target.value)}
              style={{ width: '100%', padding: '10px 12px', borderRadius: 10, border: `1px solid ${theme.border}`, fontSize: 13, minHeight: 44, background: '#fff' }}
            >
              {SORT_OPTIONS.map(o => <option key={o.value} value={o.value}>{text(`ui.filter.sort.${o.value}`)}</option>)}
            </select>
          </section>
          </>)}
        </div>

        {/* Footer actions */}
        <div style={{ padding: '12px 20px calc(12px + env(safe-area-inset-bottom))', borderTop: `1px solid ${theme.border}`, display: 'flex', gap: 10, background: '#fff' }}>
          {activeCount > 0 && (
            <button type="button" onClick={onClear} style={{ flex: 1, minHeight: 48, borderRadius: 12, border: `1px solid ${theme.border}`, background: '#fff', color: theme.tealDeep, fontSize: 14, fontWeight: 700, cursor: 'pointer' }}>
              {t('ui.common.clearAll')}
            </button>
          )}
          <button type="button" onClick={onClose} style={{ flex: activeCount > 0 ? 1 : 2, minHeight: 48, borderRadius: 12, border: 'none', background: theme.tealDeep, color: '#fff', fontSize: 14, fontWeight: 800, cursor: 'pointer' }}>
            {t('ui.filter.showResults')}
          </button>
        </div>
      </div>
    </div>
  )
}

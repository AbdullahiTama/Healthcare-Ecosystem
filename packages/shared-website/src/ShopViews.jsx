// The website's shop page and product page, shared by every template (and by the CareHub preview). They render what the
// host app fetched; the host keeps the filter state in the URL (catalogueQuery.js) and fetches from the database, which
// applies every filter (website_public_catalogue_query). Nothing here filters for real except the preview mirror.
import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ChevronLeft, ChevronRight, SlidersHorizontal, X } from 'lucide-react'
import {
  AVAILABILITY_FILTER_LABELS, SORTS, SORT_LABELS, activeFilterChips, filtersActive, pageCount, priceRangeProblem, withFilter, EMPTY_QUERY,
} from './catalogueQuery.js'
import { formatNaira } from './content.js'
import { AddToCart, Availability, btnRadius, radius, radiusSm, pageWrap } from './sections.jsx'
import { ProductGridList, SiteLink } from './SiteRenderer.jsx'

const srOnly = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' }
const field = { width: '100%', minHeight: 44, padding: '8px 12px', borderRadius: radiusSm(10), border: '1px solid #d1d5db', fontSize: 15, fontFamily: 'inherit', background: '#fff', color: '#111827' }
const label = { display: 'block', fontWeight: 700, fontSize: 14, margin: '0 0 8px' }
const choice = (on, brand) => ({ display: 'flex', alignItems: 'center', gap: 10, minHeight: 44, padding: '0 10px', borderRadius: 10, cursor: 'pointer', background: on ? `${brand.primary}14` : 'transparent', fontWeight: on ? 700 : 400, textTransform: 'capitalize' })

// The filter controls. `onChange(patch)` applies a change; the mobile sheet passes a draft-keeping onChange.
export function CatalogueFilters({ query, facets, onChange, brand, idPrefix = 'f' }) {
  const [min, setMin] = useState(query.min)
  const [max, setMax] = useState(query.max)
  useEffect(() => { setMin(query.min); setMax(query.max) }, [query.min, query.max])
  const problem = priceRangeProblem({ min, max })
  const f = facets || {}
  const applyPrice = (e) => { e.preventDefault(); if (!problem) onChange({ min, max }) }
  return (
    <div style={{ display: 'grid', gap: 22 }}>
      {f.categories?.length > 0 && (
        <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
          <legend style={label}>Category</legend>
          {['', ...f.categories].map((c) => (
            <label key={c || 'all'} style={choice((query.category || '') === c, brand)}>
              <input type='radio' name={`${idPrefix}-category`} checked={(query.category || '') === c} onChange={() => onChange({ category: c })} style={{ width: 18, height: 18, accentColor: brand.primary }} />
              {c || 'All categories'}
            </label>
          ))}
        </fieldset>
      )}
      {query.category && f.subcategories?.length > 0 && (
        <div>
          <label htmlFor={`${idPrefix}-sub`} style={label}>Type</label>
          <select id={`${idPrefix}-sub`} value={query.sub} onChange={(e) => onChange({ sub: e.target.value })} style={field}>
            <option value=''>All in {query.category}</option>
            {f.subcategories.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
      )}
      {f.price && f.price.max > 0 && (
        <form onSubmit={applyPrice} noValidate>
          <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
            <legend style={label}>Price (₦)</legend>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <div><label htmlFor={`${idPrefix}-min`} style={{ fontSize: 13, color: '#4b5563' }}>Minimum</label>
                <input id={`${idPrefix}-min`} inputMode='decimal' value={min} onChange={(e) => setMin(e.target.value.replace(/[^\d.]/g, ''))} placeholder={String(Math.floor(f.price.min / 100))} aria-invalid={!!problem} aria-describedby={problem ? `${idPrefix}-price-err` : undefined} style={field} /></div>
              <div><label htmlFor={`${idPrefix}-max`} style={{ fontSize: 13, color: '#4b5563' }}>Maximum</label>
                <input id={`${idPrefix}-max`} inputMode='decimal' value={max} onChange={(e) => setMax(e.target.value.replace(/[^\d.]/g, ''))} placeholder={String(Math.ceil(f.price.max / 100))} aria-invalid={!!problem} aria-describedby={problem ? `${idPrefix}-price-err` : undefined} style={field} /></div>
            </div>
            {problem && <p id={`${idPrefix}-price-err`} role='alert' style={{ color: '#b91c1c', fontSize: 13, margin: '6px 0 0' }}>{problem}</p>}
            <button type='submit' disabled={!!problem} style={{ marginTop: 8, minHeight: 44, width: '100%', borderRadius: btnRadius(), border: `1px solid ${brand.primary}`, background: '#fff', color: brand.primary, fontWeight: 700, cursor: problem ? 'not-allowed' : 'pointer' }}>Apply price</button>
          </fieldset>
        </form>
      )}
      {f.availability && f.availability.in_stock + f.availability.out_of_stock > 0 && (
        <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
          <legend style={label}>Availability</legend>
          {[['', 'Any'], ['in_stock', AVAILABILITY_FILTER_LABELS.in_stock], ...(f.availability.out_of_stock > 0 ? [['out_of_stock', AVAILABILITY_FILTER_LABELS.out_of_stock]] : [])].map(([v, text]) => (
            <label key={v || 'any'} style={choice((query.availability || '') === v, brand)}>
              <input type='radio' name={`${idPrefix}-availability`} checked={(query.availability || '') === v} onChange={() => onChange({ availability: v })} style={{ width: 18, height: 18, accentColor: brand.primary }} />
              {text}
            </label>
          ))}
        </fieldset>
      )}
    </div>
  )
}

function FilterSheet({ open, onClose, query, facets, onApply, brand }) {
  const [draft, setDraft] = useState(query)
  const panel = useRef(null)
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => { if (open) setDraft(query) }, [open, query])
  // A modal sheet: focus moves in, Tab stays inside, Escape closes, and focus returns to what opened it.
  useEffect(() => {
    if (!open) return undefined
    const opener = document.activeElement
    panel.current?.querySelector('button')?.focus()
    const onKey = (e) => {
      if (e.key === 'Escape') { close.current(); return }
      if (e.key !== 'Tab' || !panel.current) return
      const items = [...panel.current.querySelectorAll('button, input, select, a[href]')].filter((el) => !el.disabled)
      if (!items.length) return
      const first = items[0]
      const last = items[items.length - 1]
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKey)
    const scroll = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = scroll; opener?.focus?.() }
  }, [open])
  if (!open) return null
  return (
    <div className='cw-sheet' onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={panel} className='cw-sheet-panel' role='dialog' aria-modal='true' aria-labelledby='cw-filter-title'>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <h2 id='cw-filter-title' style={{ margin: 0, fontSize: 20 }}>Filters</h2>
          <button type='button' className='cw-icon-btn' onClick={onClose} aria-label='Close filters' style={{ borderColor: '#d1d5db' }}><X size={20} aria-hidden /></button>
        </div>
        <CatalogueFilters query={draft} facets={facets} brand={brand} idPrefix='m' onChange={(patch) => setDraft((d) => withFilter(d, patch))} />
        <div className='cw-sheet-actions'>
          <button type='button' onClick={() => { onApply({ ...EMPTY_QUERY, q: draft.q, sort: draft.sort }); onClose() }}
            style={{ flex: 1, minHeight: 48, borderRadius: btnRadius(), border: '1px solid #d1d5db', background: '#fff', fontWeight: 700, cursor: 'pointer' }}>Clear</button>
          <button type='button' onClick={() => { onApply(draft); onClose() }}
            style={{ flex: 2, minHeight: 48, borderRadius: btnRadius(), border: 0, background: brand.primary, color: brand.onPrimary, fontWeight: 700, cursor: 'pointer' }}>Apply filters</button>
        </div>
      </div>
    </div>
  )
}

function Pagination({ page, total, onPage, brand }) {
  const pages = pageCount(total)
  if (pages <= 1) return null
  const around = [...new Set([1, page - 1, page, page + 1, pages])].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b)
  const btn = (on) => ({ minWidth: 44, minHeight: 44, borderRadius: 10, border: `1px solid ${on ? brand.primary : '#d1d5db'}`, background: on ? brand.primary : '#fff', color: on ? brand.onPrimary : '#111827', fontWeight: 600, cursor: 'pointer', display: 'inline-grid', placeItems: 'center' })
  return (
    <nav aria-label='Pages' style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 6, marginTop: 28 }}>
      <button type='button' disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label='Previous page' style={{ ...btn(false), opacity: page <= 1 ? 0.5 : 1 }}><ChevronLeft size={18} aria-hidden /></button>
      {around.map((n, i) => (
        <span key={n} style={{ display: 'contents' }}>
          {i > 0 && n - around[i - 1] > 1 && <span aria-hidden style={{ alignSelf: 'center' }}>…</span>}
          <button type='button' onClick={() => onPage(n)} aria-current={n === page ? 'page' : undefined} aria-label={`Page ${n}`} style={btn(n === page)}>{n}</button>
        </span>
      ))}
      <button type='button' disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label='Next page' style={{ ...btn(false), opacity: page >= pages ? 0.5 : 1 }}><ChevronRight size={18} aria-hidden /></button>
    </nav>
  )
}

// result: { loading, error, items, total, facets }
export function ShopView({ title = 'Shop', query, onQuery, result, ctx, brand, retry, intro }) {
  const [sheet, setSheet] = useState(false)
  const [q, setQ] = useState(query.q)
  useEffect(() => setQ(query.q), [query.q])
  const chips = activeFilterChips(query)
  const change = (patch) => onQuery(withFilter(query, patch))
  const total = result.total || 0
  const statusText = result.loading ? 'Loading products…' : `${total} product${total === 1 ? '' : 's'}`
  return (
    <div style={{ ...pageWrap }}>
      <h1 style={{ margin: '0 0 8px', fontSize: 'clamp(26px,4vw,38px)', textTransform: query.category && title === query.category ? 'capitalize' : undefined }}>{title}</h1>
      {intro && <p style={{ margin: '0 0 16px', color: '#4b5563' }}>{intro}</p>}
      <form role='search' onSubmit={(e) => { e.preventDefault(); change({ q: q.trim() }) }} style={{ display: 'flex', gap: 8, maxWidth: 560, margin: '12px 0 16px' }}>
        <label htmlFor='cw-shop-search' style={srOnly}>Search products</label>
        <input id='cw-shop-search' type='search' value={q} onChange={(e) => setQ(e.target.value)} placeholder='Search products' maxLength={100}
          style={{ ...field, flex: 1, borderRadius: btnRadius() }} />
        <button type='submit' style={{ minHeight: 44, padding: '0 18px', borderRadius: btnRadius(), border: 0, background: brand.primary, color: brand.onPrimary, fontWeight: 700, cursor: 'pointer' }}>Search</button>
      </form>
      <div className='cw-shop'>
        <aside className='cw-shop-aside' aria-label='Filters' style={{ position: 'sticky', top: 84, border: '1px solid #e5e7eb', borderRadius: radius(14), padding: 16 }}>
          <CatalogueFilters query={query} facets={result.facets} onChange={change} brand={brand} />
          {filtersActive(query) && <button type='button' onClick={() => onQuery({ ...EMPTY_QUERY, sort: query.sort })} style={{ marginTop: 16, minHeight: 44, width: '100%', borderRadius: btnRadius(), border: '1px solid #d1d5db', background: '#fff', fontWeight: 600, cursor: 'pointer' }}>Clear all filters</button>}
        </aside>
        <div style={{ minWidth: 0 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
            <p role='status' aria-live='polite' style={{ margin: 0, fontWeight: 600 }}>{statusText}</p>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <button type='button' className='cw-filters-open' onClick={() => setSheet(true)} style={{ alignItems: 'center', gap: 6, minHeight: 44, padding: '0 14px', borderRadius: btnRadius(), border: '1px solid #d1d5db', background: '#fff', fontWeight: 600, cursor: 'pointer' }}>
                <SlidersHorizontal size={16} aria-hidden /> Filters{chips.length ? ` (${chips.length})` : ''}
              </button>
              <label htmlFor='cw-sort' style={srOnly}>Sort by</label>
              <select id='cw-sort' value={query.sort} onChange={(e) => change({ sort: e.target.value })} style={{ ...field, width: 'auto', minWidth: 170 }}>
                {SORTS.map((s) => <option key={s} value={s}>{SORT_LABELS[s]}</option>)}
              </select>
            </div>
          </div>
          {chips.length > 0 && (
            <ul role='list' aria-label='Active filters' style={{ listStyle: 'none', margin: '0 0 16px', padding: 0, display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {chips.map((c) => (
                <li key={c.key}>
                  <button type='button' onClick={() => change(c.patch)} aria-label={`Remove filter ${c.label}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 36, padding: '0 12px', borderRadius: 999, border: `1px solid ${brand.primary}55`, background: `${brand.primary}10`, cursor: 'pointer', textTransform: c.key === 'category' || c.key === 'sub' ? 'capitalize' : undefined }}>
                    {c.label}<X size={14} aria-hidden />
                  </button>
                </li>
              ))}
              <li><button type='button' onClick={() => onQuery({ ...EMPTY_QUERY, sort: query.sort })} style={{ minHeight: 36, padding: '0 8px', background: 'none', border: 0, textDecoration: 'underline', cursor: 'pointer' }}>Clear all</button></li>
            </ul>
          )}
          {result.error && (
            <div role='alert' style={{ padding: 16, borderRadius: 12, background: '#fef2f2', color: '#991b1b' }}>
              Products could not be loaded. {retry && <button type='button' onClick={retry} style={{ background: 'none', border: 0, textDecoration: 'underline', color: 'inherit', cursor: 'pointer', minHeight: 44 }}>Try again</button>}
            </div>
          )}
          {!result.loading && !result.error && !result.items?.length && (
            <div style={{ padding: 24, border: '1px dashed #d1d5db', borderRadius: radius(14), textAlign: 'center' }}>
              <p style={{ margin: '0 0 12px', fontWeight: 600 }}>{filtersActive(query) ? 'No products match these filters.' : 'No products are available online yet.'}</p>
              {filtersActive(query) && <button type='button' onClick={() => onQuery({ ...EMPTY_QUERY, sort: query.sort })} style={{ minHeight: 44, padding: '0 18px', borderRadius: btnRadius(), border: 0, background: brand.primary, color: brand.onPrimary, fontWeight: 700, cursor: 'pointer' }}>Clear all filters</button>}
            </div>
          )}
          {result.items?.length > 0 && (
            <div aria-busy={result.loading || undefined} style={{ opacity: result.loading ? 0.6 : 1, transition: 'opacity .15s' }}>
              <ProductGridList items={result.items} ctx={ctx} brand={brand} columns='3' />
            </div>
          )}
          <Pagination page={query.page} total={total} onPage={(page) => change({ page })} brand={brand} />
        </div>
      </div>
      <FilterSheet open={sheet} onClose={() => setSheet(false)} query={query} facets={result.facets} onApply={onQuery} brand={brand} />
    </div>
  )
}

// state: { loading, error, item }
export function ProductView({ state, ctx, brand, backTo = '/shop', retry }) {
  const [image, setImage] = useState(0)
  const item = state.item
  if (state.loading) return <div style={{ ...pageWrap }}><p role='status'>Loading product…</p></div>
  if (state.error) return <div style={{ ...pageWrap }} role='alert'><p>The product could not be loaded.</p>{retry && <button type='button' onClick={retry} style={{ minHeight: 44 }}>Try again</button>}</div>
  if (!item) {
    return (
      <div style={{ ...pageWrap, textAlign: 'center' }}>
        <h1 style={{ marginTop: 0 }}>Product not available</h1>
        <p style={{ color: '#4b5563' }}>This product is not sold on this website at the moment.</p>
        <SiteLink to='/shop' ctx={ctx} style={{ color: brand.primary, fontWeight: 700 }}>Browse the shop</SiteLink>
      </div>
    )
  }
  const images = item.images?.length ? item.images : []
  return (
    <div style={{ ...pageWrap }}>
      <SiteLink to={backTo} ctx={ctx} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 44, color: brand.primary, fontWeight: 600, marginBottom: 12 }}><ArrowLeft size={16} aria-hidden /> Back to shop</SiteLink>
      <div className='cw-product'>
        <div>
          {images.length
            ? <img src={images[image] || images[0]} alt={item.name} style={{ width: '100%', aspectRatio: '1/1', objectFit: 'contain', background: '#f9fafb', borderRadius: radius(18), display: 'block' }} />
            : <div aria-hidden style={{ aspectRatio: '1/1', borderRadius: radius(18), background: '#f3f4f6' }} />}
          {images.length > 1 && (
            <ul role='list' aria-label='More images' style={{ listStyle: 'none', margin: '10px 0 0', padding: 0, display: 'flex', gap: 8, overflowX: 'auto' }}>
              {images.map((src, i) => (
                <li key={src}><button type='button' onClick={() => setImage(i)} aria-label={`Show image ${i + 1}`} aria-pressed={i === image} style={{ padding: 0, border: `2px solid ${i === image ? brand.primary : 'transparent'}`, borderRadius: 10, background: 'none', cursor: 'pointer' }}>
                  <img src={src} alt='' style={{ width: 64, height: 64, objectFit: 'cover', borderRadius: 8, display: 'block' }} />
                </button></li>
              ))}
            </ul>
          )}
        </div>
        <div style={{ minWidth: 0 }}>
          {item.category && <p style={{ margin: '0 0 6px', textTransform: 'uppercase', letterSpacing: '.08em', fontSize: 12, fontWeight: 700, color: brand.primary }}>{item.category}</p>}
          <h1 style={{ margin: '0 0 6px', fontSize: 'clamp(24px,3.6vw,34px)', lineHeight: 1.2 }}>{item.name}</h1>
          {item.generic_name && <p style={{ margin: '0 0 12px', color: '#4b5563' }}>{item.generic_name}</p>}
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', margin: '12px 0 18px' }}>
            <strong style={{ fontSize: 26 }}>{formatNaira(item.price_kobo)}</strong><Availability item={item} />
          </div>
          <AddToCart item={item} ctx={ctx} brand={brand} />
          {item.description && <div style={{ marginTop: 24 }}><h2 style={{ fontSize: 18, margin: '0 0 8px' }}>About this product</h2><p style={{ margin: 0, lineHeight: 1.7, whiteSpace: 'pre-line', color: '#374151' }}>{item.description}</p></div>}
          {item.warnings && <div style={{ marginTop: 18, padding: 14, borderRadius: 12, background: '#fffbeb', color: '#92400e' }}><strong>Warnings:</strong> <span style={{ whiteSpace: 'pre-line' }}>{item.warnings}</span></div>}
          <p style={{ marginTop: 18, fontSize: 13, color: '#6b7280' }}>Prices and availability come from the business's own stock and are checked again when you pay.</p>
        </div>
      </div>
    </div>
  )
}

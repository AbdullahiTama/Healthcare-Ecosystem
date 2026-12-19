// Commerce > Products: every inventory product with its online listing, where it is published, its stock, and what it
// still needs. One table for both channels; the product drawer edits a listing, Add product lists a product or creates
// one. Rows come from the shared catalogue (one product table, one stock count), so nothing here can drift from Inventory.
import { useMemo, useState } from 'react'
import { Package, Plus, RefreshCw } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { SectionCard, DataTable, Empty, FilterBar, SearchBar, Sel, TealBtn, GhostBtn, ConfirmDialog } from '../../../components/ui'
import CommerceBadge, { ChannelBadges } from '../components/CommerceBadge'
import ProductDrawer from '../components/ProductDrawer'
import AddProductDialog from '../components/AddProductDialog'
import { PUBLICATION_OPTIONS, channelsOf, isLive, publicationBlockers } from '../services/publication'
import { LISTING_CATEGORIES } from '../services/listing'
import { LISTING_STATUSES, formatNaira } from '../services/commerceStatus'
import { BULK_ACTIONS, bulkSummary, filterProductRows, runBulkAction } from '../services/productTable'
import { addProductToStore } from '../services/addProduct'
import { productRepository } from '../../inventory/repositories'
import { productCapMessage } from '../../../lib/planLimits'
import { usePlanGate } from '../../../hooks/usePlanGate'

const { gray600, gray500, navy, warning, success } = theme

const STATUS_FILTERS = [
  { value: 'all', label: 'All products' }, { value: 'listed', label: 'Listed online' }, { value: 'unlisted', label: 'Not listed yet' },
  ...Object.entries(LISTING_STATUSES).map(([value, s]) => ({ value, label: s.label })),
]
const STOCK_FILTERS = [{ value: 'all', label: 'Any stock' }, { value: 'in', label: 'In stock' }, { value: 'low', label: 'Low stock' }, { value: 'out', label: 'Out of stock' }]

const onlineKobo = (r) => r.ecommerce?.ecommerce_price_kobo ?? (r.product.price != null ? Math.round(Number(r.product.price) * 100) : null)

export default function ProductsSection({ brand, rows, products, loading, error, onRetry, onChanged, approved, perms, canPublish, repo, showToast, initialFilter = {} }) {
  const [filters, setFilters] = useState({ search: '', status: 'all', channel: 'all', stock: 'all', category: 'all', ...initialFilter })
  const [open, setOpen] = useState(null) // { row, tab }
  const [adding, setAdding] = useState(false)
  const [selected, setSelected] = useState(() => new Set())
  const [bulk, setBulk] = useState('')
  const [confirmBulk, setConfirmBulk] = useState(false)
  const [bulkBusy, setBulkBusy] = useState(false)
  const [bulkResult, setBulkResult] = useState(null)
  const [pausingId, setPausingId] = useState('')
  const plan = usePlanGate(showToast)

  const visible = useMemo(() => filterProductRows(rows, filters), [rows, filters])
  const chosen = rows.filter((r) => selected.has(r.product.id))
  const set = (k) => (v) => { setFilters((p) => ({ ...p, [k]: v || 'all' })); setSelected(new Set()) }
  const toggleRow = (id) => setSelected((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const allShownSelected = visible.length > 0 && visible.every((r) => selected.has(r.product.id))

  async function pauseRow(row) {
    setPausingId(row.product.id)
    try {
      await repo.setStatus(brand.id, row.product.id, 'Paused')
      showToast(`${row.product.name} paused. It is hidden on every channel until you activate it again.`, { type: 'success' })
      onChanged()
    } catch (e) { showToast(e.message || 'Could not pause', { type: 'error' }) }
    setPausingId('')
  }

  async function runBulk() {
    setConfirmBulk(false); setBulkBusy(true); setBulkResult(null)
    try {
      const result = await runBulkAction(chosen, bulk, { repo, businessId: brand.id })
      setBulkResult({ action: bulk, ...result })
      showToast(bulkSummary(bulk, result), { type: result.failed.length ? 'warning' : 'success' })
      setSelected(new Set())
      onChanged()
    } finally { setBulkBusy(false) }
  }

  function openAdd() {
    if (!approved) { showToast('Apply for the online store in Settings before adding products to it.', { type: 'warning' }); return }
    setAdding(true)
  }

  // Add product's steps (services/addProduct.js). The plan checks are the same as Inventory's.
  const checkPlan = () => {
    if (!plan.allow('adding products')) return false
    const cap = productCapMessage(brand?.plan, (products || []).length)
    if (cap) { showToast(cap, { type: 'warning' }); return false }
    return true
  }
  async function submitAdd(request) {
    const result = await addProductToStore({
      businessId: brand.id, ...request, perms: { canEditStock: !!perms?.canEditStock, canSeeCost: !!perms?.canViewCostPrice },
      repos: { products: productRepository, ecommerce: repo },
    })
    onChanged({ productAdded: request.mode === 'new' })
    return result
  }

  if (!canPublish) return null

  return (
    <SectionCard title='Products' sub='One catalogue for every channel. Set up a listing once, then publish it on CareFind, your website, both or neither.'
      actions={(
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <GhostBtn type='button' onClick={() => onChanged()} aria-label='Refresh products'><RefreshCw size={14} aria-hidden /> Refresh</GhostBtn>
          <TealBtn type='button' onClick={openAdd}><Plus size={14} aria-hidden /> Add product</TealBtn>
        </div>
      )}>
      {!approved && <p role='status' style={{ margin: '0 0 12px', fontSize: 13, color: warning }}>Your online store is not approved yet. Apply in Settings; until then listings cannot be saved or published.</p>}
      <FilterBar label='Product filters' right={(
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: gray600 }}>
          <input type='checkbox' checked={allShownSelected} disabled={visible.length === 0} onChange={() => setSelected(allShownSelected ? new Set() : new Set(visible.map((r) => r.product.id)))} />
          Select all {visible.length} shown
        </label>
      )}>
        <SearchBar label='Search products' value={filters.search} onChange={(v) => setFilters((p) => ({ ...p, search: v }))} placeholder='Name, generic name or barcode' />
        <Sel id='products-status' aria-label='Listing status' value={filters.status === 'all' ? '' : filters.status} onChange={set('status')} placeholder='All products' options={STATUS_FILTERS.slice(1)} />
        <Sel id='products-channel' aria-label='Published on' value={filters.channel === 'all' ? '' : filters.channel} onChange={set('channel')} placeholder='All channels' options={PUBLICATION_OPTIONS.map((o) => ({ value: o.value, label: o.label }))} />
        <Sel id='products-stock' aria-label='Stock' value={filters.stock === 'all' ? '' : filters.stock} onChange={set('stock')} placeholder='Any stock' options={STOCK_FILTERS.slice(1)} />
        <Sel id='products-category' aria-label='Shop category' value={filters.category === 'all' ? '' : filters.category} onChange={set('category')} placeholder='All shop categories' options={LISTING_CATEGORIES} />
      </FilterBar>

      {selected.size > 0 && (
        <div role='region' aria-label='Bulk actions' style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', margin: '12px 0', padding: 10, borderRadius: 10, background: theme.tealMist }}>
          <strong style={{ fontSize: 13, color: navy }}>{selected.size} selected</strong>
          <Sel id='products-bulk' aria-label='Action for the selected products' value={bulk} onChange={setBulk} placeholder='Choose an action' options={BULK_ACTIONS.map((a) => ({ value: a.key, label: a.label }))} />
          <TealBtn type='button' onClick={() => setConfirmBulk(true)} disabled={!bulk || bulkBusy}>{bulkBusy ? 'Working…' : 'Apply'}</TealBtn>
          <GhostBtn type='button' onClick={() => setSelected(new Set())}>Clear selection</GhostBtn>
          <span style={{ fontSize: 12, color: gray600, flexBasis: '100%' }}>Each product is checked by the server on its own; a product that cannot be changed is left as it is and listed below.</span>
        </div>
      )}
      {bulkResult && (bulkResult.skipped.length > 0 || bulkResult.failed.length > 0) && (
        <div role='status' style={{ margin: '12px 0', padding: 10, borderRadius: 10, background: theme.warningBg, fontSize: 12 }}>
          <strong>{bulkSummary(bulkResult.action, bulkResult)}</strong>
          <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
            {[...bulkResult.failed, ...bulkResult.skipped].map((x, i) => <li key={i}>{x.name}: {x.reason}</li>)}
          </ul>
          <GhostBtn type='button' onClick={() => setBulkResult(null)}>Dismiss</GhostBtn>
        </div>
      )}

      <div style={{ marginTop: 12 }}>
        <DataTable
          rows={visible.map((r) => ({ ...r, id: r.product.id }))}
          pageSize={25}
          loading={loading}
          error={error}
          onRetry={onRetry}
          count={`${visible.length} products`}
          empty={rows.length === 0
            ? <Empty icon={<Package size={36} />} title='No products yet' description='Add a product to start selling online.' action='Add product' onAction={openAdd} />
            : <Empty icon={<Package size={36} />} title='No products match these filters' description='Clear a filter or search for something else.' />}
          columns={[
            { key: 'select', label: 'Select',
              render: (r) => <input type='checkbox' aria-label={`Select ${r.product.name}`} checked={selected.has(r.product.id)} onChange={() => toggleRow(r.product.id)} /> },
            { key: 'name', label: 'Product', sortable: true, sortValue: (r) => r.product.name.toLowerCase(), render: (r) => (
              <div>
                <div style={{ fontWeight: 700, color: navy, fontSize: 13 }}>{r.product.name}</div>
                {r.product.generic_name && <div style={{ fontSize: 11, color: gray500 }}>{r.product.generic_name}</div>}
              </div>
            ) },
            { key: 'stock', label: 'Stock', sortable: true, sortValue: (r) => Number(r.product.stock ?? 0), render: (r) => <CommerceBadge kind='stock' value={r.product} /> },
            { key: 'price', label: 'Online price', sortable: true, sortValue: onlineKobo, render: (r) => <span style={{ fontWeight: 700, fontSize: 12 }}>{formatNaira(onlineKobo(r))}</span> },
            { key: 'status', label: 'Listing', sortable: true, sortValue: (r) => (r.ecommerce ? r.status : ''), render: (r) => (r.ecommerce ? <CommerceBadge kind='listing' value={r.status} /> : <span style={{ fontSize: 12, color: gray500 }}>Not listed</span>) },
            { key: 'channels', label: 'Published on', render: (r) => <ChannelBadges channels={channelsOf(r.ecommerce)} live={isLive(r.ecommerce)} /> },
            { key: 'needs', label: 'Needs', render: (r) => {
              if (!r.ecommerce) return <span style={{ fontSize: 11, color: gray500 }}>An online listing</span>
              // what the drawer would list too; photos are counted there (they are not loaded for the table)
              const missing = publicationBlockers({ approved, listing: r.ecommerce, imageCount: 1 }).filter((b) => !/^Activate/.test(b))
              return missing.length ? <span style={{ fontSize: 11, color: warning }}>{missing.join(' ')}</span> : <span style={{ fontSize: 11, color: success }}>Ready</span>
            } },
          ]}
          actions={(r) => (
            <div style={{ display: 'flex', gap: 6 }}>
              <TealBtn type='button' onClick={() => setOpen({ row: r, tab: r.ecommerce ? 'general' : 'listing' })} aria-label={`${r.ecommerce ? 'Manage' : 'Set up'} ${r.product.name}`}>{r.ecommerce ? 'Manage' : 'Set up'}</TealBtn>
              {r.ecommerce?.status === 'Active' && (
                <GhostBtn type='button' onClick={() => pauseRow(r)} disabled={pausingId === r.product.id} aria-busy={pausingId === r.product.id} aria-label={`Pause ${r.product.name}`}>{pausingId === r.product.id ? 'Pausing…' : 'Pause'}</GhostBtn>
              )}
            </div>
          )}
        />
      </div>

      {open && (
        <ProductDrawer key={open.row.product.id} row={open.row} initialTab={open.tab} businessId={brand.id} approved={approved} perms={perms} canPublish={canPublish}
          repo={repo} showToast={showToast} onClose={() => setOpen(null)} onChanged={() => onChanged()} />
      )}
      {adding && (
        <AddProductDialog show onClose={() => setAdding(false)} businessId={brand.id} rows={rows} products={products} perms={{ canEditStock: !!perms?.canEditStock, canSeeCost: !!perms?.canViewCostPrice }}
          approved={approved} onSubmit={submitAdd} checkPlan={checkPlan}
          onOpenListing={(row) => { setAdding(false); setOpen({ row: { ...row, status: row.status || row.ecommerce?.status }, tab: 'general' }) }} />
      )}
      <ConfirmDialog show={confirmBulk} title='Apply to the selected products?' confirmLabel='Apply' danger={false} busy={bulkBusy}
        consequence={`${BULK_ACTIONS.find((a) => a.key === bulk)?.label || ''}: ${selected.size} product${selected.size === 1 ? '' : 's'}. Products this does not apply to are left as they are.`}
        onConfirm={runBulk} onClose={() => setConfirmBulk(false)} />
    </SectionCard>
  )
}

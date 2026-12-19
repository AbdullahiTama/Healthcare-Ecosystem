// Add product: list an inventory product online, or create a new product and its listing in one go. The steps and
// their rules are services/addProduct.js; this is the form. Nothing is published unless the person switches on
// "Activate and publish now" and picks channels, and even then the database decides (set_product_publication).
import { useMemo, useState } from 'react'
import { Search, Package, ImagePlus, X, CheckCircle2, AlertTriangle } from 'lucide-react'
import { SALE_TYPES, SALE_TYPE_LABELS, unitLabel, unitsForSaleType, isUnitValidForSaleType } from '@care-ecosystem/shared-marketplace'
import { theme } from '../../../styles/theme'
import { Modal, Inp, Sel, Textarea, Toggle, TealBtn, GhostBtn, Empty, Pill } from '../../../components/ui'
import CategoryField from '../../inventory/components/CategoryField'
import { useProductCategories } from '../../inventory/hooks/useProductCategories'
import { createDuplicateIndex } from '../../../lib/productMatches'
import { LISTING_CATEGORIES, emptyListingForm } from '../services/listing'
import { CHANNELS } from '../services/publication'
import { addProductProblems, emptyNewProduct, listableProducts } from '../services/addProduct'
import CommerceBadge from './CommerceBadge'

const { gray600, gray500, border, tealDeep, tealMist, danger, success, warning } = theme
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif']

function Group({ title, description, children }) {
  return (
    <fieldset style={{ border: `1px solid ${border}`, borderRadius: 12, padding: '12px 14px 14px', margin: 0, minWidth: 0 }}>
      <legend style={{ fontWeight: 700, fontSize: 14, padding: '0 6px' }}>{title}</legend>
      {description && <p style={{ margin: '0 0 10px', fontSize: 12, color: gray600 }}>{description}</p>}
      <div style={{ display: 'grid', gap: 12 }}>{children}</div>
    </fieldset>
  )
}

const grid2 = { display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' }

// `rows`: mergeInventoryStatus rows of the shared catalogue. `onSubmit(request)` runs addProductToStore and resolves to
// its result. `onOpenListing(row)` opens an existing listing. `checkPlan()` returns false when the plan stops adding.
export default function AddProductDialog({ show, onClose, businessId, rows, products, perms, approved, onSubmit, onOpenListing, checkPlan }) {
  const [mode, setMode] = useState('inventory')
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('all')
  const [picked, setPicked] = useState(null)
  const [form, setForm] = useState(emptyNewProduct)
  const [listing, setListing] = useState(() => emptyListingForm(null))
  const [files, setFiles] = useState([])
  const [activate, setActivate] = useState(false)
  const [channels, setChannels] = useState({ carefind: false, website: false })
  const [submitted, setSubmitted] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [duplicate, setDuplicate] = useState(null)
  const [result, setResult] = useState(null)
  const productCategories = useProductCategories(businessId, products)
  const duplicates = useMemo(() => createDuplicateIndex(products || []), [products])

  const choices = useMemo(() => listableProducts(rows || [], { search, category }), [rows, search, category])
  const categories = useMemo(() => Array.from(new Set((rows || []).map((r) => r.product.cat || r.product.category).filter(Boolean))).sort(), [rows])
  const existing = mode === 'inventory' ? picked : null
  const problems = addProductProblems({ mode, form, listing, existing, channels, activate })
  const show_ = (k) => (submitted ? problems[k] : undefined)
  const f = (k, v) => setForm((p) => ({ ...p, [k]: v }))
  const l = (k, v) => setListing((p) => ({ ...p, [k]: v }))
  const isService = form.cat === 'Services'

  const pick = (row) => {
    setPicked(row)
    setListing((p) => ({ ...emptyListingForm(row.product), description: p.description, category: p.category }))
  }
  const addFiles = (list) => {
    const next = [...list].filter((file) => IMAGE_TYPES.includes(file.type) && file.size > 0 && file.size <= 5 * 1024 * 1024)
    if (next.length < list.length) setError('Photos must be JPEG, PNG, WebP or GIF, up to 5 MB each.')
    setFiles((prev) => [...prev, ...next].slice(0, 8))
  }

  async function submit(allowDuplicate = false) {
    setSubmitted(true); setError('')
    if (Object.keys(problems).length) return
    if (mode === 'new') {
      if (checkPlan && !checkPlan()) return
      if (!allowDuplicate && form.name.trim().length > 3) {
        const dupe = duplicates.find(form.name.trim(), (form.generic_name || '').trim())
        if (dupe) { setDuplicate(dupe); return }
      }
    }
    setDuplicate(null); setBusy(true)
    try {
      const res = await onSubmit({ mode, form, existing, listing, files, activate, channels })
      setResult(res)
    } catch (e) {
      // only the inventory step throws: nothing was written
      setError(e.message || 'Could not add the product. Please try again.')
    } finally { setBusy(false) }
  }

  if (!show) return null

  if (result) {
    return (
      <Modal show onClose={onClose} title={result.ok ? 'Product added' : 'Product added, with something left to do'} size='lg'
        footer={(
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <GhostBtn type='button' onClick={onClose}>Done</GhostBtn>
            {result.listing && <TealBtn type='button' onClick={() => onOpenListing({ product: result.product, ecommerce: result.listing })}>Open the listing</TealBtn>}
          </div>
        )}>
        <ul aria-label='What was done' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8 }}>
          {result.steps.map((s, i) => (
            <li key={`${s.key}-${i}`} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 13 }}>
              {s.ok ? <CheckCircle2 size={16} color={success} aria-hidden /> : <AlertTriangle size={16} color={warning} aria-hidden />}
              <span>{s.message}</span>
            </li>
          ))}
        </ul>
        {!activate && <p style={{ margin: '12px 0 0', fontSize: 13, color: gray600 }}>The listing is saved but not published. Activate it and choose its channels when it is ready.</p>}
      </Modal>
    )
  }

  return (
    <Modal show onClose={onClose} title='Add product' size='lg' preventBackdropClose
      footer={(
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          {submitted && Object.keys(problems).length > 0 && <span role='alert' style={{ fontSize: 12, color: danger, marginRight: 'auto' }}>Fix the highlighted fields.</span>}
          <GhostBtn type='button' onClick={onClose} disabled={busy}>Cancel</GhostBtn>
          <TealBtn type='button' onClick={() => submit(false)} disabled={busy}>{busy ? 'Adding…' : 'Add product'}</TealBtn>
        </div>
      )}>
      <div style={{ display: 'grid', gap: 14 }}>
        {!approved && <p role='status' style={{ margin: 0, padding: 10, borderRadius: 8, background: theme.warningBg, color: warning, fontSize: 13 }}>Your Online Store is not approved yet. Apply in Settings first; listings can only be saved for an approved store.</p>}
        {error && <p role='alert' style={{ margin: 0, padding: 10, borderRadius: 8, background: theme.dangerBg, color: danger, fontSize: 13 }}>{error}</p>}

        <div role='radiogroup' aria-label='Where does the product come from?' style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {[['inventory', 'From my inventory', 'Sell something you already stock'], ['new', 'A new product', 'Add it to inventory and sell it online']].map(([key, label, sub]) => (
            <label key={key} style={{ flex: '1 1 220px', display: 'flex', gap: 8, alignItems: 'flex-start', padding: 12, borderRadius: 10, cursor: 'pointer', border: `2px solid ${mode === key ? tealDeep : border}`, background: mode === key ? tealMist : '#fff' }}>
              <input type='radio' name='add-product-mode' value={key} checked={mode === key} onChange={() => { setMode(key); setSubmitted(false) }} />
              <span><strong style={{ fontSize: 14 }}>{label}</strong><span style={{ display: 'block', fontSize: 12, color: gray600 }}>{sub}</span></span>
            </label>
          ))}
        </div>

        {mode === 'inventory' ? (
          <Group title='Choose an inventory product' description='Stock, prices and the product itself stay in Inventory. A product can have one online listing.'>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <div style={{ flex: '1 1 220px', display: 'flex', alignItems: 'center', gap: 8, border: `1px solid ${border}`, borderRadius: 8, padding: '0 10px', background: '#fff' }}>
                <Search size={14} color={gray500} aria-hidden />
                <input aria-label='Search inventory' value={search} onChange={(e) => setSearch(e.target.value)} placeholder='Name, generic name or barcode' style={{ flex: 1, border: 'none', outline: 'none', padding: '9px 0', fontSize: 13 }} />
              </div>
              <Sel id='ap-filter-category' aria-label='Inventory category' value={category === 'all' ? '' : category} onChange={(v) => setCategory(v || 'all')} placeholder='All categories' options={categories} />
            </div>
            {show_('product') && <p role='alert' style={{ margin: 0, fontSize: 12, color: danger }}>{problems.product}</p>}
            {choices.length === 0 ? <Empty icon={<Package size={32} />} title='No products match' description='Try another search, or add a new product.' /> : (
              <ul aria-label='Inventory products' style={{ listStyle: 'none', margin: 0, padding: 0, maxHeight: 280, overflowY: 'auto', border: `1px solid ${border}`, borderRadius: 10 }}>
                {choices.slice(0, 100).map((r) => {
                  const selected = picked?.product.id === r.product.id
                  return (
                    <li key={r.product.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderBottom: `1px solid ${border}`, background: selected ? tealMist : '#fff' }}>
                      <label style={{ flex: 1, minWidth: 0, display: 'flex', gap: 10, alignItems: 'center', cursor: r.alreadyListed ? 'default' : 'pointer' }}>
                        <input type='radio' name='add-product-pick' checked={selected} disabled={r.alreadyListed} onChange={() => pick(r)} />
                        <span style={{ minWidth: 0 }}>
                          <strong style={{ fontSize: 13 }}>{r.product.name}</strong>
                          {r.product.generic_name && <span style={{ fontSize: 12, color: gray500 }}> · {r.product.generic_name}</span>}
                          <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
                            <CommerceBadge kind='stock' value={r.product} />
                            {r.alreadyListed && <CommerceBadge kind='listing' value={r.status} />}
                          </span>
                        </span>
                      </label>
                      {r.alreadyListed && <GhostBtn type='button' onClick={() => onOpenListing(r)} aria-label={`Open the listing of ${r.product.name}`}>Already listed: open</GhostBtn>}
                    </li>
                  )
                })}
              </ul>
            )}
            {choices.length > 100 && <p style={{ margin: 0, fontSize: 12, color: gray500 }}>Showing the first 100 of {choices.length}. Search to narrow the list.</p>}
          </Group>
        ) : (
          <>
            <Group title='Basic information'>
              <Inp id='ap-name' label='Product name' required value={form.name} onChange={(v) => f('name', v)} error={show_('product') && !form.name.trim() ? problems.product : undefined} />
              <div style={grid2}>
                <Inp id='ap-generic' label='Generic name' value={form.generic_name} onChange={(v) => f('generic_name', v)} />
                <Inp id='ap-barcode' label='Barcode' value={form.barcode} onChange={(v) => f('barcode', v)} />
              </div>
              <CategoryField id='add-product-category' label='Inventory category' value={form.cat} onChange={(v) => f('cat', v)} categories={productCategories.categories} onCreate={productCategories.create} />
            </Group>
            <Group title='Pricing' description='The selling price used in your shop and, unless you set an online price below, online.'>
              <div style={grid2}>
                <Inp id='ap-price' label='Selling price (₦)' type='number' inputMode='decimal' value={form.price} onChange={(v) => f('price', v)} />
                <Inp id='ap-wholesale' label='Wholesale price (₦)' type='number' inputMode='decimal' value={form.wholesale_price} onChange={(v) => f('wholesale_price', v)} />
                {perms.canSeeCost && <Inp id='ap-cost' label='Cost price (₦)' type='number' inputMode='decimal' value={form.cost_price} onChange={(v) => f('cost_price', v)} helperText='Never shown to customers.' />}
              </div>
              {show_('product') && form.name.trim() && <p role='alert' style={{ margin: 0, fontSize: 12, color: danger }}>{problems.product}</p>}
            </Group>
            {!isService && (
              <Group title='Inventory' description={perms.canEditStock ? 'Opening stock is recorded as the first stock count.' : 'You can add the product; someone with "Edit stock" records its stock in Inventory.'}>
                <div style={grid2}>
                  {perms.canEditStock && <Inp id='ap-stock' label='Opening stock' type='number' inputMode='numeric' value={form.stock} onChange={(v) => f('stock', v)} />}
                  <Inp id='ap-reorder' label='Reorder level' type='number' inputMode='numeric' value={form.reorder_level} onChange={(v) => f('reorder_level', v)} placeholder='1' />
                  <Inp id='ap-expiry' label='Expiry date' type='date' value={form.expiry_date} onChange={(v) => f('expiry_date', v)} />
                </div>
                <div style={grid2}>
                  <Sel id='ap-sale-type' label='Sold as' value={form.sale_type} onChange={(t) => setForm((p) => ({ ...p, sale_type: t, price_unit: isUnitValidForSaleType(p.price_unit, t) ? p.price_unit : '' }))} options={SALE_TYPES.map((t) => ({ value: t, label: SALE_TYPE_LABELS[t] }))} />
                  <Sel id='ap-unit' label='Price per' value={form.price_unit} onChange={(v) => f('price_unit', v)} placeholder='Choose a unit' options={unitsForSaleType(form.sale_type).map((u) => ({ value: u, label: unitLabel(u) }))} />
                </div>
              </Group>
            )}
          </>
        )}

        <Group title='Online listing' description='What customers read on CareFind and your website.'>
          <Textarea id='ap-description' label='Description' required value={listing.description} onChange={(v) => l('description', v)} rows={3} placeholder='What it is, the strength and pack size, who it is for' error={show_('description')} />
          <div style={grid2}>
            <Sel id='ap-shop-category' label='Shop category' required value={listing.category} onChange={(v) => l('category', v)} placeholder='Choose a category' options={LISTING_CATEGORIES} error={show_('category')} />
            <Inp id='ap-online-price' label='Online price (₦)' type='number' inputMode='decimal' value={listing.ecommerce_price} onChange={(v) => l('ecommerce_price', v)} placeholder='Blank: the selling price' error={show_('ecommerce_price')} />
          </div>
          <Toggle label='Prescription required' desc='A product that needs a prescription stays hidden from public channels.' value={listing.prescription_required} onChange={(v) => l('prescription_required', v)} />
          <Textarea id='ap-warnings' label='Warnings and usage' value={listing.warnings} onChange={(v) => l('warnings', v)} rows={2} placeholder='Dosage guidance, contraindications, storage' />
          <Textarea id='ap-restrictions' label='Restrictions' value={listing.restrictions} onChange={(v) => l('restrictions', v)} rows={2} placeholder='Age limit or legal restriction' />
        </Group>

        <Group title='Photos' description='At least one photo is needed before the listing can be activated. The first is the cover.'>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, alignSelf: 'flex-start', padding: '8px 12px', borderRadius: 8, border: `1px solid ${tealDeep}`, background: tealMist, color: tealDeep, fontWeight: 700, fontSize: 13, cursor: 'pointer' }}>
            <ImagePlus size={14} aria-hidden /> Choose photos
            <input type='file' accept={IMAGE_TYPES.join(',')} multiple onChange={(e) => { addFiles(e.target.files || []); e.target.value = '' }} style={{ display: 'none' }} aria-label='Choose product photos' />
          </label>
          {files.length > 0 && (
            <ul aria-label='Chosen photos' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {files.map((file, i) => (
                <li key={`${file.name}-${i}`} style={{ display: 'inline-flex', gap: 6, alignItems: 'center', padding: '4px 8px', border: `1px solid ${border}`, borderRadius: 8, fontSize: 12 }}>
                  {i === 0 && <Pill label='Cover' type='teal' />} {file.name}
                  <button type='button' onClick={() => setFiles((p) => p.filter((_, j) => j !== i))} aria-label={`Remove ${file.name}`} style={{ border: 0, background: 'none', cursor: 'pointer', display: 'inline-flex' }}><X size={14} aria-hidden /></button>
                </li>
              ))}
            </ul>
          )}
        </Group>

        <Group title='Sales channels' description='Leave this off to save the listing as a draft. Publishing is checked again by the server: an incomplete, restricted or prescription-only listing is refused.'>
          <Toggle label='Activate and publish now' value={activate} onChange={(v) => { setActivate(v); if (!v) setChannels({ carefind: false, website: false }) }} />
          {activate && CHANNELS.map((c) => (
            <label key={c.key} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
              <input type='checkbox' checked={!!channels[c.key]} onChange={(e) => setChannels((p) => ({ ...p, [c.key]: e.target.checked }))} />
              <span><strong>{c.label}</strong> <span style={{ color: gray600 }}>{c.hint}</span></span>
            </label>
          ))}
          {show_('channels') && <p role='alert' style={{ margin: 0, fontSize: 12, color: danger }}>{problems.channels}</p>}
        </Group>

        {duplicate && (
          <div role='alert' style={{ padding: 12, borderRadius: 10, background: theme.warningBg, fontSize: 13 }}>
            <strong>{duplicate.name}</strong> is already in your inventory and looks like the same product.
            <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
              <GhostBtn type='button' onClick={() => { const row = (rows || []).find((r) => r.product.id === duplicate.id); setMode('inventory'); setDuplicate(null); if (row) { setSearch(row.product.name); if (!row.ecommerce) pick(row) } }}>Use the existing product</GhostBtn>
              <GhostBtn type='button' onClick={() => submit(true)}>It is different: add it anyway</GhostBtn>
            </div>
          </div>
        )}
      </div>
    </Modal>
  )
}

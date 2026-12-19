// One product, everything about selling it, in a drawer: General, Inventory, Pricing, Media, Online listing, Channels.
// The inventory product (name, stock, prices) is shown here and edited in Inventory, where stock changes are recorded
// with a reason and prices follow "Edit prices"; this drawer edits the online listing, its photos and where it is
// published. Every change is saved by the repository and the database functions (activate, set_product_publication),
// then read back, so the drawer shows what the database holds.
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Trash2, Upload, AlertTriangle } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Modal, Inp, Sel, Textarea, Toggle, TealBtn, GhostBtn } from '../../../components/ui'
import { reorderLevelOf } from '../../../lib/reorderLevel'
import PublicationControl from './PublicationControl'
import { mergeInventoryStatus } from '../repositories'
import CommerceBadge, { ChannelBadges } from './CommerceBadge'
import { LISTING_CATEGORIES, listingFormOf, listingPayload, listingProblems } from '../services/listing'
import { channelsOf, channelLabel, isLive, publicationBlockers, publicationWarnings } from '../services/publication'
import { formatNaira } from '../services/commerceStatus'

const { gray600, border, tealDeep, tealMist, warning, bg, navy } = theme

export const PRODUCT_TABS = [
  ['general', 'General'], ['inventory', 'Inventory'], ['pricing', 'Pricing'], ['media', 'Media'], ['listing', 'Online listing'], ['channels', 'Channels'],
]

function Facts({ rows }) {
  return (
    <dl style={{ display: 'grid', gridTemplateColumns: 'minmax(120px, 40%) 1fr', gap: '8px 12px', margin: 0, fontSize: 13 }}>
      {rows.filter(Boolean).map(([k, v]) => (
        <div key={k} style={{ display: 'contents' }}>
          <dt style={{ color: gray600 }}>{k}</dt>
          <dd style={{ margin: 0, color: navy, fontWeight: 600 }}>{v ?? 'Not set'}</dd>
        </div>
      ))}
    </dl>
  )
}

const note = { margin: 0, fontSize: 12, color: gray600 }
const inventoryLink = <Link to='/dashboard/inventory' style={{ color: tealDeep, fontWeight: 700 }}>Open Inventory</Link>

export default function ProductDrawer({ row, businessId, approved, perms = {}, canPublish, repo, showToast, onClose, onChanged, initialTab = 'general' }) {
  const product = row.product
  const [tab, setTab] = useState(initialTab)
  const [listing, setListing] = useState(row.ecommerce || null)
  const [form, setForm] = useState(() => listingFormOf(row.ecommerce, product))
  const [submitted, setSubmitted] = useState(false)
  const [saving, setSaving] = useState(false)
  const [images, setImages] = useState([])
  const [imagesLoading, setImagesLoading] = useState(!!row.ecommerce?.id)
  const [uploading, setUploading] = useState(false)
  const [history, setHistory] = useState([])

  useEffect(() => {
    if (!listing?.id) return
    let live = true
    setImagesLoading(true)
    repo.getImages(listing.id).then((r) => { if (live) setImages(r || []) }).catch(() => { if (live) setImages([]) }).finally(() => { if (live) setImagesLoading(false) })
    repo.getPublicationHistory(listing.id).then((r) => { if (live) setHistory(r || []) }).catch(() => {})
    return () => { live = false }
  }, [listing?.id])

  const problems = listingProblems(form)
  const shown = (k) => (submitted ? problems[k] : undefined)
  const f = (k, v) => setForm((p) => ({ ...p, [k]: v }))
  const blockers = publicationBlockers({ approved, listing, imageCount: images.length })
  const warnings = publicationWarnings({ listing, product })

  // Read the listing back after a change: the drawer, its history and the table then show what the database holds.
  // The change is already saved, so a failed re-read is logged, not reported as a failed change.
  async function refresh() {
    onChanged?.()
    let updated = null
    try { updated = await repo.getEcommerceProduct(businessId, product.id) } catch (e) { console.error('[commerce] listing re-read failed:', e) }
    if (updated) {
      setListing(updated)
      repo.getPublicationHistory(updated.id).then(setHistory).catch(() => {})
    }
    return updated
  }

  async function saveListing() {
    setSubmitted(true)
    if (!approved) { showToast('Apply for the online store in Settings before setting up products.', { type: 'warning' }); return null }
    if (Object.keys(problems).length) return null
    setSaving(true)
    try {
      await repo.upsertEcommerceProduct(businessId, product.id, listingPayload(form))
      showToast('Online listing saved', { type: 'success' })
      return await refresh()
    } catch (e) {
      showToast(e.message || 'Could not save the listing', { type: 'error' })
      return null
    } finally { setSaving(false) }
  }

  async function upload(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (file.size === 0) { showToast('That image is empty', { type: 'warning' }); return }
    if (file.size > 5 * 1024 * 1024) { showToast('Images must be 5 MB or smaller', { type: 'warning' }); return }
    let target = listing
    if (!target) {
      target = await saveListing()
      if (!target) { showToast('Save the online listing (description and category) before adding photos.', { type: 'warning' }); setTab('listing'); return }
    }
    setUploading(true)
    try {
      await repo.addImage(target.id, file, file.type)
      setImages((await repo.getImages(target.id)) || [])
      showToast('Photo added', { type: 'success' })
    } catch (err) { showToast(err.message || 'Upload failed', { type: 'error' }) }
    setUploading(false)
  }

  async function removeImage(id) {
    try {
      await repo.deleteImage(id)
      try { await repo.updateImagePositionAfterDelete(listing.id) } catch { /* positions are tidied on the next upload */ }
      setImages((await repo.getImages(listing.id)) || [])
      showToast('Photo removed', { type: 'success' })
    } catch (e) { showToast(e.message || 'Could not remove the photo', { type: 'error' }) }
  }

  async function move(from, to) {
    if (to < 0 || to >= images.length) return
    const next = [...images]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    setImages(next.map((img, i) => ({ ...img, position: i })))
    try { await repo.reorderImages(listing.id, next.map((i) => i.id)) } catch (e) {
      showToast('Could not reorder the photos', { type: 'error' })
      setImages((await repo.getImages(listing.id).catch(() => images)) || [])
    }
  }

  // Lifecycle and channels: each throws the database's refusal, which PublicationControl shows in place.
  async function activate() {
    if (!approved) throw new Error('Apply for the online store in Settings first.')
    await repo.activate(businessId, product.id)
    showToast('Product activated. Switch on the channels where customers should find it.', { type: 'success' })
    await refresh()
  }
  async function pause() {
    await repo.setStatus(businessId, product.id, 'Paused')
    showToast('Product paused. It is hidden on every channel until you activate it again.', { type: 'success' })
    await refresh()
  }
  async function toggle(channel, on) {
    if (!listing?.id) throw new Error('Save the online listing first.')
    await repo.setPublication(listing.id, channel, on)
    showToast(`${on ? 'Published on' : 'Taken off'} ${channelLabel(channel)}`, { type: 'success' })
    await refresh()
  }

  const onlinePrice = listing?.ecommerce_price_kobo ?? (product.price != null ? Math.round(Number(product.price) * 100) : null)
  // the listing's state as the table shows it (Out of stock, Restricted, ...), recomputed from what was read back
  const status = listing ? mergeInventoryStatus([product], [{ ...listing, product_id: product.id }])[0].status : 'Not listed'

  return (
    <Modal show onClose={onClose} variant='drawer' size='lg' title={product.name}
      footer={<div style={{ display: 'flex', justifyContent: 'flex-end' }}><GhostBtn type='button' onClick={onClose}>Close</GhostBtn></div>}>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
        <CommerceBadge kind='listing' value={status} />
        <CommerceBadge kind='stock' value={product} />
        <ChannelBadges channels={channelsOf(listing)} live={isLive(listing)} />
      </div>
      <div role='tablist' aria-label='Product details' style={{ display: 'flex', gap: 4, overflowX: 'auto', borderBottom: `1px solid ${border}`, marginBottom: 14 }}>
        {PRODUCT_TABS.map(([k, label]) => (
          <button key={k} type='button' role='tab' id={`product-tab-${k}`} aria-selected={tab === k} aria-controls={`product-panel-${k}`} onClick={() => setTab(k)}
            style={{ flex: 'none', padding: '10px 12px', border: 0, background: 'none', cursor: 'pointer', fontWeight: tab === k ? 700 : 500, color: tab === k ? tealDeep : gray600, borderBottom: `2px solid ${tab === k ? tealDeep : 'transparent'}`, minHeight: 44 }}>
            {label}
          </button>
        ))}
      </div>

      <div role='tabpanel' id={`product-panel-${tab}`} aria-labelledby={`product-tab-${tab}`} style={{ display: 'grid', gap: 12 }}>
        {tab === 'general' && (
          <>
            <Facts rows={[['Name', product.name], ['Generic name', product.generic_name || null], ['Inventory category', product.cat || product.category], ['Barcode', product.barcode || null], ['Shop category', LISTING_CATEGORIES.find((c) => c.value === listing?.category)?.label || listing?.category || null]]} />
            <p style={note}>The product is the same in your shop, on CareFind and on your website. Change its name or barcode in Inventory. {inventoryLink}</p>
          </>
        )}
        {tab === 'inventory' && (
          <>
            <Facts rows={[
              ['Stock', (product.cat || product.category) === 'Services' ? 'Service (no stock)' : String(product.stock ?? 0)],
              ['Reorder level', String(reorderLevelOf(product))],
              ['Expiry date', product.expiry_date || null],
              ['Sold as', product.sale_type || null],
            ]} />
            <p style={note}>Online orders take stock from this same count when they are paid, and give it back when they are cancelled. Stock is changed in Inventory, with a reason. {inventoryLink}</p>
          </>
        )}
        {tab === 'pricing' && (
          <>
            <Facts rows={[
              ['Selling price', product.price != null ? formatNaira(Math.round(Number(product.price) * 100)) : null],
              ['Wholesale price', product.wholesale_price ? formatNaira(Math.round(Number(product.wholesale_price) * 100)) : null],
              perms.canViewCostPrice && ['Cost price', product.cost_price != null ? formatNaira(Math.round(Number(product.cost_price) * 100)) : null],
              ['Online price', onlinePrice != null ? `${formatNaira(onlinePrice)}${listing?.ecommerce_price_kobo == null ? ' (the selling price)' : ''}` : null],
            ]} />
            <p style={note}>Customers pay the online price; the order keeps the price it was sold at. Set the online price under Online listing. The cost price is never shown to customers.</p>
          </>
        )}
        {tab === 'media' && (
          <>
            {!listing && <p role='status' style={{ ...note, color: warning }}>Save the online listing first; photos belong to it.</p>}
            {imagesLoading ? <p role='status' style={note}>Loading photos…</p> : images.length === 0 ? (
              <p role='status' style={{ margin: 0, padding: 10, borderRadius: 8, background: theme.warningBg, color: warning, fontSize: 12, display: 'flex', gap: 6, alignItems: 'center' }}><AlertTriangle size={14} aria-hidden /> No photos yet. At least one is needed to activate the listing.</p>
            ) : (
              <ul aria-label='Photos' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(110px, 1fr))', gap: 8 }}>
                {images.map((img, i) => (
                  <li key={img.id} style={{ border: `1px solid ${border}`, borderRadius: 8, overflow: 'hidden', background: '#fff' }}>
                    <img src={img.url} alt={`${product.name}, photo ${i + 1}${i === 0 ? ' (cover)' : ''}`} style={{ width: '100%', height: 88, objectFit: 'cover', display: 'block' }} />
                    <div style={{ display: 'flex', gap: 4, padding: 4 }}>
                      <GhostBtn type='button' onClick={() => move(i, i - 1)} disabled={i === 0 || !canPublish} aria-label={`Move photo ${i + 1} earlier`}>↑</GhostBtn>
                      <GhostBtn type='button' onClick={() => move(i, i + 1)} disabled={i === images.length - 1 || !canPublish} aria-label={`Move photo ${i + 1} later`}>↓</GhostBtn>
                      <GhostBtn type='button' onClick={() => removeImage(img.id)} disabled={!canPublish} aria-label={`Remove photo ${i + 1}`}><Trash2 size={12} aria-hidden /></GhostBtn>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {canPublish && (
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, alignSelf: 'flex-start', padding: '8px 12px', borderRadius: 8, border: `1px solid ${tealDeep}`, background: uploading ? bg : tealMist, color: tealDeep, fontWeight: 700, fontSize: 13, cursor: uploading ? 'wait' : 'pointer' }}>
                <Upload size={14} aria-hidden /> {uploading ? 'Uploading…' : 'Add photo'}
                <input type='file' accept='image/jpeg,image/png,image/webp,image/gif' onChange={upload} disabled={uploading} style={{ display: 'none' }} aria-label='Upload product photo' />
              </label>
            )}
            <p style={note}>JPEG, PNG, WebP or GIF, up to 5 MB. The first photo is the cover.</p>
          </>
        )}
        {tab === 'listing' && (
          <>
            {!approved && <p role='status' style={{ ...note, color: warning }}>Your online store is not approved yet. Apply in Settings to save listings.</p>}
            <Textarea id='pd-description' label='Description' required value={form.description} onChange={(v) => f('description', v)} rows={3} placeholder='What it is, the strength and pack size, who it is for' error={shown('description')} disabled={!canPublish} />
            <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' }}>
              <Sel id='pd-category' label='Shop category' required value={form.category} onChange={(v) => f('category', v)} placeholder='Choose a category' options={LISTING_CATEGORIES} error={shown('category')} disabled={!canPublish} />
              <Inp id='pd-price' label='Online price (₦)' type='number' inputMode='decimal' value={form.ecommerce_price} onChange={(v) => f('ecommerce_price', v)} placeholder='Blank: the selling price' error={shown('ecommerce_price')} disabled={!canPublish} />
            </div>
            <Toggle label='Prescription required' desc='A product that needs a prescription stays hidden from public channels.' value={form.prescription_required} onChange={(v) => canPublish && f('prescription_required', v)} />
            <Textarea id='pd-warnings' label='Warnings and usage' value={form.warnings} onChange={(v) => f('warnings', v)} rows={2} placeholder='Dosage guidance, contraindications, storage' disabled={!canPublish} />
            <Textarea id='pd-restrictions' label='Restrictions' value={form.restrictions} onChange={(v) => f('restrictions', v)} rows={2} placeholder='Age limit or legal restriction' disabled={!canPublish} />
            <Toggle label='Blocked from sale (restricted)' desc='A restricted product cannot be activated or published on any channel.' value={form.is_restricted} onChange={(v) => canPublish && f('is_restricted', v)} />
            {canPublish && <TealBtn type='button' onClick={saveListing} disabled={saving} style={{ justifySelf: 'start' }}>{saving ? 'Saving…' : listing ? 'Save listing' : 'Create listing'}</TealBtn>}
            <p style={note}>Saving never publishes. Activate the listing and choose its channels under Channels.</p>
          </>
        )}
        {tab === 'channels' && (
          <>
            <PublicationControl status={listing?.status || null} restricted={!!listing?.is_restricted} channels={channelsOf(listing)} canPublish={canPublish}
              blockers={blockers} warnings={warnings} onToggle={toggle} onActivate={activate} onPause={pause} history={history} />
          </>
        )}
      </div>
    </Modal>
  )
}

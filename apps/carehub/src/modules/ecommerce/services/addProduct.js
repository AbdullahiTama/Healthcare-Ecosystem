// Add product, from Commerce: one product in the central catalogue, sold online through its listing. Two doors:
//
//   from inventory   an inventory product that has no listing yet gets one (ecommerce_products, via the repository's
//                    upsert). A product that already has a listing is never listed twice: the caller opens it instead.
//   new product      the inventory product is created through the same path Inventory uses (productRepository.create,
//                    with productFormProblem / inventoryProductPayload), so the database guards apply unchanged:
//                    guard_product_create ("Add products"), guard_product_stock (opening stock only with "Edit stock"),
//                    the plan cap and the duplicate check are the caller's, as on the Inventory page.
//
// Then, for both: the listing is saved, photos are uploaded, and only if the person asked for it the listing is
// activated and published on the channels they chose (set_product_publication, which re-checks everything). Nothing
// is published by default. Every step after the product exists reports instead of throwing, so a failed photo never
// hides that the product was created; the result says what was done and what is left.
import { inventoryProductPayload, productFormProblem } from '../../inventory/productPayload'
import { listingPayload, listingProblems } from './listing'
import { CHANNEL_KEYS, channelLabel } from './publication'

export const emptyNewProduct = () => ({
  name: '', generic_name: '', cat: 'Medicines', barcode: '', price: '', wholesale_price: '', cost_price: '', stock: '', reorder_level: '',
  expiry_date: '', sale_type: 'retail', price_unit: 'piece', min_purchase: '', list_on_carefind: true, show_price: true,
})

// Inventory products that can be listed, each marked when it already has a listing (and so must not be listed again).
export function listableProducts(rows, { search = '', category = 'all' } = {}) {
  const q = search.trim().toLowerCase()
  return rows
    .filter((r) => !q || r.product.name.toLowerCase().includes(q) || (r.product.generic_name || '').toLowerCase().includes(q) || (r.product.barcode || '') === search.trim())
    .filter((r) => category === 'all' || (r.product.cat || r.product.category) === category)
    .map((r) => ({ ...r, alreadyListed: !!r.ecommerce }))
}

// All the reasons the form cannot be submitted, keyed by field (`product` for the inventory part).
export function addProductProblems({ mode, form, listing, existing, channels, activate }) {
  const problems = {}
  if (mode === 'new') {
    const p = productFormProblem(form)
    if (p) problems.product = p
  } else if (!existing) problems.product = 'Choose a product from your inventory.'
  else if (existing.ecommerce) problems.product = 'This product already has an online listing. Open it to edit.'
  Object.assign(problems, listingProblems(listing))
  if (CHANNEL_KEYS.some((c) => channels?.[c]) && !activate) problems.channels = 'Activate the listing to publish it on a channel.'
  return problems
}

// The inventory row for a new product. Opening stock only from someone allowed to set it (the database refuses
// anything else); cost only from someone allowed to see costs.
export function newProductRow(form, { canEditStock, canSeeCost }) {
  const isService = form.cat === 'Services'
  const data = {
    name: form.name.trim(),
    generic_name: form.generic_name?.trim() || null,
    cat: form.cat,
    barcode: form.barcode?.trim() || null,
    price: form.price,
    wholesale_price: form.wholesale_price,
    cost_price: form.cost_price,
    reorder_level: form.reorder_level,
    expiry_date: form.expiry_date || null,
    list_on_carefind: form.list_on_carefind !== false,
    show_price: form.show_price !== false,
    ...(isService ? {} : { sale_type: form.sale_type || 'retail', price_unit: form.price_unit || null, min_purchase: form.min_purchase ? Number(form.min_purchase) : null }),
    stock: isService ? 999 : canEditStock ? form.stock : 0,
  }
  return inventoryProductPayload(data, { canSeeCost, isEdit: false })
}

// Runs the steps and returns { product, listing, steps: [{ key, ok, message }], ok }.
// repos: { products: productRepository, ecommerce: createEcommerceRepository() }
export async function addProductToStore({ businessId, mode, form, existing, listing, files = [], activate = false, channels = {}, perms = {}, repos, log = console }) {
  const steps = []
  const step = (key, ok, message) => { steps.push({ key, ok, message }); return ok }

  // 1. the inventory product
  let product = existing?.product || null
  if (mode === 'new') {
    const row = newProductRow(form, { canEditStock: !!perms.canEditStock, canSeeCost: !!perms.canSeeCost })
    product = await repos.products.create(businessId, row) // a refusal here stops everything: nothing else was written
    log.info?.('[commerce] product created for online sale', { product: product?.id })
    step('product', true, 'Added to your inventory.')
  }
  if (!product?.id) throw new Error('The product could not be found. Refresh and try again.')

  // 2. the listing (never a second one: the repository updates the existing row for this product)
  let saved = null
  try {
    await repos.ecommerce.upsertEcommerceProduct(businessId, product.id, listingPayload(listing))
    saved = await repos.ecommerce.getEcommerceProduct(businessId, product.id)
    step('listing', !!saved, saved ? 'Online listing saved, not published.' : 'The online listing could not be read back.')
  } catch (e) {
    log.error?.('[commerce] listing save failed', e)
    step('listing', false, `Online listing not saved: ${e.message}`)
    return { product, listing: null, steps, ok: false }
  }

  // 3. photos, in the order chosen; one failure does not stop the others
  let uploaded = 0
  for (const file of files) {
    try {
      await repos.ecommerce.addImage(saved.id, file, file.type)
      uploaded += 1
    } catch (e) {
      log.error?.('[commerce] photo upload failed', e)
      step('photo', false, `${file.name || 'A photo'} was not uploaded: ${e.message}`)
    }
  }
  if (uploaded) step('photos', true, `${uploaded} photo${uploaded === 1 ? '' : 's'} added.`)

  // 4. only when asked: activate, then publish on each chosen channel (each one is checked by the database)
  if (activate) {
    try {
      await repos.ecommerce.activate(businessId, product.id)
      step('activate', true, 'Listing activated.')
    } catch (e) {
      step('activate', false, `Not activated: ${e.message}`)
      return { product, listing: saved, steps, ok: false }
    }
    for (const channel of CHANNEL_KEYS.filter((c) => channels[c])) {
      try {
        await repos.ecommerce.setPublication(saved.id, channel, true)
        step(`publish:${channel}`, true, `Published on ${channelLabel(channel)}.`)
      } catch (e) {
        step(`publish:${channel}`, false, `Not published on ${channelLabel(channel)}: ${e.message}`)
      }
    }
  }
  const final = await repos.ecommerce.getEcommerceProduct(businessId, product.id).catch(() => saved)
  return { product, listing: final || saved, steps, ok: steps.every((s) => s.ok) }
}

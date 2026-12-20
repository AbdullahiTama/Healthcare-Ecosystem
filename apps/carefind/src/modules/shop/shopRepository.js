import { supabase } from '../../config/supabaseClient'
import { isMissingColumn } from '../../lib/dbErrors.js'

// Postgres/PostgREST codes meaning the table does not exist yet. Only these make a catalogue read an empty result:
// matching on the table name in the message also matched "permission denied for table ...", which hid a signed-out
// visitor's 401 behind an empty list.
const MISSING_TABLE_CODES = ['PGRST205', '42P01']
const isMissingTable = (error) => MISSING_TABLE_CODES.includes(String(error.code))

// The shop item's product details come from the public view carefind_products, never by embedding `products`:
// products is not readable by a visitor who is not signed in (its row security fails for anon, and it still carries
// cost_price), so an embed refused the whole shop to guests (carefind_20270206_guest_shop_read, CODE_AUDIT A51).
// reorder_level (the "Low stock" badge) was added to the view by that migration; before it is applied the read is
// retried without it.
// A shop item's own columns on its page. businesses.show_prices is the seller's "Show product prices on CareFind"
// setting: shopPriceKobo (lib/priceVisibility.js) applies it, because ecommerce_price_kobo comes straight from the table.
const DETAIL_COLUMNS = 'id,business_id,product_id,status,description,category,ecommerce_price_kobo,attributes,active_at,prescription_required,warnings,restrictions,is_restricted,businesses:carefind_businesses(show_prices,name,phone,whatsapp)'

const PRODUCT_DETAIL_COLUMNS = 'id,name,generic_name,whatsapp,price,stock,category,price_unit,sale_type,emoji,image_url,description'

async function productDetailsById(client, productIds) {
  const ids = [...new Set((productIds || []).filter(Boolean))]
  if (ids.length === 0) return new Map()
  const read = (columns) => client.from('carefind_products').select(columns).in('id', ids)
  // stock_checked_at (carefind_20270319, A147) dates the stock figure; without it the badge says "Stock not confirmed".
  let { data, error } = await read(PRODUCT_DETAIL_COLUMNS + ',reorder_level,stock_checked_at')
  if (error && isMissingColumn(error)) {
    console.warn('[shop] carefind_products lacks reorder_level or stock_checked_at (carefind_20270206 / 20270319 not applied); reading without them')
    ;({ data, error } = await read(PRODUCT_DETAIL_COLUMNS))
  }
  if (error) throw error
  return new Map((data || []).map((p) => [p.id, p]))
}

// Puts each shop item's product details on `products`, as the embed used to (null when the product is not public).
async function withProductDetails(client, rows) {
  const details = await productDetailsById(client, rows.map((r) => r.product_id))
  return rows.map((r) => ({ ...r, products: details.get(r.product_id) || null }))
}

// The columns of a shop item on a card. `businesses` is the seller shown on each card. Public RLS only exposes active,
// visible businesses, so a vendor outside that comes back as null — callers must tolerate a product with no seller.
const LISTING_COLUMNS = 'id,business_id,product_id,status,description,category,ecommerce_price_kobo,active_at,prescription_required,warnings,restrictions,is_restricted, businesses:carefind_businesses(id,name,business_type,logo_url,city,state,latitude,longitude,lat,lng,show_prices,phone,whatsapp)'

// RLS already enforces Approved vendor + stock>0; this keeps stale rows out (no public product, restricted, sold out).
const isSellable = (r) => !!r.products && !r.is_restricted && (r.products.stock ?? 0) > 0

// Attach primary ecommerce image per product for catalog thumbnails (Spec A4.3/A5.3): batch fetch first image per
// ecommerce_product_id. A failed image read leaves the cards without a picture rather than failing the catalogue.
async function withPrimaryImages(client, rows) {
  if (rows.length === 0) return rows
  try {
    const { data: imgs } = await client
      .from('ecommerce_product_images')
      .select('ecommerce_product_id,url,position')
      .in('ecommerce_product_id', rows.map((r) => r.id))
      .order('position', { ascending: true })
    const firstByEcom = new Map()
    ;(imgs || []).forEach((img) => {
      if (!firstByEcom.has(img.ecommerce_product_id)) firstByEcom.set(img.ecommerce_product_id, img.url)
    })
    return rows.map((r) => ({ ...r, primary_image_url: firstByEcom.get(r.id) || null }))
  } catch {
    return rows
  }
}

// PostgREST / Postgres codes meaning the function does not exist yet (its migration is not applied).
const isMissingFunction = (error) => ['PGRST202', '42883'].includes(String(error?.code ?? ''))

// Public Shop repository — reads Active ecommerce_products + their public product details + ordered images.
// Works signed out: RLS public read (status=Active + approved vendor + in-stock + not restricted).
export function createShopRepository(client = supabase) {
  // Whether the business's online store is approved, so it sells on CareFind (is_ecommerce_vendor_approved, callable by
  // anyone: it says yes or no and nothing else).
  async function isStoreOpen(businessId) {
    const { data, error } = await client.rpc('is_ecommerce_vendor_approved', { p_business_id: businessId })
    if (error) throw error
    return data === true
  }

  return {
    async getActiveProducts({ segment, query, limit = 50 } = {}) {
      const { data, error } = await client
        .from('ecommerce_products')
        .select(LISTING_COLUMNS)
        .eq('status', 'Active')
        .eq('is_restricted', false)
        .order('active_at', { ascending: false })
        .limit(limit)
      if (error) {
        if (isMissingTable(error)) return []
        throw error
      }
      let rows = (await withProductDetails(client, data || [])).filter(isSellable)
      // Segment filter — server-accurate by sale_type; retail is default for untagged legacy rows
      if (segment && segment !== 'all') {
        const seg = String(segment).toLowerCase()
        rows = rows.filter(r => {
          const saleType = String(r.products?.sale_type || '').toLowerCase()
          // If product has no sale_type, treat as retail (Spec B25: Retail = single pieces)
          if (!saleType) return seg === 'retail'
          return saleType === seg
        })
      }
      if (query) {
        const q = String(query).toLowerCase()
        rows = rows.filter(r => {
          const p = r.products
          return String(p.name).toLowerCase().includes(q) || String(p.generic_name || '').toLowerCase().includes(q) || String(r.category || '').toLowerCase().includes(q)
        })
      }
      return withPrimaryImages(client, rows)
    },

    async getProductDetail(productId) {
      const { data: byId, error } = await client
        .from('ecommerce_products')
        .select(DETAIL_COLUMNS)
        .eq('id', productId)
        .eq('status', 'Active')
        .eq('is_restricted', false)
        .maybeSingle()
      if (error) throw error
      let data = byId
      if (!data) {
        const { data: byProduct } = await client
          .from('ecommerce_products')
          .select(DETAIL_COLUMNS)
          .eq('product_id', productId)
          .eq('status', 'Active')
          .eq('is_restricted', false)
          .maybeSingle()
        data = byProduct
      }
      if (!data) return null
      if (data.is_restricted) return null
      ;[data] = await withProductDetails(client, [data])
      if ((data.products?.stock ?? 0) <= 0) return null
      const { data: images, error: imgErr } = await client
        .from('ecommerce_product_images')
        .select('id,url,position')
        .eq('ecommerce_product_id', data.id)
        .order('position', { ascending: true })
      if (imgErr) throw imgErr
      return { ...data, images: images || [] }
    },

    async getProductImages(ecommerceProductId) {
      const { data, error } = await client
        .from('ecommerce_product_images')
        .select('id,url,position')
        .eq('ecommerce_product_id', ecommerceProductId)
        .order('position', { ascending: true })
      if (error) {
        if (isMissingTable(error)) return []
        throw error
      }
      return data || []
    },

    async getPickupStations() {
      const { data, error } = await client
        .from('shop_pickup_stations')
        .select('id,name,address,city,state')
        .eq('is_active', true)
        .limit(20)
      if (error) throw error
      return data || []
    },

    async getPickupStationById(stationId) {
      const { data, error } = await client
        .from('shop_pickup_stations')
        .select('id,name,address,city,state')
        .eq('id', stationId)
        .maybeSingle()
      if (error) throw error
      return data || null
    },

    async getVendorPayOnDelivery(vendorId) {
      const { data, error } = await client
        .from('carefind_businesses')
        .select('shop_allow_pay_on_delivery')
        .eq('id', vendorId)
        .maybeSingle()
      if (error) throw error
      return !!data?.shop_allow_pay_on_delivery
    },

    async validateStock(ecommerceIds) {
      const { data, error } = await client
        .from('ecommerce_products')
        .select('id, product_id')
        .in('id', ecommerceIds)
      if (error) throw error
      return withProductDetails(client, data || [])
    },

    // One seller's store on CareFind (/store/:businessId): what a customer can buy from it, exactly as the Shop shows
    // it. The public read rule already requires a CareFind publication, but a signed-in member of the business also
    // reads its own unpublished and prescription listings (the tenant policy), so the store keeps to the published,
    // non-prescription ones itself: the merchant sees the page a customer sees. product_publications is readable
    // where is_published (product_publications_public_read).
    async getStoreProducts(businessId, { limit = 120 } = {}) {
      const { data, error } = await client
        .from('ecommerce_products')
        .select(LISTING_COLUMNS)
        .eq('business_id', businessId)
        .eq('status', 'Active')
        .eq('is_restricted', false)
        .order('active_at', { ascending: false })
        .limit(limit)
      if (error) {
        if (isMissingTable(error)) return []
        throw error
      }
      const listings = (data || []).filter((r) => !r.prescription_required)
      if (listings.length === 0) return []
      const { data: pubs, error: pubError } = await client
        .from('product_publications')
        .select('ecommerce_product_id')
        .eq('business_id', businessId)
        .eq('channel', 'carefind')
        .eq('is_published', true)
        .in('ecommerce_product_id', listings.map((r) => r.id))
      if (pubError) {
        if (isMissingTable(pubError)) return []
        throw pubError
      }
      const published = new Set((pubs || []).map((p) => p.ecommerce_product_id))
      const rows = (await withProductDetails(client, listings.filter((r) => published.has(r.id)))).filter(isSellable)
      return withPrimaryImages(client, rows)
    },

    // Whether a business sells on CareFind (its online store is approved) and the address of its published website.
    // The website link is secondary: if it cannot be read (carehub_20270409 not applied, a network error) the store
    // still opens, without it.
    async getStoreStatus(businessId) {
      const approved = await isStoreOpen(businessId)
      let website = null
      const { data: link, error: linkError } = await client.rpc('website_public_link', { p_business_id: businessId })
      if (linkError) {
        console.warn(isMissingFunction(linkError)
          ? '[shop] website_public_link is not available yet (carehub_20270409 not applied); the store shows no website link'
          : '[shop] could not read the store\'s website link', linkError)
      } else {
        website = link || null
      }
      return { approved, website }
    },

    isStoreOpen,

    async getOrderReturn(orderId) {
      const { data, error } = await client
        .from('shop_order_returns')
        .select('*')
        .eq('order_id', orderId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      if (error) throw error
      return data || null
    }
  }
}

export const shopRepository = createShopRepository()

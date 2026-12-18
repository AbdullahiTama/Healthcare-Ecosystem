// The product row a form sends to `products`, from what was typed. One rule for every screen that adds or edits an
// inventory product (Inventory's product form and Commerce's Add product), so a product is the same product whichever
// door it came through. The database guards the same things again (guard_product_create, guard_product_stock, the
// price guard of carehub_20270224); this keeps the screens from sending what they would be refused.
import { reorderLevelOf, parseReorderLevel } from '../../lib/reorderLevel'
import { parseOptionalPrice } from '../../lib/productPricing'
import { isUnitValidForSaleType, saleUnitError } from '@care-ecosystem/shared-marketplace'

// The first reason a product form cannot be saved, in the words the form shows, or null. Name required; prices
// optional but numbers of 0 or more when entered; a sale unit that fits the sale type when the product is listed on
// CareFind; a whole-number reorder level (blank means 1).
export function productFormProblem(form) {
  if (!String(form.name || '').trim()) return 'Please enter the product name.'
  if (Number.isNaN(parseOptionalPrice(form.price)) || Number.isNaN(parseOptionalPrice(form.wholesale_price))) {
    return 'Prices must be numbers, 0 or more. Leave a price blank if you do not sell at it.'
  }
  const isService = (form.cat || form.category) === 'Services'
  const listedOnCareFind = form.list_on_carefind !== false
  if (!isService && listedOnCareFind && form.price_unit && !isUnitValidForSaleType(form.price_unit, form.sale_type || 'retail')) {
    return saleUnitError(form.price_unit, form.sale_type || 'retail')
  }
  if (parseReorderLevel(form.reorder_level) === null) return 'Enter the reorder level as a whole number, 0 or more, or leave it blank for 1.'
  return null
}

// `data`: the form's fields (`cat` or `category`, prices as typed, optional `stock`).
// `canSeeCost`: the user may see cost prices. Someone who cannot never sends one: they never had it to send back, so
//   an edit would otherwise save their blank cost over the real one (CODE_AUDIT A25). A new product starts with no cost.
// `canEditPrice` + `isEdit`: an edit by someone without "Edit prices" sends no prices (the fields were read-only and the
//   database refuses a price change from them).
// Stock is only written when the caller sent it; a service always has 999.
export function inventoryProductPayload(data, { canSeeCost, canEditPrice = true, isEdit = false } = {}) {
  const category = data.cat || data.category || 'Medicines'
  // Supabase has only `category`, so `cat` is never sent
  const { cat: _cat, stock, ...rest } = data
  const productData = {
    ...rest,
    category,
    price: parseFloat(data.price) || 0,
    // Optional, like the retail price: null when not entered (lib/productPricing.js).
    wholesale_price: Number(data.wholesale_price) > 0 ? Number(data.wholesale_price) : null,
    cost_price: parseFloat(data.cost_price) || 0,
    reorder_level: reorderLevelOf(data),
    shelf_label: data.shelf_label || null,
  }
  if (!canSeeCost) delete productData.cost_price
  if (isEdit && !canEditPrice) {
    delete productData.price
    delete productData.wholesale_price
    delete productData.cost_price
  }
  if (category === 'Services') productData.stock = 999
  else if (stock !== undefined) productData.stock = parseInt(stock) || 0
  return productData
}

// A business's product categories (pharmacy feedback 2026-12, item 2; carehub_20270222_business_product_categories).
//
// The list offered when adding stock is, de-duplicated ignoring case (the first spelling wins):
//   1. the standard categories (PRODUCT_CATS),
//   2. the categories the business created (business_product_categories),
//   3. the categories its products already use (uploads bring their own, e.g. BLOOD TONICS).
// A product's category stays free text: choosing or creating a category only sets that text.
import { sbFetch } from '../../services/supabase'
import { PRODUCT_CATS } from '../../config/constants'
import { isDuplicateError, isMissingObject } from '../../lib/dbErrors'

export const MAX_CATEGORY_LENGTH = 60

const key = (name) => String(name || '').trim().replace(/\s+/g, ' ').toLowerCase()

// Trimmed, single-spaced. The database refuses untrimmed names.
export function cleanCategoryName(name) {
  return String(name || '').trim().replace(/\s+/g, ' ')
}

// '' when acceptable, else the message to show.
export function categoryNameError(name) {
  const n = cleanCategoryName(name)
  if (!n) return 'Enter a name for the category.'
  if (n.length > MAX_CATEGORY_LENGTH) return `Use up to ${MAX_CATEGORY_LENGTH} characters.`
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(n)) return 'Use letters, numbers and punctuation only.'
  return ''
}

// The existing spelling of `name` in `list` (ignoring case), or null.
export function findCategory(list, name) {
  const k = key(name)
  return (list || []).find((c) => key(c) === k) || null
}

// Standard first (in their order), then everything else alphabetically.
export function mergeCategories(saved = [], fromProducts = []) {
  const out = [...PRODUCT_CATS]
  const extra = []
  for (const c of [...saved, ...fromProducts]) {
    const n = cleanCategoryName(c)
    if (!n || findCategory(out, n) || findCategory(extra, n)) continue
    extra.push(n)
  }
  extra.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
  return [...out, ...extra]
}

export function createCategoryRepository(request = sbFetch) {
  return {
    // The business's saved categories. A database without the table (before carehub_20270222) gives [], so the
    // screens fall back to the standard list and the products' categories.
    async list(businessId) {
      if (!businessId) return []
      try {
        const rows = await request(`business_product_categories?business_id=eq.${businessId}&select=name&order=name.asc`)
        return (rows || []).map((r) => r.name)
      } catch (e) {
        if (isMissingObject(e)) return []
        throw e
      }
    },

    // Saves a new category for the business. Resolves { name, saved }: saved is false when the database cannot keep
    // it yet (no table), and the category is then used for this product only (it is kept with the product).
    // A category that already exists (another person added it meanwhile) is not an error.
    async create(businessId, name) {
      const clean = cleanCategoryName(name)
      const problem = categoryNameError(clean)
      if (problem) throw new Error(problem)
      try {
        await request('business_product_categories', {
          method: 'POST',
          prefer: 'return=minimal',
          body: JSON.stringify({ business_id: businessId, name: clean }),
        })
        return { name: clean, saved: true }
      } catch (e) {
        if (isDuplicateError(e)) return { name: clean, saved: true }
        if (isMissingObject(e)) return { name: clean, saved: false }
        throw e
      }
    },
  }
}

export const categoryRepository = createCategoryRepository()

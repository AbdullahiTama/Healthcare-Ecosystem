// Product matching helpers — the single definition for duplicate detection across the app
// (docs/architecture/Product-Duplicate-Detection.md).
//
// A product is a potential duplicate of another only when all three of these match (owner review 2026-12-01,
// item 4):
//   1. Brand name    the product name without its strength ("Panadol Extra")
//   2. Generic name  the generic name without its strength ("Paracetamol")
//   3. Strength      "500mg", "250mg/5ml", "1%" — read from the name, else the generic name
// Different brands, different strengths or different generic names are never duplicates. Before, ONE matching field
// was enough (brand OR generic), so every brand of paracetamol was flagged as a duplicate of every other, and the
// clean-up offered to merge them.
//
// A blank generic name is unknown, not different: it does not decide. A blank strength matches only another blank one.
// Products have no strength column; when a row carries `strength` (the shared library and master catalogue do), it
// is used instead of reading the name.

export function normalize(str) {
  return (str || '')
    .toLowerCase()
    .trim()
    .replace(/[^\w\s]/g, '')
    .replace(/\s+/g, ' ')
}

// ── Strength ────────────────────────────────────────────────────────────────
// A quantity and unit, optionally "per" a volume or amount: 500mg, 500 mg, 0.5 g, 250mg/5ml, 125 mg / 5 ml, 1%,
// 10,000 IU, 5 mcg. Mass is compared in mg (0.5 g = 500 mg = 500000 mcg), volume in ml.
const NUM = '(\\d+(?:[.,]\\d+)*)'
const UNIT = '(mg|mcg|µg|ug|g|kg|ml|l|iu|units?|%|mmol|meq)'
// `tablet` before `tab`: JavaScript takes the first alternative that matches, so with `tab` first "20 mg/tablet" lost
// only "20 mg/tab" and left "let" in the brand name. The database's copy of this rule (product_strength_pattern,
// carehub_20270302) takes the longest match; this order makes the two agree.
const PER = `(?:\\s*\\/\\s*${NUM}?\\s*(ml|l|g|mg|tablet|tab|dose|actuation|puff))?`
const STRENGTH_RE = new RegExp(`(?<![\\w.])${NUM}\\s*${UNIT}(?![a-z])${PER}`, 'gi')

const MASS_TO_MG = { mg: 1, mcg: 0.001, 'µg': 0.001, ug: 0.001, g: 1000, kg: 1000000 }
const VOL_TO_ML = { ml: 1, l: 1000 }

function toNumber(text) {
  const t = String(text)
  // "10,000" is ten thousand; "0,5" is a decimal comma.
  const value = /^\d{1,3}(,\d{3})+$/.test(t) ? t.replace(/,/g, '') : t.replace(',', '.')
  return Number(value)
}
// Up to 6 decimals, no trailing zeros: 0.5, 500, 0.001.
const fmtNum = (n) => String(Math.round(n * 1e6) / 1e6)

function canonicalAmount(num, unit) {
  const u = unit.toLowerCase()
  const n = toNumber(num)
  if (MASS_TO_MG[u] != null) return fmtNum(n * MASS_TO_MG[u]) + 'mg'
  if (VOL_TO_ML[u] != null) return fmtNum(n * VOL_TO_ML[u]) + 'ml'
  if (u === 'unit' || u === 'units') return fmtNum(n) + 'iu'
  return fmtNum(n) + u
}

/** Every strength in `text`, in the canonical form ("500mg", "250mg/5ml"), joined with "+" ("500mg+125mg"). */
export function parseStrength(text) {
  const parts = []
  for (const m of String(text || '').matchAll(STRENGTH_RE)) {
    const [, num, unit, perNum, perUnit] = m
    let s = canonicalAmount(num, unit)
    if (perUnit) s += '/' + canonicalAmount(perNum || '1', perUnit.replace(/^tablet$/i, 'tab'))
    parts.push(s)
  }
  return parts.join('+')
}

/** `text` without its strengths ("Panadol Extra 500mg tablets" → "Panadol Extra tablets"). */
export function stripStrength(text) {
  return String(text || '').replace(STRENGTH_RE, ' ')
}

/**
 * The three fields a duplicate is judged on, normalised.
 * Accepts a product ({ name, generic_name | genericName, strength? }).
 */
export function productIdentity(p) {
  const name = p?.name || ''
  const generic = p?.generic_name || p?.genericName || ''
  const explicit = String(p?.strength || '').trim()
  const strength = explicit ? (parseStrength(explicit) || normalize(explicit)) : (parseStrength(name) || parseStrength(generic))
  return {
    brand: normalize(stripStrength(name)) || normalize(name),
    generic: normalize(stripStrength(generic)),
    strength,
  }
}

// Brand and strength must match exactly. The generic names must match when both products have one; a blank generic
// name is unknown, not different, so it does not decide (a cashier often leaves it empty when adding "Amoxil 500mg",
// which is still the Amoxil 500mg already stocked). Strength is strict: "Panadol" never matches "Panadol 500mg".
function baseKey(id) {
  return id.brand ? id.brand + '|' + id.strength : null
}
function genericsAgree(a, b) {
  return !a.generic || !b.generic || a.generic === b.generic
}

/** Are a and b potential duplicates (same brand and strength; the same generic name when both have one)? */
export function isSameProduct(a, b) {
  const ia = productIdentity(a)
  const ib = productIdentity(b)
  return !!baseKey(ia) && baseKey(ia) === baseKey(ib) && genericsAgree(ia, ib)
}

/**
 * The first existing product that is a potential duplicate of the one described, or null. `excludeId`: the product
 * being edited, never matched against itself.
 */
export function findDuplicate(existingProducts, name, genericName, excludeId, strength) {
  const probe = { name, generic_name: genericName, strength }
  if (!baseKey(productIdentity(probe))) return null
  return existingProducts.find(p => !(excludeId && p.id === excludeId) && isSameProduct(probe, p)) || null
}

/**
 * Groups of 2+ products that are potential duplicates of each other. Products sharing a brand and strength are
 * grouped by generic name; one without a generic name joins only when that brand and strength has exactly one
 * generic name (otherwise which group it belongs to is a guess, so it is left out). Groups never chain: before,
 * "A shares a generic with B, B shares a name with C" merged A, B and C.
 */
export function findAllDuplicateGroups(allProducts) {
  const byBase = new Map()
  for (const p of allProducts) {
    const id = productIdentity(p)
    const key = baseKey(id)
    if (!key) continue
    if (!byBase.has(key)) byBase.set(key, [])
    byBase.get(key).push({ p, generic: id.generic })
  }
  const groups = []
  for (const members of byBase.values()) {
    const byGeneric = new Map()
    const unknown = []
    for (const m of members) {
      if (!m.generic) { unknown.push(m.p); continue }
      if (!byGeneric.has(m.generic)) byGeneric.set(m.generic, [])
      byGeneric.get(m.generic).push(m.p)
    }
    if (byGeneric.size === 0) groups.push(unknown)
    else if (byGeneric.size === 1) groups.push([...byGeneric.values()][0].concat(unknown))
    else groups.push(...byGeneric.values())
  }
  // Each group in catalogue order (the first product is the one kept by Clean up).
  const order = new Map(allProducts.map((p, i) => [p, i]))
  return groups.filter((g) => g.length > 1).map((g) => g.sort((a, b) => order.get(a) - order.get(b)))
}

// A lookup with exactly findDuplicate's answer (the first product in list order that matches), built once in O(n) and
// answering each query from the products sharing its brand and strength: bulk import used to call findDuplicate per
// row, which froze older devices on a 3,000-product catalogue. `add(item)` puts another item in (the import's own
// earlier rows); items can carry anything else the caller needs.
export function createDuplicateIndex(existingProducts) {
  const byBase = new Map()
  const add = (item) => {
    const id = productIdentity(item)
    const key = baseKey(id)
    if (!key) return
    if (!byBase.has(key)) byBase.set(key, [])
    byBase.get(key).push({ item, id })
  }
  for (const p of existingProducts) add(p)
  return {
    add,
    find(name, genericName, strength) {
      const id = productIdentity({ name, generic_name: genericName, strength })
      const key = baseKey(id)
      if (!key) return null
      const hit = (byBase.get(key) || []).find((m) => genericsAgree(id, m.id))
      return hit ? hit.item : null
    },
  }
}

/**
 * The existing product with exactly this name (normalised), or null. For Purchases, which asks "which product is
 * this purchase line?" from the line's name alone (a line has no generic name). Not a duplicate rule: the name
 * already carries the brand and strength.
 */
export function findByProductName(existingProducts, name, excludeId) {
  const n = normalize(name)
  if (!n) return null
  return existingProducts.find(p => !(excludeId && p.id === excludeId) && normalize(p.name) === n) || null
}

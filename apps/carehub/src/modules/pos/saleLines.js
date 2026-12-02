// Sale lines are saved without cost prices (CODE_AUDIT A69, carehub_20270227). A POS cart line is a copy of the
// product, so for someone allowed to see costs it carries cost_price; every member of the business can read sales,
// a cashier included. The cost when sold is recorded by the database in sale_costs (carehub_20270226), readable only
// with "See cost prices". The database also strips cost_price on every write; the app does not send it at all.

// The lines without cost_price, in the form they came in: an array stays an array, a JSON string stays a JSON
// string (sales.items is written as JSON.stringify(cart)). Anything else is returned unchanged.
export function withoutLineCosts(items) {
  const strip = (lines) => lines.map((line) => {
    if (!line || typeof line !== 'object' || !('cost_price' in line)) return line
    const { cost_price: _omit, ...rest } = line
    return rest
  })
  if (Array.isArray(items)) return strip(items)
  if (typeof items === 'string') {
    let parsed
    try { parsed = JSON.parse(items) } catch (e) { return items }
    return Array.isArray(parsed) ? JSON.stringify(strip(parsed)) : items
  }
  return items
}

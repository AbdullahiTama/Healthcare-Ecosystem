// Pages of the Purchases list, read from the server (get_purchases_page) at the rows per page the user chose:
// 25, 50, 100, 200, a custom number or All (owner review 2026-12-01, item 2; Pager in the design system).
// Pure: `getPage({ offset, limit })` is injected, so the tests drive it with an in-memory list.
import { isAllRows } from '@care-ecosystem/design-system/components/ui/pageSize'

// One request never asks for more than this: PostgREST answers at most db-max-rows (1000 on this project) rows, so a
// larger page (a custom 1,500, or All) is read in chunks and joined.
export const PURCHASE_CHUNK = 500

// The rows of page `page` (zero-based) at `size` per page. Stops at the first short chunk (the list is exhausted).
export async function fetchPurchasePage(getPage, { page, size, chunk = PURCHASE_CHUNK }) {
  const all = isAllRows(size)
  const start = all ? 0 : page * size
  const wanted = all ? Infinity : size
  const rows = []
  // Safety valve, as in lib/pagedQuery.js: an offset the server ignores would otherwise loop for ever.
  for (let i = 0; i < 2000 && rows.length < wanted; i++) {
    const limit = Math.min(chunk, wanted - rows.length)
    const got = (await getPage({ offset: start + rows.length, limit })) || []
    rows.push(...got)
    if (got.length < limit) break
  }
  return { rows, start }
}

// How many purchases the list has, for "51 to 100 of N". `counted` is get_purchase_totals' purchase_count for the
// same selection. A page that came back short is the last one, so its end is the total even if `counted` is off
// (a database without filtered totals counts every purchase).
export function purchaseListTotal({ rows, start, size, counted }) {
  const loaded = start + rows.length
  if (isAllRows(size) || rows.length < size) return loaded
  return Math.max(Number(counted) || 0, loaded)
}

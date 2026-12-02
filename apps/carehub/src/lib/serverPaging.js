// Pages of a list read from the server at the rows per page the user chose (Pager: 25, 50, 100, 200, a custom number
// or All; docs/architecture/Table-Rows-Per-Page.md). Pure: `getPage({ offset, limit })` is injected and returns the
// rows of that slice, so the tests drive it with an in-memory list.
import { isAllRows } from '@care-ecosystem/design-system/components/ui/pageSize'

// One request never asks for more than `chunk` rows: PostgREST answers at most db-max-rows (1000 here) and some
// functions cap lower (rep_ledger_register: 500), so a larger page (a custom 1,500, or All) is read in chunks and joined.
export const DEFAULT_CHUNK = 500

// The rows of page `page` (zero-based) at `size` per page. Stops at the first short chunk (the list is exhausted).
export async function fetchServerPage(getPage, { page, size, chunk = DEFAULT_CHUNK }) {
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

// How many rows the list has, for "51 to 100 of N". `counted` is the server's count for the same selection. A page
// that came back short is the last one, so its end is the total even if `counted` is off.
export function serverListTotal({ rows, start, size, counted }) {
  const loaded = start + rows.length
  if (isAllRows(size) || rows.length < size) return loaded
  return Math.max(Number(counted) || 0, loaded)
}

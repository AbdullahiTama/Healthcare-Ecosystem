// Rows per page for the shared DataTable (owner review 2026-12-01, item 2).
// Pure functions, no React: the table renders what these return, and the tests exercise them directly.
//
// A page size is a positive whole number of rows, or ALL_ROWS (every row on one page). The preset choices are
// PAGE_SIZE_OPTIONS; any other whole number from 1 to MAX_CUSTOM_PAGE_SIZE can be entered as a custom size.

export const PAGE_SIZE_OPTIONS = [25, 50, 100, 200]
export const ALL_ROWS = 'all'
// A custom size above this is refused: past it the browser is drawing a list the size of "All", and All says so.
export const MAX_CUSTOM_PAGE_SIZE = 10000

export const isAllRows = (size) => size === ALL_ROWS

// What the user typed as a custom size → { ok: true, value } or { ok: false, error } with a sentence to show.
// Whole numbers only: "25.5", "1e3", "-5", "" and text are refused rather than rounded, so the table never shows
// a size the user did not type.
export function parsePageSize(input) {
  const text = String(input ?? '').trim()
  if (!text) return { ok: false, error: 'Enter the number of rows to show.' }
  if (!/^\d+$/.test(text)) return { ok: false, error: 'Enter a whole number of rows, for example 30.' }
  const value = Number(text)
  if (value < 1) return { ok: false, error: 'Show at least 1 row.' }
  if (value > MAX_CUSTOM_PAGE_SIZE) {
    return { ok: false, error: `Enter ${MAX_CUSTOM_PAGE_SIZE.toLocaleString('en-US')} rows or fewer, or choose All.` }
  }
  return { ok: true, value }
}

// The rows of `page` (zero-based) for `total` rows at `size` per page.
// A page beyond the last (rows were deleted, or the size grew) is read as the last page, so the table never shows
// an empty page that no longer exists. `end` is exclusive.
export function pageWindow(total, page, size) {
  const count = Math.max(0, total | 0)
  if (isAllRows(size) || !(size > 0)) {
    return { pageCount: 1, page: 0, start: 0, end: count }
  }
  const pageCount = Math.max(1, Math.ceil(count / size))
  const safe = Math.min(Math.max(0, page | 0), pageCount - 1)
  const start = safe * size
  return { pageCount, page: safe, start, end: Math.min(start + size, count) }
}

// The page to show after the size changes, so the first row the user was looking at stays on screen
// (row 51 on page 3 at 25 per page is on page 2 at 50 per page) instead of jumping back to the first page.
export function pageAfterResize(page, oldSize, newSize, total) {
  if (isAllRows(newSize)) return 0
  const firstRow = pageWindow(total, page, oldSize).start
  return Math.floor(firstRow / newSize)
}

// The value of the "Rows per page" select for a size: the preset itself, 'all', or 'custom' for any other number.
export function pageSizeChoice(size) {
  if (isAllRows(size)) return ALL_ROWS
  return PAGE_SIZE_OPTIONS.includes(size) ? String(size) : 'custom'
}

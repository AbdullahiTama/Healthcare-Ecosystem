# Table Rows per Page

Owner review 2026-12-01, item 2: tables across CareHub should offer 25, 50, 100 and 200 rows per page, a custom
number, and All, with pagination that works at whichever size is chosen, the same way in every module.

App only. No database change, no change to what any user can read.

## Before

| Pattern | Screens | Choice of size |
|---|---|---|
| Shared `DataTable` with Previous / Next | Inventory (50), Clients, Debts, Stock, Orders (25) | None |
| Shared `DataTable`, no paging (every row drawn) | Wallet (transactions, withdrawals), Stock Management (sales velocity, expiry, validation history and its items), E-commerce, Appointments | None |
| "Show more" (adds a fixed batch) | Expenses (50), POS Sales & Accounts report (100), Reports transactions (50), Staff Activity (100), Client Account ledger (100) | None |
| "Load more" from the server | Purchases (50 per request) | None |

## Design

One control, used everywhere: **`Pager`** (`packages/design-system/src/components/ui/Pager.jsx`), on top of pure rules in
**`pageSize.js`** in the same folder.

- **Choices:** `PAGE_SIZE_OPTIONS` = 25, 50, 100, 200; **Custom** (a whole number from 1 to 10,000); **All**
  (`ALL_ROWS = 'all'`). Each screen starts at the size it had before (Inventory, Expenses, Purchases 50; Sales report,
  Staff Activity, Client Account 100; the rest 25).
- **Custom:** typed into a field that opens beside the select. Enter or Apply applies it; Escape or Cancel closes it.
  `parsePageSize` refuses empty, zero, negative, fractional (`12.5`), exponent (`1e3`) and text input with a sentence
  saying why (shown with `role="alert"`, linked by `aria-describedby`, the field marked `aria-invalid`), and keeps
  the current size. Nothing is rounded. A chosen custom size reads "Custom (30)" in the select, with a **Change**
  button (choosing Custom again would fire no change event).
- **All:** every row on one page, no Previous / Next. Above 2,000 rows the range line adds that a list this long can
  take a moment to draw.
- **Changing size keeps the first row on screen** (`pageAfterResize`): row 51, first on page 3 at 25 per page, is on
  page 2 at 50 per page. The table does not jump back to page 1.
- **A page past the end** (its rows were deleted, or the size grew) shows the last page (`pageWindow`), as before.
- **When it shows:** while there is more than one page, or more rows than the smallest size, so a size that now fits
  everything can still be changed back. A list of 25 rows or fewer shows no pager.
- **Accessibility:** a visible `<label>` for the select, 40 px controls, `aria-live="polite"` range text
  ("51 to 100 of 260", "All 260 shown"), `nav aria-label="Pagination"`.
- **Phones:** the control wraps under the range; the phone card list of `DataTable` has the same control.

### `DataTable`

`pageSize` turns paging on and is the starting size. `page` / `setPage` stay optional controlled props (the five
screens that had them keep resetting to the first page on a filter change and keeping their page across a delete).
Without them the table keeps its own page and returns to the first when the number of rows changes. The size is
held in the table; `onPageSizeChange(size)` reports it.

### Screens with their own table

- **Expenses, Sales & Accounts report, Reports transactions, Staff Activity, Client Account (detailed):** every row
  is already in the browser; the "Show more" button became `Pager` over `pageWindow`. Where filters reset the old
  batch, they now reset to the first page.
- **Purchases** (paged on the server): `listPaging.js` reads the chosen page with `get_purchases_page` offset and
  limit, in chunks of 500 so a page larger than one response (a custom 1,500, or All) is never cut at PostgREST's
  1,000-row cap. The range counts `get_purchase_totals.purchase_count` for the same selection; a page that comes back
  short is the last one whatever the count says. A new search, period or supplier goes back to page 1 with the full
  loading state; a new page keeps the rows on screen, dimmed, with the pager waiting (`aria-busy`). Only the latest
  request fills the list (a slow page cannot land over a newer one). If deleting empties the page shown, the one
  before it is shown. **Marks are cleared when the page changes**: bulk edit and delete act only on purchases the
  user can see. Before, "Load more" let marks build up across batches; with All, every purchase can be marked at once.

### Lists read from the server (2026-12-02)

`lib/serverPaging.js` (`fetchServerPage`, `serverListTotal`) is the shared reader: the page asked for, at the size
chosen, in chunks under the server's cap; a short chunk ends the list. Purchases uses it (`purchases/listPaging.js`
re-exports it under its earlier names), and so do:

- **Purchases › History & analytics:** the products table (`get_purchase_product_stats`, its rows carry
  `total_count`) and the purchase lines (`get_purchase_history`, counted by the period summary's `line_count`) each
  have their own Pager (`usePurchaseProductStatsPage`, `usePurchaseHistoryPage`). A new selection or order goes back
  to page 1. The product table was capped at 500 rows by "Show more"; every product can now be reached.
- **Representatives › Transaction Register:** pages of `rep_ledger_register` (at most 500 per call; counted by its
  `totals.count`). **Print / PDF and Spreadsheet now cover every entry that matches the filters**; before, they covered
  only the rows loaded by "Show more".
- **My Company Account › Company catalogue:** `rep_company_catalog` returns no count (at most 100 per call), so the
  Pager runs **open-ended**: `total={null}`, `shownCount`, `hasMore`; the range reads "51 to 100" and Next is offered
  while a one-row look-ahead finds more. All reads everything.

The Business Directory pages on the server ("more on the next page") and is a platform directory, not a business
record table; it is unchanged.

The chosen size is not remembered across visits. If owners want that, a per-table key in `localStorage`
(per-viewer convenience) is the right place.

## Security

None: presentation only. Every row shown was already readable by the same user through the same query; All reads
no more than the earlier "Load more" could reach by pressing it repeatedly.

## Tests

| File | What |
|---|---|
| `components/__tests__/pageSize.test.js` | Options; custom-size validation (refusals, maximum); page windows, last page, All, empty; first row kept on resize |
| `components/__tests__/sharedDataTable.test.jsx` › rows per page | The six choices with a label, each preset's rows and pages, All with no Next, Custom with Apply / Enter / Change, a refused custom size with the alert linked, first row kept, uncontrolled paging resetting on new rows, no pager for short lists, phone card list |
| `purchases/listPaging.test.js` | Offset per page, chunked large pages, All, short last page, totals |
| `purchases/__tests__/Purchases.paging.test.jsx` | 50 by default with the counted range, Next reads the next page, 25 then 100 keeps the first row, All, a filter goes back to page 1, marks cleared on a page change |
| `components/__tests__/sharedDataTable.test.jsx` › Pager without a total | Open-ended range, Next follows hasMore, no pager for a short page |
| `purchases/__tests__/PurchaseHistory.test.jsx` › Purchase History pages | History 50 of 120 with Next from the server; products 50 of 70 and All |
| `representatives/__tests__/TransactionRegister.paging.test.jsx` | 200 of 450, Next, All in chunks of 500, Print and Spreadsheet with every entry, a filter back to page 1 |
| `representatives/__tests__/CompanyCatalogue.paging.test.jsx` | Open-ended: 1 to 50 with Next, last page, All in chunks of 100, a search back to page 1 |
| `expenses/Expenses.page.test.jsx` › Expenses list pages | 50 by default, the six options, Next, All, 25 |
| `pos/SalesReport.test.jsx` › transactions page | 100 by default, Next, 25 keeps the first row, All |

The existing paging tests (Inventory keeps its page across a delete, a search starts from page 1, the phone
Previous / Next) pass unchanged.

## Manual check

1. Inventory with more than 200 products: the foot reads "1 to 50 of N" and Rows per page = 50. Choose 25, 100, 200:
   that many rows, Previous / Next work. Go to page 3 at 25, choose 50: the range starts at 51.
2. Choose Custom, type `30`, Enter: 30 rows; the select reads "Custom (30)". Change, type `12.5`: the error is read
   out and the size stays 30. Escape closes the field.
3. Choose All: every product, no Previous / Next.
4. Purchases: Next reads the next 50; All shows every purchase; mark one, press Next: the mark is cleared.
5. Expenses, POS › Sales & Accounts report, Reports, Staff Activity, a client's detailed statement: the same control
   instead of Show more.
6. On a phone (375 px): the control wraps under the range; nothing scrolls sideways.

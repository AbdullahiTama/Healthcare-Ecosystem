# Stock Validation: order and filters

No database change. App: `modules/stock-management/StockValidation.jsx`, `StockValidationFilters.jsx`, `worksheetDraft.js`.

**Order.** The newest product goes on top. A group added together keeps its own order, above the rest. Each line carries `seq`, the
order it was counted in, and the saved count is written in that order, as every earlier count is. History is not reordered.

**Refresh.** The count is kept on the device per business and person (`usePersistentDraft`, 7 days). Stock and prices are read again
from the catalogue. A cost price is stored only if the person typed a new one. The save reference is kept too, so saving again after
a lost answer and a refresh is recognised by the server. **Clear count** asks first.

**Filters.** Closed at first; used when **Apply filters** is pressed; shown as chips, removed one by one or with **Clear all**.
Category, a date or date range (expiry, or last changed) and Inventory's stock alerts combine. All rules are in
`inventory/inventoryFilters.js`, shared with Inventory. "Last changed" is the product's `updated_at`, in Lagos days.

**Size.** The product list opens 20 at a time and the count 100 lines at a time; saving always covers the whole count.

Tests: `StockValidation.order.test.jsx`, and the existing Stock Validation tests.

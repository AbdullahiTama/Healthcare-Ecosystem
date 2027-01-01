# CareHub interface: shared layout, design tokens, dashboards and charts

Owner brief, 2026-12-17 ("CareHub — dashboard design system, POS, inventory and website template experience"):
make the CareHub interface consistent and responsive, give dashboards real comparisons and useful charts, tighten
POS and the stock list, and add original website templates with preview and apply, without a parallel design system,
new dependencies, fake data, or changes to routes, API contracts, permissions or financial logic.

Where each part is documented:

| Part | Document |
|---|---|
| Shared page layout, tokens, components, dashboard and Reports charts, QA | this document |
| POS toolbar, product cards, cart width, phone total bar | [POS-Search-Always-Visible.md](POS-Search-Always-Visible.md), *Layout refresh* |
| POS Current Sale panel at 100% zoom (follow-up, A138) | [POS-Cart-Layout-and-Recipient-Details.md](POS-Cart-Layout-and-Recipient-Details.md) |
| Stock list rows, header actions, phone card | [Inventory-Stock-Position.md](Inventory-Stock-Position.md), section 6 |
| Website templates, preview, apply and rollback | [Product-Publication-and-Business-Websites.md](Product-Publication-and-Business-Websites.md), *Template gallery* |

No database migration, RPC, grant, route or API contract was added or changed. No npm dependency was added: the
charts are SVG drawn by the design system.

## 1. One page layout for every module

Every routed module page renders under the route's `TopBar` inside **one content wrapper**,
`modulePage(title, element)` in `apps/carehub/src/pages/dashboard/BusinessDashboard.jsx`, padded with
`theme.layout.pagePadding` (16 px on a phone, 24 px from tablet up). Website, Human Resource and Attendance used to
add their own padding and headings; they now sit on the same left edge and the same distance below the header as
Stock Management, Clients, Expenses and the rest, and open with the shared `SectionHead` (an `h2`, the page's own
heading under the `TopBar`'s `h1`, with an optional `actions` slot on the right).

**Card insides (A137, same day).** The shared `Card` has no padding of its own, so each card must add it. HR's `Section`
card (every card on the HR and Attendance tabs), My HR's clock card and the seven Website editing cards (Design,
Content, Products, Preview, Enquiries, Publish, History) set none, so their headings, buttons and field groups touched
the card's edge even though the page edge was right. They now use `theme.layout.panelPadding.default` (16 px), as the
Templates tab already did; the Website editing cards space their field groups with `theme.layout.stackGap`. A new card
on any page passes `panelPadding` too. (Since 2026-12-18 the Website tabs are Overview, Templates, Design and content,
Products, Preview, Enquiries, Domain and publishing, plus the guided setup for a new website; their cards share
`PANEL` / `FORM_PANEL` from `website/components/panelStyles.js`. See Commerce-Management-Centre.md.)

## 2. Design tokens added (`packages/design-system/src/theme.js`)

Added to the existing theme (CareHub re-exports it from `apps/carehub/src/styles/theme.js`); no second theme.

| Token | Values | Used for |
|---|---|---|
| `layout.pagePadding` | `{ mobile: 16, desktop: 24 }` | the module page wrapper |
| `layout.sectionGap` / `stackGap` / `toolbarGap` | 20 / 16 / 8 | page intro to content; cards in a section; controls in a toolbar |
| `layout.panelPadding` | `{ compact: 12, default: 16, roomy: 20 }` | card insides |
| `layout.drawerWidth` | 400 | side drawers |
| `chart.current` / `previous` / `grid` / `axis` / `series` | tealDeep / gray400 (drawn dashed) / gray200 / gray500 / six series colours | every chart |
| `visuallyHidden` | the standard screen-reader-only style | labels, chart data tables, "up"/"down" beside arrows |

All spacing values are steps of the existing 2 px scale. `visuallyHidden` replaced eight hand-written copies (Tabs,
TrendChart, ChangeIndicator, SearchBar, PageHeader, PeriodFilter, HR `srOnly`, POS); about 20 older copies in other
modules remain (CODE_AUDIT.md A134). A table must sit **inside** an element with this style: tables ignore
`width: 1px` and would widen the page on a phone.

## 3. Shared components

All in `packages/design-system/src/components/`, exported from its `ui` and `dashboard` indexes and re-exported by
`apps/carehub/src/components/ui/index.jsx`.

- **`Tabs` / `TabPanel`** (new). The one module tab bar: underline on the selected tab, WAI-ARIA tabs pattern
  (only the selected tab in the tab order, arrow keys with wrap, Home / End, `aria-controls` to its panel), optional
  count pill with a hidden word ("3 waiting"). Replaces HR's `TabBar` and Stock Management's own tablist.
- **`ActionMenu`** (new). A "More" button with a `role="menu"` list: focus moves to the first item, arrow keys,
  Home / End, Escape back to the trigger, closes on a click outside; items may be permission-filtered, dangerous, or
  separators. Extracted from `UserMenu`, which is now built on it (no behaviour change).
- **`TrendChart`** (new). A responsive SVG line chart for a daily series with an optional comparison series (current:
  solid line and soft area; previous: dashed and muted). Heading and legend come from its `ChartCard`; the legend pairs
  each line style with its name, so nothing rests on colour. Axis ticks are "nice" numbers (`niceTicks`, exported).
  Keyboard: the chart is one focusable group; ←/→ move day by day, Home / End jump, Escape clears; the day read out goes
  to a polite live region. Mouse: a tooltip with both periods' values. A visually hidden data table ("{label}, by day")
  holds every value for screen readers.
- **`ChangeIndicator`** (new). An arrow icon and "+12.4% vs previous 7 days", with the direction also in words for screen readers; good
  is tealDeep, bad danger, flat grey; when there is nothing to compare with it says so (e.g. "No sales in the previous
  7 days") instead of showing +∞% or 0%.
- **`DataTable`** (changed). The sort control is a real `button` inside each sortable `th` (keyboard reachable, with
  `aria-sort` on the `th`); header text darkened to gray600 for contrast.
- **`Modal`** (changed). Sizes `xl` (960) and `full` (1280, and the viewport's height) for previews.
- **`Input`, `Select`, `Textarea` and `SearchBar`** (changed 2026-12-18, A140). Each field's id is unique: the
  caller's `id` when given, otherwise the label made readable plus React's `useId` (for example `status-r3`, with no
  colons, so it also works in a CSS selector). Before, the id was the label itself, so two fields with the same label
  on one screen shared it. On HR → Employees, the add-employee dialog's Status and Department labels pointed at the
  list's filters behind it: clicking a label focused the wrong field, and a screen reader named the wrong one. The
  error and helper text ids follow the field's id (`<id>-error`, `<id>-help`). Code that needs to find a field by id
  passes its own `id`; tests find fields by their label (`byLabel` in `apps/carehub/src/test/dom.jsx`).

### Seasonal: `festive/NewYearGreeting`

A dismissible New Year card on the CareHub dashboard and the CareFind feed. It shows 1–7 January by the device's
calendar, every year, so no release is needed to add or remove it. Dismissing it is remembered per browser for that
year (`localStorage`); nothing is sent to a server. Rules for this or a later greeting card: home screens only, never
POS, clinical or payment screens; the opening animation (about two seconds) plays once per visit and never blocks the
page; with reduced motion the finished picture is shown still. CareFind passes its words from `ui.newYear.*`.

## 4. Dashboard: Sales performance (`apps/carehub/src/modules/dashboard-home/`)

Order on the dashboard home: header, today's KPI tiles (unchanged), **Sales performance**, then attention list, recent
sales, quick actions and business activity (unchanged).

**Data source.** The same read Sales & Accounts uses, `useSalesReportData(businessId, range)` (sales by `created_at`,
payments ledger by `received_at`), and the same rules (`reportView` / `summarise` in `salesReport.js`): completed sales
only, refunds taken off money received, Unspecified payments kept as their own line. Nothing is computed from fields
the backend does not return. One query covers both periods (keyed `['salesReport', id, from, to]`); it does not poll.

**Periods** (`salesTrend.js`, pure functions). With 7 or 30 days chosen: the current period is the last N **complete**
business days ending yesterday (Africa/Lagos days, `businessDateOf`), and the previous period the N days just before.
Today is left out on purpose: comparing a part-day with whole days would always read as a fall. Sales are placed on
their business day, not their UTC day.

**What is shown.**

| Figure / chart | Rule |
|---|---|
| Total sales | gross of completed sales in the period, as Sales & Accounts' Total sales |
| Transactions | number of completed sales |
| Average sale | total sales ÷ transactions (none when there are no sales) |
| Money received | received after refunds (`netReceived`); marked "estimated from sales" only where the payments ledger is not deployed (`summarise`'s existing `estimated` flag) |
| Change | (current − previous) ÷ previous; **no percentage** when the previous value is 0 (says "No sales in the previous N days") |
| Daily sales | TrendChart of each day's total sales, zero on days with none, previous period dashed and aligned day by day |
| Money received by method | Cash, Transfer, Card (POS), and Unspecified only when above zero; each with its share |
| Top products | top 5 by value: price × quantity, with each sale's discount shared across its lines (the refund-returns rule) |

**Who sees it.** Only the Owner and staff with "View reports" (`role === 'Owner' || perms.canViewReports`), the same
test Sales & Accounts uses to show all sales rather than a cashier's own. A cashier's dashboard is unchanged. The data
read is the existing tenant-scoped query; no new access.

**States.** Loading: "…" in the tiles and a skeleton in each chart card. Error: "Couldn't load" in the tiles and a
**Retry** in each card. Empty: "No sales in the last N days or the N days before." and per-card messages.

## 5. Reports (`apps/carehub/src/modules/reports/Reports.jsx`)

The hand-drawn bars were replaced by shared pieces, with the same figures:

- **Revenue by payment method**: `SectionCard` + `BarList`, each method with its share of revenue.
- **Expense breakdown**: `BarList` (danger tone).
- **Daily sales** (new): for periods up to 92 days, a `TrendChart` of revenue after refunds per day of the selected
  period, zero-filled and stopping at today; longer periods show **Sales by month** as a `BarList`.
- The summary cards are two to a row wherever half the width is at least 280 px, one on a phone (before, the right
  column ran off a 390 px screen).

## 6. Responsive and accessibility QA

Checked in Chromium (Playwright) with a local harness that renders the real modules against fixture data through a
stubbed `fetch` (it is not committed), at **1440 × 900, 1366 × 768, 1024 × 768, 768 × 1024 and 390 × 844**, for
Dashboard, POS, Inventory, Website (gallery, preview and, for A137, every editing tab), HR, Attendance and Reports: no horizontal page overflow, no console errors,
and no visible element past the screen edge (a check verified against a known overflow at HEAD). Fixed during QA:

- Reports summary cards ran off a phone (pre-existing).
- Dashboard quick actions ran past a tablet / 1024 px column (pre-existing): the grid now wraps.
- The POS cart header at its 300 px minimum: it now wraps.
- The chart's hidden table widened a phone: wrapped in `visuallyHidden`.
- The website preview showed the phone layout under "Desktop" on a phone, and started in quirks mode: it now lays the
  page out at the device's width, scales it and says so, from a standards-mode document.

Target WCAG 2.2 AA. What this work adds or keeps: labelled controls; text alongside every colour (stock status, change
direction, chart legend); keyboard operation of tabs, menus, popovers and charts with focus returned on close; focus
moved to the cart heading by the phone "Review and pay"; targets of at least 32 px on the new controls. Not done: a full
audit of every CareHub page against WCAG 2.2 AA, and testing with a real screen reader.

## 7. Security implications

- No new data access. The dashboard reads sales and payments through the existing tenant-scoped query and is shown
  only to the roles that already see all sales in Sales & Accounts.
- Cost figures in the stock list (value at cost) appear only where costs already did (`canViewCostPrice`, through
  `product_costs()`).
- Permissions on every moved action (Inventory's **More** menu, POS filters) are the same checks as before.
- Product pictures on POS cards are shown only from `http(s)` URLs, lazily, without sending a referrer.
- Website templates: see the website document (ordinary revision-checked draft saves; validated tokens; an on-device
  snapshot of public draft text for Undo).

## 8. Tests

| What | Where |
|---|---|
| Periods (complete days, business-day placement, year end), change rules, daily totals, top products, agreement with Sales & Accounts, empty | `apps/carehub/src/modules/dashboard-home/__tests__/salesTrend.test.js` (8) |
| Sales performance on the dashboard: owner view and 7 / 30 days from one read that does not poll, keyboard read-out, loading / error / empty, hidden from a cashier | `apps/carehub/src/modules/dashboard-home/__tests__/DashboardHome.test.jsx` (Sales performance block) |
| Reports: daily rows for a custom range, a year shown by month | `apps/carehub/src/modules/reports/Reports.period.test.jsx` |
| DataTable sort button in the header | `apps/carehub/src/components/__tests__/sharedDataTable.test.jsx` |
| Cards on the Website, HR and Attendance tabs are padded (A137) | `website.test.jsx`, `hr.test.jsx`, `attendance.test.jsx` |
| Every shared field has its own id; equal labels never share one; an explicit `id` wins; HR's add-employee dialog labels name the dialog's own fields (A140) | `sharedForm.test.jsx`, `sharedDashboard.test.jsx` (SearchBar), `modules/hr/__tests__/staffLink.test.jsx` |
| POS, Inventory, Website | see their documents |

## 9. Manual test plan

1. As the Owner on a laptop: open the dashboard. **Sales performance** shows four tiles with "vs previous 7 days", a
   daily chart with a dashed previous line, money received by method and top products. Switch to **30 days**. Tab to
   the chart and use ←/→: each day is read out. Compare **Total sales** with Sales & Accounts for the same 7 days
   (custom range ending yesterday): they match.
2. As a Cashier: the dashboard has no Sales performance section.
3. Turn the network off and reload the dashboard: the section says it couldn't load and offers **Retry**.
4. Open Website, Human Resource and Attendance: same left edge and spacing as Stock Management, and on every tab
   (Website Overview, Templates, Design and content, Products, Preview, Enquiries, Domain and publishing, and each step
   of the guided setup; each HR and Attendance tab) nothing inside a card
   touches the card's edge.
5. Repeat 1 on a tablet and a phone: nothing runs off the screen; on a phone the cards stack.

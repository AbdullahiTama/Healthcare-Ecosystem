# POS: the search bar stays on screen

Owner review (CareHub additional developer review), item 1: *"The product search
bar must always remain visible and accessible during POS operations. Users should
not need to scroll to access it. It should stay visible while products are added
and transactions are processed."*

Related: [POS-Barcode-Scanning.md](POS-Barcode-Scanning.md) (what the search box
does with typed text, scans and picks).

## What was wrong (measured in a real browser, 2026-12-04)

The real `DashboardShell` and `POS` were rendered in Chromium with a 300-product
catalogue and three items in the sale.

| Screen | Before |
|---|---|
| Desktop 1366×768 | Page 3,132 px tall in a 768 px window. Scrolling the product grid took the search bar off the top (−2,349 px). |
| Laptop 1280×640 with the offline banner | Scrolling to **Charge** alone hid the search bar. |
| Phone (iPhone 12) | The shell's floating menu button covered the search row; scrolling to the cart or **Charge** put search 6,500 px off screen. |
| Phone, Held / Recent / Credit | The menu button covered the **Sell** tab: a cashier there could not get back to the till (a tap opened the menu instead). |

**Cause, desktop.** The shell's content area scrolls (`flex: 1; overflow: auto`)
and its `<main>` has no height, so the Sell view's `height: 100%` resolved to
`auto`. The view grew to its content, the product grid and the cart never
scrolled inside their panels, and the whole page scrolled instead.

**Cause, phone.** The till is one column and the page scrolls; the search row sat
inside the products panel, above the grid and the cart, so it scrolled away. The
POS draws its own header (no `TopBar`), and nothing kept it clear of the floating
menu button. `BusinessDashboard.jsx` still said "POS handles its own [clearance]
via its sticky header's padding": that sticky header no longer existed.

## What changed

* **Desktop: the Sell view fits the screen.** `useScrollAreaHeight`
  (`src/hooks/useScrollAreaHeight.js`) measures the visible height of the shell's
  scrolling content area, less anything above the view, and follows it with a
  `ResizeObserver` (a banner appearing, a window resize). The Sell view takes that
  height, so only the product grid and the cart scroll, inside their own panels,
  and the search header never moves. `height: 100%` stays as the fallback (tests,
  browsers without `ResizeObserver`). The shared `DashboardShell` is unchanged:
  giving `<main>` a height would change every page.
* **Phone: the search row is sticky.** The row (search box, scan, Sales &
  Accounts, cost toggle) is one element, `searchRow`, placed by layout: at the top
  of the products panel on a desktop, and on a phone as the till's first child
  with `position: sticky; top: 0`. As a direct child of the till root it stays
  pinned over the grid, the cart and **Charge**. It is inset by
  `MOBILE_MENU_LEFT + MOBILE_MENU_SIZE + 8` (64 px) from `shellConstants.js`, so
  the menu button never covers it. On a phone the cost toggle shows its icon only
  (its `aria-label` keeps the words), the placeholder is "Search or scan...", and
  the Ctrl+K hint is hidden, so the box keeps room to type.
* **Phone: Held, Recent and Credit tabs start right of the menu button**
  (same inset), so **Sell**, and with it search, is always one tap away.
* **Keyboard.** With a mouse or keyboard (`(pointer: fine)`), search is focused
  when the till opens, when the cashier comes back to Sell, and at the start of the
  next sale (the receipt's **New sale** brings the Sell view back). As before, it
  is also focused after each pick. On a touch screen focus never moves by itself,
  so the on-screen keyboard does not open over the grid. Ctrl+K focuses without
  scrolling, since the box is always on screen.

Unchanged on purpose: what Enter does (adds only an exact barcode; a name match
never adds), search clearing after a pick and the results staying until the next
search (POS-Barcode-Scanning.md).

## After (same browser check)

| Screen | At the top | At **Charge** | Bottom of the grid | Page scroll |
|---|---|---|---|---|
| Desktop 1366×768 | visible | visible | visible | none (768 / 768) |
| Laptop 1280×640 + banner | visible | visible | visible | none (608 / 608) |
| Phone | visible, menu clear | visible | visible | the page scrolls under the pinned row |

Phone, Held / Recent / Credit: **Sell** at x = 64 px, clear of the menu, and
switching back to Sell works.

## Accessibility

* The search box keeps its label ("Search products"); the decorative Ctrl+K hint
  is `aria-hidden`.
* The sticky row comes first in the DOM on a phone, so it is also first in the
  tab and reading order.
* Focus moves only on fine-pointer devices, and only to the search box.

## Tests

* `src/modules/pos/POS.searchVisible.test.jsx` (11):
  * desktop: the till takes the content area's height and follows it when the
    area shrinks; one search box, in the panel, with the Ctrl+K hint; focus on
    open, on return to Sell, and after a pick;
  * phone: one search box, in a sticky first row of the till root (which does
    not clip), inset 64 px, containing the cart below it; still pinned after
    adds; short placeholder, no hint; no automatic focus on touch;
  * Held, Recent and Credit tabs inset 64 px, and Sell reachable.

  Mutation-checked: going back to `height: 100%`, dropping `sticky`, rendering
  the row in both places, removing the tab inset, removing focus on open, and
  focusing on touch screens each fail at least one test.
* `src/hooks/__tests__/useScrollAreaHeight.test.jsx` (5): the measured height,
  following a resize, disabled and switched off, no `ResizeObserver`, and the
  scrolling-ancestor lookup.
* Existing POS suites (`POS.search`, `POS.barcode`, `POS.held`, and the rest) pass
  unchanged.

## Manual check

On a desktop: open POS with a large catalogue, add products and scroll the grid
to the bottom: the search bar stays at the top and the page does not scroll. Turn
Wi-Fi off (the offline banner appears): the till shrinks to fit, with search
still at the top. Type straight away after the till opens and after **New sale**.
On a phone: scroll down to the cart and **Charge**: the search row stays pinned at
the top, right of the menu button. Open Held, then tap **Sell**.

## Layout refresh (2026-12-17): one toolbar, clearer cards, a narrower cart

Owner brief (CareHub interface programme, Phase 3): products about 65–70% of the
width and the cart 30–35%; one compact toolbar with the less-used filters in a
popover, so products start higher; product cards with picture or fallback, name,
price, SKU, stock and status; a compact cart that scrolls on its own; on a phone,
the total always visible. No capability removed.

**Order of the till's head** (`POS.jsx`): Sell / Held / Recent / Credit tabs, then
the search row described above (unchanged, still pinned), then **one row**:

* category chips (`role="group"` "Category", `aria-pressed`), one scrolling line;
* **Sort products** select;
* **Filters** button (`aria-expanded`, `aria-controls="pos-more-filters"`) with a
  count of the filters on ("2 on" for screen readers). It opens a popover
  (`role="group"` "More filters") holding **Stock level** and **Expiry** (labelled
  selects) and **Clear filters**. It closes on a click outside and on Escape, and
  Escape returns focus to the button;
* **Out of Stock (N)**, as before.

**Product cards**: the product picture (`image_url`, http(s) only, lazy,
`referrerPolicy="no-referrer"`) in a 40 px tile, falling back to the category
icon when there is none or it fails to load; stock in words as well as colour
("Service", "2 left · Low", "40 in stock"), kept on one line (the row wraps and
the badge drops below the tile rather than breaking mid-phrase); the name in
normal case on up to two lines; "SKU {barcode}" when the product has one; prices
and, for those allowed to see it, cost and markup as before. The whole card still
adds the product; the **Add** button stays the keyboard and screen-reader control.

**Cart**: `32%` of the till, at least 300 px and at most 420 px (HEAD: a fixed
340 px). At the 300 px floor (a 1024 px laptop) the header wraps: "Current Sale"
on the first line, the customer field and **New customer** button full width on
the second, so nothing runs off the edge. The cart list scrolls on its own; the
totals and payment block stay at its foot. *Follow-up the same day (A138):* the
payment block did not shrink, so at 100% zoom on a laptop it hid the cart list;
the list now keeps a minimum height and the payment details scroll beneath it, with
Total, Hold and Charge pinned — see
[POS-Cart-Layout-and-Recipient-Details.md](POS-Cart-Layout-and-Recipient-Details.md).

**Phone**: a sticky bar at the foot of the till (`data-testid="pos-mobile-total"`)
shows "{n} item(s) in this sale", the total, and **Review and pay**, which scrolls
to the cart and moves focus to its "Current Sale" heading.

Measured in a browser (1366 × 768, 210 px sidebar): products 70%, cart 30%; no
horizontal page overflow at 1440, 1366, 1024, 768 or 390 px.

Tests: `src/modules/pos/POS.layout.test.jsx` (6): the toolbar order; the filters
popover (apply, count, Escape back to its button); a click outside closes it;
cards (stock in words, SKU, picture with icon fallback); the cart's share of the
width; the phone's sticky total bar. The existing POS suites pass unchanged.

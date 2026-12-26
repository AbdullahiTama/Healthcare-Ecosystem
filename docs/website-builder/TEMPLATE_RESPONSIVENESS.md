# Website templates: responsiveness

Website builder, Phase 1. Status on 2026-12-21: implemented and measured in a real browser. The audit was re-run on
2026-12-21 after Phases 2–6: **1485 checks, 0 failures**.

## 1. What renders a website

One renderer serves both places a website appears:

- the public site in CareFind (`/site/<slug>`, `<slug>.<base domain>`, or a verified custom domain);
- the CareHub preview (mobile, tablet and desktop frames).

| Piece | File (`packages/shared-website/src/`) |
|---|---|
| Site chrome: header, navigation, mobile menu, cart link, footer, page sections | `SiteRenderer.jsx` |
| Shop, category and product views, filters, mobile filter sheet, pagination | `ShopViews.jsx` |
| The five industry templates (pharmacy, hospital, cosmetics, manufacturer, general) | `templates/*.jsx` |
| Design presets (colour, type and spacing) applied over a template | `designs.js` |
| Page and section model, navigation | `pages.js` |

A template draws its home page inside the shared chrome. A site saved before pages existed renders as before: one home
page with its template layout.

## 2. Header and navigation

- **Header contents:**
  - the logo and business name, which link home;
  - the header links (from the Pages editor; the shop is a built-in link with its own switch);
  - the cart link with its item count;
  - a contact action (call or WhatsApp, from the business's contact details).
- **Collapse rule:** the header *measures* whether the links fit beside the business name. When they do not, the links
  collapse into a menu button. Below 900px the menu button is always used. The contact action moves into the menu with
  the links.
- **Mobile menu:**
  - opens inside the screen;
  - takes focus and traps it;
  - closes on Escape or on navigation;
  - returns focus to the menu button.
  - Header controls are at least 44px tall (touch targets).
- **Real links:** every link is a real route. Pages are at `/<slug>`, the shop at `/shop`, categories at
  `/categories/<slug>` and products at `/products/<name>--<id>`. Cart, checkout and order pages are reachable directly and
  survive a refresh.

## 3. Product cards

- **Contents:** an image (a placeholder when there is none), the name, the server price, availability ("In stock",
  "Only a few left", "Out of stock"), **Add to cart**, **Buy now** (straight to checkout) and a details link.
- **Data shown:** prices and availability come from the public catalogue read. That read never returns cost price,
  supplier or exact stock; stock is shown as availability, with the orderable quantity capped at 50.
- **Out of stock:** an out-of-stock product cannot be added.

## 4. The audit

`apps/carefind/scripts/audit-website-responsive.mjs` runs real Chromium through Playwright:

- **Designs:** every design preset (11).
- **Pages:** 14 page kinds. These are the home page, every suggested page (About, Contact, Categories, FAQ, Delivery and
  returns, Privacy, Terms, Services, Promotions, Branches), a page holding every section type, the shop and a product page.
- **Widths:** 320, 360, 390, 430, 768, 1024, 1280, 1440 and 1920px.
- **Total:** 11 × 14 × 9 = 1,386 page renders, plus menu checks, giving 1,485 checks.

It fails on any of the following:

- a visible element past the left or right edge, unless it sits inside a container that scrolls or clips on purpose;
- horizontal scrolling of the document;
- text touching the screen edge (every page keeps side padding);
- the contact action shown beside the menu button;
- a header control shorter than 44px;
- below 900px, a missing menu button;
- from 900px, neither the full navigation nor the menu button, or clipped navigation;
- a menu that opens off-screen, does not take focus, or does not close on Escape.

Screenshots of a sample are written to `apps/carefind/scripts/website-responsive/shots/` (git-ignored) for a person to look
at. Run it with:

```bash
cd apps/carefind && npx vite build --config scripts/website-responsive/vite.config.mjs && node scripts/audit-website-responsive.mjs
```

### Fixes the audit found (Phase 1)

- Narrow screens lost their side padding where `wrap` and `sectionPad` were combined.
- The header call-to-action ignored its mobile hide rule.
- A visually hidden table header escaped the manufacturer table's scroll container on phones.

## 5. Previews in CareHub

The Preview tab renders the same `SiteRenderer` in mobile, tablet and desktop frames. It uses the business's real
published listings and its current draft, so draft pages can be previewed. Links, shop filters and product pages work
inside the preview.

## 6. Not covered by the audit

- **Real phones** (Safari on iOS, Chrome on Android) were not tested. Chromium at phone widths is a strong proxy, but it
  is not a device test.
- **Very long business-supplied text** (a 120-character heading in a large font) is clamped by the content limits in
  `pages.js` and `content.js`. Only the sample content was measured.

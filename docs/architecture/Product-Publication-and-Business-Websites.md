# Product publication and business websites

Status: implemented on 2026-12-16; reworked on 2026-12-17 onto the publication model production already runs.
`carehub_20270334`–`_36` were **applied to production on 2026-12-17** (§6). `carehub_20270332` and `_33` are records of
what production already had. CareHub is deployed with this work: Vercel deploys `main` to CareHub production on every
push, and the reworked control has been live since f2d622e (2026-12-17 08:15 UTC; §6). CareFind is not yet deployed
with it (CODE_AUDIT A48).

This document covers Parts A and B of the CareHub platform programme: one place where a business decides where each product is published, a branded website per business built from its CareHub account, and ordering from that website through the existing CareFind order and payment flow.

| Migration | What it does |
|---|---|
| `carehub_20270332_product_publications_capture.sql` | **Live in production since 2026-12-14** (version 20261214223912). A byte-exact copy of production's `product_publications` migration, which was applied from outside this repository. Production must not run it again; every other database applies it in order. |
| `carehub_20270333_publication_function_grants_capture.sql` | **Live in production since 2026-12-14** (version 20261214224204). The grants that go with it, copied the same way. |
| `carehub_20270334_publication_website_channel.sql` | Opens the website channel: replaces `set_product_publication` with the same function minus its "Website publishing is not available yet" gate. Nothing else changes. |
| `carehub_20270335_business_websites.sql` | Templates, `business_websites` (a draft and a published snapshot), events, enquiries, the public read functions, and the `website-assets` bucket. A product is on the website when it is Active and its `website` publication row is published. |
| `carehub_20270336_website_commerce.sql` | `shop_orders.source_channel` and `website_id`, a shared order core, `create_website_order`, `website_cart_check`, the commerce-orders permission, and a publication check on every order line for both channels. |

Apply them in that order. Each has WHAT / WHY / SECURITY / ROLLBACK sections in its header. The first version of this
design (`carehub_20270325`–`_27`: a `publish_website` column, a second `set_product_publication`, its own events table
and a "Publish products" switch) was never applied anywhere and has been replaced: production's table is the only
publication record (CODE_AUDIT A129).

## 1. One catalogue, one publication record

There is still one product record (`products`) and one online listing per business and product (`ecommerce_products`, with its description, category, online price and ordered images). Nothing is duplicated, and there is no second catalogue.

A listing has two independent things:

| | Where it is kept | What it means |
|---|---|---|
| **Lifecycle** | `ecommerce_products.status` (`Active`, `Paused`, `Not Activated`, …) | Whether the listing is on sale at all. It applies to every channel. |
| **Publication** | `product_publications`, one row per listing and channel (`carefind`, `website`), with `is_published`, `published_at` and `unpublished_at` | Which channels the owner has chosen. |

A listing is on a channel when it is `Active`, not restricted, and that channel's row is published. So:

- **Pause** hides the listing on every channel and keeps the channel choices, so activating it again restores them.
- A listing with no publication row is on no channel. Nothing is assumed: the 2026-12-14 migration created a published
  `carefind` row for every listing that was then visible on CareFind (13 in production).
- The CareFind Shop's public read (`ecommerce_products public read`) requires a published `carefind` row; the website's
  reads (`website_catalogue_rows`) require a published `website` row. Each channel also keeps its own rules
  (prescription products, restricted products, an approved vendor).

**How publication changes.** Only `set_product_publication(listing, channel, on)` writes `product_publications`; API
roles can read the table but not write it. One call changes one channel.

- **Checks** (in the function and again in the table's guard trigger), before a channel is switched on: the caller may
  add products (`can_add_products`); the listing is `Active`; it is not restricted; the online store is approved; and the
  listing is complete (a description, a category and at least one image). Switching a channel off is always allowed to
  those who may publish.
- **Repeat calls** change nothing and record nothing.
- **Nothing else is touched.** A publication change never touches stock, prices, images, status, sales or orders, and
  never deletes anything.
- **Audit.** Every change is written to `audit_log` (`action` `product.publication.published` / `unpublished`,
  `target_type` `product_publication`, with the channel and the previous state). The business's members can read their
  own business's audit rows (`audit_log tenant visibility`); CareHub shows them as the listing's publication history,
  naming the actor only as owner, team member or CareHub support.

**Who may publish.** The owner, a preset Manager, a custom role with "Add products", or a platform admin, exactly as
`can_add_products` decides. There is no separate "Publish products" switch. A custom role saved before "Add products"
existed may publish if it could set stock or open Purchases, as the same function reads it.

**Lifecycle changes** (Activate, Pause) remain writes to `ecommerce_products.status` through the existing tenant write
policy. Activate first checks completeness in CareHub (`ecommerceRepository.activate`).

**Screens.**
- CareHub → Online Store: an Activate / Pause button and one switch per channel for each product, with what is missing
  listed when a product cannot be published, warnings (out of stock, prescription) and the publication history
  (`apps/carehub/src/modules/ecommerce/components/PublicationControl.jsx`, `services/publication.js`). The product table
  has a Pause button for Active products and a "Published on" filter.
- CareHub → CareFind Profile: "Manage product visibility" is the business-directory listing (`products.list_on_carefind`).
  It does not decide the CareFind Shop or the website.

## 2. Business websites

### Content and templates

- **Templates.** A template is a row in `website_templates` plus a layout in `packages/shared-website`. The layouts are manufacturer, pharmacy, hospital, cosmetics and general. Adding a business category means adding both.
- **Draft and publish.**
  - The editor saves a draft as data (JSON) with a revision number. A stale save is refused instead of overwriting a newer one.
  - Publishing copies the exact draft revision that was previewed into the published snapshot, which is all the public ever reads.
  - Unpublishing takes the site down but keeps both the draft and the snapshot.
- **Rendering.** The shared renderer (`WebsiteRenderer`) shows content as text and drops unknown keys. It accepts only `https` links and images and only `#rrggbb` colours. The draft is capped at 256 KB.
- **Images.** Logos, covers and banners go to the public `website-assets` bucket (images only, 5 MB each), written only under the business's own folder.

### Template gallery: original designs, preview and apply (2026-12-17)

**What a template is.** A reusable definition in `packages/shared-website/src/designs.js` (`WEBSITE_DESIGNS`), not a
new page layout. Each one names one of the five layouts above (so a draft saved with it passes `save_website_draft`
unchanged: **no migration**), design tokens the layouts read (`typography` modern / classic / friendly, `shape` soft /
rounded / crisp, `bands` neutral / tinted / plain, `hero` and `header` standard / brand), brand colours, a description,
use cases, and optional sample text for empty sections. The choice is stored in the draft as `content.design`
(`{ preset, version, typography, shape, bands, hero, header }`); `normalizeDesign` keeps only known ids and token
values, so nothing a business types can reach a style. `designVars` turns the tokens into CSS custom properties on the
site's root; every place that reads one falls back to the layout's own value, so **a site with no design renders
exactly as before** (CareFind included). `DESIGN_SCHEMA_VERSION` and each template's `version` leave room to migrate a
template later without touching stored drafts.

**The 11 templates** (all original CareHub designs): Neighbourhood Pharmacy, Pharmacy Express (pharmacy layout);
Specialist Hospital, Family Clinic, Diagnostic Lab (hospital); Skin & Aesthetics, Spa & Wellness, Beauty Label
(cosmetics); Manufacturer Trade, Distribution Network (manufacturer); Health Services (general). There is no dental
template because CareHub has no dental business type; a dental practice uses Family Clinic or Health Services.

**Licensing.** No third-party template, theme, image or font was copied or downloaded. Templates use system font stacks
only and no images; a business adds its own logo, cover and photos (uploaded to its own folder as before). Gallery
thumbnails are drawn from the template's tokens in plain markup. A future template that uses an external asset must
have a licence that allows this use, recorded beside it in `designs.js`.

**Gallery** (`apps/carehub/src/modules/website/components/TemplateGallery.jsx`, **Templates** tab of Business Website,
and since 2026-12-18 also the first step of the guided setup for a business with no website yet; see
[Commerce-Management-Centre.md](Commerce-Management-Centre.md)): search, **Business** and **Style** filters
(`filterDesigns`), "Suits your business" on templates for the business's type, and a card per template (thumbnail,
category and styles, description, use cases, **Preview**, **Use template**).

**Preview** (`SitePreview` + `PreviewFrame`): the real `WebsiteRenderer` with the business's own draft content and
catalogue, in an iframe so viewport units and fluid grids behave as on the device; ordering and enquiries are always
off (`ctx.mode = 'preview'`). Desktop / Tablet (768 px) / Mobile (390 px) switch, section jump links, and an optional
"Show sample text in empty sections". The frame starts from a standards-mode document (the public site is one). Where
the space is narrower than the device, the page is laid out at the device's width and scaled to fit, with a line
saying so ("Shown 1280 px wide at 24% to fit this screen."), so Desktop on a phone shows the desktop layout, not the
phone one. The Preview tab of the editor uses the same component.

**Apply** (`applyDesign`, pure, then the existing save):

1. **Use template** opens a confirmation (`ApplyTemplateDialog`) that lists what will change (layout, fonts, corners
   and section style, brand colours if "Use the template's colours" is on, sample text in empty sections if asked) and
   what is always kept (`APPLY_KEEPS`): web address and custom domain, what is live, contact details, opening hours,
   search description, logo, cover, everything the business wrote, products, enquiry settings and social links. If
   the draft has unsaved changes it says so first.
2. On confirm, the new draft goes through the normal `save_website_draft` with its revision check: a stale draft is
   refused as before, and a failed save changes nothing (the dialog shows the error).
3. **The public site does not change** until the owner publishes. The editor's **Publish** waits while template sample
   text is left in (`publishProblems`: "Replace the sample text in … with your own before publishing."). This is an
   editor check; the database's own publish rules are unchanged.
4. **Rollback.** Only after the save succeeds, the draft as it was is kept on this device
   (`carehub.website.beforeTemplate.{businessId}` in `localStorage`, one snapshot per business). The success toast has
   **Undo**, and the page shows **Restore previous design** with a confirmation, until it is used. Restoring is another
   ordinary revision-checked save.

**Security implications.** No new tables, RPCs, grants or migrations; the apply is an ordinary draft save by someone
who already has `canManageWebsite` or owner level, checked by the database as before. The snapshot is draft website
content (public-facing text, no contact details beyond what the site shows, no secrets) on the owner's own device; it
is per business id and is removed once restored. Storage that is full or switched off just means no Undo; the apply
still works. Template tokens are validated to known values before they reach CSS, and the preview can never order or
send.

### Addresses

| Address | When it works |
|---|---|
| `https://<CareFind>/site/<slug>` | Always |
| `https://<slug>.<base domain>` | When `VITE_WEBSITE_BASE_DOMAIN` / `WEBSITE_BASE_DOMAIN` are set and the wildcard DNS and Vercel domain exist |
| A custom domain | Only after a platform admin marks it verified (`website_resolve_host`), **and** `VITE_WEBSITE_CUSTOM_DOMAINS=on` |

An unknown hostname always serves CareFind, never a business's site.

### What the public can read

Public reads go only through SECURITY DEFINER functions granted to `anon`:

- `website_public_site`
- `website_public_catalogue`
- `website_public_product`
- `website_public_reviews`
- `website_resolve_host`

They return published content, and only products that are Active and published on the website channel. A product is left out if the platform has restricted it, if it needs a prescription, or if it is prescription-only or controlled. These functions never return cost price, supplier, the stock ledger or any other business record. Stock appears only as availability, with an orderable quantity capped at 50.

### Website administration (CareHub → Business Website)

`apps/carehub/src/modules/website/` covers the editor, live preview, publishing and unpublishing, the address and domain request, enquiries and appointment requests, promotions and reviews.

Managing the website needs the owner level or `canManageWebsite`. Enquiries contain customer contact details, so they are readable only by those people, not by every staff member.

### CareFind side

A seller's store page on CareFind (`/store/<business id>`) links the published website by its public addresses only
(`/site/<slug>`, or a verified custom domain, through `website_public_link`): see
[Commerce-Management-Centre.md](Commerce-Management-Centre.md) §6. The guided website setup, readiness checklist and
the Commerce centre's Storefront section are described there too (2026-12-18, not yet deployed).

`apps/carefind/src/modules/business-website/` serves the site:

- `SiteShell` resolves the slug or host.
- The shared templates render the pages.
- The cart and checkout reuse the CareFind shop modules through a channel context (`shop/shopChannel.jsx`).

## 3. Website commerce

A website order is an ordinary CareFind shop order, stored in the same tables and moving through the same fulfilment, payment and wallet flow. It records where it came from.

**Recording the channel.**
- `shop_orders.source_channel` is `carefind` or `business_website`, and `website_id` names the site.
- The server sets both columns when the order is created. A guard makes them immutable.

**Entry points.**
- `shop_create_order_core` is the single order implementation and is not callable by clients.
- `create_shop_order` keeps its exact signature and behaviour; it calls the core for `carefind`.
- `create_website_order(slug, …)` calls the core for `business_website`, only for a published site.

**Every order line is checked against its channel** (in the core, for both entry points):
- CareFind: the listing is `Active` and its `carefind` row is published. Production's `create_shop_order` checks only
  the status today, so a listing taken off CareFind can still be ordered there by a direct API call; this closes that.
- Website: the listing belongs to that site's business, is `Active`, does not need a prescription, its `website` row is
  published, and it passes the website catalogue's rules.

A CareFind-only listing therefore cannot be bought through a website, a website-only listing cannot be bought through
CareFind, and a paused listing cannot be bought through either.

**Overselling and duplicates.** These use the existing mechanisms, shared by both channels:
- idempotency on `payment_reference`;
- server-side prices;
- stock reserved through the stock ledger, under row locks;
- `website_cart_check`, which re-prices the cart and refuses stale quantities before an order is created.

**Payment.**
- The existing payment intents, Paystack settlement, webhook, refunds and wallet ledger are used. There is no second wallet and no second payment path.
- A client-side "payment successful" is never trusted. Settlement verifies the amount, currency, customer and order with the provider.
- `initiate-shop-payment` chooses the return URL from the order row, never from the request, so a customer can only come back to that order's page on the channel that sold it.

**Who may move orders.** The owner level, `canManageCommerceOrders`, or a custom role created before that switch existed that already had the Online Store in its menu. A trigger on `shop_orders` enforces this for every vendor path. The customer's own actions (cancel, confirm receipt) are unaffected.

**Fees and settlement** are the same for both channels.

**"Show product prices on CareFind"** (`businesses.show_prices`, A112, `carefind_20270316`). When this is off, CareFind refuses the order (`SELLER_PRICES_HIDDEN`), as it does live. A payment reference that was already used still returns its order. **Owner decision (2026-12-16): websites stay separate.** The setting does not apply to the business's own website: it is labelled and documented as a CareFind control (`carefind_20270208`), and a product appears on the website only after the business publishes it there. A business that hides prices on CareFind can still sell on its website. To change this later, extend the condition in `shop_create_order_core` to both channels and hide prices in `website_public_catalogue`.

## 4. Configuration

| Variable | App | Purpose |
|---|---|---|
| `VITE_WEBSITE_BASE_DOMAIN`, `WEBSITE_BASE_DOMAIN` | CareFind (client and server; they must match) | Serve sites at `<slug>.<domain>` |
| `VITE_CAREFIND_HOSTS` | CareFind | Extra hostnames that serve CareFind itself |
| `VITE_WEBSITE_CUSTOM_DOMAINS=on` | CareFind | Serve verified custom domains |
| `VITE_CAREFIND_URL` | CareFind, CareHub | The CareFind origin used in links |
| `VITE_WEBSITE_BASE_DOMAIN` | CareHub | Show the subdomain address in the editor |

## 5. Tests

| Where | What |
|---|---|
| `apps/carefind/src/test/carehub-platform/productPublication.db.test.js` | The live model as captured (backfill, the public read, checks and messages, who may publish, no direct writes, the guard trigger, audit) and the website channel opened by `_34` (PostgreSQL via PGlite; `platformHarness.js` reproduces the live `can_add_products`, completeness and sellable functions, the audit policy and the `ecommerce_products` policies) |
| `apps/carefind/src/test/carehub-platform/businessWebsites.db.test.js` | Drafts, publishing, public reads, enquiries and domains |
| `apps/carefind/src/test/carehub-platform/websiteCommerce.db.test.js` | Channels, per-line publication checks (CareFind and website), Paused on neither, idempotency, stock, the hidden-price rule and the order permission |
| `apps/carehub/src/modules/website/__tests__/`, `apps/carehub/src/modules/ecommerce/__tests__/publication.test.jsx`, `OnlineStorePublication.test.jsx`, `orderChannels.test.js` | CareHub screens and services: the switches, Activate / Pause, the calls sent, history, and the website preview read |
| `apps/carehub/src/modules/website/__tests__/website.test.jsx` (website templates block) | Every template is original data on a layout the database accepts; search and filters; only known ids and tokens survive; applying keeps everything the business set and fills only empty sections with sample text when asked; design tokens render; the on-device snapshot (per business, full storage); gallery filter, preview, apply through a save and Undo; a failed apply changes nothing; previews are laid out at the device width and scaled to fit |
| `apps/carefind/src/modules/business-website/businessWebsite.test.jsx`, `shop/Checkout.website.test.jsx`, `api/_handlers/shop-payment.engine.test.js` | CareFind site, checkout and payment return |

## 6. Deployment steps

1. Done 2026-12-17, with the owner's go-ahead. `carehub_20270334`, `_35` and `_36` were applied to production in order
   (versions 20261217082159, 20261217082225, 20261217082233), each md5-identical to the file at f2d622e. `_32` and `_33`
   were not applied there: they were already live (versions 20261214223912 and 20261214224204). Other databases (a new
   branch, a local stack) apply `_32` and `_33` first. The checks made before and after are in `_36`'s Status line.
   Production now accepts the website channel; no business has a website yet.
2. Set the environment variables above on Vercel.
3. For subdomains, add a wildcard DNS record and a wildcard domain on the CareFind Vercel project.
4. For each custom domain:
   1. Add it to Vercel.
   2. Add `https://<domain>/**` to Supabase Auth's redirect URLs, so customers can sign in on it.
   3. Mark it verified as a platform admin.
   4. Turn on `VITE_WEBSITE_CUSTOM_DOMAINS`.
5. Deploy CareFind. Production CareFind has not been deployed since 2026-10-21 (CODE_AUDIT A48), so this deploy also ships everything merged since then.
6. CareHub: done. CareHub has no separate deploy step: Vercel deploys every push to `main` to CareHub production. The
   reworked control went live with f2d622e (2026-12-17 08:15 UTC) and the current head, a89732a, at 09:09 UTC.
   Checked afterwards in the API logs: CareHub's publication and website reads return 200.

   The first version reached CareHub production earlier, with 3f9dc03 (2026-12-16 23:49 UTC), before its migrations
   existed. In that window:
   - Until 08:15 UTC, the Website page's listings read asked for a `publish_website` column that production never had
     and was refused (15 requests, two businesses).
   - The `business_websites` and `website_templates` reads returned "not found" (18 each, the last at 08:17 UTC) until
     `_35` created those tables at 08:22 UTC.

   No call to `set_product_publication` was made in that window, so no owner's publish or unpublish failed and no
   publication changed. Those reads only fetch data; nothing was written.

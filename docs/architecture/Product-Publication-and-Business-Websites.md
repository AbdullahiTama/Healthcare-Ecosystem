# Product publication and business websites

Status: implemented on 2026-12-16. Not deployed: the migrations below have **not** been applied to any shared database.

This document covers Parts A and B of the CareHub platform programme: one place where a business decides where each product is published, a branded website per business built from its CareHub account, and ordering from that website through the existing CareFind order and payment flow.

| Migration | What it adds |
|---|---|
| `carehub_20270325_product_publication.sql` | The publication state of a listing (CareFind, website, both, neither), `set_product_publication`, and the publication audit trail |
| `carehub_20270326_business_websites.sql` | Templates, `business_websites` (a draft and a published snapshot), events, enquiries, the public read functions, and the `website-assets` bucket |
| `carehub_20270327_website_commerce.sql` | `shop_orders.source_channel` and `website_id`, a shared order core, `create_website_order`, `website_cart_check`, and the commerce-orders permission |

Apply them in that order. Each has WHAT / WHY / SECURITY / ROLLBACK sections in its header.

## 1. One catalogue, four publication states

There is still one product record (`products`) and one online listing per business and product (`ecommerce_products`, with its description, category, online price and ordered images). Nothing is duplicated, and there is no second catalogue.

The listing gains `publish_website`. Together with the existing `status`, the listing has exactly four states:

| State | `status` | `publish_website` |
|---|---|---|
| CareFind only | `Active` | false |
| Website only | not `Active` | true |
| Both | `Active` | true |
| Neither | not `Active` | false |

`status` keeps its meaning for the CareFind Shop, so every existing CareFind read, policy and order check is unchanged. Listings that existed before the migration are "CareFind only" or "Neither".

**How the state changes.** Only `set_product_publication(listing, channels, reason)` changes it.

- **Checks.** It checks who may publish, that the store is approved, and, before a channel is switched on, that the listing is complete: a description of at least 10 characters, a category and at least one image. It also refuses a listing the platform has restricted.
- **Effect.** Switching CareFind off pauses the listing. Switching it on re-activates the listing and lists the product on CareFind.
- **Direct writes.** An API role cannot write `publish_website` directly.
- **Nothing else is touched.** A publication change never touches stock, prices, images, sales or orders, and never deletes anything.
- **Audit.** `product_publication_events` records every change of state, however it was made, with the actor and the reason. It is append-only.

**Who may publish.** The owner level, or a custom role with `canPublishProducts`. Preset roles other than Owner do not publish.

**Screens.**
- CareHub → Online Store: per-product channel controls, with the missing items listed when a product is incomplete (`apps/carehub/src/modules/ecommerce/components/`, `services/`).
- CareFind Profile: hiding a product there also takes it off the CareFind Shop.

## 2. Business websites

### Content and templates

- **Templates.** A template is a row in `website_templates` plus a layout in `packages/shared-website`. The layouts are manufacturer, pharmacy, hospital, cosmetics and general. Adding a business category means adding both.
- **Draft and publish.**
  - The editor saves a draft as data (JSON) with a revision number. A stale save is refused instead of overwriting a newer one.
  - Publishing copies the exact draft revision that was previewed into the published snapshot, which is all the public ever reads.
  - Unpublishing takes the site down but keeps both the draft and the snapshot.
- **Rendering.** The shared renderer (`WebsiteRenderer`) shows content as text and drops unknown keys. It accepts only `https` links and images and only `#rrggbb` colours. The draft is capped at 256 KB.
- **Images.** Logos, covers and banners go to the public `website-assets` bucket (images only, 5 MB each), written only under the business's own folder.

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

They return published content and website-published products only. A product is left out if the platform has restricted it, if it needs a prescription, or if it is prescription-only or controlled. These functions never return cost price, supplier, the stock ledger or any other business record. Stock appears only as availability, with an orderable quantity capped at 50.

### Website administration (CareHub → Business Website)

`apps/carehub/src/modules/website/` covers the editor, live preview, publishing and unpublishing, the address and domain request, enquiries and appointment requests, promotions and reviews.

Managing the website needs the owner level or `canManageWebsite`. Enquiries contain customer contact details, so they are readable only by those people, not by every staff member.

### CareFind side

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
- `create_website_order(slug, …)` calls the core for `business_website`, only for a published site. Each line must be website-published on that site's own business and must pass the website catalogue's rules.

A CareFind-only listing therefore cannot be bought through a website, and a website-only listing cannot be bought through CareFind.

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

**"Show product prices on CareFind"** (`businesses.show_prices`, A112, `carefind_20270316`). When this is off, CareFind refuses the order (`SELLER_PRICES_HIDDEN`), as it does live. A payment reference that was already used still returns its order. The setting does not apply to the business's own website: it is labelled and documented as a CareFind control (`carefind_20270208`), and a product appears on the website only after the business publishes it there. This is an **owner decision to confirm**. If the setting should cover websites too, extend the condition in `shop_create_order_core` to both channels and hide prices in `website_public_catalogue`. That would stop the 3 businesses that hide prices on CareFind from selling on their websites.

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
| `apps/carefind/src/test/carehub-platform/productPublication.db.test.js` | Publication states, checks, permissions and audit (PostgreSQL via PGlite) |
| `apps/carefind/src/test/carehub-platform/businessWebsites.db.test.js` | Drafts, publishing, public reads, enquiries and domains |
| `apps/carefind/src/test/carehub-platform/websiteCommerce.db.test.js` | Channels, eligibility, idempotency, stock, the hidden-price rule and the order permission |
| `apps/carehub/src/modules/website/__tests__/`, `apps/carehub/src/modules/ecommerce/__tests__/publication.test.jsx`, `orderChannels.test.js` | CareHub screens and services |
| `apps/carefind/src/modules/business-website/businessWebsite.test.jsx`, `shop/Checkout.website.test.jsx`, `api/_handlers/shop-payment.engine.test.js` | CareFind site, checkout and payment return |

## 6. Deployment steps (not done)

1. Apply the three migrations, in order, to staging, then to production. An agent must not do this.
2. Set the environment variables above on Vercel.
3. For subdomains, add a wildcard DNS record and a wildcard domain on the CareFind Vercel project.
4. For each custom domain:
   1. Add it to Vercel.
   2. Add `https://<domain>/**` to Supabase Auth's redirect URLs, so customers can sign in on it.
   3. Mark it verified as a platform admin.
   4. Turn on `VITE_WEBSITE_CUSTOM_DOMAINS`.
5. Deploy CareFind. Production CareFind has not been deployed since 2026-10-21 (CODE_AUDIT A48), so this deploy also ships everything merged since then.

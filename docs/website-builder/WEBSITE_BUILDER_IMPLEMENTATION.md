# Business website builder: implementation and completion report

Phases 0–8 of the website builder brief ("responsive templates, multi-page websites, e-commerce checkout and custom
domains"). Status on 2026-12-21.

- **Code:** built and tested on `main` (commits b6d0f07, 1421a7d, 84dc790, 59f8532 and the commit that adds this file).
- **Database:** migrations `carehub_20270413`–`20270416` were **applied to production on 2026-12-21** with the owner's
  go-ahead, after their pre-apply checks passed (see §9).
- **Live services:** no live (or Paystack test-key) purchase, no real domain connection and no SSL certificate has been
  verified from this work. Everything below that says "tested" was tested in the automated suites listed in §11.

Companion documents:

| Document | Covers |
|---|---|
| [TEMPLATE_RESPONSIVENESS.md](TEMPLATE_RESPONSIVENESS.md) | renderer, header and menu behaviour, product cards, the 1485-check browser audit |
| [GUEST_CHECKOUT_AND_PAYMENTS.md](GUEST_CHECKOUT_AND_PAYMENTS.md) | guest checkout, Paystack one-time payment, settlement, emails |
| [CUSTOM_DOMAIN_SETUP.md](CUSTOM_DOMAIN_SETUP.md) | default URL, Vercel custom domains, DNS records, states, canonical URLs, sitemaps |

## 1. Architecture

```
CareHub (dashboard, apps/carehub)                CareFind (public, apps/carefind)
  Website module                                   /site/<slug>/…, <slug>.<WEBSITE_BASE_DOMAIN>, verified custom host
   ├─ Pages panel (pages, sections, nav)            ├─ SitePage / HostSiteApp → shared SiteRenderer
   ├─ Design / template / preview                   ├─ Shop: website_public_catalogue_query (server filters)
   ├─ Domain and publishing (DomainPanel)           ├─ Cart → GuestCheckout → /api/website-checkout → Paystack
   └─ /api/website-domain ── Vercel REST            ├─ GuestOrder page (reference + email) → verify on the server
                                                    └─ /api/router: crawler pages, robots.txt, sitemaps per host
                 packages/shared-website: pages.js, routes.js, catalogueQuery.js, SiteRenderer, designs, templates
                 Supabase (business_websites draft/published, RLS, RPCs) · shared-payments settlement · shared-email
```

- One content document per website (`business_websites.draft` and `.published`). Pages, sections, navigation and
  redirects live inside it, so the existing draft → preview → publish workflow and its revision check cover every page.
- Business logic is in the database (RPCs, triggers, RLS) and in server handlers. The React components only present it.
  Every permission is checked server-side; hidden buttons are a convenience, not the control.
- The renderer is shared: the CareHub preview and the public site render the same components from
  `packages/shared-website`, so what the owner previews is what customers get.

## 2. Templates and responsiveness (Phase 1)

- 5 templates and 11 designs, rendered by one shared site chrome (header, mobile menu, footer, product grid).
- Breakpoints: phones under 640 px, tablets 640–899 px, desktop from 900 px. Everything else is fluid.
- The mobile menu traps focus, closes on Escape and returns focus. Header and button targets are at least 44 px.
- Browser audit (`apps/carefind/scripts/audit-website-responsive.mjs`, Chromium): 11 designs × 14 pages × 9 widths
  (320–1920 px) = **1485 checks, 0 failures** (horizontal overflow, clipped navigation, small targets, broken menus).
  Re-run on 2026-12-21 for Phase 7.
- Details: [TEMPLATE_RESPONSIVENESS.md](TEMPLATE_RESPONSIVENESS.md).

## 3. Multi-page websites, pages and sections (Phase 2)

- **Model** (`packages/shared-website/src/pages.js`): up to 30 pages, each with a title, slug, home flag,
  `published|draft` status, nav/footer visibility, SEO title and description, and up to 30 sections
  (`{id, type, hidden, props}`). Plus `navigation` (shop link and label) and up to 50 `redirects`.
- **Editor** (CareHub, Pages panel): add pages (blank or suggested: About, Contact, Services, FAQ…), rename, change the
  address, reorder pages and the navigation, add, hide, move and remove sections, draft or live per page.
- **Renaming a page** keeps its old address working through a redirect.
- **Database guard** (`carehub_20270413`): a trigger runs `website_pages_problem` on every draft write. It refuses
  broken structures (no home page, duplicate or reserved slugs such as `shop`, `cart`, `checkout`, too many pages) and
  any `javascript:`, `vbscript:`, `data:` or `file:` link. Section content is rendered as text by React; no raw HTML or
  script is ever injected.
- **Public routing** (`routes.js`, `resolveSitePath`): `/site/<slug>/<page>`, the same paths on a subdomain or custom
  domain, the shop, categories, products, cart, checkout and order pages. Direct links and refreshes on any page load
  that page (Vercel rewrites every path to the SPA; the router resolves it).
- **Draft isolation**: the public site reads only `published`. Saving a draft changes nothing live until Publish.
- **Old sites**: a website saved before pages existed renders as one home page from its template, unchanged.

## 4. Product filtering (Phase 3)

`website_public_catalogue_query` (`carehub_20270414`) filters, sorts and pages on the server, for published sites only:

- search (name, generic name, description, category), category, subcategory, price range (inclusive, swapped if
  reversed), availability (in or out of stock);
- sorts: featured, newest, oldest, price ascending or descending, name ascending or descending (stable, id tiebreak);
- page size 1–60, with the filtered total and facets (categories, subcategories, price range, stock counts).
- The filter state lives in the URL, so opening a product and returning, refreshing or sharing the link keeps it.
  Active filters show as removable chips with Clear all.
- **Brand**: not offered. No brand column exists anywhere in the catalogue, and the UI never shows a filter that cannot
  match.
- **Before 20270414 is applied** (it is, since 2026-12-21) the shop calls the old `website_public_catalogue`, takes its first 200 products and
  filters them in the browser with the same rules (`applyCatalogueQuery`), logging a warning. A shop with more than 200
  products would then be incomplete until the migration is applied.

## 5. Guest checkout and one-time payment (Phase 4)

- A customer buys without an account: name, email, phone, delivery or pickup. Paystack one-time payment through the
  existing shop-order payment path (payment intents, settlement engine, webhook, refunds). No second order system.
- The server prices the cart from the site's own catalogue; client prices are ignored. An idempotency key per checkout
  visit means one order and one stock reservation, however many times the request is sent.
- **Paid only on server verification**: a return to the success URL triggers a server verify. Paystack's answer
  (status, amount, reference, customer) settles the order once. A repeated webhook, or the callback after the webhook,
  answers `already_settled` and changes nothing. Stock is reserved once, at order creation; settlement never touches it.
- A failed or abandoned payment leaves the order unpaid; the customer can pay again from the order page.
- The business sees the order in its existing order management (vendor-only visibility).
- The guest opens their order with a random reference plus the email used; the reference alone opens nothing.
- **Before 20270415 is applied** (it is, since 2026-12-21) placing an order fails with "We could not place your order. Please try again." (HTTP
  500), because `create_website_guest_order` does not exist yet. No order or payment is created.
- Details: [GUEST_CHECKOUT_AND_PAYMENTS.md](GUEST_CHECKOUT_AND_PAYMENTS.md).

## 6. Default URL and custom domains (Phase 5)

- **Default URL**: `<CareFind origin>/site/<slug>`. Always available once published; shown in CareHub with Copy and
  Open. `<slug>.<WEBSITE_BASE_DOMAIN>` is an optional alias that works only if a wildcard domain is configured. No
  domain such as `carehub.ng` is hard-coded.
- **Custom domain**: CareHub → Domain and publishing → Connect. The CareHub server proves the user may manage the site
  (as the user), adds the domain to the Vercel project with a server-side token, and shows the DNS records Vercel
  returns (ownership TXT if required, then an A record for an apex domain or a CNAME for a subdomain). Check now
  re-reads Vercel. The site is served on the domain only once Vercel reports it attached, verified and correctly
  configured.
- **Safety**: a domain already on another Vercel project (409) is refused, never adopted; a domain claimed by another
  business is refused by the database; platform domains are reserved; only domains this flow attached are ever removed;
  an unknown hostname resolves to no site; nameserver changes are never asked for.
- Details: [CUSTOM_DOMAIN_SETUP.md](CUSTOM_DOMAIN_SETUP.md).

## 7. SEO (Phase 6)

- Canonical URL: the verified custom domain, otherwise `/site/<slug>`. The subdomain alias is never canonical.
- Browser: title, description, robots, canonical, Open Graph, Twitter card, product price and availability, favicon.
- Crawlers and link previews: server-rendered pages with the same tags plus JSON-LD (business; Product/Offer). Crawlers
  get a 301 to the canonical address; people are never redirected (their cart and payment stay on the host they used).
  Cart, checkout and order pages are `noindex, nofollow`; unknown pages are 404 with `noindex`.
- `robots.txt` is now served by the router per host. CareFind's output is byte-identical to the old static file.
  Each verified custom domain gets its own robots and sitemap. CareFind's sitemap index gains a `websites` sitemap for
  sites without a custom domain.

## 8. Configuration

| Variable | App | Where | Needed for |
|---|---|---|---|
| `VERCEL_TOKEN` | CareHub | server only | custom domains (secret; never sent to the browser or stored in a website record) |
| `VERCEL_PROJECT_ID` | CareHub | server only | the CareFind Vercel project the domains are attached to |
| `VERCEL_TEAM_ID` | CareHub | server only | only if that project belongs to a team |
| `SUPABASE_ANON_KEY` | CareHub | server | calling the permission RPCs as the user (falls back to `VITE_SUPABASE_ANON_KEY`) |
| `WEBSITE_RESERVED_DOMAINS` | CareHub | server | extra domains no business may claim (optional) |
| `WEBSITE_BASE_DOMAIN` | both | server | the subdomain alias and reserved-domain check (optional) |
| `VITE_WEBSITE_CUSTOM_DOMAINS=on` | CareFind | build | serving sites on verified custom hosts (off by default) |
| `PAYSTACK_SECRET_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | CareFind | server | existing; no new payment secrets |

Both `.env.example` files list these without values. `@care-ecosystem/shared-website` is now a `file:` dependency of
CareFind (`package.json` and lockfile); Vercel's install links it.

## 9. Database changes and deployment

Applied to production on 2026-12-21, in this order, with the owner's go-ahead. Every pre-apply check in the headers
passed first. Afterwards: every function body in production was compared with the file (identical code; three differ
only in comment lines left out when applying), grants and RLS were checked, the existing drafts pass the new page check,
the published site's public content is unchanged, and the server-side shop returns the same 3 products as before.

| Migration | Production version |
|---|---|
| `carehub_20270413_website_pages` | 20261221221126 |
| `carehub_20270414_website_catalogue_query` | 20261221221303 |
| `carehub_20270415_website_guest_checkout` | 20261221221614 |
| `carehub_20270416_website_domain_hosting` | 20261221221835 |

The Supabase security advisor reports nothing new that needs action. Its notes on these objects are intended: the
public site, shop and sitemap functions are readable by anyone (published data only), `request_website_domain` checks
permission itself, and `shop_order_guest_access` has RLS on with no policies because only the server reads it.

The pre-apply checks, for the record:

| Migration | Adds | Pre-apply checks |
|---|---|---|
| `carehub_20270413_website_pages.sql` | page model guard trigger, reserved slugs, page-aware `website_public_site` | needs `carehub_20270335` (live) |
| `carehub_20270414_website_catalogue_query.sql` | `website_public_catalogue_query` | needs 20270413 |
| `carehub_20270415_website_guest_checkout.sql` | nullable customer for website orders, guest access table, `create_website_guest_order`, core order change | md5 of `shop_create_order_core` = `497e0c23…`; email function and catalog unchanged; no NULL notification recipients |
| `carehub_20270416_website_domain_hosting.sql` | domain check columns, `website_domain_record`, `website_public_sitemap`, domain events | md5 of `request_website_domain` = `b6c99043…`; event CHECK has the 8 original actions; no site has a custom domain |

Production on 2026-12-21: 3 websites (1 published, 2 drafts), none with a custom domain.

Note: `carefind_20270413` and `carefind_20270414` (CareFind healthcare access, applied) share numbers with these files.
The prefixes keep the file names distinct; apply order is by the dependency list above, not by number alone.

**Deployment steps**

1. Done 2026-12-21: 20270413 → 20270414 → 20270415 → 20270416 applied (see above).
2. Done 2026-12-22: CareHub and CareFind deployed on `96d860d` (each is one Vercel project; the API routes ship with the
   app). Live checks on www.carefind.app: checkout and guest-order APIs answer, website crawler pages carry the canonical
   address and JSON-LD, cart pages are `noindex`, an unknown site is 404, the `websites` sitemap lists the published site.
3. On a preview deployment with a Paystack **test** key: place a guest order and pay with a test card. Confirm the
   order shows "Payment confirmed", the business sees it as paid, stock went down once, and a second verify answers
   `already_settled`.
4. Set `VERCEL_TOKEN`, `VERCEL_PROJECT_ID` (and `VERCEL_TEAM_ID`) on CareHub, and `VITE_WEBSITE_CUSTOM_DOMAINS=on` on
   CareFind. Connect a domain the owner controls and that is not in use elsewhere; add the records shown; Check now
   until Active; confirm the site and HTTPS load on it.
5. Only then use the live Paystack key and tell businesses about custom domains.

**Rollback**: each migration header has its rollback. In code, setting `VITE_WEBSITE_CUSTOM_DOMAINS` to anything but
`on` stops serving custom hosts; removing `VERCEL_TOKEN` turns automatic connection off (CareHub says it is not set up; a saved domain stays pending).

## 10. Phase 7 scenarios

"Automated" means a test that exercises the real code path (PGlite database with the real migrations, real handlers
with faked external APIs, or Chromium for layout). "Live" means it needs a real Paystack key, domain or deployment.

**A. Responsive templates**

| Step | Result |
|---|---|
| Each template and design, mobile/tablet/desktop, every section page, images, nav, product cards | Automated: 1485 Chromium checks, 0 failures |
| No horizontal scrolling | Automated: overflow is one of the checks at every width |
| Buttons work | Automated: menu open/close/focus and target size in the audit; links and buttons in `businessWebsite.test.jsx` |
| Real phones and tablets | Not done (emulated widths only) |

**B. Multi-page website**

| Step | Result |
|---|---|
| Create About, Contact and a custom page; add and rearrange sections; change nav order | Automated: `pagesPanel.test.jsx`, `sitePages.test.js`, `website.test.jsx` |
| Database refuses invalid or unsafe page structures | Automated: `websitePages.db.test.js` |
| Preview, publish, open each page by URL, refresh on a custom page | Automated: `businessWebsite.test.jsx` (direct paths, renamed-page redirect, 404) |
| Draft change does not change the live site until publish | Automated: `websitePages.db.test.js` |

**C. Product filtering**

| Step | Result |
|---|---|
| Search, category, subcategory, price range, availability, combined, counts | Automated: `websiteCatalogueQuery.db.test.js` |
| Sort by price, pagination, clear filters, return from a product | Automated: `websiteCatalogueQuery.db.test.js`, `shopView.test.jsx`, `businessWebsite.test.jsx` (URL state) |
| Brand | Not implemented (no brand data) |

**D. One-time checkout**

| Step | Result |
|---|---|
| Guest adds to cart, changes quantity, checks out with details and delivery, reviews summary | Automated: `guestCheckout.test.jsx`, `Cart.test.jsx` |
| Server prices, one order per idempotency key, stock reserved once, business sees the order | Automated: `websiteGuestCheckout.db.test.js` |
| Payment intent and verify on the server | Automated with a faked Paystack: `website-checkout.test.js` |
| Successful Paystack test transaction | **Live: not done** (needs a Paystack test key on a deployment of the new code) |

**E. Failed and duplicate payments**

| Step | Result |
|---|---|
| Failed or abandoned payment does not mark the order paid; retry allowed | Automated: `website-checkout.test.js`, `centralSettlement.db.test.js` |
| Duplicate webhook, callback after webhook: settled once | Automated: `centralSettlement.db.test.js` (`already_settled`) |
| Stock not deducted twice | Automated: settlement does not touch stock; reservation is once per idempotency key |
| Paid amount must match the order | Automated: amount and customer mismatch refused |

**F. Domain routing**

| Step | Result |
|---|---|
| Default URL shows the correct business | Automated: `businessWebsite.test.jsx`, `websiteSeo.test.js` |
| Submit a domain, get DNS records, unverified stays pending | Automated with a faked Vercel API: `websiteDomain.test.js`, `domainPanel.test.jsx` |
| Verified host maps to the right site; only verified domains are served | Automated: `websiteDomainHosting.db.test.js`, `businessWebsites.db.test.js` |
| Canonical redirects | Automated: `websiteSeo.test.js` |
| Another business cannot claim the domain; unknown host exposes nothing | Automated: database tests above |
| Real domain verified and served over HTTPS | **Live: not done** (needs Vercel credentials and a domain the owner controls) |

**G. Regression**

The full suites of both apps and the shared packages were run on 2026-12-21 after the last change. They cover login and
registration, business dashboard, staff roles, products and inventory, POS, order management, reports, Paystack
subscription renewal, the CareFind integration and the existing public profiles. Results in §11.

## 11. Automated test results (2026-12-21)

| Suite | Result |
|---|---|
| CareFind (`vitest run`) | 455 files passed (10 skipped); 6464 tests passed, 72 skipped, 0 failed |
| CareHub (`vitest run`) | 546 files, 5845 tests, all passed |
| `packages/shared-payments` | 663 passed |
| `packages/shared-email` | 508 passed |
| Responsive audit (Chromium) | 1485 checks, 0 failures |
| `lint:undef` (both apps), ESLint on changed files | clean |
| `vite build` (both apps) | succeeded |

Tests added or changed for this work include: `websitePages.db` (14), `websiteCatalogueQuery.db` (11),
`websiteGuestCheckout.db` (16), `websiteDomainHosting.db` (14), `centralSettlement.db` (guest cases),
`website-checkout` (14), `websiteSeo` (20), `businessWebsite` (30), `guestCheckout` (17), `websiteDomain` (19),
`domainPanel` (12), `pagesPanel` (12), `sitePages` (25), `shopView` (7), `website` (47), plus the shared-payments and
shared-email additions. `packages/shared-website` has no suite of its own; its code is tested through both apps.

## 12. Completion report

**Implemented and tested**
- Responsive templates (11 designs, 5 templates) and the shared site chrome; 1485-check audit.
- Multi-page sites: pages, sections, navigation, redirects, draft/publish isolation, safe content.
- Server-side product filters, sorts, pagination, URL state, browser fallback before the migration.
- Guest checkout, server pricing, idempotent orders, once-only settlement and stock, guest order page, emails.
- Default URL with Copy and Open; custom-domain flow against a faked Vercel API; canonical URLs, crawler pages,
  per-host robots and sitemaps.

**Implemented but awaiting credentials or deployment**
- A Paystack test transaction end to end on a deployment, then live use.
- Custom domains: `VERCEL_TOKEN`, `VERCEL_PROJECT_ID`, `VERCEL_TEAM_ID` on CareHub; `VITE_WEBSITE_CUSTOM_DOMAINS=on` on
  CareFind. The exact Vercel error codes for limits are inferred from the SDK, not observed.

**Requires live domain ownership verification**
- Attaching a real domain, its DNS verification, serving it, and SSL issuance. None has been done.

**Requires Vercel plan or configuration changes**
- The number of custom domains per project depends on the plan (the brief cites 50 on Hobby; not verified here). The
  flow answers a limit (HTTP 402/403/429) with "The platform cannot add more custom domains right now. Your domain is saved;
  please contact support." and records no failure.
- The `<slug>.<WEBSITE_BASE_DOMAIN>` alias needs a wildcard domain on the CareFind project.

**Not implemented**
- Brand filter (no brand data in the catalogue).
- Real-device testing (emulated widths only).
- Automatic periodic re-checks of domains (the owner presses Check now; crawlers and visitors see the stored state).

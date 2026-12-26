# Business websites: guest checkout and one-time payments

Status (2026-12-21): implemented and tested on a local database (PGlite) and with fake Paystack and Supabase clients.
Migration `carehub_20270415_website_guest_checkout.sql` was **applied to production on 2026-12-21** (version
20261221221614), with the owner's go-ahead, after its pre-apply checks passed. The CareFind code that uses it ships with
the next CareFind deployment. No purchase (test or live) has been made: see "What has not been verified" below.

## What a customer can do

| Step | Where | Notes |
|---|---|---|
| Add to cart, Buy now | product cards and product pages of every template | Buy now adds the item and opens checkout |
| Change quantities, remove items | `/cart` on the site | the cart is stored per website in the browser; its prices are never trusted |
| Check out without an account | `/checkout` on the site | name, email, phone; pick up or delivery (address, city or LGA, state); optional instructions |
| See the full total before paying | `/order-success/<reference>` | items, service fee, delivery and total as the **server** calculated them |
| Pay once with Paystack | the Pay button on the order page | a one-time card/bank/USSD payment; no subscription, no saved card |
| Come back and see the result | the same page | the payment is verified on the server before the page says "Payment confirmed" |
| Open the order later, on any device | `/order-success/<reference>` | the order reference plus the email used; the email link opens it too |

Signed-in CareFind customers still get CareFind's checkout (saved addresses, order history, promo rules), unchanged.

Site addresses: on CareFind the paths above are under `/site/<slug>`; on `<slug>.<WEBSITE_BASE_DOMAIN>` or a verified
custom domain they are at the root.

## How it works

```
browser                        CareFind API (Vercel, service role)              database (Supabase)
───────                        ───────────────────────────────────              ───────────────────
cart: listing ids, quantities
details: name, email, phone,
  pickup | home + address  ──► POST /api/website-checkout ──────────────► create_website_guest_order()
                                 forwards only those fields                prices from website_catalogue_rows (this site,
                                                                           published, Active, not prescription-only)
                                                                           fees: shop_order_segment + calculate_shop_*
                                                                           shop_create_order_core(): row locks, stock
                                                                           reservation (stock ledger), pending payment row
                           ◄── { reference WO-…, status, total }  ◄──────
/order-success/WO-… ───────► POST /api/website-order {reference, email} ──► website_guest_order(reference, email)
Pay ───────────────────────► POST /api/website-order {action: 'pay'}
                                 startShopOrderPayment(): payment intent for
                                 the order's own total, BEFORE Paystack ──────► payment_intents (customer NULL for a guest)
                           ◄── Paystack authorization_url
Paystack checkout ─────────────────────────────────────────────────────────── Paystack
back to /order-success/WO-…?reference=cf_shop_…
  ─────────────────────────► POST /api/website-order {action: 'verify'}
                                 verifies with Paystack, then ─────────────► settle_payment_intent(): amount, currency,
                                                                           provider, order, customer; idempotent
Paystack webhook (signed) ───► /api/paystack-webhook (unchanged) ──────────► settle_payment_intent(): same, no-op if done
```

### Files

| Part | File |
|---|---|
| Migration | `supabase/migrations/carehub_20270415_website_guest_checkout.sql` |
| Guest order API | `apps/carefind/api/_handlers/website-checkout.js`, `website-order.js` (routes in `api/router.js`) |
| Shared payment start | `apps/carefind/api/_lib/shopOrderPayment.js` (also used by `initiate-shop-payment.js`) |
| Checkout page | `apps/carefind/src/modules/business-website/GuestCheckout.jsx` |
| Order page | `apps/carefind/src/modules/business-website/GuestOrder.jsx` |
| Browser service | `apps/carefind/src/modules/business-website/guestOrderService.js` |
| Routes | `apps/carefind/src/modules/business-website/SiteRoutes.jsx` (`checkout`, `order-success/:reference`) |
| Emails | `packages/shared-payments/src/effects.js` (receipt and declined-payment email), `packages/shared-email/.../CareFind.js` |
| Merchant view | `apps/carehub/src/modules/ecommerce/components/OrderDrawer.jsx`, `services/commerceMetrics.js` |

This is the existing CareFind shop-order aggregate (`shop_orders`, `shop_order_items`, `shop_payments`) with
`source_channel = 'business_website'`, not a second order system. It does not use CareHub's subscription payment code
(`initiate-plan-payment` / `verify-plan-payment`).

## Rules the server enforces

**Price and amount.** The browser sends listing ids and quantities only. Any price, fee or total it sends is dropped by the
API before the database is called. The database prices each line from the site's own catalogue
(`COALESCE(ecommerce_price_kobo, price × 100)`), computes the segment, commission and service fee with the live fee
functions, and the order core checks them again under row locks. Amounts are integers in kobo end to end; the Paystack
amount is the payment intent's `expected_amount`, which is the order's `total_kobo`.

**What can be bought.** Only listings on this site's catalogue: published to the website channel, Active, from an approved
vendor, not restricted, not prescription-required and not a prescription-only or controlled product. Another business's
listing, a CareFind-only listing or a paused one is refused (`ITEM_UNAVAILABLE`).

**Prescription medicines.** They are never sold through a business website, published or not, so a website checkout can
never bypass pharmacist or prescription review. Selling them online would need a prescription upload and review flow,
which is not built.

**Stock.** Taken once, when the order is created, through the stock ledger (`shop_take_stock`), the same stock POS and
transfers use. A repeated checkout with the same key returns the same order without taking stock again. Unpaid orders are
cancelled by the existing expiry job (`expire_unpaid_shop_orders`), which returns their stock. Payment settlement never
touches stock, so a webhook and a callback for the same payment cannot deduct twice.

**Idempotency.** Each checkout visit has a random key. Double clicks, retries and lost responses return the same order.
The same key with a different email is refused.

**Abuse limits.** At most 5 orders an hour per email per site, and 60 guest orders per 10 minutes per site (unpaid orders
hold stock until they expire).

**Delivery.** Pickup orders can be paid at once. Home-delivery orders wait for the business to quote delivery
(`delivery_quote_pending`), because the delivery fee depends on a distance the server cannot verify from a typed address.
The business quotes it in CareHub (Online Store, the order, "Quote delivery"); the guest then pays the new total from the
order page.

**Payment verification.** An order is paid only when `settle_payment_intent` has verified with Paystack that the reference
succeeded, for the intent's exact amount and currency, for this order and this payer (a guest's intent and order both have
no customer). Coming back to the order page never marks anything paid; the page asks the server to verify, and if Paystack
has not confirmed yet it asks again a few times. The redirect and the signed webhook settle through the same function;
whichever is second is a no-op (`already_settled`). A payment for the wrong amount, or for an order that changed, is parked
for refund, not accepted.

**Payment and order states stay separate.** `payment_status`: pending → paid (or failed, refunded). `status`:
`pending_payment` / `delivery_quote_pending` → `paid` → `accepted` → `processing` / `packed` → `ready_for_pickup` or
`in_transit` → `delivered`; `cancelled` / `rejected` at the permitted points. Paying does not fulfil an order.

**Who sees what.** Guest orders have `customer_id = NULL`. The customer read policy (`customer_id = auth.uid()`) never
matches them; the business sees them through its existing vendor policy and order screens. The guest opens their order
only through the API with the random reference (`WO-` and 20 hex characters, about 80 bits) **and** the email; a wrong email
and an unknown reference get the same answer. The short order number (`CF-123456`) opens nothing. Clients cannot call the
new database functions or read `shop_order_guest_access`.

## Merchant side

Website guest orders appear in CareHub's Online Store orders with the website channel badge, the buyer's name, phone and
email, and "Guest (no CareFind account): contact them by phone or email". Accepting, preparing, quoting delivery, marking
ready, dispatching, delivering and cancelling work as for any shop order; cancelling a paid order refunds the card through
the existing refund engine. The paid-order notice to the business (staff notification) is unchanged.

## Emails

- **Receipt after payment** (`order_confirmation`, queued by the settlement effects): to the email on the order, in the
  business's name, with a "Track your order" link to the guest's order page.
- **Declined payment** (`payment_failed`): to the email on the order, never to the seller.
- **Status updates and "delivery quoted"** (`order_status_update`, queued by a database trigger): the email event is
  **disabled in production** (`email_event_catalog.enabled = false` on 2026-12-21). The migration does not enable it; it
  only makes the link right for guests (`order_path`) for when operations turn it on. Until then the guest learns of a
  delivery quote by opening their order page; the checkout and order page say so.
- There is no SMS.

Whether an email is actually delivered depends on the email provider configured for the environment; nothing in this flow
reports an email as sent unless the outbox sent it.

## Configuration

No new secrets. The flow uses what CareFind already has: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
`PAYSTACK_SECRET_KEY` (server only) and, for site subdomains, `WEBSITE_BASE_DOMAIN`.

## Going live

1. Done 2026-12-21: `carehub_20270415_website_guest_checkout.sql` applied after `20270413` and `20270414`, with the owner's go-ahead, after the
   pre-apply checks in its header.
2. Deploy CareFind (the API routes and pages ship together).
3. With a Paystack **test** key on a preview deployment: place a pickup order as a guest, pay with a Paystack test card,
   confirm the order page shows "Payment confirmed", the business sees the order as paid, stock went down once, and a
   second verify (refresh with `?reference=`) answers `already_settled`.
4. Only then use it with the live key.

## What has not been verified

- No live Paystack transaction has been made with guest checkout (test or live key). The settlement logic it relies on is
  the existing one, tested on PGlite (`centralSettlement.db.test.js`, including guest orders) and with fakes.
- The migration is applied (2026-12-21), but no guest order has been placed in production yet (0 guest orders on that day).

## Tests

| Suite | What it proves |
|---|---|
| `apps/carefind/src/test/carehub-platform/websiteGuestCheckout.db.test.js` (16) | server pricing, client prices ignored, stock taken once, idempotency, rate limit, site and catalogue rules, prescription refusal, validation, client roles refused, vendor-only visibility, reference + email access, notifications, status email link |
| `apps/carefind/src/test/payments/centralSettlement.db.test.js` (guest cases) | a guest order settles once; replay is `already_settled`; an intent naming a customer or the wrong amount is refused |
| `apps/carefind/api/_handlers/website-checkout.test.js` (14) | only cart, buyer and fulfilment reach the database; intent before Paystack for the order's own total; return URL from the website row; error mapping; verify settles only this order's payment; pay refused while waiting for a quote |
| `apps/carefind/src/modules/business-website/guestCheckout.test.jsx` (17) | checkout form, validation, server prices, blocked carts, one key per visit, order page, Pay, back from Paystack verified on the server, re-checks, email prompt, quote wait |
| `packages/shared-payments` effects and notification tests | receipt in the business's name with the guest link; declined-payment email to the buyer |
| `packages/shared-email` order email tests | guest order link accepted only in its exact shape |

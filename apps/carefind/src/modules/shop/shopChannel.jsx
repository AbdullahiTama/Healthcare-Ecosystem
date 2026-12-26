// Where a shopping session lives: the CareFind Shop (the default) or a business website served by CareFind. The cart,
// checkout and order pages read their links and their order rules from here, so one implementation serves both channels
// and a website customer never leaves the business's site while ordering.
//
// The channel only chooses links, the cart's storage and which order RPC is called. What may be bought, at what price,
// and who may order are decided by the database (create_shop_order / create_website_order), never by this context.
import { createContext, useContext } from 'react'

export const CAREFIND_SHOP = Object.freeze({
  channel: 'carefind',
  websiteSlug: null,
  paths: Object.freeze({
    shop: '/search?tab=shop',
    cart: '/cart',
    checkout: '/checkout',
    orders: '/orders',
    order: (id) => `/orders/${id}`,
  }),
  // optional: (listingIds) => Promise<[{ listing_id, name, price_kobo, available }]> for channels whose listings the
  // customer cannot read directly (website-only products)
  checkStock: null,
  allowPromoCodes: true,
  // CareFind Shop orders belong to a CareFind account
  guestCheckout: false,
})

// A business website at basePath ('/site/<slug>' on CareFind, '' on its own domain).
export function websiteShop({ slug, basePath, checkStock }) {
  const base = basePath.replace(/\/+$/, '')
  return Object.freeze({
    channel: 'business_website',
    websiteSlug: slug,
    paths: Object.freeze({
      shop: base || '/',
      cart: `${base}/cart`,
      checkout: `${base}/checkout`,
      orders: `${base}/orders`,
      order: (id) => `${base}/orders/${id}`,
    }),
    checkStock,
    // CareFind platform promo codes are CareFind Shop campaigns; a business's own offers are website content.
    allowPromoCodes: false,
    // anyone may buy from a business website without an account (carehub_20270415); signed-in customers keep theirs
    guestCheckout: true,
  })
}

const ShopChannelContext = createContext(CAREFIND_SHOP)

export function ShopChannelProvider({ value, children }) {
  return <ShopChannelContext.Provider value={value}>{children}</ShopChannelContext.Provider>
}

export const useShopChannel = () => useContext(ShopChannelContext)

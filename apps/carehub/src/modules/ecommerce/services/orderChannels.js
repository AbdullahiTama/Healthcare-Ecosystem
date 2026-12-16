// Where an online order was placed. Both channels are one order system (shop_orders), managed here; the channel only
// says which storefront the customer used. Orders from before channels were recorded are CareFind orders.
// Internal requisitions and purchase orders are a separate system and never appear in this list.
export const ORDER_CHANNELS = Object.freeze([
  { value: 'carefind', label: 'CareFind' },
  { value: 'business_website', label: 'Business website' },
])

export function orderChannel(order) {
  return order?.source_channel === 'business_website' ? 'business_website' : 'carefind'
}

export function orderChannelLabel(order) {
  return ORDER_CHANNELS.find((c) => c.value === orderChannel(order)).label
}

export const isOrderChannel = (value) => ORDER_CHANNELS.some((c) => c.value === value)

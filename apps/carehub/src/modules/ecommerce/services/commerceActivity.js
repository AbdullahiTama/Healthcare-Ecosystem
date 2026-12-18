// One line of the Commerce activity timeline, from an event commerce_activity returns. The events are records the
// system already keeps (order status history, settlements, refunds, returns, publication audit, website events,
// payouts); this only words them.
import { channelLabel } from './publication'
import { statusInfo, formatNaira, REFUND_CAUSES, LATE_PAYMENT_REASONS } from './commerceStatus'

export const ACTIVITY_GROUPS = [
  ['all', 'Everything'], ['orders', 'Orders'], ['payments', 'Payments'], ['refunds', 'Refunds and returns'], ['products', 'Products'], ['website', 'Website'], ['payouts', 'Payouts'],
]

const WEBSITE = {
  created: 'Website created', published: 'Website published', unpublished: 'Website taken offline', template_changed: 'Website template changed',
  address_changed: 'Website address changed', domain_requested: 'Custom domain requested', domain_status_changed: 'Custom domain status changed', domain_removed: 'Custom domain removed',
}

const order = (e) => (e.order_ref ? `Order ${e.order_ref}` : 'An order')

export function activityEntry(e) {
  const d = e.detail || {}
  switch (e.kind) {
    case 'order_placed':
      return { group: 'orders', tone: 'info', title: `${order(e)} placed`, meta: `${d.channel === 'business_website' ? 'On your website' : 'On CareFind'} · ${formatNaira(d.total_kobo)}` }
    case 'order_status':
      return { group: 'orders', tone: ['cancelled', 'disputed'].includes(e.status) ? 'danger' : e.status === 'delivered' ? 'success' : 'info',
        title: `${order(e)}: ${statusInfo('fulfilment', e.status).label}`, meta: d.note || null }
    case 'payment_settled':
      return { group: 'payments', tone: 'success', title: `Payment confirmed for ${order(e).toLowerCase()}`, meta: `${formatNaira(d.amount_kobo)} · ${d.reference || ''}`.trim() }
    case 'payment_late':
      return { group: 'payments', tone: 'warning', title: `Payment for ${order(e).toLowerCase()} not applied`, meta: `${formatNaira(d.amount_kobo)}: ${LATE_PAYMENT_REASONS[d.reason] || 'it could not be applied'}. Refunded to the customer.` }
    case 'refund':
      return { group: 'refunds', tone: e.status === 'failed' ? 'danger' : e.status === 'completed' ? 'success' : 'warning',
        title: `${statusInfo('refund', e.status).label}${e.order_ref ? ` · ${order(e)}` : ''}`, meta: `${formatNaira(d.amount_kobo)} · ${REFUND_CAUSES[d.cause] || d.cause || ''}` }
    case 'return':
      return { group: 'refunds', tone: e.status === 'requested' ? 'warning' : 'info', title: `${statusInfo('return', e.status).label} · ${order(e)}`, meta: d.reason || null }
    case 'publication': {
      const on = e.status === 'product.publication.published'
      return { group: 'products', tone: on ? 'success' : 'info', title: `${e.subject || 'A product'} ${on ? 'published on' : 'taken off'} ${channelLabel(d.channel)}`, meta: d.actor_type === 'platform' ? 'By CareHub support' : null }
    }
    case 'website':
      return { group: 'website', tone: e.status === 'unpublished' ? 'warning' : 'info', title: WEBSITE[e.status] || 'Website changed', meta: d.domain || d.to || null }
    case 'payout':
      return { group: 'payouts', tone: e.status === 'completed' ? 'success' : ['failed', 'reversed'].includes(e.status) ? 'danger' : 'info', title: `Payout ${statusInfo('payout', e.status).label.toLowerCase()}`, meta: formatNaira(d.amount_kobo) }
    default:
      return { group: 'all', tone: 'info', title: String(e.kind || 'Activity').replace(/_/g, ' '), meta: null }
  }
}

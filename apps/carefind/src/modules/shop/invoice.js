// The order invoice as a document (packages/shared-documents; Part D, docs/architecture/Document-Handling.md): shown
// in full first in the preview (a sandboxed frame, no scripts), then printed, saved as a PDF or shared.
//
// Every value from the order is escaped by the renderer: product names are written by vendors and addresses by
// customers. (It used to open as an HTML page from a blob: URL, which runs with CareFind's own origin.)

import { pdfFileName } from '../../lib/documents'
import { STATUS_CONFIG, formatOrderAddress, formatKobo as naira } from './orderConstants'

function deliveryLabel(order) {
  if (order.delivery_kobo > 0) return naira(order.delivery_kobo)
  if (order.status === 'delivery_quote_pending') return 'To be quoted'
  return order.delivery_preference === 'pickup' ? 'Pickup' : 'Free'
}

export function invoiceDocument(order) {
  const ref = order.order_ref || String(order.id).slice(0, 8).toUpperCase()
  const items = order.order_items || order.shop_order_items || []
  const lineTotal = (item) => item.line_total_kobo ?? item.quantity * item.unit_price_kobo
  const subtotal = order.subtotal_kobo ?? items.reduce((s, i) => s + lineTotal(i), 0)
  const status = STATUS_CONFIG[order.status]?.label || String(order.status || '').replace(/_/g, ' ')
  const paymentStatus = order.payment_status === 'paid' ? 'Paid' : order.payment_status === 'refunded' ? 'Refunded' : 'Not paid'
  const date = order.created_at ? new Date(order.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : ''

  return {
    title: 'Invoice',
    fileName: pdfFileName('invoice', ref),
    brand: { name: 'CareFind', details: 'Healthcare Marketplace', logoUrl: '' },
    subject: [['Order', ref], ['Date', date], ['Status', status]],
    generatedAt: new Date().toISOString(),
    blocks: [
      { type: 'fields', title: 'Customer', rows: [['Name', order.customer_name], ['Email', order.delivery_email], ['Phone', order.delivery_phone], ['Address', formatOrderAddress(order)]] },
      { type: 'table', title: 'Items', head: ['Product', 'Qty', 'Unit price', 'Total'], align: ['left', 'right', 'right', 'right'], widths: ['*', 'auto', 'auto', 'auto'],
        rows: items.map((item) => [item.product_name, item.quantity, naira(item.unit_price_kobo), naira(lineTotal(item))]) },
      items.length ? null : { type: 'text', tone: 'muted', text: 'No items on this order.' },
      { type: 'table', title: 'Summary', head: [], align: ['left', 'right'], rows: [
        ['Subtotal', naira(subtotal)],
        ['Fulfilment fee', naira(order.fulfilment_kobo)],
        ['Delivery', deliveryLabel(order)],
        ...(order.discount_kobo > 0 ? [['Discount', `−${naira(order.discount_kobo)}`]] : []),
        ['Total', naira(order.total_kobo)],
      ] },
      { type: 'fields', title: 'Payment', rows: [['Status', paymentStatus], ['Paystack ref', order.paystack_reference]] },
      { type: 'text', tone: 'muted', text: 'Thank you for shopping with CareFind. For support, contact support@carefind.app. This is a computer-generated invoice. No signature required.' },
    ].filter(Boolean),
  }
}

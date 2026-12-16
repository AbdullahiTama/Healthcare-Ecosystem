// The signed-in customer's orders from this website (their CareFind account holds all their orders; this page shows the
// ones placed here). Read through the customer's own RLS on shop_orders.
import { useCallback, useEffect, useState } from 'react'
import { Link, useOutletContext } from 'react-router-dom'
import { orderRepository } from '../shop/orderRepository'
import { useAuth } from '../../providers/AuthContext'
import { STATUS_CONFIG, formatKobo } from '../shop/orderConstants'

export default function SiteOrders({ repository = orderRepository }) {
  const { site, channel } = useOutletContext()
  const { user } = useAuth()
  const [orders, setOrders] = useState(null)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    setError('')
    setOrders(null)
    try {
      setOrders(await repository.getByCustomer(user.id, { websiteId: site.id }))
    } catch (err) {
      console.error('[website] orders failed', err)
      setError('Your orders could not be loaded.')
    }
  }, [repository, user?.id, site.id])
  useEffect(() => { if (user) load() }, [load, user])

  return (
    <main style={{ maxWidth: 800, margin: '0 auto', padding: '24px 16px', fontFamily: 'system-ui, sans-serif' }}>
      <h1 style={{ fontSize: 22 }}>Your orders from {site.business.name}</h1>
      {error && <p role="alert">{error} <button type="button" onClick={load}>Try again</button></p>}
      {!error && orders === null && <p role="status">Loading your orders…</p>}
      {!error && orders?.length === 0 && <p>You have not ordered from this website yet. <Link to={channel.paths.shop}>Browse products</Link></p>}
      {orders?.length > 0 && (
        <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 10 }}>
          {orders.map((o) => (
            <li key={o.id} style={{ border: '1px solid #e5e7eb', borderRadius: 12, padding: 14 }}>
              <Link to={channel.paths.order(o.id)} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', color: 'inherit', textDecoration: 'none' }}>
                <span><strong>{o.order_ref}</strong> · {new Date(o.created_at).toLocaleDateString('en-NG', { dateStyle: 'medium' })}</span>
                <span>{STATUS_CONFIG[o.status]?.label || o.status} · <strong>{formatKobo(o.total_kobo)}</strong></span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </main>
  )
}

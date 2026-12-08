import { useState } from 'react'
import OrdersTab from '../tabs/OrdersTab.jsx'
import OrderDetailDrawer from '../components/OrderDetailDrawer.jsx'

export default function OrdersSection() {
  const [openId, setOpenId] = useState(null)
  return (
    <>
      <OrdersTab onOpenOrder={setOpenId} />
      <OrderDetailDrawer orderId={openId} onClose={() => setOpenId(null)} />
    </>
  )
}

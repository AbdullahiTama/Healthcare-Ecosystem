// Cart page - displays cart items, allows quantity updates, removal, and checkout

import { useState, useRef } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useCart } from './CartProvider'
import { useShopChannel } from './shopChannel'
import { useAuth } from '../../providers/AuthContext'
import { theme } from '../../styles/theme'
import { Card, Button, Empty, Loading } from '../../components/ui'
import { Check, RotateCcw, Truck, ShoppingCart, Trash2, Plus, Minus, ArrowRight, ChevronLeft } from 'lucide-react'

import AppShell from '../../components/layout/AppShell.jsx'
import BottomNav from '../../components/BottomNav.jsx'
import { useBreakpoint } from '../../hooks/useBreakpoint'

// Cart assurance strip. Plain list items separated by whitespace and hairlines
// rather than three identical outlined pills, which read as badges the shopper
// might have to earn.
const assuranceRow = { display: 'flex', alignItems: 'center', gap: 6 }
const assuranceIcon = { color: theme.tealDeep, flexShrink: 0 }

function SwipeToDelete({ onDelete, children }) {
  const [offsetX, setOffsetX] = useState(0)
  const [swiping, setSwiping] = useState(false)
  const startX = useRef(null)

  const onTouchStart = (e) => { startX.current = e.touches[0].clientX; setSwiping(true) }
  const onTouchMove = (e) => {
    if (startX.current == null) return
    const dx = e.touches[0].clientX - startX.current
    if (dx < 0) setOffsetX(Math.max(dx, -100))
  }
  const onTouchEnd = () => {
    if (offsetX < -70) onDelete()
    setOffsetX(0)
    startX.current = null
    setSwiping(false)
  }

  return (
    <div style={{ position: 'relative', overflow: 'hidden', borderRadius: 12 }}>
      <div style={{ position: 'absolute', inset: 0, background: theme.danger, display: 'flex', alignItems: 'center', justifyContent: 'flex-end', paddingRight: 16, color: '#fff', fontWeight: 700, fontSize: 13, borderRadius: 12 }}>
        Delete
      </div>
      <div style={{ transform: `translateX(${offsetX}px)`, transition: swiping ? 'none' : 'transform 0.2s ease', position: 'relative', zIndex: 1, background: '#fff', borderRadius: 12 }}
        onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd}>
        {children}
      </div>
    </div>
  )
}

// The cart page sits inside the site shell like every other signed-in page, so the header and navigation stay
// available instead of leaving the shopper on a bare form. On a phone the shell's desktop sidebar would squeeze the cart
// into a sliver, so (like every other page) the phone gets the content and the bottom navigation instead.
export default function Cart() {
  const { user } = useAuth()
  const { isMobile } = useBreakpoint()
  const { channel } = useShopChannel()
  // On a business website the site's own header frames the page; CareFind's social navigation would take the customer away.
  if (channel === 'business_website') return <CartContent />
  if (isMobile) {
    return (
      <>
        <CartContent />
        <BottomNav />
      </>
    )
  }
  return (
    <AppShell user={user}>
      <CartContent />
    </AppShell>
  )
}

// Phone tap targets are at least 44px (WCAG 2.5.5)
const qtyButton = (size) => ({
  width: size,
  height: size,
  borderRadius: 8,
  border: `1px solid ${theme.border}`,
  background: 'white',
  cursor: 'pointer',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  flexShrink: 0,
})

function CartContent() {
  const { items, count, total, updateQuantity, removeItem } = useCart()
  const { paths, guestCheckout } = useShopChannel()
  const { user } = useAuth()
  const navigate = useNavigate()
  const { isMobile } = useBreakpoint()

  if (items.length === 0) {
    return (
      <div style={{ maxWidth: 800, margin: '0 auto', padding: isMobile ? '16px 16px calc(90px + env(safe-area-inset-bottom))' : '24px 16px' }}>
        <Empty
          icon={<ShoppingCart size={48} />}
          title="Your cart is empty"
          description="Browse our shop and add products to your cart"
          action="Continue Shopping"
          onAction={() => navigate(paths.shop)}
        />
      </div>
    )
  }

  const handleCheckout = () => {
    if (!user && !guestCheckout) {
      navigate('/login', { state: { from: paths.checkout } })
      return
    }
    navigate(paths.checkout)
  }

  return (
    <div style={{ maxWidth: 800, margin: '0 auto', padding: isMobile ? '16px 16px calc(90px + env(safe-area-inset-bottom))' : '24px 16px' }}>
      <Link to={paths.shop} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginBottom: 12, minHeight: 44, color: theme.tealDeep, fontSize: 14, fontWeight: 700, textDecoration: 'none' }}>
        <ChevronLeft size={16} aria-hidden="true" /> Continue shopping
      </Link>
      <h1 style={{ fontSize: isMobile ? 20 : 24, fontWeight: 700, marginBottom: isMobile ? 16 : 24, color: theme.navy }}>
        Shopping Cart ({count} {count === 1 ? 'item' : 'items'})
      </h1>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {items.map(item => (
          <SwipeToDelete key={item.ecommerce_product_id} onDelete={() => removeItem(item.ecommerce_product_id)}>
            <Card style={{ padding: isMobile ? 12 : 16 }}>
            <div style={{ display: 'flex', gap: isMobile ? 12 : 16, alignItems: isMobile ? 'flex-start' : 'center', flexWrap: 'wrap' }}>
              {/* Product image */}
              <div style={{
                width: isMobile ? 64 : 80,
                height: isMobile ? 64 : 80,
                borderRadius: 8,
                background: item.image_url ? `url(${item.image_url}) center/cover` : theme.gray200,
                flexShrink: 0
              }} />

              {/* Product details */}
              <div style={{ flex: 1, minWidth: 0 }}>
                <h3 style={{ fontSize: 16, fontWeight: 600, marginBottom: 4, color: theme.navy, overflowWrap: 'break-word', wordBreak: 'break-word' }}>
                  {item.product_name}
                </h3>
                <p style={{ fontSize: 14, color: theme.textMid, marginBottom: 8 }}>
                  ₦{(item.unit_price_kobo / 100).toLocaleString()} each
                </p>

                {/* Quantity controls */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <button
                    onClick={() => updateQuantity(item.ecommerce_product_id, item.quantity - 1)}
                    style={qtyButton(isMobile ? 44 : 32)}
                    aria-label={`Decrease quantity of ${item.product_name}`}
                  >
                    <Minus size={16} />
                  </button>
                  <span aria-live="polite" style={{ fontSize: 16, fontWeight: 600, minWidth: 32, textAlign: 'center' }}>
                    {item.quantity}
                  </span>
                  <button
                    onClick={() => updateQuantity(item.ecommerce_product_id, item.quantity + 1)}
                    style={qtyButton(isMobile ? 44 : 32)}
                    aria-label={`Increase quantity of ${item.product_name}`}
                  >
                    <Plus size={16} />
                  </button>
                </div>
              </div>

              {/* Price and remove */}
              <div style={{
                textAlign: isMobile ? 'left' : 'right',
                width: isMobile ? '100%' : 'auto',
                display: isMobile ? 'flex' : 'block',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 12,
                boxSizing: 'border-box',
              }}>
                <p style={{ fontSize: 18, fontWeight: 700, color: theme.tealDeep, margin: 0, marginBottom: isMobile ? 0 : 8, whiteSpace: 'nowrap' }}>
                  ₦{((item.unit_price_kobo * item.quantity) / 100).toLocaleString()}
                </p>
                <button
                  onClick={() => removeItem(item.ecommerce_product_id)}
                  style={{
                    padding: '8px 12px',
                    minHeight: isMobile ? 44 : undefined,
                    flexShrink: 0,
                    borderRadius: 6,
                    border: `1px solid ${theme.danger}`,
                    background: 'white',
                    color: theme.danger,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 4,
                    fontSize: 14
                  }}
                  aria-label={`Remove ${item.product_name}`}
                >
                  <Trash2 size={14} />
                  Remove
                </button>
              </div>
            </div>
           </Card>
          </SwipeToDelete>
        ))}
      </div>

      {/* Cart summary */}
      <Card style={{ padding: isMobile ? 16 : 24, marginTop: isMobile ? 16 : 24 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 16 }}>
          <span style={{ fontSize: isMobile ? 16 : 18, fontWeight: 600, color: theme.navy }}>
            Subtotal ({count} {count === 1 ? 'item' : 'items'})
          </span>
          <span style={{ fontSize: isMobile ? 20 : 24, fontWeight: 700, color: theme.tealDeep }}>
            ₦{(total / 100).toLocaleString()}
          </span>
        </div>
        <p style={{ fontSize: 14, color: theme.textMid, marginBottom: 12 }}>
          Delivery and fulfilment fees will be calculated at checkout
        </p>
        <ul style={{ listStyle:'none', margin:'0 0 16px 0', padding:'8px 0', borderTop:`1px solid ${theme.border}`, borderBottom:`1px solid ${theme.border}`, display:'flex', flexWrap:'wrap', gap:'4px 18px', fontSize:11.5, fontWeight:600, color:theme.navy }}>
          <li style={assuranceRow}><Check size={13} aria-hidden="true" style={assuranceIcon} />CareFind Authentic</li>
          <li style={assuranceRow}><RotateCcw size={13} aria-hidden="true" style={assuranceIcon} />Returns within 7 days</li>
          <li style={assuranceRow}><Truck size={13} aria-hidden="true" style={assuranceIcon} />Free pickup within 3 km</li>
        </ul>
        <Button
          onClick={handleCheckout}
          style={{
            width: '100%',
            padding: '16px 24px',
            fontSize: 16,
            fontWeight: 600,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8
          }}
        >
          Proceed to Checkout
          <ArrowRight size={20} />
        </Button>
        <div style={{ fontSize:11, color:theme.textLight, textAlign:'center', marginTop:8 }}>Secure by Paystack · 256-bit SSL</div>
      </Card>
    </div>
  )
}

// Routes for business websites. Two ways in:
//   /site/<slug>/…            on CareFind's own hosts (always available)
//   <slug>.<base domain>/…     or a verified custom domain, where the site is the whole app (HostSiteApp)
// Pages, the shop, categories and products are SitePage (one resolver for every site address, carehub_20270413); the
// cart is open to signed-out visitors. Checkout: a signed-in CareFind customer gets CareFind's checkout (their account,
// addresses, order history); anyone else checks out as a guest (carehub_20270415) and follows the order at
// /order-success/<reference>. The account order pages (orders, orders/:id) need the CareFind account.
import { lazy, Suspense } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import RequireAuth from '../account/RequireAuth.jsx'
import { useAuth } from '../../providers/AuthContext'
import SiteShell from './SiteShell.jsx'

const SitePage = lazy(() => import('./SitePage.jsx'))
const SiteOrders = lazy(() => import('./SiteOrders.jsx'))
const Cart = lazy(() => import('../shop/Cart.jsx'))
const Checkout = lazy(() => import('../shop/Checkout.jsx'))
const GuestCheckout = lazy(() => import('./GuestCheckout.jsx'))
const GuestOrder = lazy(() => import('./GuestOrder.jsx'))
const OrderDetail = lazy(() => import('../shop/OrderDetail.jsx'))
const Login = lazy(() => import('../account/Login.jsx'))
const ResetPassword = lazy(() => import('../account/ResetPassword.jsx'))
const VerifyEmail = lazy(() => import('../account/VerifyEmail.jsx'))

const pages = (
  <>
    <Route index element={<SitePage />} />
    <Route path="cart" element={<Cart />} />
    <Route path="checkout" element={<SiteCheckout />} />
    <Route path="order-success/:reference" element={<GuestOrder />} />
    <Route path="orders" element={<RequireAuth><SiteOrders /></RequireAuth>} />
    <Route path="orders/:orderId" element={<RequireAuth><OrderDetail /></RequireAuth>} />
    <Route path="*" element={<SitePage />} />
  </>
)

const fallback = <div role="status" style={{ minHeight: '60vh', display: 'grid', placeItems: 'center' }}>Loading…</div>

function SiteCheckout() {
  const { user, loading } = useAuth()
  if (loading) return fallback
  return user ? <Checkout /> : <GuestCheckout />
}

// Mounted by CareFind's router for /site/*.
export function SiteRoutes() {
  return (
    <Routes>
      <Route path="/site/:slug" element={<SiteShell />}>
        {pages}
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}

// The whole app on a website's own host: the site at /, plus CareFind sign-in (the same customer account).
export function HostSiteApp({ site }) {
  const shell = <SiteShell slug={site.kind === 'subdomain' ? site.slug : undefined} host={site.kind === 'custom' ? site.host : undefined} basePath="" />
  return (
    <Suspense fallback={fallback}>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/reset-password" element={<ResetPassword />} />
        <Route path="/verify-email" element={<VerifyEmail />} />
        <Route path="/" element={shell}>
          {pages}
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  )
}

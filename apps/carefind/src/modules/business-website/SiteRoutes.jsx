// Routes for business websites. Two ways in:
//   /site/<slug>/…            on CareFind's own hosts (always available)
//   <slug>.<base domain>/…     or a verified custom domain, where the site is the whole app (HostSiteApp)
// The cart is open to signed-out visitors (as on CareFind); checkout and orders need the customer's CareFind account.
import { lazy, Suspense } from 'react'
import { Navigate, Route, Routes, useParams } from 'react-router-dom'
import RequireAuth from '../account/RequireAuth.jsx'
import SiteShell from './SiteShell.jsx'

const SiteHome = lazy(() => import('./SiteHome.jsx'))
const SiteOrders = lazy(() => import('./SiteOrders.jsx'))
const Cart = lazy(() => import('../shop/Cart.jsx'))
const Checkout = lazy(() => import('../shop/Checkout.jsx'))
const OrderDetail = lazy(() => import('../shop/OrderDetail.jsx'))
const Login = lazy(() => import('../account/Login.jsx'))
const ResetPassword = lazy(() => import('../account/ResetPassword.jsx'))
const VerifyEmail = lazy(() => import('../account/VerifyEmail.jsx'))

const pages = (
  <>
    <Route index element={<SiteHome />} />
    <Route path="cart" element={<Cart />} />
    <Route path="checkout" element={<RequireAuth><Checkout /></RequireAuth>} />
    <Route path="orders" element={<RequireAuth><SiteOrders /></RequireAuth>} />
    <Route path="orders/:orderId" element={<RequireAuth><OrderDetail /></RequireAuth>} />
  </>
)

const fallback = <div role="status" style={{ minHeight: '60vh', display: 'grid', placeItems: 'center' }}>Loading…</div>

function ToSiteHome() {
  const { slug } = useParams()
  return <Navigate to={`/site/${slug}`} replace />
}

// Mounted by CareFind's router for /site/*.
export function SiteRoutes() {
  return (
    <Routes>
      <Route path="/site/:slug" element={<SiteShell />}>
        {pages}
        <Route path="*" element={<ToSiteHome />} />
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

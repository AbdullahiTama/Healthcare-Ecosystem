// Capture the verify-email link's auth params BEFORE the supabase client is
// constructed: createClient() swallows the hash/PKCE code at boot, so this
// side-effect import must evaluate ahead of every other local import
// (including providers/AuthContext.jsx). ESM evaluates imports in source order.
import './modules/account/verifyEmailParams'
import './modules/account/recoveryRedirect'
import './modules/account/authLinkErrorRedirect'

import React, { Suspense, lazy } from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom'
import './styles/global.css'
import { initSentry, Sentry } from './lib/sentry'
import { QueryProvider } from './lib/queryClient.jsx'
import { AuthProvider } from './providers/AuthContext.jsx'
import { LanguageProvider } from './i18n/LanguageContext.jsx'
import ErrorBoundary from './components/ErrorBoundary.jsx'
import FestiveTrim from '@care-ecosystem/design-system/components/festive/FestiveTrim'

initSentry()

// After a redeploy, chunk hashes change. Tabs still running the previous
// bundle request chunks that no longer exist, failing the dynamic import.
// Reload once to pick up the new entry; guard against reload loops.
window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault()
  try {
    if (sessionStorage.getItem('cf_chunk_reload')) return
    sessionStorage.setItem('cf_chunk_reload', '1')
  } catch {}
  window.location.reload()
})
window.addEventListener('load', () => {
  try { sessionStorage.removeItem('cf_chunk_reload') } catch {}
})

import RequireAuth from './modules/account/RequireAuth.jsx'
import { CartProvider } from './modules/shop/CartProvider.jsx'
import { WishlistProvider } from './modules/shop/WishlistProvider.jsx'
import { resolveSiteHost } from './modules/business-website/siteHost.js'

// A business website's own host (subdomain or verified custom domain) serves only that site; CareFind hosts serve CareFind.
const SITE_HOST = resolveSiteHost(window.location.hostname)

const ForBusiness = lazy(() => import('./modules/marketing/ForBusiness.jsx'))
const About = lazy(() => import('./modules/marketing/About.jsx'))
const ForProviders = lazy(() => import('./modules/marketing/ForProviders.jsx'))
const SavedFacilities = lazy(() => import('./modules/healthcare-discovery/SavedFacilities.jsx'))
const CompareFacilities = lazy(() => import('./modules/healthcare-discovery/CompareFacilities.jsx'))
const Referrals = lazy(() => import('./modules/healthcare-discovery/Referrals.jsx'))
const Feed = lazy(() => import('./modules/social-feed/Feed.jsx'))
const PostPage = lazy(() => import('./modules/social-feed/PostPage.jsx'))
const Search = lazy(() => import('./modules/healthcare-discovery/Search.jsx'))
const CareSearch = lazy(() => import('./modules/healthcare-discovery/CareSearch.jsx'))
const EmergencyHelp = lazy(() => import('./modules/healthcare-discovery/EmergencyHelp.jsx'))
const BusinessProfile = lazy(() => import('./modules/business-profiles-reviews/BusinessProfile.jsx'))
const Login = lazy(() => import('./modules/account/Login.jsx'))
const ResetPassword = lazy(() => import('./modules/account/ResetPassword.jsx'))
const VerifyEmail = lazy(() => import('./modules/account/VerifyEmail.jsx'))
const Onboarding = lazy(() => import('./modules/account/Onboarding.jsx'))
const Profile = lazy(() => import('./modules/account/Profile.jsx'))
const PublicProfile = lazy(() => import('./PublicProfile.jsx'))
const SavedPosts = lazy(() => import('./modules/social-feed/SavedPosts.jsx'))
const VerifyProfessional = lazy(() => import('./modules/account/VerifyProfessional.jsx'))
const ClaimBusiness = lazy(() => import('./modules/claims/ClaimBusiness.jsx'))
const ClaimStaffPosition = lazy(() => import('./modules/claims/ClaimStaffPosition.jsx'))
const Dashboard = lazy(() => import('./modules/account/Dashboard.jsx'))
const BusinessDashboard = lazy(() => import('./modules/claims/BusinessDashboard.jsx'))
const ProfessionalDashboard = lazy(() => import('./modules/account/ProfessionalDashboard.jsx'))
const DrugProfile = lazy(() => import('./modules/healthcare-discovery/DrugProfile.jsx'))
const Wallet = lazy(() => import('./modules/wallet-payments/Wallet.jsx'))
const ProfessionalMonetization = lazy(() => import('./modules/subscriptions-monetization/ProfessionalMonetization.jsx'))
const News = lazy(() => import('./modules/news-publishing/News.jsx'))
const NewsArticle = lazy(() => import('./modules/news-publishing/NewsArticle.jsx'))
const LiveSession = lazy(() => import('./modules/live-streaming/LiveSession.jsx'))
const Notifications = lazy(() => import('./modules/account/Notifications.jsx'))
const MyAppointments = lazy(() => import('./modules/appointments/MyAppointments.jsx'))
const LiveShow = lazy(() => import('./modules/live-streaming/LiveShow.jsx'))
const PlaylistCreate = lazy(() => import('./modules/playlists/PlaylistCreate.jsx'))
const PlaylistView = lazy(() => import('./modules/playlists/PlaylistView.jsx'))
const LiveDashboard = lazy(() => import('./modules/live-streaming/LiveDashboard.jsx'))
const Shop = lazy(() => import('./modules/shop/Shop.jsx'))
const ProductDetail = lazy(() => import('./modules/shop/ProductDetail.jsx'))
const StorePage = lazy(() => import('./modules/shop/StorePage.jsx'))
const Cart = lazy(() => import('./modules/shop/Cart.jsx'))
const Checkout = lazy(() => import('./modules/shop/Checkout.jsx'))
const OrderDetail = lazy(() => import('./modules/shop/OrderDetail.jsx'))
const OrderList = lazy(() => import('./modules/shop/OrderList.jsx'))
const Wishlist = lazy(() => import('./modules/shop/Wishlist.jsx'))
const Addresses = lazy(() => import('./modules/account/Addresses.jsx'))
const PublicTracking = lazy(() => import('./modules/shop/PublicTracking.jsx'))
const NotFound = lazy(() => import('./modules/marketing/NotFound.jsx'))
const LinkExpired = lazy(() => import('./modules/account/LinkExpired.jsx'))

const AdminPanel = lazy(() => import('./modules/admin/AdminPanel.jsx'))
const BusinessesHub = lazy(() => import('./modules/businesses-hub/BusinessesHub.jsx'))
const DashboardHub = lazy(() => import('./modules/dashboard-hub/DashboardHub.jsx'))
const AgentRegistration = lazy(() => import('./modules/agents-hub/AgentRegistration.jsx'))
const AgentApproval = lazy(() => import('./modules/agents-hub/AgentApproval.jsx'))
const AgentEarnings = lazy(() => import('./modules/agents-hub/AgentEarnings.jsx'))
const AgentTransfer = lazy(() => import('./modules/agents-hub/AgentTransfer.jsx'))
const AgentLogin = lazy(() => import('./pages/AgentLogin.jsx'))
const SafetyReportPage = lazy(() => import('./modules/safety-report/SafetyReportPage.jsx'))
const TrackReportPage = lazy(() => import('./modules/safety-report/TrackReportPage.jsx'))

// Business Directory & Discovery
const BusinessDirectoryPage = lazy(() => import('./modules/business-directory/BusinessDirectoryPage'))
const BusinessDiscoveryPage = lazy(() => import('./modules/business-discovery/BusinessDiscoveryPage'))
const SiteRoutes = lazy(() => import('./modules/business-website/SiteRoutes.jsx').then((m) => ({ default: m.SiteRoutes })))
const HostSiteApp = lazy(() => import('./modules/business-website/SiteRoutes.jsx').then((m) => ({ default: m.HostSiteApp })))

const Loading = () => (
  <div role="status" aria-live="polite" aria-busy="true" style={{ minHeight: '60vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12 }}>
    <div className="cf-spinner" style={{ width: 36, height: 36, borderRadius: '50%', border: '3px solid #E7E4D9', borderTopColor: '#0E6F5A', animation: 'cf-spin 0.7s linear infinite' }} aria-hidden="true" />
    <span style={{ fontSize: 13, fontWeight: 600, color: '#8B978F' }}>Loading…</span>
  </div>
)

const SuspenseWrapper = ({ children }) => (
  <Suspense fallback={<Loading />}>{children}</Suspense>
)

const RoutesWithKey = () => {
  const location = useLocation()
  // Business websites keep their own router (not keyed by location) so moving between a site's pages does not reload it.
  if (location.pathname === '/site' || location.pathname.startsWith('/site/')) return <SuspenseWrapper><SiteRoutes /></SuspenseWrapper>
  return (
    <>
    {/* CareFind's own pages only, not the business websites above. No greeting for someone looking for emergency help. */}
    <FestiveTrim greeting={location.pathname !== '/emergency'} />
    <Routes key={location.key}>
      {/* Public — no login required */}
      <Route path="/" element={<SuspenseWrapper><ForBusiness /></SuspenseWrapper>} />
      <Route path="/about" element={<SuspenseWrapper><About /></SuspenseWrapper>} />
      <Route path="/for-providers" element={<SuspenseWrapper><ForProviders /></SuspenseWrapper>} />
      <Route path="/feed" element={<SuspenseWrapper><Feed /></SuspenseWrapper>} />
      <Route path="/search" element={<SuspenseWrapper><Search /></SuspenseWrapper>} />
      <Route path="/care" element={<SuspenseWrapper><CareSearch /></SuspenseWrapper>} />
      <Route path="/care/saved" element={<SuspenseWrapper><RequireAuth><SavedFacilities /></RequireAuth></SuspenseWrapper>} />
      <Route path="/care/compare" element={<SuspenseWrapper><CompareFacilities /></SuspenseWrapper>} />
      <Route path="/care/referrals" element={<SuspenseWrapper><RequireAuth><Referrals /></RequireAuth></SuspenseWrapper>} />
      <Route path="/emergency" element={<SuspenseWrapper><EmergencyHelp /></SuspenseWrapper>} />
      <Route path="/shop" element={<Navigate to="/search?tab=shop" replace />} />
      <Route path="/shop/:productId" element={<SuspenseWrapper><ProductDetail /></SuspenseWrapper>} />
      <Route path="/store/:businessId" element={<SuspenseWrapper><StorePage /></SuspenseWrapper>} />
      <Route path="/business/:id" element={<SuspenseWrapper><BusinessProfile /></SuspenseWrapper>} />
      <Route path="/login" element={<SuspenseWrapper><Login /></SuspenseWrapper>} />
      <Route path="/reset-password" element={<SuspenseWrapper><ResetPassword /></SuspenseWrapper>} />
      <Route path="/verify-email" element={<SuspenseWrapper><VerifyEmail /></SuspenseWrapper>} />
      <Route path="/link-expired" element={<SuspenseWrapper><LinkExpired /></SuspenseWrapper>} />
      <Route path="/u/:id" element={<SuspenseWrapper><PublicProfile /></SuspenseWrapper>} />
      <Route path="/post/:id" element={<SuspenseWrapper><PostPage /></SuspenseWrapper>} />
      <Route path="/drug/:name" element={<SuspenseWrapper><DrugProfile /></SuspenseWrapper>} />
      <Route path="/news" element={<SuspenseWrapper><News /></SuspenseWrapper>} />
      <Route path="/news/:id" element={<SuspenseWrapper><NewsArticle /></SuspenseWrapper>} />
      <Route path="/live/:id" element={<SuspenseWrapper><LiveSession /></SuspenseWrapper>} />
      <Route path="/live-show/:id" element={<SuspenseWrapper><LiveShow /></SuspenseWrapper>} />
      <Route path="/playlist/:id" element={<SuspenseWrapper><PlaylistView /></SuspenseWrapper>} />
      <Route path="/track/:token" element={<SuspenseWrapper><PublicTracking /></SuspenseWrapper>} />

      {/* Requires a logged-in consumer session */}
      <Route path="/report-side-effect" element={<SuspenseWrapper><RequireAuth><SafetyReportPage /></RequireAuth></SuspenseWrapper>} />
      <Route path="/track-report" element={<SuspenseWrapper><RequireAuth><TrackReportPage /></RequireAuth></SuspenseWrapper>} />
      <Route path="/onboarding" element={<SuspenseWrapper><RequireAuth><Onboarding /></RequireAuth></SuspenseWrapper>} />
      <Route path="/profile" element={<SuspenseWrapper><RequireAuth><Profile /></RequireAuth></SuspenseWrapper>} />
      <Route path="/saved" element={<SuspenseWrapper><RequireAuth><SavedPosts /></RequireAuth></SuspenseWrapper>} />
      <Route path="/verify" element={<SuspenseWrapper><RequireAuth><VerifyProfessional /></RequireAuth></SuspenseWrapper>} />
      <Route path="/claim-business" element={<SuspenseWrapper><RequireAuth><ClaimBusiness /></RequireAuth></SuspenseWrapper>} />
      <Route path="/claim-staff-position" element={<SuspenseWrapper><RequireAuth><ClaimStaffPosition /></RequireAuth></SuspenseWrapper>} />
      <Route path="/dashboard" element={<SuspenseWrapper><RequireAuth><Dashboard /></RequireAuth></SuspenseWrapper>} />
      <Route path="/business-dashboard" element={<SuspenseWrapper><RequireAuth><BusinessDashboard /></RequireAuth></SuspenseWrapper>} />
      <Route path="/professional-dashboard" element={<SuspenseWrapper><RequireAuth><ProfessionalDashboard /></RequireAuth></SuspenseWrapper>} />
      <Route path="/wallet" element={<SuspenseWrapper><RequireAuth><Wallet /></RequireAuth></SuspenseWrapper>} />
      <Route path="/earn" element={<SuspenseWrapper><RequireAuth><ProfessionalMonetization /></RequireAuth></SuspenseWrapper>} />
      <Route path="/notifications" element={<SuspenseWrapper><RequireAuth><Notifications /></RequireAuth></SuspenseWrapper>} />
      <Route path="/appointments" element={<SuspenseWrapper><RequireAuth><MyAppointments /></RequireAuth></SuspenseWrapper>} />
      <Route path="/playlist/create" element={<SuspenseWrapper><RequireAuth><PlaylistCreate /></RequireAuth></SuspenseWrapper>} />
      <Route path="/playlist/:id/add" element={<SuspenseWrapper><RequireAuth><PlaylistCreate /></RequireAuth></SuspenseWrapper>} />
      <Route path="/playlist/:id/edit/:partId" element={<SuspenseWrapper><RequireAuth><PlaylistCreate /></RequireAuth></SuspenseWrapper>} />
      <Route path="/live-dashboard/:id" element={<SuspenseWrapper><RequireAuth><LiveDashboard /></RequireAuth></SuspenseWrapper>} />

      {/* Admin — accessible only via /login redirect */}
      <Route path="/admin-panel" element={<SuspenseWrapper><AdminPanel /></SuspenseWrapper>} />
      <Route path="/admin/businesses" element={<SuspenseWrapper><BusinessesHub /></SuspenseWrapper>} />
      <Route path="/admin/dashboard" element={<SuspenseWrapper><DashboardHub /></SuspenseWrapper>} />
      <Route path="/admin/agents" element={<SuspenseWrapper><AgentApproval /></SuspenseWrapper>} />
      <Route path="/admin/applications" element={<SuspenseWrapper><AgentApproval /></SuspenseWrapper>} />
      <Route path="/admin/earnings" element={<SuspenseWrapper><AgentEarnings /></SuspenseWrapper>} />
      <Route path="/admin/transfers" element={<SuspenseWrapper><AgentTransfer /></SuspenseWrapper>} />

      {/* Business Directory & Discovery */}
      <Route path="/business-directory" element={<SuspenseWrapper><BusinessDirectoryPage /></SuspenseWrapper>} />
      <Route path="/business-discovery" element={<SuspenseWrapper><BusinessDiscoveryPage /></SuspenseWrapper>} />

      {/* Agents */}
      <Route path="/agents/register" element={<SuspenseWrapper><AgentRegistration /></SuspenseWrapper>} />
      <Route path="/agents/approval" element={<SuspenseWrapper><AgentApproval /></SuspenseWrapper>} />
      <Route path="/agents/earnings" element={<SuspenseWrapper><AgentEarnings /></SuspenseWrapper>} />
      <Route path="/agents/transfer" element={<SuspenseWrapper><AgentTransfer /></SuspenseWrapper>} />
      <Route path="/agent-login" element={<SuspenseWrapper><AgentLogin /></SuspenseWrapper>} />

      {/* Shop — Cart & Checkout */}
      <Route path="/cart" element={<SuspenseWrapper><RequireAuth><Cart /></RequireAuth></SuspenseWrapper>} />
      <Route path="/checkout" element={<SuspenseWrapper><RequireAuth><Checkout /></RequireAuth></SuspenseWrapper>} />
      <Route path="/orders" element={<SuspenseWrapper><RequireAuth><OrderList /></RequireAuth></SuspenseWrapper>} />
      <Route path="/orders/:orderId" element={<SuspenseWrapper><RequireAuth><OrderDetail /></RequireAuth></SuspenseWrapper>} />
      <Route path="/wishlist" element={<SuspenseWrapper><RequireAuth><Wishlist /></RequireAuth></SuspenseWrapper>} />
      <Route path="/account/addresses" element={<SuspenseWrapper><RequireAuth><Addresses /></RequireAuth></SuspenseWrapper>} />

      <Route path="*" element={<SuspenseWrapper><NotFound /></SuspenseWrapper>} />
    </Routes>
    </>
  )
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <Sentry.ErrorBoundary>
    <QueryProvider>
    <AuthProvider>
      <WishlistProvider>
      <CartProvider>
        <LanguageProvider>
        <BrowserRouter>
          <ErrorBoundary>
            {SITE_HOST.kind === 'carefind' ? <RoutesWithKey /> : <SuspenseWrapper><HostSiteApp site={SITE_HOST} /></SuspenseWrapper>}
          </ErrorBoundary>
        </BrowserRouter>
        </LanguageProvider>
    </CartProvider>
    </WishlistProvider>
  </AuthProvider>
  </QueryProvider>
  </Sentry.ErrorBoundary>
</React.StrictMode>,
)

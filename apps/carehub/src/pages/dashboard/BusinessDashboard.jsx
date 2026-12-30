import { Routes, Route, Navigate, useNavigate, useParams, useLocation } from 'react-router-dom'
import { useState, useEffect, useMemo, Suspense, lazy } from 'react'
import { Menu } from 'lucide-react'
import { useAuth } from '../../providers/AuthProvider'
import Sidebar from '../../components/layout/Sidebar'
import TopBar from '../../components/layout/TopBar'
import PlanExpiryBanner from '../../components/layout/PlanExpiryBanner'
import ClockSkewBanner from '../../components/layout/ClockSkewBanner'
import RefreshIndicator from '../../components/layout/RefreshIndicator'
import RefreshProvider, { useRefreshOnResume } from '../../providers/RefreshProvider'
import { PlanStatusProvider } from '../../hooks/usePlanStatus'
import { Toast, useToast, DashboardShell, Loading, GhostBtn } from '../../components/ui'
import { useProductCatalog } from '../../modules/inventory/hooks/useProductCatalog'
// Cross-aggregate read: the permission flags a staff member's role grants are
// owned by the staff module.
import { staffRepository } from '../../modules/staff/repositories'
import { saleRepository } from '../../modules/pos/repositories'
import { useQueryClient } from '@tanstack/react-query'
import { invalidateSalesFigures } from '../../hooks/queries'
import { resolveModules, getPerms, getReportTabs, landingRoute, ROLES, businessTypeOf, CLINICAL_CARE_TYPES } from '../../lib/permissions'
import { businessName } from '../../lib/utils'
import { theme } from '../../styles/theme'
import { useOnlineStatus } from '../../hooks/useOnlineStatus'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import { MOBILE_MENU_TOP, MOBILE_MENU_LEFT, MOBILE_MENU_SIZE, MOBILE_MENU_CLEAR } from '../../components/layout/shellConstants'
import { startRolePrefetching, stopPrefetching } from '../../utils/modulePrefetch'
import OutboxRunner from '../../modules/live-activity/outbox/OutboxRunner'
import SupportLauncher from '../../modules/support/SupportLauncher'
import { useOperatingContext } from '../../modules/representatives/useOperatingContext'
import { useAccountRefresh } from './useAccountRefresh'
import { useHospitalAccess } from '../../modules/hospital/useHospitalAccess'

// Lazy-loaded modules for code splitting
const DashboardHome = lazy(() => import('../../modules/dashboard-home/DashboardHome'))
const POS = lazy(() => import('../../modules/pos/POS'))
const SalesReport = lazy(() => import('../../modules/pos/SalesReport'))
const ShiftPage = lazy(() => import('../../modules/pos/ShiftPage'))
const PaymentMethodsPage = lazy(() => import('../../modules/settings/PaymentMethodsPage'))
const Inventory = lazy(() => import('../../modules/inventory/Inventory'))
const StockManagement = lazy(() => import('../../modules/stock-management/StockManagement'))
const Clients = lazy(() => import('../../modules/clients/Clients'))
const Appointments = lazy(() => import('../../modules/appointments/Appointments'))
const Expenses = lazy(() => import('../../modules/expenses/Expenses'))
const Debts = lazy(() => import('../../modules/debts/Debts'))
const Wallet = lazy(() => import('../../modules/wallet/Wallet'))
const Purchases = lazy(() => import('../../modules/purchases/Purchases'))
const Demand = lazy(() => import('../../modules/demand/Demand'))
const Staff = lazy(() => import('../../modules/staff/Staff'))
const ReportsHub = lazy(() => import('../../modules/reports/ReportsHub'))
const Settings = lazy(() => import('../../modules/settings/Settings'))
const CareFind = lazy(() => import('../../modules/carefind/CareFind'))
const Locations = lazy(() => import('../../modules/locations/Locations'))
const MasterCatalog = lazy(() => import('../../modules/master-catalog/MasterCatalog'))
const StockTransfers = lazy(() => import('../../modules/transfers/StockTransfers'))
const Ecommerce = lazy(() => import('../../modules/ecommerce/Ecommerce'))
const Website = lazy(() => import('../../modules/website/Website'))
const HR = lazy(() => import('../../modules/hr/HR'))
const BulkSms = lazy(() => import('../../modules/bulk-sms/BulkSms'))
const Attendance = lazy(() => import('../../modules/attendance/Attendance'))
const MyHR = lazy(() => import('../../modules/my-hr/MyHR'))
const Warehouses = lazy(() => import('../../modules/warehouses/Warehouses'))
const Territories = lazy(() => import('../../modules/territories/Territories'))
const Messages = lazy(() => import('../../modules/messages/Messages'))
const Stock = lazy(() => import('../../modules/stock/Stock'))
const Orders = lazy(() => import('../../modules/orders/Orders'))
const LiveActivity = lazy(() => import('../../modules/live-activity/LiveActivity'))
const TeamLocations = lazy(() => import('../../modules/checkins/TeamLocations'))
const PlacesToConfirm = lazy(() => import('../../modules/live-activity/PlacesToConfirm'))
const CustomersPage = lazy(() => import('../../modules/live-activity/customers/CustomersPage'))
const TeamMapPage = lazy(() => import('../../modules/live-activity/teamMap/TeamMapPage'))
const ReportFieldsSetup = lazy(() => import('../../modules/live-activity/ReportFieldsSetup'))
const FacilityDiscovery = lazy(() => import('../../modules/facility-discovery/FacilityDiscovery'))
const Reception = lazy(() => import('./hospital/Reception'))
const Triage = lazy(() => import('./hospital/Triage'))
const Doctor = lazy(() => import('./hospital/Doctor'))
const RxInbox = lazy(() => import('./hospital/RxInbox'))
const Lab = lazy(() => import('./hospital/Lab'))
const Imaging = lazy(() => import('./hospital/Imaging'))
const HospitalSetup = lazy(() => import('../../modules/hospital/HospitalSetup'))
const PatientRecord = lazy(() => import('../../modules/hospital/PatientRecord'))
const AppointmentsPanel = lazy(() => import('../../modules/hospital/care/AppointmentsPanel'))
const CareCoordination = lazy(() => import('../../modules/hospital/care/CareCoordination'))
const InpatientWorkspace = lazy(() => import('../../modules/hospital/extended/InpatientWorkspace'))
const ProceduresWorkspace = lazy(() => import('../../modules/hospital/extended/ProceduresWorkspace'))
const ReferralsWorkspace = lazy(() => import('../../modules/hospital/extended/ReferralsWorkspace'))
const ChronicCareWorkspace = lazy(() => import('../../modules/hospital/extended/ChronicCareWorkspace'))
const Consultation = lazy(() => import('../../modules/consultation/Consultation'))
const ClinicalCare = lazy(() => import('../../modules/clinical-care/ClinicalCare'))
const Overview = lazy(() => import('../../modules/overview/Overview'))
const AdrReportPage = lazy(() => import('../../modules/adr/AdrReportPage'))
const PvTracker = lazy(() => import('../../modules/adr/PvTracker'))
const PvCaseDetail = lazy(() => import('../../modules/adr/PvCaseDetail'))
const Representatives = lazy(() => import('../../modules/representatives/Representatives'))
const MyCompanyAccount = lazy(() => import('../../modules/representatives/MyCompanyAccount'))
const CustomerSupport = lazy(() => import('../../modules/support/CustomerSupport'))

const PAGE_TITLES = {
  dashboard: 'Dashboard', pos: 'POS / Sales', inventory: 'Inventory', mastercatalog: 'Master Catalog', transfers: 'Stock Transfers',
  clients: 'Clients', appointments: 'Appointments', consultation: 'Consultations',
  expenses: 'Expenses', debts: 'Debts', purchases: 'Purchases', demand: 'Demand',
  staff: 'Staff', hr: 'Human Resources', attendance: 'Attendance', 'bulk-sms': 'Bulk SMS', 'my-hr': 'My HR', reports: 'Financial Reports', settings: 'Settings', carefind: 'CareFind Profile',
  reception: 'Reception', triage: 'Triage', doctor: 'Doctor Consultation', rx_inbox: 'Prescription Inbox', 'hospital-setup': 'Hospital Setup', 'patient-records': 'Patient Records', care: 'Care Coordination', inpatient: 'Wards & Inpatients', procedures: 'Procedures', referrals: 'Referrals', 'chronic-care': 'Chronic Care',
  overview: 'Overview', 'adr-reports': 'Pharmacovigilance (ADR)', ecommerce: 'Online Store', website: 'Business Website',
  discovery: 'Facility Discovery', activity: 'Live Field Activity', representatives: 'Representatives', 'company-account': 'My company account',
}

const shortReason = (msg) => String(msg || '').replace(/^Supabase error \(\d{3}\):\s*/, '')

// Every screen below brings itself up to date when staff come back to an idle
// counter (providers/RefreshProvider.jsx), so the provider wraps the whole
// dashboard.
export default function BusinessDashboard() {
  return (
    <RefreshProvider>
      <BusinessDashboardContent />
    </RefreshProvider>
  )
}

function BusinessDashboardContent() {
  const { auth, logout, login } = useAuth()
  const brand = auth?.brand
  const staffUser = auth?.staff
  const role = staffUser?.role || 'Owner'
  const [customRoles, setCustomRoles] = useState({})
  const [rolesLoaded, setRolesLoaded] = useState(false)
  // Custom business-defined roles (Staff.jsx → roles table): name → permissions
  // jsonb. getPerms/getNavItems override presets with these so custom-role
  // staff see exactly the modules their owner configured.
  const loadRoles = (businessId) => staffRepository.getRoles(businessId).then(r => {
    const map = {}
    ;(r || []).forEach(x => { map[x.name] = x.permissions || {} })
    setCustomRoles(map)
  }).catch((e) => { console.warn('[BusinessDashboard] could not read custom roles', e?.message || e) })
  useEffect(() => {
    if (!brand?.id) { setRolesLoaded(true); return }
    loadRoles(brand.id).finally(() => setRolesLoaded(true))
  }, [brand?.id])
  useAccountRefresh(auth, login, () => loadRoles(brand.id))
  // A role that is neither the owner nor a preset can only be judged once its custom permissions have loaded.
  // Judging it earlier treats it as the fallback menu for a moment, and the guard's redirect remounts the whole
  // tree (App keys <Routes> on location.key), which fetches the roles again: an endless redirect.
  const waitingForRoles = role !== 'Owner' && !ROLES[role] && !rolesLoaded
  // Importers and manufacturers: where this account sits in the operating models (company account, a
  // representative's own account, a representative signed in). Navigation waits for it for the same reason as above.
  const operating = useOperatingContext(brand)
  // Hospitals and laboratories: the database's answer for the hospital screens (service activation, role). The menu
  // waits for it for the same reason as above. Hospital Model Phase 1.
  const hospital = useHospitalAccess(brand)
  const navContext = useMemo(
    () => (hospital.access ? { ...(operating.context || {}), hospitalAccess: hospital.access } : operating.context),
    [operating.context, hospital.access],
  )
  const perms = getPerms(role, customRoles)
  const navigate = useNavigate()
  const { pathname } = useLocation()
  // The floating Help chat stays off Help & Support itself (the same conversations, full page) and off the till,
  // where the bottom-right corner holds checkout controls.
  const showSupportLauncher = !!brand?.id && !/^\/dashboard\/(support|pos)(\/|$)/.test(pathname)
  const isPosTill = /^\/dashboard\/pos\/?$/.test(pathname)
  // Same business-type resolution Sidebar.jsx uses — kept identical so the
  // guard below never disagrees with what the sidebar actually shows.
  const bType = businessTypeOf(brand)
  const allowedRouteKeys = resolveModules({ brand, role, customRoles, context: navContext }).map(item => item[0])

  // Role-based module prefetching: pre-load commonly-used modules during idle time
  useEffect(() => {
    if (role && bType && Object.keys(customRoles).length > 0) {
      startRolePrefetching(role, bType, customRoles)
    }
    return () => stopPrefetching()
  }, [role, bType, customRoles])

  // Route-level enforcement of lib/permissions.js's role/business-type matrix.
  // Previously this matrix only filtered what the Sidebar rendered — a user
  // could still reach any nested route by typing the URL directly, since the
  // one guard at App.jsx's level only checked "is someone logged in," not
  // "is this specific page allowed for their role/business type."
  // A refused or unknown page sends the person to their landing page: the dashboard if they have it, else
  // their Field page (a rep). Never to a page they cannot open, which would redirect forever.
  const landing = landingRoute(allowedRouteKeys)
  const guard = (routeKey, element) => (allowedRouteKeys.includes(routeKey) ? element : <Navigate to={'/dashboard/' + landing} replace />)
  // The product catalog is loaded once per business and shared by every page
  // (Inventory, POS, stock validation, CareFind…). Loading, error, offline and
  // saved-copy states live in useProductCatalog; pages read them from `catalog`.
  const catalog = useProductCatalog(brand?.id)
  const { products, setProducts, reload: loadProducts } = catalog
  const [syncing, setSyncing] = useState(false)
  const { isMobile, isTablet } = useBreakpoint()
  const { msg: toastMsg, type: toastType, actionLabel: toastActionLabel, onAction: toastOnAction, show: showToast } = useToast()
  // The enterprise screens (warehouses/stock/orders/etc.) render their own
  // top-left H1 with no TopBar, which on mobile sits under the shell's
  // floating menu. bareGuard adds top clearance for just those routes so the
  // heading clears it (POS handles its own via its sticky header's padding).
  const bareGuard = (routeKey, element) => guard(routeKey, isMobile ? <div style={{ paddingTop: MOBILE_MENU_CLEAR }}>{element}</div> : element)
  // The Reports Hub is reachable when the role has ANY report tab, not just the
  // legacy `reports` key — a Pharmacist who owns ADR must reach /dashboard/reports.
  // Same mobile top clearance as bareGuard so the hub's own header clears the
  // floating menu trigger.
  const reportTabs = getReportTabs(role, bType, customRoles, navContext)
  const reportHubGuard = (element) => (reportTabs.length > 0 ? (isMobile ? <div style={{ paddingTop: MOBILE_MENU_CLEAR }}>{element}</div> : element) : <Navigate to={'/dashboard/' + landing} replace />)
  // Sidebar.jsx's own nav handler closes this after a route change on mobile.
  const [drawerOpen, setDrawerOpen] = useState(false)
  const queryClient = useQueryClient()

  useEffect(() => {
    if (!brand?.id) return
    if (navigator.onLine) syncOfflineSales().catch(() => {})
  }, [brand?.id])

  // Sales parked while the connection was down go up as soon as staff are
  // back or the connection returns, not only on the next page load.
  useRefreshOnResume(async () => {
    if (brand?.id) await syncOfflineSales()
  })

  // Sales (including held sales) that reached the database leave the device's queue: every sales list is re-read so
  // they show in Held Sales, Recent and the reports straight away.
  async function syncOfflineSales() {
    const r = await saleRepository.syncQueued(brand.id)
    if (r.synced > 0) invalidateSalesFigures(queryClient)
    const lost = recipientLostNote(r)
    if (r.rejected.length > 0) showToast(r.rejected.length + ' queued sale(s) were blocked by the server: ' + shortReason(r.rejected[0].error) + lost, { type: 'warning', duration: lost ? 12000 : 4000 })
    else if (lost) showToast(r.synced + ' offline sale(s) synced.' + lost, { type: 'warning', duration: 12000 })
    else if (r.synced > 0) showToast(r.synced + ' offline sale(s) synced!')
  }

  // Sales rung up offline with recipient details, recorded without them because the database update that stores them
  // (carehub_20270408) is not applied yet (saleRepository.syncQueued). Named, so the cashier can note who collected.
  function recipientLostNote(r) {
    const lost = (r.withoutRecipient || []).filter(Boolean)
    return lost.length ? ` Recorded without their recipient details, which cannot be stored yet: ${lost.join(', ')}.` : ''
  }

  const handleSync = async () => {
    setSyncing(true)
    const r = await saleRepository.syncQueued(brand?.id)
    if (r.synced > 0) invalidateSalesFigures(queryClient)
    const lost = recipientLostNote(r)
    if (r.rejected.length > 0) {
      showToast((r.synced > 0 ? r.synced + ' sale(s) synced. ' : '') + r.rejected.length + ' sale(s) blocked by the server: ' + shortReason(r.rejected[0].error) + lost, { type: 'warning', duration: lost ? 12000 : 4000 })
    } else if (lost) {
      showToast(r.synced + ' sale(s) synced.' + lost, { type: 'warning', duration: 12000 })
    } else {
      showToast(r.synced > 0 ? r.synced + ' sale(s) synced!' : 'All sales already synced.')
    }
    setSyncing(false)
  }

  const online = useOnlineStatus()

  const pageProps = { brand, products, setProducts, catalog, role, perms, showToast, loadProducts, staffName: staffUser?.full_name || '' }
  // One page holder for every module: the route's TopBar (the page's h1) and one content wrapper with the shared page
  // padding, so every module — Website, HR and Attendance included — starts at the same edge under the header. A
  // function returning elements, not a component defined here, so a re-render never remounts the module.
  const pagePadding = isMobile ? theme.layout.pagePadding.mobile : theme.layout.pagePadding.desktop
  const modulePage = (title, element) => (
    <>
      <TopBar title={title} brand={brand} role={role} />
      <div style={{ padding: pagePadding }}>{element}</div>
    </>
  )

  // An account that is pending or suspended opens no module (resolveModules). Say so rather than redirect to a page
  // that is refused as well.
  if (brand?.status && brand.status !== 'active') {
    return (
      <main style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
        <div role='alert' style={{ maxWidth: 420, textAlign: 'center' }}>
          <h1 style={{ fontSize: 18, fontWeight: 900, color: theme.navy, margin: '0 0 8px' }}>{brand.name || 'This account'} is not active</h1>
          <p style={{ fontSize: 13, color: theme.gray600, margin: '0 0 16px' }}>
            {brand.status === 'pending' ? 'It is waiting for approval. You will be told once it is approved.' : 'Contact support@carehub.ng to have it reopened. Your records are kept.'}
          </p>
          <GhostBtn onClick={logout}>Sign out</GhostBtn>
        </div>
      </main>
    )
  }

  return (
    <PlanStatusProvider brand={brand}>
      <OutboxRunner />
      <DashboardShell
        gutter={0}
        // Sidebar's literal widths (210 desktop / 64 tablet) — must stay in
        // lockstep with Sidebar.jsx, which owns those numbers.
        collapsed={isTablet}
        // The till (Sell view) is a full-screen tool: it uses the whole width on a large monitor instead of stopping at
        // the content width every other page keeps (docs/architecture/POS-Cart-Layout-and-Recipient-Details.md).
        contentMaxWidth={isPosTill ? 'none' : undefined}
        navWidth={210}
        navCollapsedWidth={64}
        nav={<Sidebar brand={brand} role={role} customRoles={customRoles} navContext={navContext} mobileOpen={drawerOpen} onClose={() => setDrawerOpen(false)} />}
        topbar={
          <>
            {/* Fallback menu trigger for routes that render their own header
                instead of TopBar (POS, Warehouses, Territories, Messages, Stock,
                Orders, Activity) — mobile always needs a way to reach the drawer
                regardless of which page's chrome is on screen. */}
            {isMobile && !drawerOpen && (
              <button
                onClick={() => setDrawerOpen(true)}
                aria-label="Open menu"
                style={{
                  position: 'absolute', top: MOBILE_MENU_TOP, left: MOBILE_MENU_LEFT, zIndex: 20,
                  width: MOBILE_MENU_SIZE, height: MOBILE_MENU_SIZE, borderRadius: theme.radius.md,
                  border: `1px solid ${theme.border}`, background: theme.cardBg, color: theme.textDark,
                  display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer',
                  boxShadow: theme.elevation[2],
                  transition: `background ${theme.motion.fast} ${theme.motion.easeOut}`,
                }}
              >
                <Menu size={22} strokeWidth={2.2} aria-hidden="true" />
              </button>
            )}
            {!online && (
              <div style={{ padding: '8px 20px', background: theme.danger, color: '#fff', fontSize: '13px', fontWeight: '700', textAlign: 'center' }}>
                You are offline. Sales are saved on this device and will sync when you reconnect.
              </div>
            )}
            <RefreshIndicator />
            <ClockSkewBanner />
            <PlanExpiryBanner brand={brand} role={role} />
          </>
        }
      >
        <>
          <Suspense fallback={<Loading text='Loading module...' />}>
            {waitingForRoles || !operating.loaded || !hospital.loaded ? <Loading text='Loading your workspace...' /> : (
            // Keyed by the business: switching location remounts every module, so nothing from the previous location
            // (a cart, a half-filled form) survives the switch.
            <Routes key={brand?.id || 'none'}>
              {/* Overview renders its own full-bleed header (cross-branch stats),
                  so it skips the generic TopBar — see Overview.jsx. Owner-only. */}
              <Route path='overview' element={guard('overview', <Overview brand={brand} role={role} perms={perms} />)} />
              {/* Dashboard renders its own full-bleed header (date + branch +
                  sync status + New sale), so it skips the generic TopBar and the
                  standard content padding — see DashboardHome.jsx. */}
              <Route path='dashboard' element={guard('dashboard', <DashboardHome {...pageProps} staffId={staffUser?.id || null} customRoles={customRoles} />)} />
              <Route path='pos' element={guard('pos', <POS {...pageProps} />)} />
              {/* The till's Sales & Accounts report, opened from the POS search bar. Same
                  permission as the POS itself, so it exists for every business type that sells. */}
              {/* Blind Sales closes it; judged only once the custom roles have loaded, as for payment methods below. */}
              <Route path='pos/report' element={!rolesLoaded ? <Loading text='Loading your workspace...' />
                : perms.blindSales ? <Navigate to='/dashboard/pos' replace />
                : bareGuard('pos', <SalesReport {...pageProps} />)} />
              {/* Opening and closing a shift without the report, for a role that sells blind. */}
              <Route path='pos/shift' element={bareGuard('pos', <ShiftPage {...pageProps} />)} />
              {/* Payment methods for a role with "Manage payment methods"; the Owner has them in Settings too. A custom role
                  may carry a preset's name, so the switch is judged only once the custom roles have loaded. */}
              <Route path='pos/payment-methods' element={!rolesLoaded ? <Loading text='Loading your workspace...' />
                : perms.canManagePaymentMethods ? bareGuard('pos', <PaymentMethodsPage brand={brand} />)
                : <Navigate to='/dashboard/pos' replace />} />
              <Route path='inventory' element={guard('inventory', modulePage('Stock Management', <StockManagement {...pageProps} />))} />
              <Route path='clients' element={guard('clients', modulePage(brand?.business_type === 'hospital' ? 'Patients' : 'Clients', <Clients {...pageProps} />))} />
              <Route path='appointments' element={guard('appointments', modulePage('Appointments', bType === 'hospital'
                ? <AppointmentsPanel businessId={brand?.id} modules={hospital.access?.modules ?? (perms?.nav || [])} notify={showToast} />
                : <Appointments {...pageProps} />))} />
              {/* Pharmacies and Other Healthcare: Clinical Care, with its sections under consultation/<section>. Other verticals keep Consultations. */}
              {CLINICAL_CARE_TYPES.includes(bType) ? (
                <>
                  <Route path='consultation' element={guard('consultation', <ClinicalCare {...pageProps} staffId={staffUser?.id || null} />)} />
                  <Route path='consultation/:section' element={guard('consultation', modulePage('Clinical Care', <ClinicalCare {...pageProps} staffId={staffUser?.id || null} />))} />
                </>
              ) : (
                <Route path='consultation' element={guard('consultation', modulePage('Consultations', <Consultation {...pageProps} />))} />
              )}
              <Route path='expenses' element={guard('expenses', modulePage('Expenses', <Expenses {...pageProps} />))} />
              <Route path='debts' element={guard('debts', modulePage('Debts', <Debts {...pageProps} />))} />
              <Route path='wallet' element={guard('wallet', modulePage('Wallet', <Wallet {...pageProps} />))} />
              <Route path='purchases' element={guard('purchases', modulePage('Purchases', <Purchases {...pageProps} />))} />
              <Route path='demand' element={guard('demand', modulePage('Demand', <Demand {...pageProps} />))} />
              <Route path='staff' element={guard('staff', modulePage('Staff', <Staff {...pageProps} />))} />
              <Route path='hr' element={guard('hr', modulePage('Human Resources', <HR {...pageProps} />))} />
              <Route path='bulk-sms' element={guard('bulk-sms', modulePage('Bulk SMS', <BulkSms {...pageProps} />))} />
              <Route path='attendance' element={guard('attendance', modulePage('Attendance', <Attendance {...pageProps} />))} />
              <Route path='my-hr' element={guard('my-hr', modulePage('My HR', <MyHR {...pageProps} />))} />
              <Route path='reports' element={reportHubGuard(<ReportsHub {...pageProps} role={role} customRoles={customRoles} navContext={navContext} />)} />
              <Route path='reports/:tab' element={reportHubGuard(<ReportsHub {...pageProps} role={role} customRoles={customRoles} navContext={navContext} />)} />
              {/* Back-compat: the legacy /dashboard/adr-reports list now lives at
                  the hub's ADR tab; typed/bookmarked URLs redirect there. Detail
                  pages keep their own URL below. */}
              <Route path='adr-reports' element={guard('adr-reports', <Navigate to='/dashboard/reports/adr' replace />)} />
              <Route path='adr-reports/:reportId/detail' element={bareGuard('adr-reports', <AdrReportPageRoute />)} />
              <Route path='reports/pv-tracker' element={guard('pv-tracker', modulePage('PV Tracker', <PvTracker {...pageProps} />))} />
              <Route path='reports/pv-tracker/:reportId' element={guard('pv-tracker', modulePage('PV Case', <PvCaseRoute {...pageProps} />))} />
              {/* Help & Support: no module guard; the support RPCs scope every ticket to this business. */}
              <Route path='support' element={modulePage('Help & Support', <CustomerSupport businessId={brand?.id} />)} />
              <Route path='settings' element={guard('settings', modulePage('Settings', <Settings {...pageProps} />))} />
              <Route path='carefind' element={guard('carefind', modulePage('CareFind Profile', <CareFind {...pageProps} canOpenStock={allowedRouteKeys.includes('inventory')} />))} />
              <Route path='locations' element={guard('locations', modulePage('Locations', <Locations {...pageProps} />))} />
              <Route path='mastercatalog' element={guard('mastercatalog', modulePage('Master Catalog', <MasterCatalog {...pageProps} />))} />
              <Route path='transfers' element={guard('transfers', modulePage('Stock Transfers', <StockTransfers {...pageProps} />))} />
              <Route path='ecommerce' element={guard('ecommerce', modulePage('Online Store', <Ecommerce {...pageProps} />))} />
              {/* a shop order opened from a notification: the same page, with that order's drawer open */}
              <Route path='ecommerce/orders/:orderId' element={guard('ecommerce', modulePage('Online Store', <Ecommerce {...pageProps} />))} />
              <Route path='website' element={guard('website', modulePage('Business Website', <Website {...pageProps} />))} />
              <Route path='warehouses' element={bareGuard('warehouses', <Warehouses {...pageProps} />)} />
              <Route path='territories' element={bareGuard('territories', <Territories {...pageProps} />)} />
              <Route path='messages' element={bareGuard('messages', <Messages {...pageProps} />)} />
              <Route path='stock' element={bareGuard('stock', <Stock {...pageProps} />)} />
              <Route path='orders' element={bareGuard('orders', <Orders {...pageProps} />)} />
              <Route path='activity' element={bareGuard('activity', <LiveActivity {...pageProps} />)} />
              {/* Field team: managing the field team. Each is guarded by its access-ruled module (lib/permissions.js). */}
              <Route path='field-team/reports' element={bareGuard('field-reports', <LiveActivity {...pageProps} mode='team' />)} />
              <Route path='field-team/map' element={guard('field-map', modulePage('Team map', <TeamMapPage brand={brand} customRoles={customRoles} />))} />
              <Route path='field-team/customers' element={guard('field-customers', modulePage('Customers', <CustomersPage brand={brand} />))} />
              <Route path='field-team/checkins' element={guard('field-checkins', modulePage('Team check-ins', <TeamLocations businessId={brand?.id} />))} />
              <Route path='field-team/approvals' element={bareGuard('field-approvals', <Orders {...pageProps} view='approvals' />)} />
              <Route path='field-team/places' element={guard('field-places', modulePage('Places to confirm', <PlacesToConfirm businessId={brand?.id} />))} />
              <Route path='field-team/fields' element={guard('field-fields', modulePage('Report fields', <ReportFieldsSetup businessId={brand?.id} />))} />
              <Route path='discovery' element={bareGuard('discovery', <FacilityDiscovery {...pageProps} />)} />
              {/* Importer / manufacturer operating models (lib/permissions.js decides who reaches each). */}
              <Route path='representatives' element={guard('representatives', modulePage('Representatives', <Representatives {...pageProps} accountProfile={operating.profile} />))} />
              <Route path='company-account' element={guard('company-account', modulePage('My company account', <MyCompanyAccount repProfile={operating.repProfile} />))} />
              {/* The Business Directory, Business Discovery and Territory Intelligence live only in the platform
                  admin console now; keep old bookmarks from dead-ending. */}
              <Route path='directory' element={<Navigate to='/dashboard' replace />} />
              <Route path='business-discovery' element={<Navigate to='/dashboard/activity' replace />} />
              <Route path='intelligence' element={<Navigate to='/dashboard' replace />} />
              <Route path='reception' element={guard('reception', modulePage('Reception', <Reception {...pageProps} />))} />
              <Route path='triage' element={guard('triage', modulePage('Triage', <Triage {...pageProps} />))} />
              <Route path='doctor' element={guard('doctor', modulePage('Doctor Consultation', <Doctor {...pageProps} />))} />
              <Route path='rx_inbox' element={guard('rx_inbox', modulePage('Prescription Inbox', <RxInbox {...pageProps} />))} />
              <Route path='lab' element={guard('lab', modulePage('Laboratory', <Lab {...pageProps} />))} />
              <Route path='patient-records' element={guard('patient-records', modulePage('Patient Records', <PatientRecord brand={brand} role={role} modules={hospital.access?.modules ?? (perms?.nav || [])} />))} />
              <Route path='care' element={guard('care', modulePage('Care Coordination', <CareCoordination businessId={brand?.id} modules={hospital.access?.modules ?? (perms?.nav || [])} canConfigure={!!hospital.access?.canConfigure} />))} />
              <Route path='inpatient' element={guard('inpatient', modulePage('Wards & Inpatients', <InpatientWorkspace businessId={brand?.id} brand={brand} modules={hospital.access?.modules || []} isOwner={role === 'Owner'} />))} />
              <Route path='procedures' element={guard('procedures', modulePage('Procedures', <ProceduresWorkspace businessId={brand?.id} modules={hospital.access?.modules || []} />))} />
              <Route path='referrals' element={guard('referrals', modulePage('Referrals', <ReferralsWorkspace businessId={brand?.id} modules={hospital.access?.modules || []} />))} />
              <Route path='chronic-care' element={guard('chronic-care', modulePage('Chronic Care', <ChronicCareWorkspace businessId={brand?.id} modules={hospital.access?.modules || []} />))} />
              <Route path='hospital-setup' element={guard('hospital-setup', modulePage('Hospital Setup', <HospitalSetup brand={brand} />))} />
              <Route path='imaging' element={guard('imaging', modulePage('Imaging / Radiology', <Imaging {...pageProps} />))} />
              <Route path='*' element={<Navigate to={'/dashboard/' + landing} replace />} />
            </Routes>
            )}
          </Suspense>
        </>
      </DashboardShell>
      {showSupportLauncher && <SupportLauncher businessId={brand.id} onShowAll={() => navigate('/dashboard/support')} />}
      <Toast msg={toastMsg} type={toastType} actionLabel={toastActionLabel} onAction={toastOnAction} />
    </PlanStatusProvider>
  )
}

// Reads the :reportId URL param for the ADR report detail route so the page
// component stays prop-driven (matches how hospital detail routes thread ids).
function AdrReportPageRoute() {
  const { reportId } = useParams()
  return <AdrReportPage reportId={reportId} />
}

function PvCaseRoute({ brand }) {
  const { reportId } = useParams()
  return <PvCaseDetail brand={brand} reportId={reportId} />
}

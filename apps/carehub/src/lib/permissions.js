// Nav icons are lucide-react component references (ICONS.md's "one outline
// icon set" rule) — Sidebar.jsx renders each as <Icon size={16} />, not a
// string.
import {
  Home, ShoppingCart, Package, Users, Calendar, Clipboard, Receipt, Landmark,
  Truck, Search, Building2, User, BarChart2, Settings, UserCheck, Activity,
  Stethoscope, Pill, Microscope, Scan, Radio, FileText, Factory, Boxes, Map as MapIcon, Mail,
  ClipboardList, LayoutDashboard, Layers, AlertTriangle, FileCheck, CalendarClock, Store, Globe, IdCard, Clock,
  MapPin, ListChecks, Sliders, ArrowLeftRight, Wallet, BookOpen, Hospital, FolderOpen, BedDouble, Syringe, Send, HeartPulse, MessageSquare,
} from 'lucide-react'

// Role switches added by the CareHub platform programme. Each is read by the database from a custom role's permissions
// (website_can_manage, commerce_can_manage_orders, hr_can): the switch is what authorises the
// action, not just what the screen offers. Preset roles other than Owner hold none of them except self-service, so no
// manager gets HR, payroll or disciplinary records by default; managers approve their own direct reports' leave and
// attendance through the reporting line instead (docs/architecture/HR-and-Attendance.md).
export const PLATFORM_FLAGS = [
  'canManageWebsite', 'canManageCommerceOrders',
  'canManageAttendance', 'canApproveAttendance',
  'canManageEmployees', 'canAdministerHR', 'canApproveLeave', 'canManagePayroll', 'canManagePerformance', 'canManageRecruitment',
  'canUseSelfService',
  // carehub_20270421: the personnel cost total (paid salary payments) in Financial Reports, never anyone's pay. Read by
  // the database (can_view_personnel_costs); like payroll, only the Owner can switch it on or off for a role.
  'canViewPersonnelCosts',
  // Bulk SMS (carehub_20270423). Read by the database (sms_can). Sending spends the business's money (SMS balance, or the one Business Wallet).
  'canViewSms', 'canSendSms', 'canManageSmsContacts', 'canManageSmsWallet', 'canExportSms', 'canSendHealthSms',
  // carehub_20270450: arranging the till's payment methods. Read by the database (can_manage_payment_methods).
  'canManagePaymentMethods',
  // External stock transfers / consignment (carehub_20270457). Read by the database (external_transfer_can). Any of the last
  // three includes viewing.
  'canViewExternalTransfers', 'canManageExternalTransfers', 'canApproveExternalTransfers', 'canRecordExternalPayments',
]

export const canSeeExternalTransfers = (role, perms) => role === 'Owner'
  || ['canViewExternalTransfers', 'canManageExternalTransfers', 'canApproveExternalTransfers', 'canRecordExternalPayments'].some((k) => !!perms?.[k])

export const ROLES = {
  Owner: {
    // `discovery` (Facility Discovery) is gated to manufacturers and wholesalers by the registry; listing it here gives
    // their owner, and so a representative running their own account (its Owner), location-based facility search in
    // both operating models (Importer-Operating-Models.md, spec 5.1).
    nav: ['overview','dashboard','pos','inventory','mastercatalog','transfers','clients','appointments','consultation','expenses','debts','purchases','demand','staff','wallet','reports','adr-reports','pv-tracker','settings','carefind','locations','warehouses','territories','messages','stock','orders','activity','discovery','reception','triage','doctor','rx_inbox','lab','imaging','hospital-setup','ecommerce'],
    canEditPrice: true,
    canEditStock: true,
    canAddProducts: true,
    canDelete: true,
    // Completed-sale corrections (carehub_20270318). Read by the database (can_correct_sales); each is independent of
    // reports, finance and cost switches. Only the Owner holds them by default.
    canProcessRefunds: true,
    canEditSales: true,
    canDeleteSales: true,
    canViewReports: true,
    canExportReports: true,
    canManageStaff: true,
    canManageDirectory: true,
    canEditPurchases: true,
    canViewFinance: true,
    canViewCostPrice: true,
    canAdjustClientTotals: true,
    canMakeSales: true,
    canViewSettings: true,
    canManageRepLedger: true,
    canViewRepLedger: true,
    blindSales: false,
    // CareHub platform programme (carehub_20270328 → carehub_20270331, carehub_20270335, carehub_20270336). The database
    // reads each of these from a custom role's permissions; the Owner holds them all.
    ...Object.fromEntries(PLATFORM_FLAGS.map((k) => [k, true])),
    label: 'Owner (full access)',
  },
  Manager: {
    nav: ['dashboard','pos','inventory','transfers','clients','appointments','consultation','expenses','debts','purchases','demand','reports','adr-reports','pv-tracker','carefind','messages','stock','orders','activity'],
    canEditPrice: false,
    canEditStock: false,
    canAddProducts: true,
    canDelete: false,
    canViewReports: true,
    canExportReports: false,
    canManageStaff: false,
    canEditPurchases: false,
    canViewFinance: true,
    canViewCostPrice: true,
    canAdjustClientTotals: false,
    canMakeSales: true,
    canViewSettings: false,
    label: 'Manager',
  },
  Pharmacist: {
    nav: ['dashboard','pos','inventory','transfers','clients','consultation','rx_inbox','adr-reports'],
    canEditPrice: false,
    canEditStock: false,
    canAddProducts: false,
    canDelete: false,
    canViewReports: false,
    canExportReports: false,
    canManageStaff: false,
    canEditPurchases: false,
    canViewFinance: false,
    canViewCostPrice: false,
    canAdjustClientTotals: false,
    canMakeSales: true,
    canViewSettings: false,
    label: 'Pharmacist',
  },
  Therapist: {
    nav: ['dashboard','pos','clients','appointments','consultation','transfers'],
    canEditPrice: false,
    canEditStock: false,
    canAddProducts: false,
    canDelete: false,
    canViewReports: false,
    canExportReports: false,
    canManageStaff: false,
    canEditPurchases: false,
    canViewFinance: false,
    canViewCostPrice: false,
    canAdjustClientTotals: false,
    canMakeSales: true,
    canViewSettings: false,
    label: 'Therapist',
  },
  Receptionist: {
    nav: ['dashboard','clients','appointments','reception','transfers'],
    canEditPrice: false,
    canEditStock: false,
    canAddProducts: false,
    canDelete: false,
    canViewReports: false,
    canExportReports: false,
    canManageStaff: false,
    canEditPurchases: false,
    canViewFinance: false,
    canViewCostPrice: false,
    canAdjustClientTotals: false,
    canMakeSales: false,
    canViewSettings: false,
    label: 'Receptionist',
  },
  Cashier: {
    nav: ['dashboard','pos','clients','transfers'],
    canEditPrice: false,
    canEditStock: false,
    canAddProducts: false,
    canDelete: false,
    canViewReports: false,
    canExportReports: false,
    canManageStaff: false,
    canEditPurchases: false,
    canViewFinance: false,
    canViewCostPrice: false,
    canAdjustClientTotals: false,
    canMakeSales: true,
    canViewSettings: false,
    label: 'Cashier',
  },
  Nurse: {
    nav: ['dashboard','triage','clients','adr-reports','transfers'],
    canEditPrice: false,
    canEditStock: false,
    canAddProducts: false,
    canDelete: false,
    canViewReports: false,
    canExportReports: false,
    canManageStaff: false,
    canEditPurchases: false,
    canViewFinance: false,
    canViewCostPrice: false,
    canAdjustClientTotals: false,
    canMakeSales: false,
    canViewSettings: false,
    label: 'Nurse',
  },
  Doctor: {
    nav: ['dashboard','doctor','consultation','clients','adr-reports','transfers'],
    canEditPrice: false,
    canEditStock: false,
    canAddProducts: false,
    canDelete: false,
    canViewReports: false,
    canExportReports: false,
    canManageStaff: false,
    canEditPurchases: false,
    canViewFinance: false,
    canViewCostPrice: false,
    canAdjustClientTotals: false,
    canMakeSales: false,
    canViewSettings: false,
    label: 'Doctor',
  },
  // Hospital roles added with Hospital Model Phase 1 (docs/architecture/Hospital-Phase-1-Foundation.md). The database
  // mirrors each preset's clinical entries in hospital_role_nav (carehub_20270208); permissions.test.js keeps the two
  // in step. A department lead or a specialist is not a role: it is a Doctor (or any role) assigned to a unit in
  // Hospital Setup, with "lead" ticked for the lead.
  Radiographer: {
    nav: ['dashboard','imaging','clients','transfers'],
    canEditPrice: false,
    canEditStock: false,
    canAddProducts: false,
    canDelete: false,
    canViewReports: false,
    canExportReports: false,
    canManageStaff: false,
    canEditPurchases: false,
    canViewFinance: false,
    canViewCostPrice: false,
    canAdjustClientTotals: false,
    canMakeSales: false,
    canViewSettings: false,
    label: 'Radiographer',
  },
  // Configures the facility (departments, wards, beds, services, unit assignments, configuration versions); reads no
  // clinical record. Staff management stays with the Owner or a role granted "Manage staff".
  'Hospital Administrator': {
    nav: ['dashboard','hospital-setup'],
    canEditPrice: false,
    canEditStock: false,
    canAddProducts: false,
    canDelete: false,
    canViewReports: false,
    canExportReports: false,
    canManageStaff: false,
    canEditPurchases: false,
    canViewFinance: false,
    canViewCostPrice: false,
    canAdjustClientTotals: false,
    canMakeSales: false,
    canViewSettings: false,
    label: 'Hospital Administrator',
  },
  'Lab Technician': {
    nav: ['dashboard','lab','clients','transfers'],
    canEditPrice: false,
    canEditStock: false,
    canAddProducts: false,
    canDelete: false,
    canViewReports: false,
    canExportReports: false,
    canManageStaff: false,
    canEditPurchases: false,
    canViewFinance: false,
    canViewCostPrice: false,
    canAdjustClientTotals: false,
    canMakeSales: false,
    canViewSettings: false,
    label: 'Lab Technician',
  },
}

// Every preset other than Owner: the platform switches off, except employee self-service (an employee may always see
// their own records). A business that wants a preset to do more defines a custom role with the switch on.
for (const [name, preset] of Object.entries(ROLES)) {
  if (name === 'Owner') continue
  for (const key of PLATFORM_FLAGS) if (!(key in preset)) preset[key] = key === 'canUseSelfService'
}

// Fallback for any role name not in ROLES above — used for custom-typed titles
// (Manufacturer/Importer and Wholesale let companies type their own role names,
// so "Regional Manager", "Business Development Manager" etc won't be in the list above).
export const DEFAULT_STAFF_PERMS = {
  nav: ['dashboard', 'warehouses', 'territories', 'messages', 'stock', 'orders', 'activity', 'reports', 'adr-reports', 'pv-tracker', 'carefind'],
  canEditPrice: false,
  canEditStock: false,
  canAddProducts: false,
  canDelete: false,
  canProcessRefunds: false,
  canEditSales: false,
  canDeleteSales: false,
  canViewReports: true,
  canExportReports: false,
  canManageStaff: false,
  canManageDirectory: false,
  canEditPurchases: false,
  canViewFinance: false,
  canViewCostPrice: false,
  canAdjustClientTotals: false,
  canMakeSales: false,
  canViewSettings: false,
  canManageRepLedger: false,
  canViewRepLedger: false,
  blindSales: false,
  ...Object.fromEntries(PLATFORM_FLAGS.map((k) => [k, k === 'canUseSelfService'])),
  label: 'Staff',
}

// The role switches the representative ledger reads (carehub_20270102_importer_operating_models).
export const REP_LEDGER_FLAGS = ['canManageRepLedger', 'canViewRepLedger']

// Custom business-defined roles (the `roles` table: business_id, name,
// permissions jsonb). A custom role's permissions.jsonb carries the same keys
// as the preset shapes above — this merges them over the safe defaults so a
// partially-specified role never accidentally grants more than intended.
// "Add products" (carehub_20270304; the database reads it, can_add_products). A role saved before the switch existed
// keeps what it could do then: add products if it could set stock or open Purchases (recording a purchase of a new
// item creates the product). The database applies the same rule to a role without the key.
export function defaultCanAddProducts(permissions) {
  const p = permissions || {}
  return !!p.canEditStock || (Array.isArray(p.nav) && p.nav.includes('purchases'))
}

// The Online Store switch a role gets when it never set it: on if its menu already had the Online Store. (Publishing
// products follows "Add products", as the database's set_product_publication does through can_add_products.)
export function legacyStoreFlags(p) {
  const hadStore = Array.isArray(p?.nav) && p.nav.includes('ecommerce')
  return {
    canManageCommerceOrders: typeof p?.canManageCommerceOrders === 'boolean' ? p.canManageCommerceOrders : hadStore,
  }
}

// Blind Sales (carehub_20270455): the one switch that takes something away. The person sells as usual but sees no sales
// report or total. Read by the database (blind_sales_business_ids), which refuses the rows whatever the screen offers.
// It wins over "View reports" and "Export reports", and closes the pages that are made of sales figures. Not a
// PLATFORM_FLAG: the Owner holds all of those and is never blind.
const SALES_FIGURE_MODULES = ['overview', 'reports']

export function buildCustomPerms(permissions) {
  const p = permissions || {}
  const blindSales = p.blindSales === true
  const nav = Array.isArray(p.nav) ? p.nav : DEFAULT_STAFF_PERMS.nav
  return {
    nav: blindSales ? nav.filter((k) => !SALES_FIGURE_MODULES.includes(k)) : nav,
    blindSales,
    canEditPrice: !!p.canEditPrice,
    canEditStock: !!p.canEditStock,
    canAddProducts: typeof p.canAddProducts === 'boolean' ? p.canAddProducts : defaultCanAddProducts(p),
    canDelete: !!p.canDelete,
    // Read by the database (can_correct_sales, carehub_20270318): only an explicit true grants them, never another
    // switch (reports, finance, "Delete records").
    canProcessRefunds: p.canProcessRefunds === true,
    canEditSales: p.canEditSales === true,
    canDeleteSales: p.canDeleteSales === true,
    canViewReports: !blindSales && !!p.canViewReports,
    canExportReports: !blindSales && !!p.canExportReports,
    canManageStaff: !!p.canManageStaff,
    canManageDirectory: !!p.canManageDirectory,
    // Read by the database too (can_edit_purchases), so a custom role's switch
    // is what actually authorises an edit, not just what the screen offers.
    canEditPurchases: !!p.canEditPurchases,
    canViewFinance: !!p.canViewFinance,
    // Shows cost price and margin at the POS (a display switch: see docs/architecture/POS-Cost-Visibility.md).
    canViewCostPrice: !!p.canViewCostPrice,
    // Read by the database too (can_adjust_client_totals): changing a client's visits and total spent.
    canAdjustClientTotals: !!p.canAdjustClientTotals,
    canMakeSales: !!p.canMakeSales,
    canViewSettings: !!p.canViewSettings,
    // Read by the database too (rep_ledger_can).
    canManageRepLedger: !!p.canManageRepLedger,
    canViewRepLedger: !!p.canViewRepLedger,
    // Platform switches (read by the database too). Self-service is on unless the role turns it off, as in hr_can().
    ...Object.fromEntries(PLATFORM_FLAGS.map((k) => [k, k === 'canUseSelfService' ? p[k] !== false : !!p[k]])),
    // A role saved before the online-orders switch existed keeps what its menu gave it (commerce_can_manage_orders
    // reads the role the same way).
    ...legacyStoreFlags(p),
    label: p.label || 'Custom Role',
  }
}

// customRoles: map of role name → permissions.jsonb (loaded from the `roles`
// table by BusinessDashboard/Staff). Custom role names override presets, so a
// business can redefine e.g. "Manager" or invent "Regional Manager". The Owner
// is the one exception: it is the business admin and must always keep full
// access, so a custom role named "Owner" (or any other custom-role row) can
// never narrow it.
export function getPerms(role, customRoles = {}) {
  if (role === 'Owner') return ROLES.Owner
  if (customRoles[role]) return buildCustomPerms(customRoles[role])
  return ROLES[role] || DEFAULT_STAFF_PERMS
}

// The completed-sale corrections a person may make: { refund, edit, delete }. The database decides (can_correct_sales);
// this only chooses what the screen offers.
export const SALE_CORRECTION_FLAGS = { refund: 'canProcessRefunds', edit: 'canEditSales', delete: 'canDeleteSales' }
export function saleCorrections(perms, { isOwner = false } = {}) {
  if (isOwner) return { refund: true, edit: true, delete: true }
  const p = perms || {}
  return { refund: p.canProcessRefunds === true, edit: p.canEditSales === true, delete: p.canDeleteSales === true }
}

export function can(role, action, customRoles = {}) {
  return getPerms(role, customRoles)[action] || false
}

// Is this staff role a manager? Deliberately a substring test, not an equality
// check against the preset "Manager": Manufacturer/Importer and Wholesale
// tenants type their own role names (see DEFAULT_STAFF_PERMS above), so real
// businesses run "Regional Manager", "Area Manager", "<Brand> Manager". An
// exact match finds none of them.
//
// This is the ONE definition — UI gating and any server-side recipient lookup
// must both go through it. When a lookup needs to filter rows rather than test
// one value, fetch `id,role` and filter with this predicate rather than
// re-expressing the rule as a PostgREST filter, which is how the two drifted
// apart before. Owners are NOT covered here: an owner has no `staff` row at
// all, so callers handle the owner separately.
export function isManagerRole(role) {
  return /manager/i.test(role || '')
}

// Who may read ALL field activity of a business. Mirrors the database's
// caller_sees_all_activity(): the owner, a manager role, or a role the owner
// granted directory management (carehub_20261131_field_activity_access.sql).
// This only decides what the UI offers; the RESTRICTIVE select policy remains
// the security boundary, so a mismatch here can hide rows but never expose any.
export function canSeeAllActivity({ isOwner = false, role, perms } = {}) {
  return !!isOwner || isManagerRole(role) || !!(perms && perms.canManageDirectory)
}

// ── Module registry ───────────────────────────────────────────────────────────
// Single source of truth for which modules exist and which business types may
// use them. Everything that lists modules — the sidebar, the route guards and
// the Roles & Permissions editor in Staff — derives from this one table, so a
// module can never be offered in one surface and missing in another, and a
// start-up business type can never see another vertical's modules.
//
// Flow: Business Type → Module Registry → Available Modules → Role Editor.
// A module's `types` array is the gate; `labelByType` lets one module present
// differently per vertical (the same clients table is "Clients" at a pharmacy
// and "Patients" at a hospital). NAV_ORDER below only expresses the per-vertical
// ordering, which predates the registry and must not be silently reshuffled.
// Two taxonomies coexist here. The legacy types (skincare…wholesale) stay on
// old business rows; the signup taxonomy in config/constants.js BUSINESS_TYPES
// (clinic, laboratory, aesthetic, spa, cosmetics, haircare, other) replaced
// them in the Sep 2026 Register redesign. Both must resolve — a registered
// type the registry doesn't know about gets an empty app. New types join the
// family lists below but never a family that belongs to another vertical (no
// clinical set for beauty types, no enterprise set beyond manufacturer/wholesale).
const ALL_TYPES = ['skincare', 'pharmacy', 'dental', 'optical', 'wellness', 'hospital', 'manufacturer_importer', 'wholesale', 'clinic', 'laboratory', 'aesthetic', 'spa', 'cosmetics', 'haircare', 'other']
// RETAIL_TYPES is the `appointments` gate — the appointment-driven types.
// "Other Healthcare" (home care, diagnostics, telehealth…) and laboratories book patients too; hospitals open their own
// appointment book (carehub_20270219) through the same module.
const RETAIL_TYPES = ['skincare', 'pharmacy', 'dental', 'optical', 'wellness', 'clinic', 'aesthetic', 'spa', 'haircare', 'other', 'laboratory', 'hospital']
const HOSPITAL_TYPES = ['hospital']
const ENTERPRISE_TYPES = ['manufacturer_importer', 'wholesale']
// CONSULT_TYPES is the `consultation` gate — same appointment-driven four, per
// the landing spec (businessTypes.js: "Appointment-driven types (clinic, spa,
// aesthetic, haircare) genuinely get the appointments and consultation modules").
const CONSULT_TYPES = ['skincare', 'pharmacy', 'clinic', 'aesthetic', 'spa', 'haircare', 'other']

// Which business types open the `consultation` module as Clinical Care (modules/clinical-care) rather than the shorter
// Consultations page. The database guards the same types (pharmacy_clinical_access, carehub_20270433).
export const CLINICAL_CARE_TYPES = ['pharmacy', 'other']

export const MODULES = {
  dashboard: { label: 'Dashboard', icon: Home, types: ALL_TYPES, section: 'overview' },
  overview: { label: 'Overview', icon: LayoutDashboard, types: ALL_TYPES, section: 'overview' },
  pos: { label: 'POS / Sales', icon: ShoppingCart, types: ALL_TYPES, section: 'operations' },
  inventory: { label: 'Stock Management', icon: Package, types: ALL_TYPES, section: 'operations' },
  mastercatalog: { label: 'Master Catalog', icon: Layers, types: ALL_TYPES, section: 'ecosystem' },
  // Moving stock between a business's locations (carehub_20261222). Any staff member receives, so every role sees it.
  transfers: { label: 'Stock Transfers', icon: ArrowLeftRight, types: ALL_TYPES, section: 'operations' },
  clients: { label: 'Clients', icon: Users, types: ALL_TYPES, labelByType: { hospital: 'Patients', clinic: 'Patients' }, section: 'patients' },
  appointments: { label: 'Appointments', icon: Calendar, types: RETAIL_TYPES, section: 'operations' },
  // At a pharmacy the module is Clinical Care (modules/clinical-care): patient records, consultations that save
  // themselves as drafts until signed, and the clinical sections. The id stays `consultation`, which roles and custom
  // permissions already grant.
  consultation: { label: 'Consultations', icon: Clipboard, types: CONSULT_TYPES, labelByType: Object.fromEntries(CLINICAL_CARE_TYPES.map((t) => [t, 'Clinical Care'])), section: 'operations' },
  expenses: { label: 'Expenses', icon: Receipt, types: ALL_TYPES, section: 'finance' },
  debts: { label: 'Debts', icon: Landmark, types: ALL_TYPES, section: 'finance' },
  purchases: { label: 'Purchases', icon: Truck, types: ALL_TYPES, section: 'operations' },
  demand: { label: 'Demand', icon: ClipboardList, types: ALL_TYPES, section: 'intelligence' },
  carefind: { label: 'CareFind Profile', icon: Search, types: ALL_TYPES, section: 'ecosystem' },
  locations: { label: 'Locations', icon: Building2, types: ALL_TYPES, section: 'ecosystem' },
  staff: { label: 'Staff', icon: User, types: ALL_TYPES, section: 'people' },
  // Reports Hub (planning-artifacts/ux-designs/…/EXPERIENCE.md §2 IA). The hub
  // lives at /dashboard/reports; each report module deep-links to its tab via
  // `path`. More tabs (operational, client & sales, compliance, scheduled) are
  // appended to the registry + REPORT_TABS as their modules ship (Phase 2/3).
  wallet: { label: 'Wallet', icon: Landmark, types: ALL_TYPES, section: 'finance' },
  reports: { label: 'Financial Reports', icon: BarChart2, types: ALL_TYPES, section: 'intelligence', path: '/dashboard/reports/financial' },
  'adr-reports': { label: 'Pharmacovigilance (ADR)', icon: AlertTriangle, types: ALL_TYPES, section: 'intelligence', path: '/dashboard/reports/adr' },
  'pv-tracker': { label: 'PV Tracker', icon: Factory, types: ENTERPRISE_TYPES, section: 'intelligence', path: '/dashboard/reports/pv-tracker' },
  ecommerce: { label: 'Online Store', icon: Store, types: ALL_TYPES, section: 'ecosystem' },
  // The business's own public website (carehub_20270335): decided by the "Manage website" switch, not a nav entry.
  website: { label: 'Website', icon: Globe, types: ALL_TYPES, section: 'ecosystem', access: 'website' },
  // Human resources (carehub_20270328 → carehub_20270331). Each page is decided by the HR switches (accessAllows); the
  // database decides again for every record (hr_can).
  hr: { label: 'Human Resources', icon: IdCard, types: ALL_TYPES, section: 'people', access: 'hr' },
  attendance: { label: 'Attendance', icon: Clock, types: ALL_TYPES, section: 'people', access: 'attendance' },
  // Employee self-service: the signed-in staff member's own employment, attendance, shifts, leave and requests.
  'my-hr': { label: 'My HR', icon: User, types: ALL_TYPES, section: 'people', access: 'self-service' },
  // Prepaid SMS campaigns to customers (carehub_20270423 to 20270426). Decided by the Bulk SMS switches.
  'bulk-sms': { label: 'Bulk SMS', icon: MessageSquare, types: ALL_TYPES, section: 'patients', access: 'bulk-sms' },
  settings: { label: 'Settings', icon: Settings, types: ALL_TYPES, section: 'admin' },
  reception: { label: 'Reception', icon: UserCheck, types: HOSPITAL_TYPES, section: 'clinical' },
  triage: { label: 'Triage', icon: Activity, types: HOSPITAL_TYPES, section: 'clinical' },
  doctor: { label: 'Doctor', icon: Stethoscope, types: HOSPITAL_TYPES, section: 'clinical' },
  rx_inbox: { label: 'Rx Inbox', icon: Pill, types: HOSPITAL_TYPES, section: 'clinical' },
  // The lab bench serves hospitals and stand-alone laboratories.
  lab: { label: 'Laboratory', icon: Microscope, types: [...HOSPITAL_TYPES, 'laboratory'], section: 'clinical' },
  imaging: { label: 'Imaging', icon: Scan, types: HOSPITAL_TYPES, section: 'clinical' },
  // Facility configuration (departments, wards, beds, services, assignments, audit trail). The database decides who
  // may use it (hospital_can_configure); roles grant it like any module.
  'hospital-setup': { label: 'Hospital Setup', icon: Hospital, types: HOSPITAL_TYPES, section: 'admin' },
  // The patient's longitudinal record (search, timeline, visits, documents, allergies). Not granted by a role: it
  // follows the clinical modules a person already has (each part shows only what those modules may read; the
  // database filters again).
  'patient-records': { label: 'Patient Records', icon: FolderOpen, types: HOSPITAL_TYPES, section: 'clinical', access: 'hospital-clinical' },
  // Appointments, tasks, handover, staff messages and patient contact (carehub_20270219): any hospital clinical role;
  // each tab inside shows only what that role's modules allow.
  care: { label: 'Care Coordination', icon: CalendarClock, types: HOSPITAL_TYPES, section: 'clinical', access: 'hospital-clinical' },
  // Extended hospital services (carehub_20270220). Each is shown only where the hospital has turned its service on
  // (hospital_my_access.services) and to the clinical modules the database lets use it; never granted by a role.
  inpatient: { label: 'Wards & Inpatients', icon: BedDouble, types: HOSPITAL_TYPES, section: 'clinical', access: 'hospital-service', service: 'inpatient', serviceModules: ['reception', 'triage', 'doctor'] },
  procedures: { label: 'Procedures', icon: Syringe, types: HOSPITAL_TYPES, section: 'clinical', access: 'hospital-service', service: 'procedures', serviceModules: ['reception', 'triage', 'doctor'] },
  referrals: { label: 'Referrals', icon: Send, types: HOSPITAL_TYPES, section: 'clinical', access: 'hospital-service', service: 'referrals', serviceModules: ['reception', 'doctor'] },
  'chronic-care': { label: 'Chronic Care', icon: HeartPulse, types: HOSPITAL_TYPES, section: 'clinical', access: 'hospital-service', service: 'chronic_care', serviceModules: ['reception', 'triage', 'doctor'] },
  // The rep's own field tool: check in, log visits, their reports. The key stays `activity` so stored role
  // permissions keep working.
  activity: { label: 'Field', icon: Radio, types: ENTERPRISE_TYPES, section: 'field' },
  // The company's management of the field team. These are NOT granted through a role's nav list: `access`
  // decides (see accessAllows), so a role editor switch can never hand a rep the manager pages.
  'field-reports': { label: 'Team reports', icon: ClipboardList, types: ENTERPRISE_TYPES, section: 'field-team', path: '/dashboard/field-team/reports', access: 'field-manager' },
  'field-map': { label: 'Team map', icon: MapIcon, types: ENTERPRISE_TYPES, section: 'field-team', path: '/dashboard/field-team/map', access: 'field-manager' },
  'field-customers': { label: 'Customers', icon: Building2, types: ENTERPRISE_TYPES, section: 'field-team', path: '/dashboard/field-team/customers', access: 'field-manager' },
  'field-checkins': { label: 'Team check-ins', icon: MapPin, types: ENTERPRISE_TYPES, section: 'field-team', path: '/dashboard/field-team/checkins', access: 'field-manager' },
  'field-approvals': { label: 'Order approvals', icon: FileCheck, types: ENTERPRISE_TYPES, section: 'field-team', path: '/dashboard/field-team/approvals', access: 'field-manager' },
  'field-places': { label: 'Places to confirm', icon: ListChecks, types: ENTERPRISE_TYPES, section: 'field-team', path: '/dashboard/field-team/places', access: 'place-reviewer' },
  'field-fields': { label: 'Report fields', icon: Sliders, types: ENTERPRISE_TYPES, section: 'field-team', path: '/dashboard/field-team/fields', access: 'owner' },
  discovery: { label: 'Facility Discovery', icon: Search, types: ENTERPRISE_TYPES, section: 'ecosystem' },
  // There is deliberately no 'directory', 'business-discovery' or 'intelligence' module here: the
  // Business Directory belongs to the platform-admin console only (Admin > Directory). Reads and writes
  // are closed to companies by RLS (carehub_20261202 and carehub_20261208); the only thing a company
  // keeps is the bounded nearby suggestion in Live Field Activity (nearby_directory_businesses).
  orders: { label: 'Orders & LPO', icon: FileText, types: ENTERPRISE_TYPES, section: 'ecosystem' },
  // Importer / manufacturer operating models (docs/architecture/Importer-Operating-Models.md). Both are decided by
  // their access rule, never by a role's nav list: the company's view of every representative's account, and a
  // representative's view of their own account with the company (and, when Decentralised, its catalogue).
  representatives: { label: 'Representatives', icon: Wallet, types: ['manufacturer_importer'], section: 'people', access: 'rep-ledger' },
  'company-account': { label: 'My company account', icon: BookOpen, types: ['manufacturer_importer'], section: 'finance', access: 'representative' },
  warehouses: { label: 'Warehouses & Branches', icon: Factory, types: ENTERPRISE_TYPES, section: 'ecosystem' },
  stock: { label: 'Stock & Batches', icon: Boxes, types: ENTERPRISE_TYPES, section: 'ecosystem' },
  territories: { label: 'Territories', icon: MapIcon, types: ENTERPRISE_TYPES, section: 'ecosystem' },
  messages: { label: 'Correspondence', icon: Mail, types: ENTERPRISE_TYPES, section: 'ecosystem' },
}

// Workflow sections (docs/product/INFORMATION-ARCHITECTURE.md — "group by
// workflow, not module"). The roadmap's P2.5 grouping: Overview, Operations,
// Patients, Clinical, Finance, People, Intelligence, Ecosystem, Admin.
// SECTION_ORDER is the canonical order; MODULES[id].section is the membership
// map. Section order is intentionally fixed so a role can never reflow the
// sidebar by granting odd nav subsets.
export const NAV_SECTIONS = {
  overview: { label: 'Overview' },
  field: { label: 'Field' },
  'field-team': { label: 'Field team' },
  operations: { label: 'Operations' },
  patients: { label: 'Patients & Clients' },
  clinical: { label: 'Clinical' },
  finance: { label: 'Finance' },
  people: { label: 'People' },
  intelligence: { label: 'Intelligence' },
  ecosystem: { label: 'Ecosystem' },
  admin: { label: 'Admin' },
}

export const SECTION_ORDER = ['overview', 'field', 'field-team', 'operations', 'patients', 'clinical', 'finance', 'people', 'intelligence', 'ecosystem', 'admin']

// Per-vertical ordering. Kept separate from the registry because the three
// legacy nav lists ordered their modules differently and nothing should
// depend on a reorder happening silently.
const NAV_ORDER = {
   default: ['overview', 'dashboard', 'pos', 'inventory', 'mastercatalog', 'transfers', 'clients', 'bulk-sms', 'appointments', 'consultation', 'expenses', 'debts', 'wallet', 'purchases', 'demand', 'carefind', 'locations', 'staff', 'hr', 'attendance', 'my-hr', 'reports', 'adr-reports', 'ecommerce', 'website', 'settings'],
    // Clinics lead with the appointment book and consultation notes.
    clinic: ['overview', 'dashboard', 'appointments', 'consultation', 'pos', 'inventory', 'mastercatalog', 'transfers', 'clients', 'bulk-sms', 'expenses', 'debts', 'wallet', 'purchases', 'demand', 'carefind', 'locations', 'staff', 'hr', 'attendance', 'my-hr', 'reports', 'adr-reports', 'ecommerce', 'website', 'settings'],
    hospital: ['overview', 'dashboard', 'reception', 'triage', 'doctor', 'rx_inbox', 'lab', 'imaging', 'patient-records', 'appointments', 'care', 'inpatient', 'procedures', 'referrals', 'chronic-care', 'pos', 'inventory', 'mastercatalog', 'transfers', 'clients', 'bulk-sms', 'expenses', 'debts', 'wallet', 'purchases', 'demand', 'carefind', 'locations', 'staff', 'hr', 'attendance', 'my-hr', 'reports', 'adr-reports', 'ecommerce', 'website', 'hospital-setup', 'settings'],
    enterprise: ['overview', 'dashboard', 'activity', 'field-reports', 'field-map', 'field-customers', 'field-checkins', 'field-approvals', 'field-places', 'field-fields', 'discovery', 'orders', 'warehouses', 'stock', 'mastercatalog', 'transfers', 'staff', 'hr', 'attendance', 'my-hr', 'representatives', 'company-account', 'territories', 'messages', 'bulk-sms', 'wallet', 'reports', 'adr-reports', 'pv-tracker', 'carefind', 'ecommerce', 'website', 'settings'],
}

function familyOf(businessType) {
  if (businessType === 'hospital') return 'hospital'
  if (businessType === 'manufacturer_importer' || businessType === 'wholesale') return 'enterprise'
  if (businessType === 'clinic') return 'clinic'
  // Stand-alone laboratories reuse the hospital ordering — their gate only
  // admits the lab bench from the clinical block, and `lab` sorts early.
  if (businessType === 'laboratory') return 'hospital'
  return 'default'
}

function labelFor(module, businessType) {
  return (module.labelByType && module.labelByType[businessType]) || module.label
}

// A business_type no gate knows — a future taxonomy addition, a typo, or an
// empty string — must not produce an empty app, and must not be given another
// vertical's modules either. It resolves to UNRECOGNISED: only the modules
// every vertical shares (types === ALL_TYPES), nothing clinical or specialised.
const KNOWN_TYPES = new Set(ALL_TYPES)
const UNRECOGNISED = 'unrecognised'

// Spellings that mean a known type. Explicit on purpose: nothing is guessed.
export const BUSINESS_TYPE_ALIASES = {
  pharmacies: 'pharmacy', hospitals: 'hospital', clinics: 'clinic', medical_centre: 'clinic', laboratories: 'laboratory', lab: 'laboratory',
  dentist: 'dental', optician: 'optical', salon: 'haircare', cosmetic: 'cosmetics', aesthetics: 'aesthetic',
  manufacturer: 'manufacturer_importer', importer: 'manufacturer_importer', wholesaler: 'wholesale', distributor: 'wholesale',
}

function normalizeType(businessType) {
  if (KNOWN_TYPES.has(businessType)) return businessType
  const key = String(businessType || '').trim().toLowerCase().replace(/[\s/-]+/g, '_')
  if (KNOWN_TYPES.has(key)) return key
  return BUSINESS_TYPE_ALIASES[key] || UNRECOGNISED
}

// The type of a signed-in business, for every screen that asks. A missing type is never assumed to be a vertical.
export function businessTypeOf(brand) {
  return normalizeType(brand?.business_type || brand?.type)
}

const typeAllows = (module, type) => (type === UNRECOGNISED ? module.types === ALL_TYPES : module.types.includes(type))

// The modules a business type may use, as [id, icon, label] tuples. The
// registry's `types` array is the gate (MODULES[id].types.includes(businessType)),
// so every module a business type is allowed to use is offered — even when the
// legacy per-vertical NAV_ORDER list predates the registry and omits it (e.g.
// `pos`/`inventory` for enterprise verticals). NAV_ORDER only supplies ordering:
// the family's list first, then any remaining allowed modules in default order,
// so the Owner of an enterprise business can reach POS instead of being silently
// locked out by an ordering list that never mentioned it.
export function getModulesForType(businessType) {
  const type = normalizeType(businessType)
  const family = familyOf(type)
  const ordered = NAV_ORDER[family].filter(id => typeAllows(MODULES[id], type))
  const rest = NAV_ORDER.default.filter(id => !ordered.includes(id) && typeAllows(MODULES[id], type))
  return [...ordered, ...rest].map(id => [id, MODULES[id].icon, labelFor(MODULES[id], type)])
}

// The legacy role-grantable lists: access-ruled modules (the Field team pages) are not role-granted, so they
// are not listed.
export const ALL_NAV_DEFAULT = NAV_ORDER.default.filter(isRoleGrantable).map(id => [id, MODULES[id].icon, MODULES[id].label])
export const ALL_NAV_HOSPITAL = NAV_ORDER.hospital.filter(isRoleGrantable).map(id => [id, MODULES[id].icon, MODULES[id].label])
export const ALL_NAV_ENTERPRISE = NAV_ORDER.enterprise.filter(isRoleGrantable).map(id => [id, MODULES[id].icon, MODULES[id].label])

// What a field rep's login offers when their role is neither a preset nor a custom role (the live "Medical
// sales rep" is one): their field tool, orders, messages to the office, and Facility Discovery to find the hospitals,
// pharmacies and laboratories in their area (spec 5.1: in both operating models). Discovery reads only public
// facility data and the business's own field records (RLS), so it exposes nothing private.
export const FIELD_REP_NAV = ['activity', 'orders', 'messages', 'discovery']

// A module with an `access` rule is decided by that rule alone; a role's nav list neither grants nor
// removes it. 'field-manager' is the same rule that decides who sees the whole team's activity. 'place-reviewer'
// mirrors the database's is_business_manager (the owner, or a role named as a manager), which alone may confirm or
// dismiss a place a rep added; "Manage field team" does not reach it.
const SMS_FLAGS = ['canViewSms', 'canSendSms', 'canManageSmsContacts', 'canManageSmsWallet', 'canExportSms']
function accessAllows(module, { role, perms, context = {} }) {
  // The company's management of representatives lives on the company's own (main) account only.
  if (module.access === 'rep-ledger') return !!context.isMainAccount && (role === 'Owner' || !!perms.canManageRepLedger || !!perms.canViewRepLedger)
  if (module.access === 'representative') return !!context.isRepresentative
  if (context.accountKind === 'rep_account' && module.access === 'field-manager') return false
  if (module.access === 'owner') return role === 'Owner'
  if (module.access === 'website') return role === 'Owner' || !!perms.canManageWebsite
  if (module.access === 'hr') return role === 'Owner' || HR_FLAGS.some((k) => !!perms[k])
  if (module.access === 'attendance') return role === 'Owner' || !!perms.canManageAttendance || !!perms.canApproveAttendance
  if (module.access === 'bulk-sms') return role === 'Owner' || SMS_FLAGS.some((k) => !!perms[k])
  if (module.access === 'self-service') return role !== 'Owner' && perms.canUseSelfService !== false
  if (module.access === 'place-reviewer') return role === 'Owner' || isManagerRole(role)
  if (module.access === 'field-manager') return canSeeAllActivity({ isOwner: role === 'Owner', role, perms })
  // Off unless the database says the service is on and the person has a module that uses it (no fallback: the
  // extended services are off by default, so a failed access call shows nothing rather than a screen that refuses).
  if (module.access === 'hospital-service') {
    const a = context.hospitalAccess
    return !!a && Array.isArray(a.services) && a.services.includes(module.service)
      && module.serviceModules.some((m) => Array.isArray(a.modules) && a.modules.includes(m))
  }
  if (module.access === 'hospital-clinical') {
    if (context.hospitalAccess) return Array.isArray(context.hospitalAccess.modules) && context.hospitalAccess.modules.length > 0
    return role === 'Owner' || CLINICAL_MODULES.some((m) => perms.nav?.includes(m))
  }
  return false
}

// The switches that open the Human Resources page (each tab inside checks its own).
export const HR_FLAGS = ['canManageEmployees', 'canAdministerHR', 'canApproveLeave', 'canManagePayroll', 'canManagePerformance', 'canManageRecruitment']

// Whether the Roles editor may offer a module as a switch. Access-ruled modules are never role-granted.
export function isRoleGrantable(id) {
  return !!MODULES[id] && !MODULES[id].access
}

// A representative's independent account (Decentralised) is a private trading account under the company: it keeps
// every operating module, but not the ones that would publish it, open branches under it, or administer the company.
// 'field-places' too: confirming places needs is_business_manager(), which a representative running their own account
// (staff with role Owner, not the owner by email) does not pass, so the page could only fail for them.
export const REP_ACCOUNT_HIDDEN = ['overview', 'locations', 'mastercatalog', 'carefind', 'ecommerce', 'website', 'warehouses', 'staff', 'hr', 'attendance', 'wallet', 'bulk-sms', 'field-fields', 'field-places']

// context: { isMainAccount, accountKind, isRepresentative, hospitalAccess } from the signed-in account
// (BusinessDashboard). Omitted, it changes nothing, so callers that do not know it (role editor, eligibility checks)
// keep today's answer. hospitalAccess = { modules, canConfigure, services } is the database's own answer
// (hospital_my_access): when present, a clinical module or Hospital Setup shows only if the database also allows it,
// so a service switched off, or a role the database does not recognise, never shows a screen that would load nothing.
export const HOSPITAL_SCOPED = new Set(['reception', 'triage', 'doctor', 'rx_inbox', 'lab', 'imaging', 'hospital-setup'])
const CLINICAL_MODULES = ['reception', 'triage', 'doctor', 'rx_inbox', 'lab', 'imaging']

// The hospital appointment book is worked by these modules (careTabs, services/continuity.js).
const HOSPITAL_BOOK_MODULES = ['reception', 'triage', 'doctor']

function hospitalAllows(id, hospitalAccess, type) {
  if (hospitalAccess && type === 'hospital' && id === 'appointments') {
    return Array.isArray(hospitalAccess.modules) && HOSPITAL_BOOK_MODULES.some((m) => hospitalAccess.modules.includes(m))
  }
  if (!hospitalAccess || !HOSPITAL_SCOPED.has(id)) return true
  if (id === 'hospital-setup') return !!hospitalAccess.canConfigure
  return Array.isArray(hospitalAccess.modules) && hospitalAccess.modules.includes(id)
}

// The one answer to "which modules may this person open?": the intersection of the business type, the account's status,
// the plan, the role (preset or custom) and the database's own answer for clinical screens. The sidebar, its module
// search, the route guards and the reports hub all read it, so what is listed is exactly what opens.
// An account that is not active (pending, suspended) opens nothing.
export function resolveModules({ brand, role, customRoles = {}, context = {} }) {
  if (brand?.status && brand.status !== 'active') return []
  return getNavItems(role, businessTypeOf(brand), customRoles, { ...context, plan: brand?.plan })
}

export function getNavItems(role, businessType, customRoles = {}, context = {}) {
  const perms = getPerms(role, customRoles)
  // A manufacturer's or wholesaler's unrecognised staff role is a field rep unless its name marks a manager
  // (the live "Regional Manager" keeps today's menu). Other business types keep the shared fallback.
  const repFallback = perms === DEFAULT_STAFF_PERMS && familyOf(normalizeType(businessType)) === 'enterprise' && !isManagerRole(role)
  const nav = repFallback ? FIELD_REP_NAV : perms.nav
  const type = normalizeType(businessType)
  return getModulesForType(businessType).filter(item => {
    const module = MODULES[item[0]]
    if (context.accountKind === 'rep_account' && REP_ACCOUNT_HIDDEN.includes(item[0])) return false
    if (!hospitalAllows(item[0], context.hospitalAccess, type)) return false
    // Subscription: a module may name the plans that include it. None does today: every CareHub plan includes every
    // module of the business type, and plans differ by limits (lib/planLimits.js).
    if (module.plans && !module.plans.includes(context.plan)) return false
    return module.access ? accessAllows(module, { role, perms, context }) : nav.includes(item[0])
  })
}

// Where a person lands after signing in: the dashboard when they have it, else their Field page (a rep),
// else the first page they may open. Never a page they cannot open, so the route guard cannot loop.
export function landingRoute(allowedKeys) {
  if (allowedKeys.includes('dashboard')) return 'dashboard'
  if (allowedKeys.includes('activity')) return 'activity'
  return allowedKeys[0] || 'dashboard'
}

// Grouped nav for the sidebar (docs/product/INFORMATION-ARCHITECTURE.md).
// Derives purely from the same flat ordering getNavItems uses — the registry
// and NAV_ORDER stay the single source of truth, and this only slices the
// allowed list into workflow sections so route guards and the role editor keep
// consuming the flat form unchanged. Empty sections are dropped.
export function getNavGroups(role, businessType, customRoles = {}, context = {}) {
  const items = getNavItems(role, businessType, customRoles, context)
  const groups = new Map(SECTION_ORDER.map(id => [id, []]))
  items.forEach(item => {
    const section = MODULES[item[0]].section
    if (groups.has(section)) groups.get(section).push(item)
  })
  return SECTION_ORDER
    .filter(id => groups.get(id).length > 0)
    .map(id => ({ id, label: NAV_SECTIONS[id].label, items: groups.get(id) }))
}

// ── Reports Hub (planning-artifacts/ux-designs/…/EXPERIENCE.md §2 taxonomy) ──
// Canonical tab order for /dashboard/reports. REPORT_TABS is the single source
// of truth for the hub's tab bar; a tab must both exist in MODULES and be
// granted in a role's nav array before it can appear here. More tabs are
// appended as their modules ship (Phase 2/3: operational, client & sales,
// compliance, scheduled).
export const REPORT_TABS = ['reports', 'adr-reports']

// Deep-linkable URL slug per tab — /dashboard/reports/:slug. The sidebar items
// deep-link via MODULES[id].path, which resolves to these slugs.
export const REPORT_TAB_SLUGS = {
  reports: 'financial',
  'adr-reports': 'adr',
}

// Reverse lookup for the :tab route param (ReportsHub).
export const slugToReportTab = Object.fromEntries(
  Object.entries(REPORT_TAB_SLUGS).map(([id, slug]) => [slug, id])
)

export function reportTabSlug(id) {
  return REPORT_TAB_SLUGS[id]
}

// The tabs a role may actually open, in canonical order, filtered through the
// same role/business-type matrix the sidebar and route guards use.
export function getReportTabs(role, businessType, customRoles = {}, context = {}) {
  const allowed = getNavItems(role, businessType, customRoles, context).map(item => item[0])
  return REPORT_TABS.filter(id => allowed.includes(id))
}

// Role-aware landing tab (EXPERIENCE.md §2): clinical staff (Pharmacist, Nurse,
// Doctor) land on ADR, every other report-granted role lands on Financial.
// Falls back to the first tab a role can access so a role never lands on a tab
// it cannot open.
export function getReportDefaultTab(role, businessType, customRoles = {}) {
  const tabs = getReportTabs(role, businessType, customRoles)
  if (tabs.length === 0) return null
  if (['Pharmacist', 'Nurse', 'Doctor'].includes(role) && tabs.includes('adr-reports')) return 'adr-reports'
  if (tabs.includes('reports')) return 'reports'
  return tabs[0]
}

// Sidebar deep links: report modules resolve to their hub tab path, everything
// else to /dashboard/:id.
export function modulePath(id) {
  return MODULES[id]?.path || `/dashboard/${id}`
}

// Sidebar active state. Report modules are hub deep links, and the legacy
// /dashboard/adr-reports* URLs (list + detail) keep the ADR item highlighted
// while a report is open.
export function isModuleActive(id, pathname) {
  if (id === 'reports') {
    return pathname === '/dashboard/reports' || pathname.startsWith('/dashboard/reports/financial')
  }
  if (id === 'adr-reports') {
    return pathname.startsWith('/dashboard/reports/adr') || pathname.startsWith('/dashboard/adr-reports')
  }
  if (id === 'pv-tracker') {
    return pathname.startsWith('/dashboard/reports/pv-tracker')
  }
  // Clinical Care's sections live under /dashboard/consultation/<section>.
  if (id === 'consultation') {
    return pathname === '/dashboard/consultation' || pathname.startsWith('/dashboard/consultation/')
  }
  return pathname.split('/').pop() === id
}

export const ROLE_LIST = ['Owner', 'Manager', 'Pharmacist', 'Therapist', 'Receptionist', 'Cashier', 'Nurse', 'Doctor', 'Lab Technician', 'Radiographer', 'Hospital Administrator']

// Preset roles offered when adding/editing staff, scoped to the business type so
// a pharmacy is never offered Doctor/Lab Technician and a hospital is never
// offered Pharmacist/Therapist — an invalid assignment that another vertical's
// module gate would silently neutralise. Enterprise businesses type their own.
// The signup-taxonomy keys follow the same rule: a role is only offered where
// that type's modules can actually show its nav (no Pharmacist at a cosmetics
// shop, no Doctor at a laboratory).
export const ROLES_FOR_TYPE = {
  hospital: ['Owner', 'Manager', 'Hospital Administrator', 'Receptionist', 'Nurse', 'Doctor', 'Pharmacist', 'Lab Technician', 'Radiographer', 'Cashier'],
  retail: ['Owner', 'Manager', 'Pharmacist', 'Therapist', 'Receptionist', 'Cashier'],
  enterprise: [],
  clinic: ['Owner', 'Manager', 'Receptionist', 'Doctor', 'Cashier'],
  laboratory: ['Owner', 'Manager', 'Lab Technician', 'Cashier'],
  aesthetic: ['Owner', 'Manager', 'Therapist', 'Receptionist', 'Cashier'],
  spa: ['Owner', 'Manager', 'Therapist', 'Receptionist', 'Cashier'],
  haircare: ['Owner', 'Manager', 'Therapist', 'Receptionist', 'Cashier'],
  cosmetics: ['Owner', 'Manager', 'Receptionist', 'Cashier'],
  other: ['Owner', 'Manager', 'Doctor', 'Therapist', 'Receptionist', 'Cashier'],
}

export function rolesForType(businessType) {
  const type = normalizeType(businessType)
  if (type === 'manufacturer_importer' || type === 'wholesale') return ROLES_FOR_TYPE.enterprise
  return type === UNRECOGNISED ? ROLES_FOR_TYPE.cosmetics : ROLES_FOR_TYPE[type] || ROLES_FOR_TYPE.retail
}

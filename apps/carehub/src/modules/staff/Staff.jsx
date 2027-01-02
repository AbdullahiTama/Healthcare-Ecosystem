import { useState, useEffect, useMemo } from 'react'
import { useQueryParamAction } from '../../hooks/useQueryParamAction'
import { AlertTriangle, Bell, Check, X, User, CheckCircle, Pause, Shield, Plus, Sparkles } from 'lucide-react'
import { staffRepository } from './repositories'
import { notificationRepository } from '../notifications/repositories'
import NotificationAccessModal from './components/NotificationAccessModal'
import { CATEGORY_LABELS, NOTIFICATION_CATEGORIES } from '../../lib/notificationCategories'
import { useAuth } from '../../providers/AuthProvider'
import StaffActivity from './StaffActivity'
import EmployeeRecordLine from './components/EmployeeRecordLine'
import { useTabParam } from '../../hooks/useTabParam'
import { hrRepository } from '../hr/repositories/hrRepository'
import { hrCapabilities, hrTabsFor, todayIn } from '../hr/services/hrService'
import { canSeeEmployees, employeeDraftFromStaff, employeesByStaff } from '../hr/services/staffLink'
import { linkEmployeeLogin } from '../hr/services/employeeRecords'
import { useDirectory } from '../hr/components/useDirectory'
import AddEmployeeDialog from '../hr/components/AddEmployeeDialog'
import { invitationService, readableError } from './services/invitations'
import { rolesForType, getModulesForType, isRoleGrantable, REP_LEDGER_FLAGS, defaultCanAddProducts, legacyStoreFlags } from '../../lib/permissions'
import { planLimitsFor, PLAN_LABELS } from '../../lib/planLimits'
import { usePlanGate } from '../../hooks/usePlanGate'
import { getTemplatesForBusinessType, applyTemplate } from '../../lib/roleTemplates'
import { theme } from '../../styles/theme'
import { Card, StatCard, SectionHead, Modal, ConfirmDialog, Pill, Inp, Sel, GhostBtn, TealBtn, RedBtn, Avatar, Loading, Empty, Toggle, useToast, Toast, Tabs, TabPanel } from '../../components/ui'

const { tealDeep, tealMist, navy, gray600, gray500, gray400, gray100, border, danger, dangerBg, success, successBg, warning, warningBg, bg } = theme

function StaffTeam({ brand, role, perms, addRequest = 0, onAddHandled = () => {}, hr = hrRepository }) {
  const [staff, setStaff] = useState([])
  const [claims, setClaims] = useState([])
  const [roles, setRoles] = useState([])
  const [loading, setLoading] = useState(true)
  const [showAdd, setShowAdd] = useState(false)
  const [form, setForm] = useState({})
  const [saving, setSaving] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState(null)
  // Activate / Deactivate: never from one tap. Deactivating needs the word typed (CODE_AUDIT A109).
  const [statusTarget, setStatusTarget] = useState(null)
  const [savingStatus, setSavingStatus] = useState(false)
  const [roleDeleteTarget, setRoleDeleteTarget] = useState(null)
  const [roleEditorOpen, setRoleEditorOpen] = useState(false)
  const [editingRole, setEditingRole] = useState(null)
  // "Edit role" on a staff row: roles are otherwise immutable after creation,
  // and the FK-backed delete is blocked for anyone with usage history — so a
  // mis-assigned role used to be permanent.
  const [editTarget, setEditTarget] = useState(null)
  const [editRole, setEditRole] = useState('')
  const [savingRoleEdit, setSavingRoleEdit] = useState(false)
  const [roleForm, setRoleForm] = useState({ name: '', label: '', nav: [], flags: {} })
  const [savingRole, setSavingRole] = useState(false)
  const [showTemplatePicker, setShowTemplatePicker] = useState(false)
  const { msg, type, actionLabel, onAction, show: showToast } = useToast()
  const plan = usePlanGate(showToast)
  const f = (k, v) => setForm(p => ({ ...p, [k]: v }))
  const isOwner = role === 'Owner'
  // Notification access per staff member (Staff-Notification-Permissions.md): the Owner, or a role that manages
  // staff. The database applies the same rule and its limits (not your own; only the Owner for another staff manager).
  const { auth } = useAuth() || {}
  const meStaffId = auth?.staff?.id || null
  const canManageNotifications = isOwner || !!perms?.canManageStaff
  // status: loading | ready | unavailable (database update not applied) | error
  const [notifAccess, setNotifAccess] = useState({ status: 'loading', byStaff: {} })
  const [notifTarget, setNotifTarget] = useState(null)
  const bType = brand?.business_type || brand?.type
  const isEnterprise = bType === 'manufacturer_importer' || bType === 'wholesale'

  // Each person's employee record in Human Resources (employees.staff_id), for roles that may read employee records
  // (staffLink.canSeeEmployees mirrors the database's hr_can_any). Without that permission the database returns no
  // employees, so nothing is shown rather than "no record".
  const hrCaps = hrCapabilities(role, perms)
  const seeHR = canSeeEmployees(hrCaps)
  const hrDir = useDirectory(seeHR ? brand?.id : null, hr)
  const hrReady = seeHR && hrDir.status === 'ready'
  const employeeOf = useMemo(() => employeesByStaff(hrReady ? hrDir.data.employees : []), [hrReady, hrDir.data])
  const canOpenHR = hrTabsFor(hrCaps).some((t) => t.key === 'employees')
  const today = todayIn(brand?.timezone || 'Africa/Lagos')
  const [adding, setAdding] = useState(null) // the employee form to start from (AddEmployeeDialog), or null
  const [addingFor, setAddingFor] = useState(null) // the staff member it is for
  const [inviteFor, setInviteFor] = useState(null) // an employee from HR being invited, linked once the invitation exists
  const [alsoHR, setAlsoHR] = useState(true) // Add Staff Member: open their employee record next
  const offerHR = isOwner && hrReady && hrCaps.employees

  function startAddToHR(s) { setAddingFor(s); setAdding(employeeDraftFromStaff(s, today)) }

  useEffect(() => { load() }, [brand?.id])

  // "+ Add Staff Member" sits in the page header (Staff below); it asks this panel to open the dialog, once: the
  // request is handed back so switching tabs (which remounts this panel) never reopens it.
  useEffect(() => {
    if (!addRequest) return
    onAddHandled()
    if (isOwner && plan.allow('adding staff')) setShowAdd(true)
    // Only a new request opens it: a change of role or plan must not reopen a dialog the owner closed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addRequest])

  // Links from HR open the matching dialog here, where the existing confirmations and checks live:
  //   ?deactivate=<staff id>  the Deactivate confirmation (an employee who has left but can still sign in)
  //   ?invite=<employee id>   Add Staff Member filled in from the employee record, linked to it once sent
  useQueryParamAction('deactivate', (id) => {
    const target = staff.find((x) => x.id === id)
    if (isOwner && target?.status === 'active') setStatusTarget(target)
  }, !loading)
  useQueryParamAction('invite', (id) => {
    const e = hrDir.data?.byId.get(id)
    if (!isOwner || !e) return
    if (e.staff_id) { showToast('They already have a CareHub login.', { type: 'info' }); return }
    setInviteFor(e)
    setForm({ fullName: [e.first_name, e.last_name].filter(Boolean).join(' '), email: e.work_email || '', phone: e.work_phone || '' })
    setShowAdd(true)
  }, !loading && hrReady)

  async function load() {
    setLoading(true)
    try {
      const s = await staffRepository.getAll(brand.id)
      setStaff(s || [])
    } catch (e) {}
    try {
      const c = await staffRepository.getPendingClaims(brand.id)
      setClaims(c || [])
    } catch (e) {}
    try {
      const r = await staffRepository.getRoles(brand.id)
      setRoles(r || [])
    } catch (e) {}
    setLoading(false)
    if (canManageNotifications) loadNotifAccess()
  }

  async function loadNotifAccess() {
    setNotifAccess(a => ({ ...a, status: 'loading' }))
    try {
      const r = await notificationRepository.getAccess(brand.id)
      setNotifAccess({ status: r.available ? 'ready' : 'unavailable', byStaff: r.byStaff })
    } catch (e) {
      console.error('[staff] notification access load failed:', e?.message || e)
      setNotifAccess({ status: 'error', byStaff: {} })
    }
  }

  async function saveNotifAccess(categories) {
    const target = notifTarget
    const saved = await notificationRepository.setAccess(target.id, categories)
    console.info('[staff] notification access saved', { staff: target.id, categories: saved })
    setNotifAccess(a => ({ ...a, byStaff: { ...a.byStaff, [target.id]: saved } }))
    setNotifTarget(null)
    showToast('Notification access saved for ' + (target.full_name || 'this staff member') + '.', { type: 'success' })
  }

  // What a staff member's card says about their notification access.
  function notifSummary(s) {
    const cats = notifAccess.byStaff[s.id] || []
    if (cats.length === 0) return 'Personal notifications only'
    if (cats.length === NOTIFICATION_CATEGORIES.length) return 'All business notifications'
    return 'Business notifications: ' + NOTIFICATION_CATEGORIES.filter(c => cats.includes(c)).map(c => CATEGORY_LABELS[c]).join(', ')
  }

  // Every role already used at this company — becomes the suggestion list,
  // so the company's own hierarchy naturally builds itself as they add people.
  const usedRoles = [...new Set(staff.map(s => s.role).filter(Boolean))]
  // Role picker = preset roles valid for this business type + business-defined
  // custom roles. A pharmacy is never offered Doctor or Lab Technician, and a
  // hospital is never offered Pharmacist or Therapist.
  const customRoleNames = roles.map(r => r.name)
  const roleOptions = [...rolesForType(bType), ...customRoleNames]
  // Modules the Roles & Permissions editor may offer: only what this business
  // type can actually use, straight from the registry, and never an access-ruled
  // page (the Field team pages follow "Manage field team", not a switch).
  const typeModules = getModulesForType(bType).filter(m => isRoleGrantable(m[0]))
  const typeModuleIds = typeModules.map(m => m[0])

  const FLAG_META = [
    ['canEditPrice', 'Edit prices', 'Can change selling prices in Inventory and POS.'],
    ['canEditStock', 'Edit stock', 'Can set stock levels: + Stock, opening stock on Add product and Upload CSV, and a product\'s stock in Edit. Sales, purchases and Stock Validation change stock through their own records.'],
    // Read by the database (can_add_products, carehub_20270304): without it a new product cannot be created.
    ['canAddProducts', 'Add products', 'Can add new products to Inventory (Add product, Upload CSV), record purchases of items not yet in Inventory, and set up Online Store products: activate or pause them and choose where each is published (CareFind, the business website). Opening stock also needs Edit stock. The Owner can always do this.'],
    ['canDelete', 'Delete records', 'Can delete products, clients and other records. Completed sales follow "Delete sales" below.'],
    // Read by the database (can_correct_sales, carehub_20270318). Independent of each other and of reports / finance.
    ['canProcessRefunds', 'Process refunds', 'Can refund a completed sale and record returned items and their condition. Saleable items go back into stock; damaged or expired items are recorded as written off. Every refund is recorded with who did it. The Owner can always do this.'],
    ['canEditSales', 'Edit sales', 'Can correct a completed sale: quantities, items, discount and customer. Prices can only change with "Edit prices" as well. Stock and the customer\'s balance follow, and the change is recorded with the reason. The Owner can always do this.'],
    ['canDeleteSales', 'Delete sales', 'Can delete a completed sale. The sale is kept as deleted for the audit trail, money received is reversed and the stock still held returns. A reason is required. The Owner can always do this.'],
    ['canViewReports', 'View reports', 'Can open the Reports page and see business analytics.'],
    ['canExportReports', 'Export reports', 'Can download/export report data.'],
    ['canManageStaff', 'Manage staff', 'Can add, remove or change staff members and roles.'],
    // The key stays `canManageDirectory`: the database (can_manage_directory / caller_sees_all_activity) reads it from
    // the role JSON. Since the Business Directory became platform-admin only, all it grants is managing the field team.
    ['canManageDirectory', 'Manage field team', 'Opens the Field team section: everyone\'s field reports, team check-ins, order approvals and places to confirm. Owners and manager roles can always do this.'],
    // Read by the database (can_edit_purchases): this switch is what authorises an edit.
    ['canEditPurchases', 'Edit purchases', 'Can correct a recorded purchase: supplier, items, quantities, prices, dates and amount paid. Stock, debts and reports follow. The Owner can always do this.'],
    ['canViewFinance', 'View finance', 'Can see expenses, debts and financial figures.'],
    ['canViewCostPrice', 'See cost prices', 'Can see cost price, markup, margin and profit in Inventory and Financial Reports (list, product form, bulk edit, Excel export) and show them on the POS screen (a Show cost switch, off until turned on, so customers do not see it). Purchases always show what was paid. The Owner can always do this.'],
    // Read by the database (can_adjust_client_totals, carehub_20270122): without it a client's visits and total spent
    // can only change through sales.
    ['canAdjustClientTotals', 'Adjust client visits and total spent', 'Can correct a client\'s number of visits and total spent in Edit Client. CareHub recalculates both from the client\'s sales at their next sale. The Owner can always do this.'],
    ['canMakeSales', 'Make sales', 'Can record sales at the POS / counter.'],
    // Read by the database (blind_sales_business_ids, carehub_20270455). A restriction: it wins over View reports.
    ['blindSales', 'Blind Sales', 'Hides Sales & Accounts, sales totals and Financial Reports from this role, even with "View reports" on. They can still search products, sell, hold and complete sales, collect credit, print the receipt of a sale they just made, and close their shift without seeing the expected cash. Never applies to the Owner.'],
    // Read by the database (can_manage_payment_methods, carehub_20270450).
    ['canManagePaymentMethods', 'Manage payment methods', 'Can add, rename, reorder and switch off the payment methods cashiers see at the POS. Opened from More (+) beside the payment methods. The Owner can always do this.'],
    // Read by the database (external_transfer_can, carehub_20270457). The page opens from Stock Management.
    ['canViewExternalTransfers', 'View external transfers', 'Can see goods given to other businesses on consignment, what was sold and what is owed. Needs Stock Management in the menu.'],
    ['canManageExternalTransfers', 'Manage external transfers', 'Can create external transfers and record receipts, sales, returns and quantity corrections. Cannot send stock out without approval.'],
    ['canApproveExternalTransfers', 'Approve external transfers', 'Can dispatch external transfers (stock leaves), cancel dispatched ones, check returned goods back into stock and adjust the amount owed.'],
    ['canRecordExternalPayments', 'Record external transfer payments', 'Can record and remove payments from businesses holding consignment goods.'],
    ['canViewSettings', 'View settings', 'Can open Settings and change business configuration.'],
    // Read by the database (rep_ledger_can): these switches authorise the representative ledger
    // (carehub_20270102_importer_operating_models). Importers and manufacturers only.
    ['canManageRepLedger', 'Manage representative accounts', 'Can record supplies, payments, returns, transfers and adjustments for representatives, approve returns and transfers, and reverse entries. The Owner can always do this.'],
    ['canViewRepLedger', 'View representative accounts', 'Can view every representative\'s statement and the consolidated summary, without recording anything.'],
    // CareHub platform programme (carehub_20270328 → carehub_20270331, carehub_20270335, carehub_20270336). Each is read
    // by the database, so the switch is what authorises the action. None is on for a preset role except self-service.
    ['canManageWebsite', 'Manage website', 'Can edit, preview, publish and unpublish the business website and answer its enquiries and appointment requests. The Owner can always do this.'],
    ['canManageCommerceOrders', 'Manage online orders', 'Can see and progress CareFind and website customer orders (accept, prepare, hand over, deliver). Payments and refunds stay with the payment system.'],
    ['canManageAttendance', 'Manage attendance', 'Can set up work locations, shifts and attendance rules, assign shifts, see everyone\'s attendance and propose corrections.'],
    ['canApproveAttendance', 'Approve attendance corrections', 'Can approve or reject attendance corrections. Managers can always do this for their own direct reports.'],
    ['canManageEmployees', 'Manage employee records', 'Can add and edit employee records, departments, teams, transfers and employment history. Pay and disciplinary records need their own switches.'],
    ['canAdministerHR', 'HR administration', 'Can configure leave types and entitlements, onboarding and offboarding, HR actions (warnings, suspensions) and see HR reports, including sickness absence details.'],
    ['canApproveLeave', 'Approve leave', 'Can approve or decline leave for everyone. Managers can always do this for their own direct reports.'],
    ['canManagePayroll', 'Compensation and payroll', 'Can see and edit salaries, allowances, deductions and payroll runs, and issue payslips. Nobody else sees pay.'],
    // Read by the database (can_view_personnel_costs, carehub_20270421). Owner-only to change, like payroll.
    ['canViewPersonnelCosts', 'See personnel cost totals', 'Can see one total of salaries, allowances and bonuses paid in Financial Reports, and net profit after it. Never anyone\'s pay. Payroll holders see it too. Only the Owner can give this.'],
    ['canManagePerformance', 'Performance and training', 'Can run review periods, record appraisals, objectives, training, certifications and recognition.'],
    ['canManageRecruitment', 'Recruitment', 'Can manage vacancies, applicants, interviews and hiring decisions.'],
    // Bulk SMS (carehub_20270423). Read by the database (sms_can).
    ['canViewSms', 'View Bulk SMS', 'Can see SMS history, results, the balance and SMS transactions. Message text and full phone numbers need Send SMS campaigns.'],
    ['canSendSms', 'Send SMS campaigns', 'Can write, send, schedule, pause and cancel SMS, which spends the business money kept for SMS, keep saved messages, and request a sender name.'],
    ['canManageSmsContacts', 'Manage SMS contacts', 'Can upload contacts, make groups, record permission and opt outs.'],
    ['canManageSmsWallet', 'Buy SMS credit', 'Can pay for SMS credit with Paystack. Once one Business Wallet pays for everything, only the owner adds money.'],
    ['canExportSms', 'Export SMS reports', 'Can download recipients\' names, phone numbers and results.'],
    ['canSendHealthSms', 'Send refill reminders', 'Can record refill dates and send refill reminders to customers who agreed to health messages. Also needs Send SMS campaigns to send.'],
    ['canUseSelfService', 'Employee self-service', 'Can open My HR: their own employment record, attendance, shifts, leave balances and requests. On for every role unless turned off.'],
  ]

  // Every switch is read, applied and saved from FLAG_META, so a switch on the
  // screen can never be left out of the saved role (canManageDirectory was).
  const flagsFrom = (perms) => Object.fromEntries(FLAG_META.map(([key]) => [key, !!perms?.[key]]))
  // A stored role or a template: "Add products" not set means what the role could do before the switch existed
  // (Edit stock or Purchases), as the app and the database read it, so opening and saving it changes nothing.
  const storedFlags = (perms) => ({
    ...flagsFrom(perms),
    canAddProducts: typeof perms?.canAddProducts === 'boolean' ? perms.canAddProducts : defaultCanAddProducts(perms),
    // Self-service is on unless a role turned it off (buildCustomPerms and hr_can read it the same way).
    canUseSelfService: perms?.canUseSelfService !== false,
    ...legacyStoreFlags(perms),
  })

  function openRoleEditor(roleRow) {
    if (roleRow) {
      const p = roleRow.permissions || {}
      setEditingRole(roleRow)
      setRoleForm({ name: roleRow.name, label: p.label || '', nav: Array.isArray(p.nav) ? p.nav : [], flags: storedFlags(p) })
    } else {
      setEditingRole(null)
      setRoleForm({ name: '', label: '', nav: ['dashboard'], flags: { canViewReports: false, canMakeSales: false, canUseSelfService: true } })
    }
    setShowTemplatePicker(false)
    setRoleEditorOpen(true)
  }

  function applyRoleTemplate(template) {
    const perms = template.permissions
    const nav = perms.nav.filter(k => typeModuleIds.includes(k))
    setRoleForm({
      name: template.name,
      label: template.name,
      nav,
      flags: storedFlags({ ...perms, nav }),
    })
    setShowTemplatePicker(false)
    showToast(`Applied "${template.name}" template. Review and save to create the role.`, { type: 'success' })
  }

  const roleTemplatesForType = getTemplatesForBusinessType(bType)

  async function saveRole() {
    if (!roleForm.name.trim()) { showToast('Give the role a name.', { type: 'warning' }); return }
    // "Owner" is reserved for the business admin — getPerms always resolves it to
    // the full-access preset, so a custom role by that name could never take
    // effect and would only mislead (issue: admin was locked out of POS).
    if (roleForm.name.trim().toLowerCase() === 'owner') { showToast('Owner is reserved for the business admin. Choose a different name.', { type: 'warning' }); return }
    setSavingRole(true)
    // Modules outside this business type's registry are meaningless (another
    // vertical's gate would neutralise them) — never persist them.
    const nav = roleForm.nav.filter(k => typeModuleIds.includes(k))
    const payload = {
      business_id: brand.id,
      name: roleForm.name.trim(),
      permissions: {
        nav: nav.length > 0 ? nav : ['dashboard'],
        label: roleForm.label.trim() || roleForm.name.trim(),
        ...flagsFrom(roleForm.flags),
      },
    }
    try {
      if (editingRole) await staffRepository.updateRole(editingRole.id, brand.id, payload)
      else await staffRepository.createRole(brand.id, payload)
      showToast(editingRole ? 'Role updated!' : 'Role created!', { type: 'success' })
      setRoleEditorOpen(false)
      load()
    } catch (e) { showToast('Could not save this role. Please try again.', { type: 'error' }) }
    setSavingRole(false)
  }

  async function handleDeleteRole() {
    const id = roleDeleteTarget?.id
    setRoleDeleteTarget(null)
    try { await staffRepository.deleteRole(id, brand.id); load(); showToast('Role deleted.', { type: 'success' }) } catch (e) { showToast('Could not delete this role. Please try again.', { type: 'error' }) }
  }

  async function save() {
    if (!form.fullName || !form.email || !form.role) { showToast('Please fill in all required fields.', { type: 'warning' }); return }
    if (!plan.allow('adding staff')) return
    const limit = planLimitsFor(brand?.plan).maxStaff
    if (staff.filter(m => m.status === 'active' || m.status === 'invited').length >= limit) {
      showToast(`Your ${PLAN_LABELS[brand?.plan] || 'current'} plan allows up to ${limit} staff. Upgrade your plan in Settings to add more.`, { type: 'warning' })
      return
    }
    setSaving(true)
    try {
      // Staff join by invitation: the server (api/staff-invitations) verifies the
      // owner, creates an 'invited' staff row and emails a single-use, expiring
      // link. The staff member sets their own password on /accept-invite, so
      // no credential is ever created, shown or emailed here. The database
      // refuses direct staff inserts (guard_staff_writes).
      const { invitation, emailSent } = await invitationService.invite(brand.id, form)
      const staffId = invitation?.staff_id
      let msg = emailSent ? 'Invitation sent. They can join once they accept it.' : 'Invitation created, but the email could not be sent. Use "Resend invite" to try again.'
      let type = emailSent ? 'success' : 'warning'
      // Invited from an employee record in HR: link the new login to it (hr_link_staff checks the permission again).
      if (inviteFor && staffId) {
        const linkError = await linkEmployeeLogin(inviteFor.id, staffId, hr)
        if (linkError) { msg += ` It was not linked to their employee record: ${linkError}`; type = 'error' } else msg += ' It is linked to their employee record in HR.'
        hrDir.reload()
      }
      showToast(msg, { type })
      // New to the business: their employee record next, filled in from the invitation, so they can clock in and use
      // My HR once they accept. The owner can still cancel it.
      if (!inviteFor && offerHR && alsoHR && staffId) {
        startAddToHR({ id: staffId, full_name: form.fullName, email: (form.email || '').trim().toLowerCase(), phone: form.phone, role: form.role, status: 'invited' })
      }
      setForm({}); setShowAdd(false); setInviteFor(null); load()
    } catch (e) {
      showToast('Could not add staff member: ' + readableError(e, 'Please try again.'), { type: 'error' })
    }
    setSaving(false)
  }

  async function resendInvite(s) {
    try {
      const { emailSent } = await invitationService.resend(s.id)
      if (emailSent) showToast('Invitation resent.', { type: 'success' })
      else showToast('The invitation was renewed, but the email could not be sent. Please try again.', { type: 'warning' })
      load()
    } catch (e) { showToast('Could not resend: ' + readableError(e, 'Please try again.'), { type: 'error' }) }
  }

  // The database (guard_staff_writes) decides who may change whom; its refusals are written for the person managing
  // staff, so they are shown as they are. The old fixed "Could not update status" hid the real cause (A109).
  async function changeStatus() {
    const target = statusTarget
    if (!target || savingStatus) return
    const next = target.status === 'active' ? 'inactive' : 'active'
    const name = target.full_name || 'This staff member'
    setSavingStatus(true)
    try {
      await staffRepository.update(target.id, brand.id, { status: next })
      console.info('[staff] status changed', { staff: target.id, status: next })
      setStatusTarget(null)
      load()
      showToast(next === 'active'
        ? `${name} is active again and can sign in.`
        : `${name} has been deactivated and can no longer sign in.`, { type: 'success' })
    } catch (e) {
      console.error('[staff] status change failed:', { staff: target.id, status: next, error: e?.message || e })
      setStatusTarget(null)
      showToast(readableError(e, next === 'active' ? 'Could not activate this staff member. Please try again.' : 'Could not deactivate this staff member. Please try again.'), { type: 'error' })
    }
    setSavingStatus(false)
  }

  async function toggleCareFind(s) {
    try { await staffRepository.update(s.id, brand.id, { show_on_carefind: !s.show_on_carefind }); load(); showToast(!s.show_on_carefind ? 'Now visible on CareFind' : 'Hidden from CareFind', { type: 'success' }) } catch (e) { showToast('Could not update CareFind visibility. Please try again.', { type: 'error' }) }
  }

  function openRoleEdit(s) { setEditTarget(s); setEditRole(s.role); setShowAdd(false) }

  async function saveRoleEdit() {
    if (!editRole.trim()) { showToast('Choose a role.', { type: 'warning' }); return }
    const s = editTarget
    // Locking the Owner row out of Owner is a permanent lockout: demoting it
    // removes canManageStaff, so nobody could ever change it back.
    if (s?.role === 'Owner' && editRole !== 'Owner') { showToast('The Owner role cannot be demoted here because you would lose access.', { type: 'warning' }); return }
    setSavingRoleEdit(true)
    try {
      const updates = { role: editRole.trim() }
      // If the CareFind title was auto-derived from the old role, keep it in
      // sync so the public listing doesn't show a stale title after a change.
      if (s?.public_title && s.public_title === s.role) updates.public_title = editRole.trim()
      await staffRepository.update(s.id, brand.id, updates)
      showToast('Role updated! New access applies immediately.', { type: 'success' })
      setEditTarget(null); load()
    } catch (e) { showToast('Could not update this role. Please try again.', { type: 'error' }) }
    setSavingRoleEdit(false)
  }

  function askDelete(s) { setDeleteTarget(s) }
  async function handleDelete() {
    const target = deleteTarget
    setDeleteTarget(null)
    // remove_staff_member deletes the person, their CareHub-only login and personal data; the business's records
    // stay under the name stored on them. Its refusals are written for the person managing staff, so show them.
    try {
      await staffRepository.remove(target.id)
      load()
      showToast(target.status === 'invited'
        ? 'Invitation revoked.'
        : `${target.full_name} has been removed and can no longer sign in to ${brand?.name || 'this business'}.`, { type: 'success' })
    } catch (e) { showToast(readableError(e, 'Could not remove staff member. Please try again.'), { type: 'error' }) }
  }

  async function handleApproveClaim(claimId) {
    try { await staffRepository.decideClaim(claimId, 'approved'); load(); showToast('Claim approved!', { type: 'success' }) } catch (e) { showToast('Could not approve this claim. Please try again.', { type: 'error' }) }
  }

  async function handleRejectClaim(claimId) {
    try { await staffRepository.decideClaim(claimId, 'rejected'); load(); showToast('Claim rejected.', { type: 'info' }) } catch (e) { showToast('Could not reject this claim. Please try again.', { type: 'error' }) }
  }

  const roleColor = r => ({ Owner: 'purple', Manager: 'blue', Doctor: 'teal', Pharmacist: 'teal', Nurse: 'teal' }[r] || 'gray')

  return (
    <div>
      {!isOwner && (
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '12px 16px', borderRadius: theme.radius.md, background: warningBg, border: `1px solid ${warning}`, marginBottom: '20px', fontSize: '13px', color: warning }}>
          <AlertTriangle size={15} style={{ flexShrink: 0 }} /> Only the business Owner can add or remove staff members.
        </div>
      )}

      {isOwner && claims.length > 0 && (
        <div style={{ marginBottom: '20px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', fontWeight: '800', color: navy, marginBottom: '10px' }}>
            <Bell size={14} /> Pending CareFind claims ({claims.length})
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {claims.map(c => (
              <Card key={c.id} style={{ padding: '14px', border: `1px solid ${warning}`, background: warningBg }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
                  <div>
                    <div style={{ fontWeight: '800', fontSize: '14px', color: navy }}>{c.staff?.full_name}</div>
                    <div style={{ fontSize: '12px', color: gray600, marginTop: '2px' }}>
                      wants to claim <strong>{c.staff?.public_title || 'their position'}</strong> on CareFind
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <button onClick={() => handleApproveClaim(c.id)}
                      style={{ display: 'flex', alignItems: 'center', gap: '5px', padding: '8px 14px', borderRadius: theme.radius.sm, border: 'none', background: tealDeep, color: 'white', fontWeight: '700', fontSize: '12px', cursor: 'pointer' }}>
                      <Check size={13} /> Approve
                    </button>
                    <button onClick={() => handleRejectClaim(c.id)}
                      style={{ display: 'flex', alignItems: 'center', gap: '5px', padding: '8px 14px', borderRadius: theme.radius.sm, border: 'none', background: dangerBg, color: danger, fontWeight: '700', fontSize: '12px', cursor: 'pointer' }}>
                      <X size={13} /> Reject
                    </button>
                  </div>
                </div>
              </Card>
            ))}
          </div>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(130px,1fr))', gap: '14px', marginBottom: '20px' }}>
        <StatCard icon={<User />} label='Total Staff' value={staff.length} />
        <StatCard icon={<CheckCircle />} label='Active' value={staff.filter(s => s.status === 'active').length} />
        <StatCard icon={<Bell />} label='Invited' value={staff.filter(s => s.status === 'invited').length} />
        <StatCard icon={<Pause />} label='Inactive' value={staff.filter(s => s.status === 'inactive').length} />
      </div>

      {canManageNotifications && notifAccess.status === 'unavailable' && staff.length > 0 && (
        <div role='status' style={{ fontSize: 12, color: gray500, marginBottom: 12 }}>
          Choosing which business notifications each staff member sees becomes available once the latest database update is applied.
        </div>
      )}
      {canManageNotifications && notifAccess.status === 'error' && (
        <div role='alert' style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 12, color: danger, marginBottom: 12 }}>
          Could not load who sees which notifications.
          <button type='button' onClick={loadNotifAccess} style={{ padding: '5px 10px', borderRadius: theme.radius.sm, border: `1px solid ${border}`, background: 'white', color: tealDeep, fontWeight: 700, fontSize: 12, cursor: 'pointer' }}>Try again</button>
        </div>
      )}

      {seeHR && hrDir.status === 'error' && staff.length > 0 && (
        <div role='alert' style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 12, color: danger, marginBottom: 12 }}>
          Could not load employee records from Human Resources.
          <button type='button' onClick={hrDir.reload} style={{ padding: '5px 10px', borderRadius: theme.radius.sm, border: `1px solid ${border}`, background: 'white', color: tealDeep, fontWeight: 700, fontSize: 12, cursor: 'pointer' }}>Try again</button>
        </div>
      )}

      {loading ? <Loading /> : staff.length === 0 ? (
        <Empty icon={<User size={40} />} message='No staff added yet' action={isOwner ? '+ Add Staff Member' : undefined} onAction={() => plan.allow('adding staff') && setShowAdd(true)} />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          {staff.map(s => (
            <Card key={s.id} style={{ padding: '18px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
              {/* A fixed basis, not the text's width, decides when the actions wrap below: every card wraps at the same width. */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flex: '1 1 320px', minWidth: 0 }}>
                <Avatar name={s.full_name} size={44} />
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: '800', fontSize: '15px', color: navy }}>{s.full_name}</div>
                  <div style={{ fontSize: '12px', color: gray500, marginTop: '2px' }}>{s.email}{s.phone ? ' · ' + s.phone : ''}</div>
                  {s.public_title && <div style={{ fontSize: '12px', color: tealDeep, fontWeight: '600', marginTop: '2px' }}>{s.public_title}</div>}
                  <div style={{ display: 'flex', gap: '6px', marginTop: '6px', flexWrap: 'wrap' }}>
                    <Pill label={s.role} type={roleColor(s.role)} />
                    <Pill label={s.status === 'active' ? 'Active' : s.status === 'invited' ? 'Invited' : 'Inactive'} type={s.status === 'active' ? 'green' : s.status === 'invited' ? 'amber' : 'gray'} />
                    {s.show_on_carefind && <Pill label='On CareFind' type='teal' />}
                  </div>
                  {canManageNotifications && notifAccess.status === 'ready' && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: '12px', color: gray600, marginTop: '6px' }}>
                      <Bell size={12} aria-hidden='true' /> {notifSummary(s)}
                    </div>
                  )}
                  {hrReady && (
                    <EmployeeRecordLine staff={s} employee={employeeOf.get(s.id)} canOpen={canOpenHR}
                      canAdd={hrCaps.employees && s.status !== 'inactive'} onAdd={() => startAddToHR(s)} />
                  )}
                </div>
              </div>
              {(isOwner || canManageNotifications) && (
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  {canManageNotifications && s.id !== meStaffId && (
                    <button type='button' onClick={() => setNotifTarget(s)} disabled={notifAccess.status !== 'ready'}
                      aria-label={'Notifications for ' + s.full_name}
                      title={notifAccess.status === 'unavailable' ? 'Available once the latest database update is applied' : notifAccess.status === 'error' ? 'Could not load notification access' : undefined}
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '7px 12px', borderRadius: theme.radius.sm, border: `1px solid ${border}`, background: 'white', color: notifAccess.status === 'ready' ? tealDeep : gray400, fontWeight: '700', fontSize: '12px', cursor: notifAccess.status === 'ready' ? 'pointer' : 'not-allowed' }}>
                      <Bell size={12} aria-hidden='true' /> Notifications
                    </button>
                  )}
                  {isOwner && <>
                  <button onClick={() => openRoleEdit(s)}
                    style={{ padding: '7px 12px', borderRadius: theme.radius.sm, border: `1px solid ${border}`, background: 'white', color: tealDeep, fontWeight: '700', fontSize: '12px', cursor: 'pointer' }}>
                    Edit role
                  </button>
                  <button onClick={() => toggleCareFind(s)}
                    style={{ padding: '7px 12px', borderRadius: theme.radius.sm, border: `1px solid ${border}`, background: 'white', color: s.show_on_carefind ? warning : tealDeep, fontWeight: '700', fontSize: '12px', cursor: 'pointer' }}>
                    {s.show_on_carefind ? 'Hide from CareFind' : 'Show on CareFind'}
                  </button>
                  {s.status === 'invited' && (
                    <button onClick={() => resendInvite(s)}
                      style={{ padding: '7px 12px', borderRadius: theme.radius.sm, border: `1px solid ${border}`, background: 'white', color: tealDeep, fontWeight: '700', fontSize: '12px', cursor: 'pointer' }}>
                      Resend invite
                    </button>
                  )}
                  {s.status !== 'invited' && <button type='button' onClick={() => setStatusTarget(s)}
                    style={{ padding: '7px 12px', borderRadius: theme.radius.sm, border: `1px solid ${border}`, background: 'white', color: s.status === 'active' ? warning : success, fontWeight: '700', fontSize: '12px', cursor: 'pointer' }}>
                    {s.status === 'active' ? 'Deactivate' : 'Activate'}
                  </button>}
                  <RedBtn onClick={() => askDelete(s)} style={{ padding: '6px 12px' }}>{s.status === 'invited' ? 'Revoke' : 'Remove'}</RedBtn>
                  </>}
                </div>
              )}
            </Card>
          ))}
        </div>
      )}

      <Modal show={showAdd} onClose={() => { setShowAdd(false); setForm({}); setInviteFor(null) }} title={inviteFor ? `Invite ${inviteFor.preferred_name || inviteFor.first_name} to CareHub` : 'Add Staff Member'}
        footer={<><GhostBtn onClick={() => { setShowAdd(false); setForm({}); setInviteFor(null) }} style={{ flex: 1, padding: '12px' }}>Cancel</GhostBtn><TealBtn onClick={save} style={{ flex: 1, padding: '12px' }}>{saving ? 'Sending...' : 'Send Invitation'}</TealBtn></>}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <Inp label='Full Name' value={form.fullName} onChange={v => f('fullName', v)} placeholder='Staff full name' required />
          <Inp label='Email Address' value={form.email} onChange={v => f('email', v)} type='email' placeholder='staff@yourbusiness.ng' required />
          <Inp label='Phone Number' value={form.phone} onChange={v => f('phone', v)} placeholder='08012345678' />

          {isEnterprise ? (
            <div>
              <div style={{ fontSize: '11px', fontWeight: '700', color: gray600, marginBottom: '6px' }}>Role *</div>
              <input
                list='enterprise-role-suggestions'
                value={form.role || ''}
                onChange={e => f('role', e.target.value)}
                placeholder='e.g. Regional Manager, Medical Rep. You can type your own.'
                style={{ width: '100%', minHeight: 44, padding: '9px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: '13px', boxSizing: 'border-box', color: navy, outline: 'none' }}
              />
              <datalist id='enterprise-role-suggestions'>
                {usedRoles.map(r => <option key={r} value={r} />)}
              </datalist>
              <div style={{ fontSize: '11px', color: gray400, marginTop: '4px' }}>
                {usedRoles.length > 0 ? 'Start typing to reuse a role you\'ve already created, or type a new one.' : 'Type any role name. Your team structure is entirely up to you.'}
              </div>
            </div>
          ) : (
            <div>
              <Sel label='Role' value={form.role} onChange={v => f('role', v)} options={roleOptions} required />
              {customRoleNames.length > 0 && <div style={{ fontSize: '11px', color: gray400, marginTop: '4px' }}>Custom roles appear alongside the presets. Manage them in Roles and Permissions below.</div>}
            </div>
          )}

          <div style={{ padding: '12px', borderRadius: theme.radius.md, background: tealMist, fontSize: '12px', color: tealDeep, lineHeight: '1.7' }}>
            We email them a secure, single-use invitation that expires in 7 days. They set their own password when they accept, so you never see or share their credentials. They will only see pages their role allows.
            <br /><span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}><AlertTriangle size={12} /> <strong>Only Owner role</strong> can edit stock prices and delete records.</span>
          </div>
          <div style={{ padding: '12px', borderRadius: theme.radius.md, border: `1px solid ${border}` }}>
            <label style={{ display: 'flex', gap: '10px', alignItems: 'flex-start', cursor: 'pointer' }}>
              <input type='checkbox' checked={form.showOnCareFind || false} onChange={e => f('showOnCareFind', e.target.checked)} style={{ marginTop: '2px', accentColor: tealDeep }} />
              <span>
                <div style={{ fontWeight: '700', fontSize: '13px', color: navy }}>Show this person on CareFind</div>
                <div style={{ fontSize: '12px', color: gray500, marginTop: '2px' }}>They can claim this position on CareFind and post, respond to reviews, and add products on the company's behalf.</div>
              </span>
            </label>
            {form.showOnCareFind && (
              <div style={{ marginTop: '10px' }}>
                <Inp label='Public Title' value={form.publicTitle} onChange={v => f('publicTitle', v)} placeholder='e.g. Regional Manager (defaults to their role if left blank)' />
              </div>
            )}
          </div>
          {inviteFor ? (
            <div role='note' style={{ fontSize: '12px', color: gray600 }}>
              The invitation is linked to their employee record in Human Resources, so once they accept they can clock in and use My HR.
            </div>
          ) : offerHR && (
            <Toggle label='Add them to Human Resources too' value={alsoHR} onChange={setAlsoHR}
              desc='After the invitation is sent, their employee record opens, filled in from these details. Without one they cannot clock in or use My HR.' />
          )}

        </div>
      </Modal>

      {notifTarget && (
        <NotificationAccessModal staff={notifTarget} current={notifAccess.byStaff[notifTarget.id] || []}
          onSave={saveNotifAccess} onClose={() => setNotifTarget(null)} />
      )}

            <Modal show={!!editTarget} onClose={() => setEditTarget(null)} title={'Edit role for ' + (editTarget?.full_name || 'this staff member')}
        footer={<><GhostBtn onClick={() => setEditTarget(null)} style={{ flex: 1, padding: '12px' }}>Cancel</GhostBtn><TealBtn onClick={saveRoleEdit} style={{ flex: 1, padding: '12px' }}>{savingRoleEdit ? 'Saving...' : 'Save Role'}</TealBtn></>}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          {isEnterprise ? (
            <div>
              <div style={{ fontSize: '11px', fontWeight: '700', color: gray600, marginBottom: '6px' }}>Role *</div>
              <input
                list='enterprise-role-suggestions'
                value={editRole}
                onChange={e => setEditRole(e.target.value)}
                placeholder='e.g. Regional Manager, Medical Rep. You can type your own.'
                style={{ width: '100%', minHeight: 44, padding: '9px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: '13px', boxSizing: 'border-box', color: navy, outline: 'none' }}
              />
              <datalist id='enterprise-role-suggestions'>
                {usedRoles.map(r => <option key={r} value={r} />)}
              </datalist>
            </div>
          ) : (
            <div>
              {/* A legacy assignment outside this type's preset list (e.g. a
                  Doctor created before the picker was type-scoped) must still
                  render, so it is appended rather than silently blanked. */}
              <Sel label='Role' value={editRole} onChange={setEditRole} options={roleOptions.includes(editRole) ? roleOptions : [...roleOptions, editRole]} required />
            </div>
          )}
          {editTarget?.role === 'Owner' && (
            <div style={{ padding: '12px', borderRadius: theme.radius.md, background: warningBg, fontSize: '12px', color: warning, lineHeight: '1.7' }}>
              <AlertTriangle size={13} style={{ verticalAlign: '-2px', marginRight: 5 }} />This is the Owner account. It cannot be changed to another role.
            </div>
          )}
          <div style={{ padding: '12px', borderRadius: theme.radius.md, background: tealMist, fontSize: '12px', color: tealDeep, lineHeight: '1.7' }}>
            The new role's access applies to this staff member immediately. If their CareFind title was set from the old role, it is updated to match.
          </div>
        </div>
      </Modal>

      {isOwner && (
        <div style={{ marginTop: '32px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap', marginBottom: '12px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Shield size={17} color={navy} />
              <div>
                <div style={{ fontSize: '15px', fontWeight: '800', color: navy }}>Roles &amp; Permissions</div>
                <div style={{ fontSize: '12px', color: gray500 }}>Define your own roles with exactly the modules and actions each one can use</div>
              </div>
            </div>
            <TealBtn onClick={() => openRoleEditor(null)} style={{ padding: '10px 16px', display: 'inline-flex', alignItems: 'center', gap: '6px' }}><Plus size={14} /> New Role</TealBtn>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            {roles.length === 0 && (
              <Card style={{ padding: '16px', fontSize: '13px', color: gray500 }}>No custom roles yet. Preset roles (Owner, Manager, Pharmacist…) are always available. Create your first custom role to tailor access.</Card>
            )}
            {roles.map(r => {
              const p = r.permissions || {}
              const navCount = Array.isArray(p.nav) ? p.nav.length : 0
              const flagCount = FLAG_META.filter(([k]) => p[k]).length
              return (
                <Card key={r.id} style={{ padding: '16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
                  <div style={{ flex: 1, minWidth: 200 }}>
                    <div style={{ fontWeight: '800', fontSize: '14px', color: navy }}>{r.name}</div>
                    <div style={{ fontSize: '12px', color: gray500, marginTop: '2px' }}>{p.label || r.name} · {navCount} modules · {flagCount} actions</div>
                  </div>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <button onClick={() => openRoleEditor(r)} style={{ padding: '7px 12px', borderRadius: theme.radius.sm, border: `1px solid ${border}`, background: 'white', color: tealDeep, fontWeight: '700', fontSize: '12px', cursor: 'pointer' }}>Edit</button>
                    <RedBtn onClick={() => setRoleDeleteTarget(r)} style={{ padding: '6px 12px' }}>Delete</RedBtn>
                  </div>
                </Card>
              )
            })}
          </div>
        </div>
      )}

      <Modal show={roleEditorOpen} onClose={() => setRoleEditorOpen(false)} title={editingRole ? 'Edit Role' : 'Create Custom Role'}
        footer={<><GhostBtn onClick={() => setRoleEditorOpen(false)} style={{ flex: 1, padding: '12px' }}>Cancel</GhostBtn><TealBtn onClick={saveRole} style={{ flex: 1, padding: '12px' }}>{savingRole ? 'Saving...' : 'Save Role'}</TealBtn></>}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          {/* Template picker for new roles */}
          {!editingRole && roleTemplatesForType.length > 0 && !showTemplatePicker && (
            <div style={{ padding: '12px', borderRadius: theme.radius.md, background: theme.tealMist, border: `1px solid ${theme.tealDeep}20` }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
                <Sparkles size={14} color={theme.tealDeep} />
                <span style={{ fontSize: '12px', fontWeight: '700', color: theme.tealDeep }}>Start from a template?</span>
              </div>
              <button
                onClick={() => setShowTemplatePicker(true)}
                style={{ width: '100%', padding: '8px 12px', borderRadius: theme.radius.sm, border: `1px solid ${theme.tealDeep}`, background: 'white', color: theme.tealDeep, fontWeight: '700', fontSize: '12px', cursor: 'pointer' }}
              >
                Browse templates
              </button>
            </div>
          )}

          {/* Template selection */}
          {!editingRole && showTemplatePicker && roleTemplatesForType.length > 0 && (
            <div style={{ padding: '12px', borderRadius: theme.radius.md, border: `1px solid ${theme.border}`, background: theme.bg }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                <span style={{ fontSize: '12px', fontWeight: '700', color: theme.navy }}>Choose a template</span>
                <button onClick={() => setShowTemplatePicker(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: theme.gray500, fontSize: '12px' }}>Cancel</button>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {roleTemplatesForType.map((template, idx) => (
                  <button
                    key={idx}
                    onClick={() => applyRoleTemplate(template)}
                    style={{ padding: '10px 12px', borderRadius: theme.radius.sm, border: `1px solid ${theme.border}`, background: 'white', textAlign: 'left', cursor: 'pointer' }}
                  >
                    <div style={{ fontWeight: '700', fontSize: '13px', color: theme.navy }}>{template.name}</div>
                    <div style={{ fontSize: '11px', color: theme.gray500, marginTop: '2px' }}>{template.description}</div>
                  </button>
                ))}
              </div>
            </div>
          )}

          <Inp label='Role Name *' value={roleForm.name} onChange={v => setRoleForm(p => ({ ...p, name: v }))} placeholder='e.g. Regional Manager, Lab Supervisor' required />
          <Inp label='Display Label (optional)' value={roleForm.label} onChange={v => setRoleForm(p => ({ ...p, label: v }))} placeholder='Shown in the app if you want a friendlier label' />

          <div>
            <div style={{ fontSize: '11px', fontWeight: '700', color: gray600, marginBottom: '6px' }}>Modules this role can open</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(160px,1fr))', gap: '8px', maxHeight: 220, overflowY: 'auto', padding: '12px', border: `1px solid ${border}`, borderRadius: theme.radius.md }}>
              {typeModules.map(([key, , label]) => (
                <label key={key} style={{ display: 'flex', gap: '8px', alignItems: 'center', fontSize: '12.5px', color: navy, cursor: 'pointer' }}>
                  <input type='checkbox' checked={roleForm.nav.includes(key)} onChange={e => setRoleForm(p => ({ ...p, nav: e.target.checked ? [...p.nav, key] : p.nav.filter(k => k !== key) }))} style={{ accentColor: tealDeep }} />
                  {label}
                </label>
              ))}
            </div>
          </div>

          <div>
            <div style={{ fontSize: '11px', fontWeight: '700', color: gray600, marginBottom: '6px' }}>Actions</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {FLAG_META.filter(([key]) => (key !== 'canManageDirectory' || typeModuleIds.includes('activity'))
                && (!REP_LEDGER_FLAGS.includes(key) || bType === 'manufacturer_importer')).map(([key, label, desc]) => (
                <label key={key} style={{ display: 'flex', gap: '10px', alignItems: 'flex-start', cursor: 'pointer' }}>
                  <input type='checkbox' checked={!!roleForm.flags[key]} onChange={e => setRoleForm(p => ({ ...p, flags: { ...p.flags, [key]: e.target.checked } }))} style={{ marginTop: '2px', accentColor: tealDeep }} />
                  <span>
                    <div style={{ fontWeight: '700', fontSize: '12.5px', color: navy }}>{label}</div>
                    <div style={{ fontSize: '11.5px', color: gray500 }}>{desc}</div>
                  </span>
                </label>
              ))}
            </div>
          </div>

          <div style={{ padding: '12px', borderRadius: theme.radius.md, background: tealMist, fontSize: '12px', color: tealDeep, lineHeight: '1.7' }}>
            Staff assigned this role see only the modules and actions you check. Roles apply immediately to everyone already using them.
          </div>
        </div>
      </Modal>

      <ConfirmDialog show={!!deleteTarget} onClose={() => setDeleteTarget(null)} onConfirm={handleDelete}
        title={deleteTarget?.status === 'invited' ? 'Revoke this invitation?' : 'Remove this staff member?'}
        consequence={(deleteTarget?.status === 'invited'
          ? `The invitation link sent to ${deleteTarget?.email || 'this person'} stops working immediately.`
          : `${deleteTarget?.full_name || 'This staff member'} is removed from your business and signed out for good: their login, notifications, territory and customer lists are deleted. Sales, payments, shifts, orders, reports and attendance they recorded stay in your records under their name. This cannot be undone.`)
          + (deleteTarget && employeeOf.get(deleteTarget.id) ? ' Their employee record stays in Human Resources, without a login.' : '')}
        confirmLabel={deleteTarget?.status === 'invited' ? 'Revoke' : 'Remove'}
        confirmWord={deleteTarget?.status === 'invited' ? undefined : 'REMOVE'} />

      {/* Deactivate cuts the person off at once, so it needs the word typed; Activate gives access back, so it is
          confirmed but not typed. Either way a single tap never changes anyone's access. */}
      <ConfirmDialog show={!!statusTarget} onClose={() => { if (!savingStatus) setStatusTarget(null) }} onConfirm={changeStatus}
        busy={savingStatus} busyLabel={statusTarget?.status === 'active' ? 'Deactivating…' : 'Activating…'}
        title={statusTarget?.status === 'active'
          ? `Deactivate ${statusTarget?.full_name || 'this staff member'}?`
          : `Activate ${statusTarget?.full_name || 'this staff member'}?`}
        consequence={statusTarget?.status === 'active'
          ? `${statusTarget?.full_name || 'This staff member'} loses access to ${brand?.name || 'this business'} straight away: they cannot sign in, make sales or open any records until you activate them again. Their login, role (${statusTarget?.role || 'none'}) and everything they recorded are kept.`
            + (statusTarget && employeeOf.get(statusTarget.id) && employeeOf.get(statusTarget.id).status !== 'exited' ? ' Their employee record in Human Resources is not changed: if they have left, record their exit there too.' : '')
          : `${statusTarget?.full_name || 'This staff member'} can sign in to ${brand?.name || 'this business'} again with their existing login, with the access their role (${statusTarget?.role || 'none'}) allows.`}
        confirmLabel={statusTarget?.status === 'active' ? 'Deactivate' : 'Activate'}
        danger={statusTarget?.status === 'active'}
        confirmWord={statusTarget?.status === 'active' ? 'DEACTIVATE' : undefined} />

      <ConfirmDialog show={!!roleDeleteTarget} onClose={() => setRoleDeleteTarget(null)} onConfirm={handleDeleteRole}
        title='Delete this role?'
        consequence={`Staff currently assigned the "${roleDeleteTarget?.name || 'custom'}" role will lose their custom access and fall back to the default staff permissions until you assign them another role. This cannot be undone.`}
        confirmLabel='Delete Role' confirmWord='DELETE' />

      <AddEmployeeDialog initial={adding} businessId={brand?.id} directory={hrReady ? hrDir.data : null} repo={hr} showToast={showToast}
        title={addingFor ? `Add ${addingFor.full_name || addingFor.email || 'them'} to Human Resources` : undefined}
        staffOptions={addingFor ? [{ value: addingFor.id, label: `${addingFor.full_name || addingFor.email} · ${addingFor.role || 'Staff'}` }] : []}
        onClose={() => { setAdding(null); setAddingFor(null) }} onCreated={() => hrDir.reload()} />

      <Toast msg={msg} type={type} actionLabel={actionLabel} onAction={onAction} />
    </div>
  )
}

// Staff page: the team (accounts, roles, permissions) and, for the Owner only, an Activity tab showing what every
// staff member has done. Laid out like Human Resources and Attendance: the page heading, then the shared tabs (kept
// in ?tab=, so the dashboard's "See all" link lands on Activity). The Owner is the business login (role 'Owner'); the
// database enforces it for the activity data.
export default function Staff(props) {
  const isOwner = props.role === 'Owner'
  const bType = props.brand?.business_type || props.brand?.type
  const isEnterprise = bType === 'manufacturer_importer' || bType === 'wholesale'
  const tabs = isOwner ? [{ key: 'team', label: 'Team' }, { key: 'activity', label: 'Activity' }] : [{ key: 'team', label: 'Team' }]
  const [tab, setTab] = useTabParam(tabs.map((t) => t.key))
  const [addRequest, setAddRequest] = useState(0)
  const team = <StaffTeam {...props} addRequest={addRequest} onAddHandled={() => setAddRequest(0)} />
  return (
    <div>
      <SectionHead title={isEnterprise ? 'Sales Team' : 'Staff Management'}
        sub='Who can sign in, their roles and what they can open. Employment records, leave and pay are in Human Resources.'
        btn={isOwner ? '+ Add Staff Member' : undefined} onBtn={isOwner ? () => { setTab('team'); setAddRequest((n) => n + 1) } : undefined} />
      {isOwner ? (
        <>
          <Tabs label='Staff' idPrefix='staff' tabs={tabs} value={tab} onChange={setTab} />
          <TabPanel id={tab} idPrefix='staff'>{tab === 'activity' ? <StaffActivity brand={props.brand} /> : team}</TabPanel>
        </>
      ) : team}
    </div>
  )
}

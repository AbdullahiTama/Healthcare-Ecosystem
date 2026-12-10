// Shop moderation: seller applications and product listings.
//
// The values here are the database's own (ecommerce_applications / ecommerce_products CHECK constraints). The previous
// screen used lowercase statuses that no row ever holds, so its filters matched nothing and its Approve button sent a
// status the server refuses.
//
// A listing is live in the shop only when it is Active, not restricted, and its vendor is approved. Active and Paused
// belong to the vendor; the admin's lever is the restriction flag, which hides a listing until it is lifted.
import { useMemo, useState } from 'react'
import { useIsFetching, useQueryClient } from '@tanstack/react-query'
import { Ban, CheckCircle, RotateCcw, ShieldOff } from 'lucide-react'
import { Button, Card, DataTable, Empty, ErrorState, Loading, Pill } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { AdminFilterBar, AdminPageHeader, FilterPills, RefreshButton, timeAgo } from '../ui'
import { adminKey, useAdminMutation, useAdminQuery } from '../hooks/useAdminQuery.js'
import { useAdmin } from '../AdminContext.jsx'
import ReasonDialog from '../components/ReasonDialog.jsx'

const APP_TONE = { Submitted: 'amber', 'Under Review': 'blue', Approved: 'green', Rejected: 'red', Suspended: 'red', Draft: 'gray', 'Not Applied': 'gray' }
const WAITING = ['Submitted', 'Under Review']
const naira = (v) => (v == null ? 'Not set' : `₦${Number(v).toLocaleString()}`)

function listingState(p) {
  if (p.is_restricted) return { label: 'Restricted', tone: 'red' }
  if (p.status === 'Active') return { label: 'Active', tone: 'green' }
  return { label: p.status || 'Not set', tone: 'gray' }
}

function Applications() {
  const { canDo } = useAdmin()
  const { run, pending } = useAdminMutation()
  const [filter, setFilter] = useState('waiting')
  const [reasonFor, setReasonFor] = useState(null) // { app, status }
  const { data, isLoading, error, refetch } = useAdminQuery('list_ecommerce_applications')
  const apps = data?.data || []
  const shown = apps.filter((a) => (filter === 'waiting' ? WAITING.includes(a.status) : filter === 'all' ? true : a.status === filter))
  const allowed = canDo('update_ecommerce_application')

  const setStatus = (app, status, rejection_reason) => run('update_ecommerce_application', { id: app.id, status, rejection_reason }, {
    success: `${app.businesses?.name || 'The application'} is now ${status.toLowerCase()}.`,
    invalidate: ['list_ecommerce_applications', 'get_dashboard_summary'],
  })

  if (isLoading) return <Loading text="Loading applications…" />
  if (error) return <ErrorState message={`Seller applications could not be loaded. ${error.message}`} onRetry={() => refetch()} />

  return (
    <div>
      <div style={{ marginBottom: 12 }}>
        <FilterPills label="Application status" value={filter} onChange={setFilter} options={[
          { value: 'waiting', label: `Waiting (${apps.filter((a) => WAITING.includes(a.status)).length})` },
          { value: 'Approved', label: 'Approved' }, { value: 'Rejected', label: 'Rejected' }, { value: 'Suspended', label: 'Suspended' }, { value: 'all', label: 'All' },
        ]} />
      </div>
      {shown.length === 0 ? (
        <Card><Empty cause={filter === 'waiting' ? 'positive' : 'filtered'} message={filter === 'waiting' ? 'No seller applications are waiting.' : 'No applications in this state.'} /></Card>
      ) : (
        <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 380px), 1fr))' }}>
          {shown.map((a) => (
            <Card key={a.id} style={{ padding: 16 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'flex-start' }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 700, fontSize: 14, color: theme.textDark }}>{a.businesses?.name || 'Unnamed business'}</div>
                  <div style={{ fontSize: 12, color: theme.textLight }}>{[a.businesses?.business_type, a.businesses?.city, a.businesses?.state].filter(Boolean).join(' · ') || 'Location not set'}</div>
                </div>
                <Pill label={a.status} type={APP_TONE[a.status] || 'gray'} />
              </div>
              <dl style={{ margin: '12px 0 0', display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '4px 12px', fontSize: 12.5 }}>
                <dt style={{ color: theme.textLight }}>Contact</dt><dd style={{ margin: 0 }}>{a.seller_info?.contactName || 'Not set'}{a.seller_info?.contactPhone ? ` · ${a.seller_info.contactPhone}` : ''}</dd>
                <dt style={{ color: theme.textLight }}>Segment</dt><dd style={{ margin: 0, textTransform: 'capitalize' }}>{a.segment || 'Not set'}</dd>
                <dt style={{ color: theme.textLight }}>Commission</dt><dd style={{ margin: 0 }}>{a.accepted_commission_rate != null ? `${a.accepted_commission_rate}%` : 'Not set'}</dd>
                <dt style={{ color: theme.textLight }}>Payout account</dt><dd style={{ margin: 0 }}>{a.account_last4 ? `•••• ${a.account_last4}` : 'Not set'}</dd>
                <dt style={{ color: theme.textLight }}>Submitted</dt><dd style={{ margin: 0 }}>{a.submitted_at ? timeAgo(a.submitted_at) : 'Not submitted'}</dd>
                {a.rejection_reason && (<><dt style={{ color: theme.textLight }}>Reason given</dt><dd style={{ margin: 0 }}>{a.rejection_reason}</dd></>)}
              </dl>
              {allowed && (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
                  {a.status === 'Submitted' && <Button variant="outline" disabled={Boolean(pending)} onClick={() => setStatus(a, 'Under Review')}>Start review</Button>}
                  {WAITING.includes(a.status) && <Button leftIcon={<CheckCircle size={14} />} disabled={Boolean(pending)} onClick={() => setStatus(a, 'Approved')}>Approve</Button>}
                  {WAITING.includes(a.status) && <Button variant="danger" leftIcon={<Ban size={14} />} disabled={Boolean(pending)} onClick={() => setReasonFor({ app: a, status: 'Rejected' })}>Reject</Button>}
                  {a.status === 'Approved' && <Button variant="danger" disabled={Boolean(pending)} onClick={() => setReasonFor({ app: a, status: 'Suspended' })}>Suspend seller</Button>}
                  {a.status === 'Suspended' && <Button variant="outline" leftIcon={<RotateCcw size={14} />} disabled={Boolean(pending)} onClick={() => setStatus(a, 'Approved')}>Reinstate</Button>}
                </div>
              )}
            </Card>
          ))}
        </div>
      )}
      <ReasonDialog
        open={Boolean(reasonFor)}
        title={reasonFor?.status === 'Suspended' ? `Suspend ${reasonFor?.app.businesses?.name || 'this seller'}?` : `Reject ${reasonFor?.app.businesses?.name || 'this application'}?`}
        consequence={reasonFor?.status === 'Suspended'
          ? 'Their listings stop appearing in the shop until you reinstate them. They will see the reason you give.'
          : 'The seller cannot list products in the shop. They will see the reason you give and can apply again.'}
        label="Reason the seller will see"
        confirmLabel={reasonFor?.status === 'Suspended' ? 'Suspend' : 'Reject'}
        busy={pending === 'update_ecommerce_application'}
        onCancel={() => setReasonFor(null)}
        onConfirm={async (reason) => { const ok = await setStatus(reasonFor.app, reasonFor.status, reason); if (ok) setReasonFor(null) }}
      />
    </div>
  )
}

function Listings() {
  const { canDo, confirm } = useAdmin()
  const { run, pending } = useAdminMutation()
  const [search, setSearch] = useState('')
  const [state, setState] = useState('all')
  const { data, isLoading, error, refetch } = useAdminQuery('list_ecommerce_products_admin')
  const listings = useMemo(() => data?.data || [], [data])
  const allowed = canDo('moderate_ecommerce_product')

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase()
    return listings.filter((p) => {
      const s = listingState(p).label
      if (state !== 'all' && s !== state) return false
      if (!q) return true
      return (p.products?.name || '').toLowerCase().includes(q) || (p.businesses?.name || '').toLowerCase().includes(q) || (p.category || '').toLowerCase().includes(q)
    })
  }, [listings, search, state])

  async function setRestricted(p, restricted) {
    const name = p.products?.name || 'this listing'
    const ok = await confirm(restricted
      ? { title: `Restrict ${name}?`, consequence: 'The listing disappears from the shop and cannot be bought or activated by the vendor until you lift the restriction.', confirmLabel: 'Restrict' }
      : { title: `Lift the restriction on ${name}?`, consequence: 'The listing returns to the shop if the vendor has it active and their seller account is approved.', confirmLabel: 'Lift restriction', danger: false })
    if (!ok) return
    await run('moderate_ecommerce_product', { id: p.id, is_restricted: restricted }, { success: restricted ? `${name} is restricted.` : `${name} is no longer restricted.`, invalidate: ['list_ecommerce_products_admin'] })
  }

  const columns = [
    { key: 'name', label: 'Product', sortable: true, sortValue: (p) => p.products?.name || '', render: (p) => <span style={{ fontWeight: 700 }}>{p.products?.name || 'Unnamed product'}{p.prescription_required && <span style={{ marginLeft: 6 }}><Pill label="Prescription" type="purple" /></span>}</span> },
    { key: 'seller', label: 'Seller', sortable: true, sortValue: (p) => p.businesses?.name || '', render: (p) => p.businesses?.name || 'Not set' },
    { key: 'category', label: 'Category', render: (p) => p.category || 'Not set' },
    { key: 'price', label: 'Price', align: 'right', sortable: true, sortValue: (p) => Number(p.products?.price ?? -1), render: (p) => naira(p.products?.price) },
    { key: 'stock', label: 'Stock', align: 'right', sortable: true, sortValue: (p) => Number(p.products?.stock ?? -1), render: (p) => (p.products?.stock ?? 'Not set') },
    { key: 'state', label: 'State', render: (p) => { const s = listingState(p); return <Pill label={s.label} type={s.tone} /> } },
  ]

  return (
    <div>
      <AdminFilterBar search={search} onSearch={setSearch} searchPlaceholder="Search product, seller or category" searchLabel="Search listings">
        <FilterPills label="Listing state" value={state} onChange={setState} options={[{ value: 'all', label: 'All' }, { value: 'Active', label: 'Active' }, { value: 'Restricted', label: 'Restricted' }, { value: 'Paused', label: 'Paused' }, { value: 'Out of Stock', label: 'Out of stock' }, { value: 'Incomplete', label: 'Incomplete' }]} />
      </AdminFilterBar>
      <p style={{ margin: '0 0 8px', fontSize: 12, color: theme.textLight }}>Showing the latest 100 listings; search and filters apply to these.</p>
      <DataTable
        rows={rows}
        columns={columns}
        loading={isLoading}
        error={error ? `Listings could not be loaded. ${error.message}` : null}
        onRetry={() => refetch()}
        pageSize={25}
        actions={allowed ? (p) => (p.is_restricted
          ? <Button variant="outline" leftIcon={<RotateCcw size={14} />} disabled={Boolean(pending)} onClick={() => setRestricted(p, false)}>Lift restriction</Button>
          : <Button variant="danger" leftIcon={<ShieldOff size={14} />} disabled={Boolean(pending)} onClick={() => setRestricted(p, true)}>Restrict</Button>) : undefined}
        empty={<Empty cause={search || state !== 'all' ? 'filtered' : 'none'} message={search || state !== 'all' ? 'No listings match these filters.' : 'No products have been listed in the shop yet.'} />}
      />
    </div>
  )
}

export default function ShopSection() {
  const [view, setView] = useState('applications')
  const { data } = useAdminQuery('list_ecommerce_applications')
  const waiting = (data?.data || []).filter((a) => WAITING.includes(a.status)).length
  const qc = useQueryClient()
  const viewKey = adminKey(view === 'applications' ? 'list_ecommerce_applications' : 'list_ecommerce_products_admin')
  const refreshing = useIsFetching({ queryKey: viewKey }) > 0

  return (
    <div>
      <AdminPageHeader title="Shop" subtitle="Seller applications and product listings.">
        <RefreshButton busy={refreshing} onClick={() => qc.invalidateQueries({ queryKey: viewKey })} />
      </AdminPageHeader>
      <div role="tablist" aria-label="Shop views" style={{ display: 'flex', gap: 6, marginBottom: 16 }}>
        {[{ value: 'applications', label: `Seller applications${waiting ? ` (${waiting})` : ''}` }, { value: 'listings', label: 'Listings' }].map((t) => (
          <button key={t.value} role="tab" type="button" aria-selected={view === t.value} onClick={() => setView(t.value)} style={{ minHeight: 44, padding: '0 16px', borderRadius: 10, border: `1px solid ${view === t.value ? theme.tealDeep : theme.border}`, background: view === t.value ? theme.tealMist : theme.cardBg, color: view === t.value ? theme.tealDeep : theme.textMid, fontWeight: 700, fontSize: 13, cursor: 'pointer' }}>
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel">{view === 'applications' ? <Applications /> : <Listings />}</div>
    </div>
  )
}

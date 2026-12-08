// Requests to claim a business listing. Approving does what the server's approve_claim does today: it marks the claim
// approved and makes the business visible on CareFind. It does not move ownership of the listing; the consequence text
// says exactly that, so a reviewer does not expect more than happens. Only a pending claim can be decided.
import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button, DataTable, Empty, Pill } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { AdminPageHeader, FilterPills, timeAgo } from '../ui'
import { useAdmin } from '../AdminContext.jsx'
import { useAdminMutation, useAdminQuery } from '../hooks/useAdminQuery.js'

const STATUS = { pending: { label: 'Waiting', type: 'amber' }, approved: { label: 'Approved', type: 'green' }, rejected: { label: 'Rejected', type: 'red' } }
const INVALIDATE = ['list_business_claims', 'list_businesses', 'get_dashboard_summary']

export default function ClaimsSection() {
  const { canDo, confirm } = useAdmin()
  const { run, pending } = useAdminMutation()
  const [status, setStatus] = useState('pending')
  const { data, isLoading, isFetching, error, refetch } = useAdminQuery('list_business_claims')
  const all = data?.data || []
  const rows = status === 'all' ? all : all.filter((c) => c.status === status)

  async function approve(c) {
    const name = c.businesses?.name || 'this business'
    const ok = await confirm({
      title: `Approve the claim on ${name}?`,
      consequence: `The claim is marked approved and ${name} becomes visible on CareFind. This does not change who owns or manages the listing.`,
      confirmLabel: 'Approve claim',
      danger: false,
    })
    if (ok) await run('approve_claim', { claimId: c.id }, { success: 'Claim approved.', invalidate: INVALIDATE })
  }

  async function reject(c) {
    const ok = await confirm({
      title: `Reject the claim on ${c.businesses?.name || 'this business'}?`,
      consequence: 'The claim is closed as rejected. The business listing is not changed.',
      confirmLabel: 'Reject claim',
    })
    if (ok) await run('reject_claim', { claimId: c.id }, { success: 'Claim rejected.', invalidate: INVALIDATE })
  }

  const columns = [
    { key: 'business', label: 'Business', sortable: true, sortValue: (c) => c.businesses?.name || '', render: (c) => (
      <span><strong>{c.businesses?.name || 'Business no longer listed'}</strong>
        <span style={{ display: 'block', fontSize: 11.5, color: theme.textLight }}>{[c.businesses?.business_type, c.businesses?.city, c.businesses?.state].filter(Boolean).join(' · ')}</span></span>
    ) },
    { key: 'claimant', label: 'Claimed by', sortable: true, sortValue: (c) => c.claimant_name || '', render: (c) => c.claimant_name || <span style={{ color: theme.textLight }}>Unknown member</span> },
    { key: 'status', label: 'Status', render: (c) => { const s = STATUS[c.status] || { label: c.status || 'Unknown', type: 'gray' }; return <Pill label={s.label} type={s.type} /> } },
    { key: 'created_at', label: 'Submitted', sortable: true, render: (c) => <span title={new Date(c.created_at).toLocaleString()}>{timeAgo(c.created_at)}</span> },
  ]

  const rowActions = (c) => (c.status !== 'pending' ? null : (
    <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
      {canDo('approve_claim') && <Button variant="primary" disabled={Boolean(pending) || !c.business_id} onClick={() => approve(c)}>Approve</Button>}
      {canDo('reject_claim') && <Button variant="danger" disabled={Boolean(pending)} onClick={() => reject(c)}>Reject</Button>}
    </div>
  ))

  return (
    <div>
      <AdminPageHeader title="Business claims" subtitle="Requests to claim a business listing.">
        <Button variant="ghost" leftIcon={<RefreshCw size={14} />} disabled={isFetching} onClick={() => refetch()}>{isFetching ? 'Refreshing…' : 'Refresh'}</Button>
      </AdminPageHeader>
      <div style={{ marginBottom: 12 }}>
        <FilterPills label="Claim status" value={status} onChange={setStatus} options={[
          { value: 'pending', label: `Waiting${data ? ` (${all.filter((c) => c.status === 'pending').length})` : ''}` }, { value: 'approved', label: 'Approved' }, { value: 'rejected', label: 'Rejected' }, { value: 'all', label: 'All' },
        ]} />
      </div>
      {all.length >= 200 && <p style={{ margin: '0 0 8px', fontSize: 12, color: theme.textLight }}>Showing the latest 200 claims.</p>}
      <DataTable
        rows={rows}
        columns={columns}
        loading={isLoading}
        error={error ? `Claims could not be loaded. ${error.message}` : null}
        onRetry={() => refetch()}
        pageSize={25}
        actions={rowActions}
        empty={<Empty cause={status === 'pending' ? 'positive' : 'filtered'} message={status === 'pending' ? 'No claims are waiting.' : 'No claims in this state.'} />}
      />
    </div>
  )
}

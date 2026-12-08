// The latest wallet transactions (list_transactions returns the newest 50). This is a log, not a revenue report: no
// totals are drawn from 50 rows, because a total of a partial list reads as the platform's revenue and is not.
// `naira_amount` is shown divided by 100, as the previous screen did; what that column holds for each transaction type
// is an open question for the owner (docs/ADMIN_PRODUCT_AUDIT.md), so it is labelled "as recorded".
import { RefreshCw } from 'lucide-react'
import { Button, DataTable, Empty, Pill } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { AdminPageHeader, timeAgo } from '../ui'
import { useAdminQuery } from '../hooks/useAdminQuery.js'

const TYPES = {
  topup: { label: 'Wallet top-up', type: 'green' },
  withdrawal: { label: 'Withdrawal', type: 'amber' },
  withdrawal_refund: { label: 'Withdrawal refund', type: 'blue' },
  gift_sent: { label: 'Gift sent', type: 'gray' },
  gift_received: { label: 'Gift received', type: 'gray' },
  subscription: { label: 'Subscription', type: 'purple' },
  subscription_earning: { label: 'Subscription earning', type: 'purple' },
}
const STATUS = { success: { label: 'Succeeded', type: 'green' }, pending: { label: 'Pending', type: 'amber' }, failed: { label: 'Failed', type: 'red' } }
const label = (map, v) => map[v] || { label: v ? v.replace(/_/g, ' ') : 'Unknown', type: 'gray' }

export default function RevenueSection() {
  const { data, isLoading, isFetching, error, refetch } = useAdminQuery('list_transactions')
  const rows = data?.data || []

  const columns = [
    { key: 'type', label: 'Type', sortable: true, render: (t) => { const l = label(TYPES, t.type); return <Pill label={l.label} type={l.type} /> } },
    { key: 'amount', label: 'Coins', align: 'right', sortable: true, sortValue: (t) => Number(t.amount), render: (t) => Number(t.amount).toLocaleString(undefined, { maximumFractionDigits: 4 }) },
    { key: 'naira', label: 'Naira (as recorded)', align: 'right', sortable: true, sortValue: (t) => (t.naira_amount == null ? null : Number(t.naira_amount)), render: (t) => (t.naira_amount == null ? <span style={{ color: theme.textLight }}>Not recorded</span> : `₦${(Number(t.naira_amount) / 100).toLocaleString(undefined, { maximumFractionDigits: 2 })}`) },
    { key: 'status', label: 'Status', render: (t) => { const l = label(STATUS, t.status); return <Pill label={l.label} type={l.type} /> } },
    { key: 'reference', label: 'Reference', render: (t) => <span style={{ fontSize: 12, color: theme.textMid, overflowWrap: 'anywhere' }}>{t.reference || 'None'}</span> },
    { key: 'created_at', label: 'When', sortable: true, render: (t) => <span title={new Date(t.created_at).toLocaleString()}>{timeAgo(t.created_at)}</span> },
  ]

  return (
    <div>
      <AdminPageHeader title="Revenue" subtitle="The latest 50 wallet transactions. For payouts, see Withdrawals; for ledger checks, see Money checks.">
        <Button variant="ghost" leftIcon={<RefreshCw size={14} />} disabled={isFetching} onClick={() => refetch()}>{isFetching ? 'Refreshing…' : 'Refresh'}</Button>
      </AdminPageHeader>
      <DataTable
        rows={rows}
        columns={columns}
        loading={isLoading}
        error={error ? `Transactions could not be loaded. ${error.message}` : null}
        onRetry={() => refetch()}
        pageSize={25}
        empty={<Empty message="No wallet transactions yet." />}
      />
    </div>
  )
}

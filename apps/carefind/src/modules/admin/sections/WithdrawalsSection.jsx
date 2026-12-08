// Withdrawals are paid out automatically by Paystack: the transfer is created when the member asks, and Paystack's
// webhook (or the sweep) settles it. There is nothing to approve.
//
// An admin can only return the coins of a payout that Paystack confirms did not, and will not, pay. So there is no
// refund button on a row until "Check payout" has asked Paystack (check_withdrawal, read-only) and the answer is that
// a refund is safe. The refund itself (reject_withdrawal) asks Paystack again before it moves anything.
//
// Amounts: `payout_kobo` is what the member's bank receives. The old screen showed coins × 200, which overstated every
// payout (10 coins showed ₦2,000 against a real payout of ₦1,600).
import { useState } from 'react'
import { AlertTriangle, RefreshCw, Search } from 'lucide-react'
import { Button, Card, DataTable, Empty, Pill, StatusBadge } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { AdminPageHeader, FilterPills, timeAgo } from '../ui'
import { callAdminAuth } from '../adminApi'
import { useAdmin } from '../AdminContext.jsx'
import { useAdminMutation, useAdminQuery } from '../hooks/useAdminQuery.js'

const DAY = 24 * 3600 * 1000
const isOpen = (w) => w.status === 'reserved' || w.status === 'processing'
const isStuck = (w) => isOpen(w) && Date.now() - new Date(w.created_at).getTime() > DAY
const naira = (kobo) => (kobo == null ? 'Not recorded' : `₦${(Number(kobo) / 100).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`)

function PayoutCheck({ w }) {
  const { confirm, canDo } = useAdmin()
  const { run, pending } = useAdminMutation()
  const [check, setCheck] = useState(null) // { loading } | { decision, message } | { error }

  if (!canDo('check_withdrawal')) return null

  async function ask() {
    setCheck({ loading: true })
    try {
      const r = await callAdminAuth('check_withdrawal', { id: w.id })
      setCheck({ decision: r.decision, message: r.message })
    } catch (err) {
      setCheck({ error: err.message })
    }
  }

  async function refund() {
    const ok = await confirm({
      title: `Refund ${w.amount} coins to ${w.profiles?.full_name || w.profiles?.display_name || 'this member'}?`,
      consequence: `Paystack reported that this payout of ${naira(w.payout_kobo)} did not go through. The coins return to the member's wallet and the withdrawal is closed as refunded. CareFind checks with Paystack again before refunding.`,
      confirmLabel: 'Refund coins',
    })
    if (!ok) return
    const result = await run('reject_withdrawal', { id: w.id }, {
      success: 'The coins were returned to the member.',
      invalidate: ['list_withdrawal_requests', 'get_dashboard_summary'],
      onError: (err) => { setCheck({ decision: 'block', message: err.message }); return err.status === 409 },
    })
    if (result) setCheck(null)
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-end', maxWidth: 320 }}>
      {!check?.decision && (
        <Button variant="outline" leftIcon={<Search size={14} />} disabled={check?.loading} onClick={ask}>
          {check?.loading ? 'Asking Paystack…' : 'Check payout'}
        </Button>
      )}
      {check?.error && <span role="alert" style={{ fontSize: 12, color: theme.danger, textAlign: 'right' }}>Could not check: {check.error}</span>}
      {check?.decision && (
        <span role="status" style={{ fontSize: 12, color: check.decision === 'refund' ? theme.textDark : theme.textMid, textAlign: 'right', whiteSpace: 'normal' }}>{check.message}</span>
      )}
      {check?.decision === 'refund' && <Button variant="danger" disabled={Boolean(pending)} onClick={refund}>Refund coins</Button>}
      {check?.decision && check.decision !== 'refund' && <Button variant="ghost" onClick={ask}>Check again</Button>}
    </div>
  )
}

export default function WithdrawalsSection() {
  const [status, setStatus] = useState('open')
  const { data, isLoading, isFetching, error, refetch } = useAdminQuery('list_withdrawal_requests', { status }, { keepPrevious: true })
  const rows = data?.data || []
  const stuck = rows.filter(isStuck).length

  const columns = [
    { key: 'member', label: 'Member', sortable: true, sortValue: (w) => w.profiles?.full_name || '', render: (w) => <span style={{ fontWeight: 700 }}>{w.profiles?.full_name || w.profiles?.display_name || 'Member'}</span> },
    { key: 'payout', label: 'Payout', align: 'right', sortable: true, sortValue: (w) => Number(w.payout_kobo ?? -1), render: (w) => <span><strong>{naira(w.payout_kobo)}</strong><span style={{ display: 'block', fontSize: 11.5, color: theme.textLight }}>{w.amount} coins</span></span> },
    { key: 'bank', label: 'Bank', render: (w) => <span>{w.bank_name || 'Not set'}<span style={{ display: 'block', fontSize: 11.5, color: theme.textLight }}>{[w.account_name, w.account_number].filter(Boolean).join(' · ')}</span></span> },
    { key: 'status', label: 'Status', render: (w) => (
      <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        <StatusBadge status={w.status} />
        {isStuck(w) && <Pill label="Over 24h" type="red" />}
      </span>
    ) },
    { key: 'detail', label: 'Detail', render: (w) => (
      <span style={{ fontSize: 12, color: theme.textMid }}>
        {w.failure_reason ? <span style={{ color: theme.danger }}>{w.failure_reason}</span> : null}
        {w.paystack_reference && <span style={{ display: 'block', color: theme.textLight }}>Ref {w.paystack_reference}</span>}
      </span>
    ) },
    { key: 'created_at', label: 'Requested', sortable: true, render: (w) => <span title={new Date(w.created_at).toLocaleString()}>{timeAgo(w.created_at)}</span> },
  ]

  return (
    <div>
      <AdminPageHeader title="Withdrawals" subtitle="Paid out automatically by Paystack. There is nothing to approve.">
        <Button variant="ghost" leftIcon={<RefreshCw size={14} />} disabled={isFetching} onClick={() => refetch()}>{isFetching ? 'Refreshing…' : 'Refresh'}</Button>
      </AdminPageHeader>

      {status === 'open' && stuck > 0 && (
        <Card style={{ padding: 14, marginBottom: 14, borderColor: theme.danger, display: 'flex', gap: 10, alignItems: 'flex-start' }}>
          <AlertTriangle size={18} color={theme.danger} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
          <div style={{ fontSize: 13, color: theme.textDark }}>
            <strong>{stuck} payout{stuck === 1 ? ' has' : 's have'} been in progress for over 24 hours.</strong> Use <em>Check payout</em> to ask Paystack what happened. A refund is offered only if Paystack confirms the transfer failed.
          </div>
        </Card>
      )}

      <div style={{ marginBottom: 12 }}>
        <FilterPills label="Withdrawal status" value={status} onChange={setStatus} options={[
          { value: 'open', label: 'In progress' }, { value: 'completed', label: 'Paid' }, { value: 'failed', label: 'Failed' }, { value: 'refunded', label: 'Refunded' }, { value: 'all', label: 'All' },
        ]} />
      </div>
      {rows.length >= 200 && <p style={{ margin: '0 0 8px', fontSize: 12, color: theme.textLight }}>Showing the latest 200.</p>}

      <DataTable
        rows={rows}
        columns={columns}
        loading={isLoading}
        error={error ? `Withdrawals could not be loaded. ${error.message}` : null}
        onRetry={() => refetch()}
        pageSize={25}
        actions={(w) => (isOpen(w) ? <PayoutCheck w={w} /> : null)}
        empty={<Empty cause={status === 'open' ? 'positive' : 'filtered'} message={status === 'open' ? 'No payouts are in progress.' : 'No withdrawals in this state.'} />}
      />
    </div>
  )
}

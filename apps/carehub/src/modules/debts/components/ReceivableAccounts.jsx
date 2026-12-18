import { useMemo, useState, useDeferredValue } from 'react'
import { Search, Users } from 'lucide-react'
import { Card, Loading, ErrorState, Empty, Pill, GhostBtn } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { fmt } from '../../../lib/utils'
import { businessDateOf } from '../../../lib/businessDay'
import { useReceivableAccounts } from '../../../hooks/queries'
import { receivableAccountsView, accountTotals, ACCOUNT_SORTS, ACCOUNT_STATUSES } from '../accountPayments'
import ReceivableAccountProfile from './ReceivableAccountProfile'

const { navy, gray600, gray500, gray400, border, success, danger, gray50 } = theme
const control = { minHeight: 36, padding: '6px 10px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: 13, color: navy, background: 'white' }
const th = { textAlign: 'left', padding: '10px 12px', fontSize: 11, fontWeight: 800, color: gray500, textTransform: 'uppercase', whiteSpace: 'nowrap', borderBottom: `1px solid ${border}`, background: gray50 }
const td = { padding: '10px 12px', fontSize: 13, color: gray600, borderBottom: `1px solid ${border}`, verticalAlign: 'middle' }
const right = { textAlign: 'right' }

// Receivables by customer (CAREHUB_DEBT_ACCOUNT_CONSOLIDATION.md): one row per customer, from the database
// (get_receivable_accounts): a customer profile is one account; debts with no profile are grouped by exact name only,
// and marked so. Two customers who share a name are never merged.
export default function ReceivableAccounts({ brandId, brand, showToast, onShowDebts }) {
  const query = useReceivableAccounts(brandId)
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('owing')
  const [sort, setSort] = useState('outstanding_desc')
  const [openKey, setOpenKey] = useState(null)
  const deferred = useDeferredValue(search)
  const rows = useMemo(() => query.data?.rows || [], [query.data])
  const shown = useMemo(() => receivableAccountsView(rows, { query: deferred, status, sort }), [rows, deferred, status, sort])
  const totals = useMemo(() => accountTotals(shown), [shown])
  // The open account is read from the latest list, so its totals move as soon as a payment is in.
  const openAccount = openKey ? rows.find((r) => r.account_key === openKey) : null

  if (query.isLoading) return <Loading text='Loading customer accounts…' />
  if (query.isError) {
    console.error('[debts] receivable accounts failed:', query.error?.message)
    return <ErrorState message="We couldn't load customer accounts." onRetry={() => query.refetch()} />
  }
  if (query.data && query.data.available === false) {
    return (
      <Card style={{ padding: 20 }}>
        <Empty icon={<Users size={32} />} message='Customer accounts will be available once the latest CareHub update is installed.' />
        <div style={{ textAlign: 'center' }}><GhostBtn onClick={onShowDebts}>Show all debts</GhostBtn></div>
      </Card>
    )
  }

  return (
    <div>
      <div role='search' style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 12 }}>
        <div style={{ position: 'relative', flex: '1 1 240px', maxWidth: 420 }}>
          <Search size={15} color={gray400} aria-hidden='true' style={{ position: 'absolute', left: 10, top: 11 }} />
          <input type='search' aria-label='Search customers' value={search} onChange={(e) => setSearch(e.target.value)} placeholder='Search name or phone…'
            style={{ ...control, width: '100%', boxSizing: 'border-box', paddingLeft: 32 }} />
        </div>
        <label style={{ fontSize: 12, color: gray600, display: 'inline-flex', gap: 6, alignItems: 'center' }}>Show
          <select value={status} onChange={(e) => setStatus(e.target.value)} style={control}>
            {ACCOUNT_STATUSES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
        <label style={{ fontSize: 12, color: gray600, display: 'inline-flex', gap: 6, alignItems: 'center' }}>Sort
          <select value={sort} onChange={(e) => setSort(e.target.value)} style={control}>
            {ACCOUNT_SORTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
      </div>

      <div role='status' aria-live='polite' style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 18px', fontSize: 12.5, color: gray600, marginBottom: 10 }}>
        <span>{totals.count} customer{totals.count === 1 ? '' : 's'}</span>
        <span>Credit <strong style={{ color: navy }}>{fmt(totals.credit)}</strong></span>
        <span>Paid <strong style={{ color: success }}>{fmt(totals.paid)}</strong></span>
        <span>Outstanding <strong style={{ color: totals.outstanding > 0 ? danger : gray500 }}>{fmt(totals.outstanding)}</strong></span>
      </div>

      {shown.length === 0 ? (
        <Card style={{ padding: 20 }}>
          <Empty icon={<Users size={32} />} message={rows.length === 0 ? 'No customer owes the business anything yet.' : search ? 'No customer matches that search.' : status === 'owing' ? 'No customer owes anything right now.' : 'No accounts to show.'} />
        </Card>
      ) : (
        <div style={{ overflowX: 'auto', border: `1px solid ${border}`, borderRadius: theme.radius.md, background: 'white' }}>
          <table aria-label='Customer accounts' style={{ width: '100%', borderCollapse: 'collapse', minWidth: 760 }}>
            <thead>
              <tr>
                <th scope='col' style={th}>Customer</th>
                <th scope='col' style={{ ...th, ...right }}>Total credit</th>
                <th scope='col' style={{ ...th, ...right }}>Paid</th>
                <th scope='col' style={{ ...th, ...right }}>Outstanding</th>
                <th scope='col' style={{ ...th, ...right }}>Transactions</th>
                <th scope='col' style={th}>Last activity</th>
                <th scope='col' style={th}><span className='sr-only' style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>Action</span></th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const owing = Number(r.outstanding) > 0
                return (
                  <tr key={r.account_key}>
                    <td style={td}>
                      <div style={{ fontWeight: 800, color: navy }}>{r.name}</div>
                      <div style={{ fontSize: 11.5, color: gray500, display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                        {r.phone && <span>{r.phone}</span>}
                        {!r.linked && <Pill label='No profile' type='amber' />}
                      </div>
                    </td>
                    <td style={{ ...td, ...right }}>{fmt(r.credit_total)}</td>
                    <td style={{ ...td, ...right, color: success }}>{fmt(r.paid_total)}</td>
                    <td style={{ ...td, ...right, fontWeight: 800, color: owing ? danger : gray500 }}>{owing ? fmt(r.outstanding) : 'Settled'}</td>
                    <td style={{ ...td, ...right }}>{r.txn_count}{Number(r.open_count) > 0 ? <span style={{ color: gray500 }}> ({r.open_count} open)</span> : null}</td>
                    <td style={{ ...td, whiteSpace: 'nowrap' }}>{businessDateOf(r.last_activity_at) || '—'}</td>
                    <td style={{ ...td, ...right }}>
                      <GhostBtn onClick={() => setOpenKey(r.account_key)} aria-label={`Open account of ${r.name}`}>{owing ? 'View & pay' : 'View'}</GhostBtn>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      <p style={{ fontSize: 11.5, color: gray400, marginTop: 8 }}>
        One row per customer profile. Debts recorded without a customer profile are grouped by exact name and marked &quot;No profile&quot;: link them to a profile from All debts to bring them into the customer&apos;s account.
      </p>

      {openAccount && <ReceivableAccountProfile brandId={brandId} brand={brand} account={openAccount} showToast={showToast} onClose={() => setOpenKey(null)} />}
    </div>
  )
}

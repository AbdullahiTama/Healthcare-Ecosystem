// Member accounts, paged and searched on the server (list_user_profiles). Opening a member shows their account from
// Supabase Auth (email, last sign-in, suspension) and recent posts.
//
// Safety rules, enforced by the server and reflected here:
//   - Suspension is a Supabase Auth ban of 1 to 365 days; it stops sign-in and token refresh.
//   - Deleting removes the Auth identity and cascades the member's content. An account with any money history is
//     refused (409 has_financial_history) and must be suspended instead; the reason is shown, not hidden.
//   - Your own account and staff accounts cannot be suspended or deleted here, so those buttons are not offered.
import { useState } from 'react'
import { Download, RefreshCw } from 'lucide-react'
import { Button, Card, DataTable, Empty, ErrorState, Input, Loading, Modal, Pill, Select } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { AdminFilterBar, AdminPageHeader, FilterPills, exportCSV, timeAgo } from '../ui'
import { useAdmin } from '../AdminContext.jsx'
import { describeQueryError, useAdminMutation, useAdminQuery } from '../hooks/useAdminQuery.js'
import { useDebouncedValue } from '../hooks/useDebouncedValue.js'
import ServerPager from '../components/ServerPager.jsx'

const PAGE_SIZE = 25
const INVALIDATE = ['list_user_profiles', 'get_user_profile', 'get_dashboard_summary']
const SUSPEND_OPTIONS = [1, 3, 7, 14, 30, 90, 180, 365].map((d) => ({ value: String(d), label: d === 1 ? '1 day' : `${d} days` }))
const nameOf = (u) => u?.full_name || u?.display_name || 'Unnamed member'
const fmt = (d) => (d ? new Date(d).toLocaleString() : 'Never')

function Row({ label, children }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '8px 0', borderBottom: `1px solid ${theme.hairline || theme.border}`, fontSize: 13 }}>
      <span style={{ color: theme.textLight }}>{label}</span>
      <span style={{ color: theme.textDark, textAlign: 'right', overflowWrap: 'anywhere' }}>{children}</span>
    </div>
  )
}

function SuspendDialog({ user, onClose }) {
  const { run, pending } = useAdminMutation()
  const [days, setDays] = useState('7')
  async function suspend() {
    const result = await run('suspend_user', { userId: user.id, days: Number(days) }, { success: `${nameOf(user)} is suspended for ${days} day${days === '1' ? '' : 's'}.`, invalidate: INVALIDATE })
    if (result) onClose()
  }
  return (
    <Modal show onClose={onClose} title={`Suspend ${nameOf(user)}?`} footer={(
      <>
        <Button variant="ghost" onClick={onClose} style={{ flex: 1 }}>Cancel</Button>
        <Button variant="danger" disabled={!days || Boolean(pending)} onClick={suspend} style={{ flex: 1 }}>{pending ? 'Suspending…' : 'Suspend'}</Button>
      </>
    )}>
      <p style={{ margin: '0 0 12px', fontSize: 13, color: theme.gray600, lineHeight: 1.6 }}>
        They cannot sign in or refresh their session until the suspension ends. A session already open can last up to an hour. Their content stays up.
      </p>
      <Select label="Suspend for" value={days} onChange={setDays} options={SUSPEND_OPTIONS} placeholder="Choose a period" />
    </Modal>
  )
}

function VerifyDialog({ user, onClose }) {
  const { run, pending } = useAdminMutation()
  const [specialty, setSpecialty] = useState(user.specialty || '')
  async function verify() {
    const result = await run('manual_verify', { userId: user.id, specialty: specialty.trim() }, { success: `${nameOf(user)} is now verified.`, invalidate: INVALIDATE })
    if (result) onClose()
  }
  return (
    <Modal show onClose={onClose} title={`Verify ${nameOf(user)}?`} footer={(
      <>
        <Button variant="ghost" onClick={onClose} style={{ flex: 1 }}>Cancel</Button>
        <Button variant="primary" disabled={specialty.trim().length < 2 || Boolean(pending)} onClick={verify} style={{ flex: 1 }}>{pending ? 'Verifying…' : 'Verify'}</Button>
      </>
    )}>
      <p style={{ margin: '0 0 12px', fontSize: 13, color: theme.gray600, lineHeight: 1.6 }}>
        Use this only when you have checked their credentials another way. Their profile gets the verified badge with the profession below.
      </p>
      <Input label="Profession" value={specialty} onChange={setSpecialty} required maxLength={120} />
    </Modal>
  )
}

function UserDrawer({ userId, onClose }) {
  const { canDo, confirm, notify } = useAdmin()
  const { run, pending } = useAdminMutation()
  const [dialog, setDialog] = useState(null) // 'suspend' | 'verify'
  const [deleteRefusal, setDeleteRefusal] = useState(null)
  const profileQ = useAdminQuery('get_user_profile', { userId })
  const postsQ = useAdminQuery('get_user_posts', { userId, limit: 10 }, { enabled: canDo('get_user_posts') })
  const u = profileQ.data?.data
  const protectedAccount = u?.isSelf || u?.isStaff
  const suspended = Boolean(u?.account?.banned_until)

  async function unsuspend() {
    const ok = await confirm({ title: `Lift ${nameOf(u)}'s suspension?`, consequence: 'They can sign in again straight away.', confirmLabel: 'Lift suspension', danger: false })
    if (ok) await run('unsuspend_user', { userId }, { success: 'Suspension lifted.', invalidate: INVALIDATE })
  }

  async function remove() {
    const ok = await confirm({
      title: `Delete ${nameOf(u)}'s account?`,
      consequence: 'Their sign-in, profile, posts, follows and other content are deleted permanently. This cannot be undone. Accounts with wallet, withdrawal or order history cannot be deleted and must be suspended instead.',
      confirmLabel: 'Delete account',
    })
    if (!ok) return
    setDeleteRefusal(null)
    const result = await run('delete_user', { userId }, {
      invalidate: ['list_user_profiles', 'get_dashboard_summary'],
      onError: (err) => {
        if (err.code === 'has_financial_history' || err.status === 409) { setDeleteRefusal(err.message); return true }
        return false
      },
    })
    if (result) { notify('Account deleted.', 'success'); onClose() }
  }

  return (
    <Modal show onClose={onClose} variant="drawer" title={u ? nameOf(u) : 'Member'}>
      {profileQ.isLoading && <Loading text="Loading the member…" />}
      {profileQ.error && (() => { const e = describeQueryError(profileQ.error); return <ErrorState message={e.message} onRetry={e.retryable ? () => profileQ.refetch() : undefined} /> })()}
      {u && (
        <div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
            {u.is_verified ? <Pill label={`Verified · ${u.verification_label || u.specialty || 'Professional'}`} type="green" /> : <Pill label="Not verified" type="gray" />}
            {suspended && <Pill label="Suspended" type="red" />}
            {u.isStaff && <Pill label="Staff account" type="blue" />}
            {u.isSelf && <Pill label="You" type="teal" />}
          </div>

          <h3 style={{ margin: '0 0 4px', fontSize: 13, fontWeight: 800, color: theme.textDark }}>Account</h3>
          {u.accountUnavailable
            ? <p role="alert" style={{ fontSize: 12.5, color: theme.danger, margin: '0 0 12px' }}>The sign-in account could not be read, so email, last sign-in and suspension are not shown.</p>
            : (
              <div style={{ marginBottom: 14 }}>
                <Row label="Email">{u.account.email || 'Not set'}</Row>
                <Row label="Joined">{fmt(u.account.created_at || u.created_at)}</Row>
                <Row label="Last signed in">{fmt(u.account.last_sign_in_at)}</Row>
                <Row label="Suspended until">{suspended ? fmt(u.account.banned_until) : 'Not suspended'}</Row>
              </div>
            )}
          <div style={{ marginBottom: 14 }}>
            <Row label="Display name">{u.display_name || 'Not set'}</Row>
            <Row label="Profession">{u.specialty || 'Not set'}</Row>
            <Row label="Location">{u.location || 'Not set'}</Row>
            {u.verificationRequest && <Row label="Verification request">{`${u.verificationRequest.status} · ${timeAgo(u.verificationRequest.created_at)}`}</Row>}
          </div>

          {protectedAccount && (
            <p style={{ fontSize: 12.5, color: theme.textMid, margin: '0 0 12px' }}>
              {u.isSelf ? 'This is your own account, so it cannot be suspended or deleted here.' : 'This is a staff account. Manage it from Teams & roles.'}
            </p>
          )}
          {deleteRefusal && (
            <Card role="alert" style={{ padding: 12, marginBottom: 12, borderColor: theme.danger, fontSize: 12.5, color: theme.textDark }}>
              <strong>Not deleted.</strong> {deleteRefusal}
            </Card>
          )}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 18 }}>
            {!u.is_verified && canDo('manual_verify') && <Button variant="outline" onClick={() => setDialog('verify')}>Verify manually</Button>}
            {!protectedAccount && !u.accountUnavailable && suspended && canDo('unsuspend_user') && <Button variant="outline" disabled={Boolean(pending)} onClick={unsuspend}>Lift suspension</Button>}
            {!protectedAccount && !u.accountUnavailable && !suspended && canDo('suspend_user') && <Button variant="outline" onClick={() => setDialog('suspend')}>Suspend</Button>}
            {!protectedAccount && canDo('delete_user') && <Button variant="danger" disabled={Boolean(pending)} onClick={remove}>Delete account</Button>}
          </div>

          {canDo('get_user_posts') && (
            <>
              <h3 style={{ margin: '0 0 6px', fontSize: 13, fontWeight: 800, color: theme.textDark }}>Recent posts{postsQ.data?.count != null ? ` (${postsQ.data.count} in total)` : ''}</h3>
              {postsQ.isLoading && <Loading text="Loading posts…" />}
              {postsQ.error && <ErrorState message={`Posts could not be loaded: ${postsQ.error.message}`} onRetry={() => postsQ.refetch()} />}
              {postsQ.data && postsQ.data.data.length === 0 && <p style={{ fontSize: 12.5, color: theme.textLight }}>No posts yet.</p>}
              {postsQ.data?.data.map((p) => (
                <div key={p.id} style={{ padding: '8px 0', borderBottom: `1px solid ${theme.border}`, fontSize: 12.5, color: theme.textMid }}>
                  <span style={{ display: 'block', color: theme.textLight, fontSize: 11.5 }}>{p.post_type || 'post'} · {timeAgo(p.created_at)}</span>
                  <span style={{ overflowWrap: 'anywhere' }}>{(p.content || '(no text)').slice(0, 200)}</span>
                </div>
              ))}
            </>
          )}
        </div>
      )}
      {dialog === 'suspend' && u && <SuspendDialog user={u} onClose={() => setDialog(null)} />}
      {dialog === 'verify' && u && <VerifyDialog user={u} onClose={() => setDialog(null)} />}
    </Modal>
  )
}

export default function UsersSection() {
  const [search, setSearch] = useState('')
  const [verified, setVerified] = useState('all')
  const [page, setPage] = useState(1)
  const [openId, setOpenId] = useState(null)
  const term = useDebouncedValue(search.trim())
  const params = { search: term || undefined, verified: verified === 'all' ? undefined : verified, page, pageSize: PAGE_SIZE }
  const { data, isLoading, isFetching, error, refetch } = useAdminQuery('list_user_profiles', params, { keepPrevious: true })
  const rows = data?.data || []
  const filtering = Boolean(term) || verified !== 'all'

  const columns = [
    { key: 'name', label: 'Member', render: (u) => (
      <button type="button" onClick={() => setOpenId(u.id)} style={{ background: 'none', border: 'none', padding: '10px 0', minHeight: 44, textAlign: 'left', cursor: 'pointer', color: theme.tealDeep, fontWeight: 700, fontSize: 13.5 }}>
        {nameOf(u)}
        {u.display_name && u.full_name && <span style={{ display: 'block', fontWeight: 400, fontSize: 11.5, color: theme.textLight }}>@{u.display_name}</span>}
      </button>
    ) },
    { key: 'verified', label: 'Verification', render: (u) => (u.is_verified ? <Pill label={u.verification_label || 'Verified'} type="green" /> : <Pill label="Not verified" type="gray" />) },
    { key: 'specialty', label: 'Profession', render: (u) => u.specialty || <span style={{ color: theme.textLight }}>Not set</span> },
    { key: 'location', label: 'Location', render: (u) => u.location || <span style={{ color: theme.textLight }}>Not set</span> },
    { key: 'created_at', label: 'Joined', render: (u) => <span title={fmt(u.created_at)}>{timeAgo(u.created_at)}</span> },
  ]

  const exportPage = () => exportCSV(rows.map((u) => ({
    id: u.id, name: u.full_name || '', display_name: u.display_name || '', verified: u.is_verified ? 'yes' : 'no',
    profession: u.specialty || '', location: u.location || '', joined: u.created_at,
  })), `carefind-members-page-${page}.csv`)

  return (
    <div>
      <AdminPageHeader title="Users" subtitle={data?.count != null ? `${data.count.toLocaleString()} member${data.count === 1 ? '' : 's'}${filtering ? ' match' : ''}.` : 'Member accounts.'}>
        <Button variant="ghost" leftIcon={<RefreshCw size={14} />} disabled={isFetching} onClick={() => refetch()}>{isFetching ? 'Refreshing…' : 'Refresh'}</Button>
        <Button variant="outline" leftIcon={<Download size={14} />} disabled={!rows.length} onClick={exportPage}>Export this page</Button>
      </AdminPageHeader>
      <AdminFilterBar search={search} onSearch={(v) => { setSearch(v); setPage(1) }} searchPlaceholder="Search by name" searchLabel="Search members by name">
        <FilterPills label="Verification" value={verified} onChange={(v) => { setVerified(v); setPage(1) }} options={[
          { value: 'all', label: 'Everyone' }, { value: 'verified', label: 'Verified' }, { value: 'unverified', label: 'Not verified' },
        ]} />
      </AdminFilterBar>
      <DataTable
        rows={rows}
        columns={columns}
        loading={isLoading}
        error={error ? `Members could not be loaded. ${error.message}` : null}
        onRetry={() => refetch()}
        empty={<Empty cause={filtering ? 'filtered' : 'none'} message={filtering ? 'No members match this search.' : 'No members yet.'} />}
      />
      {!error && <ServerPager page={page} pageSize={PAGE_SIZE} total={data?.count ?? null} shown={rows.length} busy={isFetching} onPageChange={setPage} />}
      {openId && <UserDrawer key={openId} userId={openId} onClose={() => setOpenId(null)} />}
    </div>
  )
}

// Professional verification requests. The credential document lives in a private bucket: "Open document" asks the
// server for a link that expires in five minutes (credential_url, which also records the view in the audit log).
// Approving marks the member verified with the profession shown, which the reviewer may correct first. Both decisions
// are refused by the server if the request is no longer pending.
import { useState } from 'react'
import { ExternalLink, RefreshCw } from 'lucide-react'
import { Button, Card, Empty, ErrorState, Input, Loading, Modal, Pill } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { AdminPageHeader, FilterPills, timeAgo } from '../ui'
import { callAdminAuth } from '../adminApi'
import { useAdmin } from '../AdminContext.jsx'
import { describeQueryError, useAdminMutation, useAdminQuery } from '../hooks/useAdminQuery.js'

const STATUS = { pending: { label: 'Waiting', type: 'amber' }, approved: { label: 'Approved', type: 'green' }, rejected: { label: 'Rejected', type: 'red' } }
const INVALIDATE = ['list_verification_requests', 'get_dashboard_summary']

function Field({ label, value }) {
  return (
    <div style={{ minWidth: 0 }}>
      <dt style={{ fontSize: 11.5, color: theme.textLight, fontWeight: 600 }}>{label}</dt>
      <dd style={{ margin: 0, fontSize: 13, color: value ? theme.textDark : theme.textLight, overflowWrap: 'anywhere' }}>{value || 'Not given'}</dd>
    </div>
  )
}

function CredentialButton({ request }) {
  const [state, setState] = useState(null) // null | 'loading' | { error }
  if (!request.credential_url) return <span style={{ fontSize: 12.5, color: theme.textLight }}>No document attached</span>

  async function open() {
    // The window is opened before the request so the browser treats it as the click's own pop-up, not a blocked one.
    const win = window.open('', '_blank')
    if (win) win.opener = null
    setState('loading')
    try {
      const { url } = await callAdminAuth('credential_url', { requestId: request.id })
      if (win) win.location.href = url
      else window.location.assign(url)
      setState(null)
    } catch (err) {
      if (win) win.close()
      setState({ error: err.message })
    }
  }

  return (
    <span style={{ display: 'inline-flex', flexDirection: 'column', gap: 4 }}>
      <Button variant="outline" leftIcon={<ExternalLink size={14} />} disabled={state === 'loading'} onClick={open}>
        {state === 'loading' ? 'Opening…' : 'Open document'}
      </Button>
      {state?.error && <span role="alert" style={{ fontSize: 12, color: theme.danger }}>Could not open the document: {state.error}</span>}
    </span>
  )
}

function ApproveDialog({ request, onClose }) {
  const { run, pending } = useAdminMutation()
  const [profession, setProfession] = useState(request?.profession || '')
  const valid = profession.trim().length >= 2

  async function approve() {
    const result = await run('approve_verification', { id: request.id, profession: profession.trim() }, {
      success: `${request.full_name || 'The member'} is now verified.`,
      invalidate: INVALIDATE,
    })
    if (result) onClose()
  }

  return (
    <Modal
      show={Boolean(request)}
      onClose={onClose}
      title={`Verify ${request?.full_name || 'this professional'}?`}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose} style={{ flex: 1 }}>Cancel</Button>
          <Button variant="primary" disabled={!valid || Boolean(pending)} onClick={approve} style={{ flex: 1 }}>{pending ? 'Approving…' : 'Approve'}</Button>
        </>
      )}
    >
      <p style={{ margin: '0 0 12px', fontSize: 13, color: theme.gray600, lineHeight: 1.6 }}>
        Their profile gets the verified badge with the profession below. Check the credential document before approving.
      </p>
      <Input label="Profession shown on the profile" value={profession} onChange={setProfession} required maxLength={120} helperText="Correct it if the applicant typed it differently from the credential." />
    </Modal>
  )
}

export default function VerificationsSection() {
  const { canDo, confirm } = useAdmin()
  const { run, pending } = useAdminMutation()
  const [status, setStatus] = useState('pending')
  const [approving, setApproving] = useState(null)
  const { data, isLoading, isFetching, error, refetch } = useAdminQuery('list_verification_requests', status === 'all' ? {} : { status }, { keepPrevious: true })
  const rows = data?.data || []

  async function reject(v) {
    const ok = await confirm({
      title: `Reject ${v.full_name || 'this request'}?`,
      consequence: 'The request is closed as rejected and the member stays unverified. They can apply again.',
      confirmLabel: 'Reject request',
    })
    if (!ok) return
    await run('reject_verification', { id: v.id }, { success: 'Request rejected.', invalidate: INVALIDATE })
  }

  return (
    <div>
      <AdminPageHeader title="Verifications" subtitle="Professional credential reviews.">
        <Button variant="ghost" leftIcon={<RefreshCw size={14} />} disabled={isFetching} onClick={() => refetch()}>{isFetching ? 'Refreshing…' : 'Refresh'}</Button>
      </AdminPageHeader>
      <div style={{ marginBottom: 14 }}>
        <FilterPills label="Request status" value={status} onChange={setStatus} options={[
          { value: 'pending', label: 'Waiting' }, { value: 'approved', label: 'Approved' }, { value: 'rejected', label: 'Rejected' }, { value: 'all', label: 'All' },
        ]} />
      </div>

      {isLoading && <Loading text="Loading requests…" />}
      {!isLoading && error && (() => { const e = describeQueryError(error); return <ErrorState message={`Verification requests could not be loaded: ${e.message}`} onRetry={e.retryable ? () => refetch() : undefined} /> })()}
      {!isLoading && !error && rows.length === 0 && (
        <Card><Empty cause={status === 'pending' ? 'positive' : 'filtered'} message={status === 'pending' ? 'No verification requests are waiting.' : 'No requests in this state.'} /></Card>
      )}
      {!isLoading && !error && rows.length > 0 && (
        <div style={{ display: 'grid', gap: 10 }}>
          {rows.length >= 200 && <p style={{ margin: 0, fontSize: 12, color: theme.textLight }}>Showing the latest 200.</p>}
          {rows.map((v) => {
            const s = STATUS[v.status] || { label: v.status || 'Unknown', type: 'gray' }
            return (
              <Card key={v.id} style={{ padding: 16 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 10 }}>
                  <div style={{ minWidth: 0 }}>
                    <h2 style={{ margin: 0, fontSize: 15, fontWeight: 800, color: theme.textDark, overflowWrap: 'anywhere' }}>{v.full_name || 'Unnamed applicant'}</h2>
                    <span style={{ fontSize: 12, color: theme.textLight }} title={new Date(v.created_at).toLocaleString()}>Submitted {timeAgo(v.created_at)}</span>
                  </div>
                  <Pill label={s.label} type={s.type} />
                </div>
                <dl style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 180px), 1fr))', gap: 10, margin: '0 0 12px' }}>
                  <Field label="Profession" value={v.profession} />
                  <Field label="Workplace" value={v.workplace} />
                  <Field label="Work address" value={v.work_address} />
                  <Field label="Years of experience" value={v.years_experience} />
                  <Field label="Phone" value={v.phone} />
                </dl>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-start' }}>
                  {canDo('credential_url') && <CredentialButton request={v} />}
                  {v.status === 'pending' && canDo('approve_verification') && <Button variant="primary" disabled={Boolean(pending)} onClick={() => setApproving(v)}>Approve</Button>}
                  {v.status === 'pending' && canDo('reject_verification') && <Button variant="danger" disabled={Boolean(pending)} onClick={() => reject(v)}>Reject</Button>}
                </div>
              </Card>
            )
          })}
        </div>
      )}
      {approving && <ApproveDialog key={approving.id} request={approving} onClose={() => setApproving(null)} />}
    </div>
  )
}

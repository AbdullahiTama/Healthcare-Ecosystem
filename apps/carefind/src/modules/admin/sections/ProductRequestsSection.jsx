// Product requests (Part E, item 15; docs/architecture/CareFind-Product-Requests.md): what shoppers asked for when a
// CareFind product search found nothing. Paged and filtered on the server (list_product_requests). Opening a request
// shows everything the shopper sent, contact links, and the photo through a link that expires in five minutes
// (product_request_photo_url, audited). An admin records progress with a status and a note (update_product_request,
// audited with before and after). Requests are kept: there is no delete, and the database refuses one.
import { useState } from 'react'
import { ExternalLink, Mail, MessageCircle, Phone } from 'lucide-react'
import { Button, DataTable, Empty, Modal, Pill, Select, Textarea } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { AdminFilterBar, AdminPageHeader, FilterPills, timeAgo, RefreshButton, DetailList, DetailRow, DetailHeading } from '../ui'
import { callAdminAuth } from '../adminApi'
import { useAdmin } from '../AdminContext.jsx'
import { useAdminMutation, useAdminQuery } from '../hooks/useAdminQuery.js'
import { useDebouncedValue } from '../hooks/useDebouncedValue.js'
import ServerPager from '../components/ServerPager.jsx'
import { STATUS_LABELS, referenceFor } from '../../../lib/productRequest.js'
import { telLink, whatsappLink } from '../../utils/marketplace.js'

const PAGE_SIZE = 25
const NOTE_MAX = 2000
const TONE = { new: 'amber', in_progress: 'blue', found: 'green', not_available: 'red', closed: 'gray' }
const STATUS_OPTIONS = Object.entries(STATUS_LABELS).map(([value, label]) => ({ value, label }))
const INVALIDATE = ['list_product_requests', 'get_dashboard_summary']

const statusPill = (status) => <Pill label={STATUS_LABELS[status] || status || 'Unknown'} type={TONE[status] || 'gray'} />
const fullDate = (iso) => (iso ? new Date(iso).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' }) : null)

function PhotoButton({ request }) {
  const [state, setState] = useState(null) // null | 'loading' | { error }
  if (!request.has_photo) return <span style={{ fontSize: 12.5, color: theme.textLight }}>No photo sent</span>

  async function open() {
    // Opened before the request so the browser treats it as the click's own window, not a blocked pop-up.
    const win = window.open('', '_blank')
    if (win) win.opener = null
    setState('loading')
    try {
      const { url } = await callAdminAuth('product_request_photo_url', { id: request.id })
      if (win) win.location.href = url
      else window.location.assign(url)
      setState(null)
    } catch (err) {
      if (win) win.close()
      setState({ error: err.message })
    }
  }

  return (
    <span style={{ display: 'inline-flex', flexDirection: 'column', gap: 4, alignItems: 'flex-end' }}>
      <Button variant="outline" leftIcon={<ExternalLink size={14} />} disabled={state === 'loading'} onClick={open}>
        {state === 'loading' ? 'Opening…' : 'Open photo'}
      </Button>
      {state?.error && <span role="alert" style={{ fontSize: 12, color: theme.danger }}>Could not open the photo: {state.error}</span>}
    </span>
  )
}

function ContactLinks({ request }) {
  const message = `Hello ${request.requester_name}, this is CareFind about your request for "${request.product_name}" (${referenceFor(request.id)}).`
  const tel = request.phone ? telLink(request.phone) : null
  const wa = request.phone ? whatsappLink(request.phone, message) : null
  const mail = request.email ? `mailto:${request.email}?subject=${encodeURIComponent(`Your CareFind request ${referenceFor(request.id)}`)}&body=${encodeURIComponent(message)}` : null
  if (!tel && !wa && !mail) return null
  const link = { display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 44, padding: '0 14px', borderRadius: theme.radius.sm, border: `1px solid ${theme.border}`, color: theme.navy, fontWeight: 700, fontSize: 13, textDecoration: 'none' }
  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
      {tel && <a href={tel} style={link}><Phone size={15} aria-hidden="true" />Call</a>}
      {wa && <a href={wa} target="_blank" rel="noopener noreferrer" style={link}><MessageCircle size={15} aria-hidden="true" />WhatsApp</a>}
      {mail && <a href={mail} style={link}><Mail size={15} aria-hidden="true" />Email</a>}
    </div>
  )
}

function RequestDialog({ request, onClose }) {
  const { canDo } = useAdmin()
  const { run, pending } = useAdminMutation()
  const [status, setStatus] = useState(request.status)
  const [note, setNote] = useState(request.admin_note || '')
  const canEdit = canDo('update_product_request')
  const changed = status !== request.status || note.trim() !== (request.admin_note || '')
  const tooLong = note.trim().length > NOTE_MAX

  async function save() {
    const result = await run('update_product_request', { id: request.id, status, note: note.trim() }, {
      success: 'Request updated.',
      invalidate: INVALIDATE,
    })
    if (result) onClose()
  }

  return (
    <Modal
      show
      onClose={onClose}
      wide
      title={request.product_name}
      footer={canEdit ? (
        <>
          <Button variant="ghost" onClick={onClose} style={{ flex: 1 }}>Close</Button>
          <Button variant="primary" disabled={!changed || tooLong || Boolean(pending)} onClick={save} style={{ flex: 1 }}>{pending ? 'Saving…' : 'Save'}</Button>
        </>
      ) : <Button variant="ghost" onClick={onClose} style={{ flex: 1 }}>Close</Button>}
    >
      <DetailHeading>Request</DetailHeading>
      <DetailList>
        <DetailRow label="Reference">{referenceFor(request.id)}</DetailRow>
        <DetailRow label="Status">{statusPill(request.status)}</DetailRow>
        <DetailRow label="Product">{request.product_name}</DetailRow>
        <DetailRow label="Details">{request.details && <span style={{ whiteSpace: 'pre-wrap', fontWeight: 400 }}>{request.details}</span>}</DetailRow>
        <DetailRow label="They searched for">{request.search_query}</DetailRow>
        <DetailRow label="Submitted">{fullDate(request.created_at)}</DetailRow>
        <DetailRow label="Photo">{canDo('product_request_photo_url') ? <PhotoButton request={request} /> : (request.has_photo ? 'Sent' : 'No photo sent')}</DetailRow>
      </DetailList>

      <DetailHeading>Contact</DetailHeading>
      <DetailList>
        <DetailRow label="Name">{request.requester_name}</DetailRow>
        <DetailRow label="Phone">{request.phone}</DetailRow>
        <DetailRow label="Email">{request.email}</DetailRow>
        <DetailRow label="Area">{request.location}</DetailRow>
        <DetailRow label="Account">{request.user_id ? 'Signed in when sending' : 'Sent as a guest'}</DetailRow>
      </DetailList>
      <ContactLinks request={request} />

      <DetailHeading>Follow-up</DetailHeading>
      {request.handled_at && (
        <p style={{ margin: '0 0 10px', fontSize: 12.5, color: theme.textLight }}>
          Last updated {fullDate(request.handled_at)}{request.handled_by_name ? ` by ${request.handled_by_name}` : ''}.
        </p>
      )}
      {canEdit ? (
        <div style={{ display: 'grid', gap: 10 }}>
          <Select label="Status" value={status} onChange={setStatus} options={STATUS_OPTIONS} placeholder="Choose a status" />
          <Textarea
            label="Note for the team"
            value={note}
            onChange={setNote}
            rows={4}
            maxLength={NOTE_MAX}
            error={tooLong ? `Keep the note under ${NOTE_MAX.toLocaleString()} characters.` : undefined}
            helperText="Who was contacted, which business has it, or why it was closed. The shopper does not see this."
          />
        </div>
      ) : (
        <DetailList><DetailRow label="Note">{request.admin_note}</DetailRow></DetailList>
      )}
    </Modal>
  )
}

export default function ProductRequestsSection() {
  const [status, setStatus] = useState('new')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [open, setOpen] = useState(null)
  const term = useDebouncedValue(search.trim())
  const params = { status, search: term || undefined, page, pageSize: PAGE_SIZE }
  const { data, isLoading, isFetching, error, refetch } = useAdminQuery('list_product_requests', params, { keepPrevious: true })
  const rows = data?.data || []
  const filtering = Boolean(term) || status !== 'all'
  const reset = (fn) => (v) => { fn(v); setPage(1) }

  const columns = [
    { key: 'product', label: 'Product', render: (r) => (
      <button type="button" onClick={() => setOpen(r)} style={{ background: 'none', border: 'none', padding: '10px 0', minHeight: 44, textAlign: 'left', cursor: 'pointer', color: theme.tealDeep, fontWeight: 700, fontSize: 13.5 }}>
        {r.product_name}
        <span style={{ display: 'block', fontWeight: 400, fontSize: 11.5, color: theme.textLight }}>{referenceFor(r.id)}{r.has_photo ? ' · Photo' : ''}</span>
      </button>
    ) },
    { key: 'requester', label: 'Requested by', render: (r) => (
      <span>{r.requester_name}<span style={{ display: 'block', fontSize: 11.5, color: theme.textLight }}>{r.phone || r.email}</span></span>
    ) },
    { key: 'location', label: 'Area', render: (r) => r.location || <span style={{ color: theme.textLight }}>Not given</span> },
    { key: 'status', label: 'Status', render: (r) => statusPill(r.status) },
    { key: 'created_at', label: 'Submitted', render: (r) => <span title={fullDate(r.created_at)}>{timeAgo(r.created_at)}</span> },
  ]

  return (
    <div>
      <AdminPageHeader title="Product requests" subtitle="Products shoppers asked for when a CareFind search found nothing. Requests are kept and cannot be deleted.">
        <RefreshButton busy={isFetching} onClick={() => refetch()} />
      </AdminPageHeader>
      <AdminFilterBar search={search} onSearch={reset(setSearch)} searchPlaceholder="Search product, name, phone or email" searchLabel="Search product requests">
        <FilterPills label="Request status" value={status} onChange={reset(setStatus)} options={[
          { value: 'new', label: `New${data?.newCount != null ? ` (${data.newCount})` : ''}` },
          ...STATUS_OPTIONS.filter((o) => o.value !== 'new'),
          { value: 'all', label: 'All' },
        ]} />
      </AdminFilterBar>
      <DataTable
        rows={rows}
        columns={columns}
        loading={isLoading}
        error={error ? `Product requests could not be loaded. ${error.message}` : null}
        onRetry={() => refetch()}
        empty={<Empty
          cause={status === 'new' && !term ? 'positive' : (filtering ? 'filtered' : 'none')}
          message={status === 'new' && !term ? 'No new product requests.' : (filtering ? 'No requests match these filters.' : 'No product requests yet.')}
        />}
      />
      {!error && <ServerPager page={page} pageSize={PAGE_SIZE} total={data?.count ?? null} shown={rows.length} busy={isFetching} onPageChange={setPage} />}
      {open && <RequestDialog key={open.id} request={open} onClose={() => setOpen(null)} />}
    </div>
  )
}

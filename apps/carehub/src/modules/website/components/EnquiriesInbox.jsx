// Website enquiries and appointment requests. Only website managers can read them (RLS on website_enquiries);
// status changes go through update_website_enquiry, which checks the same permission.
import { useCallback, useEffect, useState } from 'react'
import { Mail, Phone, CalendarDays } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Empty, ErrorState, Loading, Sel, Textarea, TealBtn, Pill } from '../../../components/ui'
import { ENQUIRY_KIND_LABELS, ENQUIRY_STATUSES, websiteErrorMessage } from '../services/websiteService'

const { gray600, gray500, border } = theme

export default function EnquiriesInbox({ repo, businessId, showToast }) {
  const [status, setStatus] = useState('')
  const [rows, setRows] = useState(null)
  const [error, setError] = useState('')
  const [open, setOpen] = useState(null)

  const load = useCallback(async () => {
    setError('')
    setRows(null)
    try {
      setRows(await repo.listEnquiries(businessId, { status }))
    } catch (e) {
      console.error('[website] enquiries load failed', e)
      setError(websiteErrorMessage(e))
    }
  }, [repo, businessId, status])
  useEffect(() => { load() }, [load])

  return (
    <section aria-labelledby='enquiries-heading'>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
        <div>
          <h2 id='enquiries-heading' style={{ margin: 0, fontSize: 16 }}>Enquiries and appointment requests</h2>
          <p style={{ margin: '4px 0 0', fontSize: 12, color: gray600 }}>Sent from your website. Reply by phone or email, then record what you did.</p>
        </div>
        <div style={{ minWidth: 180 }}>
          <Sel label='Status' value={status} onChange={setStatus} placeholder='All statuses' options={[{ value: '', label: 'All statuses' }, ...ENQUIRY_STATUSES]} />
        </div>
      </div>
      {error && <ErrorState message={error} onRetry={load} />}
      {!error && rows === null && <Loading text='Loading enquiries…' />}
      {!error && rows?.length === 0 && <Empty title='No enquiries yet' description={status ? 'Nothing with this status.' : 'Requests from your website will appear here.'} />}
      {!error && rows?.length > 0 && (
        <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 10 }}>
          {rows.map((r) => (
            <li key={r.id} style={{ border: `1px solid ${border}`, borderRadius: 12, padding: 14, background: r.status === 'new' ? '#f0fdf4' : 'white' }}>
              <button type='button' onClick={() => setOpen(open === r.id ? null : r.id)} aria-expanded={open === r.id}
                style={{ all: 'unset', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', gap: 10, width: '100%', flexWrap: 'wrap' }}>
                <span>
                  <strong>{r.name}</strong> · <span style={{ color: gray600 }}>{ENQUIRY_KIND_LABELS[r.kind] || r.kind}</span>
                  <span style={{ display: 'block', fontSize: 12, color: gray500 }}>{r.subject || r.message.slice(0, 80)}</span>
                </span>
                <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <Pill label={ENQUIRY_STATUSES.find((s) => s.value === r.status)?.label || r.status} type={r.status === 'new' ? 'green' : r.status === 'spam' ? 'red' : 'gray'} />
                  <span style={{ fontSize: 12, color: gray500 }}>{new Date(r.created_at).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' })}</span>
                </span>
              </button>
              {open === r.id && <EnquiryDetail row={r} repo={repo} showToast={showToast} onSaved={load} />}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function EnquiryDetail({ row, repo, showToast, onSaved }) {
  const [status, setStatus] = useState(row.status)
  const [note, setNote] = useState(row.response_note || '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const save = async () => {
    setSaving(true)
    setError('')
    try {
      await repo.updateEnquiry(row.id, status, note)
      showToast?.('Enquiry updated', { type: 'success' })
      onSaved()
    } catch (e) {
      setError(websiteErrorMessage(e))
    } finally {
      setSaving(false)
    }
  }
  return (
    <div style={{ marginTop: 12, display: 'grid', gap: 10 }}>
      <p style={{ margin: 0, whiteSpace: 'pre-wrap', lineHeight: 1.5 }}>{row.message}</p>
      <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 13 }}>
        {row.email && <a href={`mailto:${row.email}`} style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}><Mail size={14} aria-hidden /> {row.email}</a>}
        {row.phone && <a href={`tel:${row.phone.replace(/[^\d+]/g, '')}`} style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}><Phone size={14} aria-hidden /> {row.phone}</a>}
        {row.preferred_date && <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}><CalendarDays size={14} aria-hidden /> Prefers {row.preferred_date}{row.preferred_time ? ` · ${row.preferred_time}` : ''}</span>}
      </div>
      <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
        <Sel id={`enquiry-status-${row.id}`} label='Status' value={status} onChange={setStatus} options={ENQUIRY_STATUSES} />
      </div>
      <Textarea id={`enquiry-note-${row.id}`} label='Internal note' value={note} onChange={setNote} rows={2} maxLength={2000} helperText='Seen only by your team.' />
      {error && <p role='alert' style={{ margin: 0, color: theme.danger, fontSize: 13 }}>{error}</p>}
      <div><TealBtn type='button' onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save'}</TealBtn></div>
    </div>
  )
}

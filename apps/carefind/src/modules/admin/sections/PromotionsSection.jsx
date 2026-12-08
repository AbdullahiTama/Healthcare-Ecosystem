// Promotional banners and how long they run (1 to 90 days). The image is uploaded first and nothing is saved if that
// fails. A link must be a full web address; the server refuses anything else.
import { useState } from 'react'
import { ExternalLink, RefreshCw } from 'lucide-react'
import { Button, Card, DataTable, Empty, Input, Pill, Select } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { AdminPageHeader, SR_ONLY, timeAgo } from '../ui'
import { useAdmin } from '../AdminContext.jsx'
import { useAdminMutation, useAdminQuery } from '../hooks/useAdminQuery.js'
import { uploadMedia } from '../lib/adminUpload.js'
import MediaPicker from '../components/MediaPicker.jsx'

const INVALIDATE = ['list_promotions']
const DURATIONS = [1, 3, 7, 14, 30, 60, 90].map((d) => ({ value: String(d), label: d === 1 ? '1 day' : `${d} days` }))

export function validLink(value) {
  if (!value) return true
  try { return ['https:', 'http:'].includes(new URL(value).protocol) } catch { return false }
}

function PromotionForm() {
  const { notify } = useAdmin()
  const { run } = useAdminMutation()
  const [title, setTitle] = useState('')
  const [link, setLink] = useState('')
  const [days, setDays] = useState('7')
  const [file, setFile] = useState(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const linkOk = validLink(link.trim())
  const canSave = title.trim() && linkOk && days && !saving

  async function save(e) {
    e.preventDefault()
    if (!canSave) return
    setSaving(true)
    setError('')
    try {
      const imageUrl = file ? await uploadMedia('promo-images', file, 'image', 'promo') : null
      const result = await run('create_promotion', { title: title.trim(), linkUrl: link.trim() || null, imageUrl, days: Number(days) }, { invalidate: INVALIDATE })
      if (result) {
        notify(`Promotion created. It runs for ${days} day${days === '1' ? '' : 's'}.`, 'success')
        setTitle(''); setLink(''); setDays('7'); setFile(null)
      }
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card style={{ padding: 18, marginBottom: 18 }}>
      <form onSubmit={save} aria-labelledby="promo-form-title" style={{ display: 'grid', gap: 12 }}>
        <h2 id="promo-form-title" style={{ margin: 0, fontSize: 15, fontWeight: 800, color: theme.textDark }}>New promotion</h2>
        <Input label="Title" value={title} onChange={setTitle} required maxLength={140} />
        <Input label="Link (optional)" type="url" value={link} onChange={setLink} placeholder="https://" error={linkOk ? undefined : 'Enter a full web address starting with https://'} />
        <Select label="Runs for" value={days} onChange={setDays} options={DURATIONS} placeholder="Choose how long" />
        <MediaPicker label="Banner image" kind="image" file={file} onChange={setFile} />
        {error && <p role="alert" style={{ margin: 0, fontSize: 12.5, color: theme.danger }}>{error}</p>}
        <div><Button type="submit" variant="primary" disabled={!canSave} loading={saving}>{saving ? 'Saving…' : 'Create promotion'}</Button></div>
      </form>
    </Card>
  )
}

export default function PromotionsSection() {
  const { canDo, confirm } = useAdmin()
  const { run, pending } = useAdminMutation()
  const { data, isLoading, isFetching, error, refetch } = useAdminQuery('list_promotions')
  const rows = data?.data || []
  const now = Date.now()

  async function remove(p) {
    const ok = await confirm({ title: `Delete “${p.title}”?`, consequence: 'The promotion is removed from the app straight away. This cannot be undone.', confirmLabel: 'Delete promotion' })
    if (ok) await run('delete_promotion', { id: p.id }, { success: 'Promotion deleted.', invalidate: INVALIDATE })
  }

  const columns = [
    { key: 'title', label: 'Promotion', sortable: true, render: (p) => (
      <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
        {p.image_url ? <img src={p.image_url} alt="" width={56} height={36} style={{ objectFit: 'cover', borderRadius: 6, flexShrink: 0 }} /> : null}
        <strong style={{ overflowWrap: 'anywhere' }}>{p.title}</strong>
      </span>
    ) },
    { key: 'link', label: 'Link', render: (p) => (p.link_url
      ? <a href={p.link_url} target="_blank" rel="noopener noreferrer" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: theme.tealDeep, overflowWrap: 'anywhere', minHeight: 44 }}>{p.link_url.replace(/^https?:\/\//, '').slice(0, 40)} <ExternalLink size={12} aria-hidden="true" /><span style={SR_ONLY}>(opens in a new tab)</span></a>
      : <span style={{ color: theme.textLight }}>No link</span>) },
    { key: 'status', label: 'Status', render: (p) => (p.expires_at && new Date(p.expires_at).getTime() > now ? <Pill label="Running" type="green" /> : <Pill label="Ended" type="gray" />) },
    { key: 'expires_at', label: 'Ends', sortable: true, render: (p) => (p.expires_at ? new Date(p.expires_at).toLocaleDateString() : 'Not set') },
    { key: 'created_at', label: 'Created', sortable: true, render: (p) => timeAgo(p.created_at) },
  ]

  return (
    <div>
      <AdminPageHeader title="Promotions" subtitle="Promotional banners and their run dates.">
        <Button variant="ghost" leftIcon={<RefreshCw size={14} />} disabled={isFetching} onClick={() => refetch()}>{isFetching ? 'Refreshing…' : 'Refresh'}</Button>
      </AdminPageHeader>
      {canDo('create_promotion') && <PromotionForm />}
      <DataTable
        rows={rows}
        columns={columns}
        loading={isLoading}
        error={error ? `Promotions could not be loaded. ${error.message}` : null}
        onRetry={() => refetch()}
        pageSize={25}
        actions={canDo('delete_promotion') ? (p) => <Button variant="danger" disabled={Boolean(pending)} onClick={() => remove(p)}>Delete</Button> : undefined}
        empty={<Empty message="No promotions yet." />}
      />
    </div>
  )
}

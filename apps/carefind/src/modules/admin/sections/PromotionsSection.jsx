// Promotional banners: scheduled, running and ended, newest first. New and edited promotions open in a drawer with a
// preview (components/PromotionEditor.jsx). The banner is uploaded first and nothing is saved if that fails; links
// must be full web addresses (lib/contentRules.js linkProblem, enforced again by the server).
import { useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { Button, DataTable, Empty, Pill } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { AdminPageHeader, FilterPills, SR_ONLY, timeAgo, RefreshButton } from '../ui'
import { useAdmin } from '../AdminContext.jsx'
import { useAdminMutation, useAdminQuery } from '../hooks/useAdminQuery.js'
import { promotionStatus } from '../lib/contentRules.js'
import { formatDateTime } from '../lib/localTime.js'
import PromotionEditor from '../components/PromotionEditor.jsx'

const INVALIDATE = ['list_promotions']
const STATUS_PILL = { active: 'green', scheduled: 'blue', expired: 'gray' }
const FILTERS = [
  { value: 'all', label: 'All' }, { value: 'active', label: 'Running' },
  { value: 'scheduled', label: 'Scheduled' }, { value: 'expired', label: 'Ended' },
]

export default function PromotionsSection() {
  const { canDo, confirm } = useAdmin()
  const { run, pending } = useAdminMutation()
  const { data, isLoading, isFetching, error, refetch } = useAdminQuery('list_promotions')
  const [filter, setFilter] = useState('all')
  const [editor, setEditor] = useState(null) // null | { promotion } (null promotion = new)
  const all = data?.data || []
  const scheduling = data?.scheduling === true
  const rows = filter === 'all' ? all : all.filter((p) => promotionStatus(p).key === filter)

  async function remove(p) {
    const ok = await confirm({ title: `Delete “${p.title}”?`, consequence: 'The promotion is removed from the app straight away. This cannot be undone. To stop it but keep the record, edit it and set the end to now.', confirmLabel: 'Delete promotion' })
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
    { key: 'status', label: 'Status', render: (p) => { const s = promotionStatus(p); return <Pill label={s.label} type={STATUS_PILL[s.key]} /> } },
    ...(scheduling ? [{ key: 'starts_at', label: 'Starts', sortable: true, render: (p) => (p.starts_at ? formatDateTime(p.starts_at) : 'On creation') }] : []),
    { key: 'expires_at', label: 'Ends', sortable: true, render: (p) => (p.expires_at ? formatDateTime(p.expires_at) : 'No end date') },
    { key: 'created_at', label: 'Created', sortable: true, render: (p) => timeAgo(p.created_at) },
  ]

  const rowActions = (p) => (
    <span style={{ display: 'inline-flex', gap: 8, flexWrap: 'wrap' }}>
      {canDo('update_promotion') && <Button variant="secondary" size="sm" onClick={() => setEditor({ promotion: p })} aria-label={`Edit ${p.title}`}>Edit</Button>}
      {canDo('delete_promotion') && <Button variant="danger" size="sm" disabled={Boolean(pending)} onClick={() => remove(p)} aria-label={`Delete ${p.title}`}>Delete</Button>}
    </span>
  )

  return (
    <div>
      <AdminPageHeader title="Promotions" subtitle="Promotional banners: when they start, when they end and where they link.">
        <RefreshButton busy={isFetching} onClick={() => refetch()} />
        {canDo('create_promotion') && <Button variant="primary" onClick={() => setEditor({ promotion: null })}>New promotion</Button>}
      </AdminPageHeader>
      <div style={{ marginBottom: 12 }}><FilterPills label="Show" options={scheduling ? FILTERS : FILTERS.filter((f) => f.value !== 'scheduled')} value={filter} onChange={setFilter} /></div>
      <DataTable
        rows={rows}
        columns={columns}
        loading={isLoading}
        error={error ? `Promotions could not be loaded. ${error.message}` : null}
        onRetry={() => refetch()}
        pageSize={25}
        actions={canDo('update_promotion') || canDo('delete_promotion') ? rowActions : undefined}
        empty={<Empty message={filter === 'all' ? 'No promotions yet.' : 'No promotions match this filter.'} />}
      />
      {editor && <PromotionEditor key={editor.promotion?.id || 'new'} promotion={editor.promotion} scheduling={scheduling} show onClose={() => setEditor(null)} />}
    </div>
  )
}

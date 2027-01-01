import { DataTable } from '../../../components/ui'
import { Muted } from '../../hr/components/common'
import { PURPOSES, formatKobo, formatWhen } from '../services/labels'
import { CampaignStatus } from './shared'

const n = (v) => Number(v || 0).toLocaleString()

const preview = (body) => (body.length > 70 ? `${body.slice(0, 70).trimEnd()}…` : body)

export default function CampaignTable({ rows, tz, onOpen, empty, actions }) {
  const columns = [
    { key: 'title', label: 'Message', render: (r) => <span><button type='button' onClick={(e) => { e.stopPropagation(); onOpen(r.id) }} style={{ background: 'none', border: 0, padding: 0, font: 'inherit', fontWeight: 700, color: 'inherit', textAlign: 'left', textDecoration: 'underline', cursor: 'pointer' }}>{r.title}</button><br /><Muted>{r.body ? preview(r.body) : PURPOSES[r.purpose]?.label}</Muted></span> },
    { key: 'status', label: 'Status', render: (r) => <CampaignStatus c={r} /> },
    { key: 'recipients', label: 'Recipients', render: (r) => (r.status === 'draft' ? 'Not set' : n(r.recipients)) },
    { key: 'delivered', label: 'Delivered', render: (r) => (r.accepted ? `${n(r.delivered)} of ${n(r.accepted)} sent` : 'None yet') },
    { key: 'charged_kobo', label: 'Cost', render: (r) => (r.status === 'draft' ? 'Not set' : ['scheduled', 'queued', 'paused'].includes(r.status) && !r.accepted ? `${formatKobo(r.estimated_kobo)} expected` : formatKobo(r.charged_kobo - r.refunded_kobo)) },
    { key: 'when', label: 'Date', render: (r) => (r.status === 'scheduled' ? `Set for ${formatWhen(r.scheduled_at, tz)}` : formatWhen(r.started_at || r.created_at, tz)) },
  ]
  return <DataTable rows={rows} columns={columns} onRowClick={(r) => onOpen(r.id)} actions={actions} empty={empty} />
}

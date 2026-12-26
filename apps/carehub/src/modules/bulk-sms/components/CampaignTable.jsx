import { DataTable } from '../../../components/ui'
import { StatusPill, Muted } from '../../hr/components/common'
import { CAMPAIGN_STATUS, PURPOSES, formatKobo, formatWhen } from '../services/labels'

const n = (v) => Number(v || 0).toLocaleString()

export default function CampaignTable({ rows, tz, onOpen, empty }) {
  const columns = [
    { key: 'title', label: 'Campaign', render: (r) => <span><button type='button' onClick={(e) => { e.stopPropagation(); onOpen(r.id) }} style={{ background: 'none', border: 0, padding: 0, font: 'inherit', fontWeight: 700, color: 'inherit', textAlign: 'left', textDecoration: 'underline', cursor: 'pointer' }}>{r.title}</button><br /><Muted>{PURPOSES[r.purpose]?.label}{r.sender ? ` from ${r.sender}` : ''}</Muted></span> },
    { key: 'status', label: 'Status', render: (r) => <StatusPill map={CAMPAIGN_STATUS} value={r.status} /> },
    { key: 'recipients', label: 'Recipients', render: (r) => (r.status === 'draft' ? 'Not set' : n(r.recipients)) },
    { key: 'delivered', label: 'Delivered', render: (r) => (r.accepted ? `${n(r.delivered)} of ${n(r.accepted)} accepted` : 'None yet') },
    { key: 'charged_kobo', label: 'Cost', render: (r) => (r.status === 'draft' ? 'Not set' : formatKobo(r.charged_kobo - r.refunded_kobo)) },
    { key: 'when', label: 'When', render: (r) => (r.status === 'scheduled' ? `Set for ${formatWhen(r.scheduled_at, tz)}` : formatWhen(r.started_at || r.created_at, tz)) },
  ]
  return <DataTable rows={rows} columns={columns} onRowClick={(r) => onOpen(r.id)} empty={empty} />
}

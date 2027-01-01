import { useEffect, useState } from 'react'
import { Empty, GhostBtn, Input, Select } from '../../../components/ui'
import { Section, useResource } from '../../hr/components/common'
import { CAMPAIGN_STATUS, canEditCampaign, canSendNow, zonedToUtc } from '../services/labels'
import CampaignTable from './CampaignTable'
import { Pages, Row, View } from './shared'

const LIMIT = 20
const EMPTY = { search: '', status: '', from: '', to: '' }
const dayAfter = (d) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
// Dates are whole days in the business's time zone.
export const toFilters = (f, tz) => ({ ...f, from: f.from ? zonedToUtc(`${f.from}T00:00`, tz) : '', to: f.to ? zonedToUtc(`${dayAfter(f.to)}T00:00`, tz) : '' })

export default function HistoryPanel({ businessId, repo, tz, options, onOpen, onReuse, caps, onTab }) {
  const [f, setF] = useState(EMPTY)
  const [query, setQuery] = useState(EMPTY)
  const [offset, setOffset] = useState(0)
  useEffect(() => { const t = setTimeout(() => { setQuery(f); setOffset(0) }, 300); return () => clearTimeout(t) }, [f])
  const res = useResource(() => repo.campaigns(businessId, toFilters(query, tz), LIMIT, offset), [businessId, repo, query, offset, tz])
  const active = res.data?.rows.some((r) => ['queued', 'sending'].includes(r.status))
  const { reload } = res
  useEffect(() => { if (!active) return undefined; const t = setInterval(reload, 15_000); return () => clearInterval(t) }, [active, reload])
  const set = (k) => (v) => setF((s) => ({ ...s, [k]: v }))
  const canSend = caps.send && canSendNow(options.data)
  const filtered = Object.values(query).some(Boolean)
  return (
    <Section title='Message history' actions={<><GhostBtn onClick={() => onTab('reports')}>Reports</GhostBtn><GhostBtn onClick={reload}>Refresh</GhostBtn></>}>
      <Row style={{ marginBottom: 12 }}>
        <Input label='Name' type='search' value={f.search} onChange={set('search')} style={{ flex: '2 1 200px' }} />
        <Select label='Status' value={f.status} onChange={set('status')} placeholder='Any' options={Object.entries(CAMPAIGN_STATUS).map(([value, [label]]) => ({ value, label }))} style={{ flex: '1 1 150px' }} />
        <Input label='From' type='date' value={f.from} onChange={set('from')} style={{ flex: '1 1 140px' }} />
        <Input label='To' type='date' value={f.to} onChange={set('to')} style={{ flex: '1 1 140px' }} />
        {filtered && <GhostBtn onClick={() => setF(EMPTY)}>Clear</GhostBtn>}
      </Row>
      <View resource={res} loadingText='Loading messages…'>
        {(d) => (
          <>
            <CampaignTable rows={d.rows} tz={tz} onOpen={onOpen} actions={canSend ? (r) => (canEditCampaign(r, caps) && r.status !== 'draft' ? <GhostBtn aria-label={`Use ${r.title} again`} onClick={(e) => { e?.stopPropagation?.(); onReuse(r) }}>Use again</GhostBtn> : null) : undefined} empty={filtered ? <Empty cause='filter' title='No messages match' description='Change or clear the filters.' /> : <Empty title='No messages yet' description='Drafts, scheduled and sent messages appear here.' action={canSend ? 'Send New SMS' : undefined} onAction={() => onTab('compose')} />} />
            <Pages label='Messages' offset={offset} limit={LIMIT} total={d.total} onChange={setOffset} />
          </>
        )}
      </View>
    </Section>
  )
}

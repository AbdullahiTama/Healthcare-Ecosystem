// A page of people from the database, with whether each can receive this kind of message and why not. Used to browse and tick
// people (picked/onPick) and to take people out of a campaign's audience (onRemove).
import { useEffect, useState } from 'react'
import { Empty, DataTable, GhostBtn, Input } from '../../../components/ui'
import { Muted, StatusPill, useResource } from '../../hr/components/common'
import { ELIGIBILITY } from '../services/labels'
import { formatAppointmentDate, formatAppointmentTime } from '../services/compose'
import { Pages, Row, View } from './shared'

const LIMIT = 50
// The same order the database uses to leave someone out (exclude_ids).
export const personId = (r) => r.client_id || r.contact_id || r.appointment_id

export function Counts({ counts }) {
  const left = [['no_consent', 'without permission'], ['suppressed', 'opted out'], ['duplicate', 'repeated numbers'], ['invalid_phone', 'invalid numbers'], ['missing_phone', 'without a number']].filter(([k]) => counts[k]).map(([k, t]) => `${counts[k].toLocaleString()} ${t}`)
  return (
    <p role='status' style={{ margin: '10px 0', fontSize: 13 }}>
      <strong>{counts.eligible.toLocaleString()} can receive it.</strong>{' '}{counts.matched.toLocaleString()} matched{left.length ? `, left out: ${left.join(', ')}` : ''}.
    </p>
  )
}

export default function Audience({ businessId, repo, segment, purpose, picked, onPick, onRemove, onLoaded, version = 0, folded = false, hideCounts = false }) {
  const [text, setText] = useState('')
  const [search, setSearch] = useState('')
  const [offset, setOffset] = useState(0)
  const key = JSON.stringify(segment)
  useEffect(() => { setOffset(0) }, [key, purpose])
  useEffect(() => { const t = setTimeout(() => { setSearch(text.trim()); setOffset(0) }, 300); return () => clearTimeout(t) }, [text])
  const res = useResource(async () => {
    const d = await repo.audience(businessId, segment, purpose, search || null, LIMIT, offset)
    onLoaded?.(d)
    return d
  }, [businessId, repo, key, purpose, search, offset, version])

  const canPick = (r) => !!(r.client_id || r.contact_id)
  const columns = [
    onPick && { key: 'pick', label: 'Choose', render: (r) => canPick(r) && <input type='checkbox' aria-label={`Choose ${r.full_name || r.phone_raw || 'this person'}`} checked={picked.has(personId(r))} onChange={() => onPick([r], !picked.has(personId(r)))} style={{ width: 18, height: 18 }} /> },
    { key: 'full_name', label: 'Name', render: (r) => r.full_name || <Muted>No name</Muted> },
    { key: 'phone', label: 'Phone', render: (r) => <span>{r.phone || r.phone_raw || 'None'}{r.phone && r.phone_raw && r.phone !== r.phone_raw && <><br /><Muted>Saved as {r.phone_raw}</Muted></>}</span> },
    /appointments/.test(segment.type) && { key: 'appointment_date', label: 'Appointment', render: (r) => `${formatAppointmentDate(r.appointment_date)} ${formatAppointmentTime(r.appointment_time)}` },
    { key: 'status', label: 'Can receive', render: (r) => <StatusPill map={ELIGIBILITY} value={r.status} /> },
  ].filter(Boolean)
  const list = (
    <>
      <Row><Input label='Search by name or phone' type='search' value={text} onChange={setText} style={{ flex: '1 1 240px', maxWidth: 360 }} />
        {onPick && res.data?.rows.length > 0 && <GhostBtn onClick={() => { const rows = res.data.rows.filter(canPick); onPick(rows, !rows.every((r) => picked.has(personId(r)))) }}>{res.data.rows.filter(canPick).every((r) => picked.has(personId(r))) ? 'Clear this page' : 'Choose this page'}</GhostBtn>}
      </Row>
      <View resource={res} loadingText='Loading people…'>
        {(d) => (
          <div aria-busy={res.refreshing || undefined}>
            {!folded && !hideCounts && <Counts counts={d.counts} />}
            <DataTable rows={d.rows} columns={columns} actions={onRemove ? (r) => <GhostBtn aria-label={`Remove ${r.full_name || r.phone_raw}`} onClick={() => onRemove(r)}>Remove</GhostBtn> : undefined}
              empty={<Empty cause={search ? 'filter' : 'none'} title={search ? 'Nobody matches your search' : 'Nobody here yet'} description={search ? 'Try another name or number.' : 'Choose another group of people, or add customers first.'} />} />
            <Pages label='People' offset={offset} limit={LIMIT} total={d.found} onChange={setOffset} />
          </div>
        )}
      </View>
    </>
  )
  if (!folded) return <div>{list}</div>
  return (
    <div>
      {res.data && <Counts counts={res.data.counts} />}
      <details open={res.status === 'error' || undefined}>
        <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 700, marginBottom: 10 }}>See these people, or leave someone out</summary>
        {list}
      </details>
    </div>
  )
}

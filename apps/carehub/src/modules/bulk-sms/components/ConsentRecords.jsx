// Who agreed to what, when, how, and the exact words in use when it was recorded. Records are only ever added (carehub_20270439).
import { useState } from 'react'
import { DataTable, Empty, Input, Pill, TealBtn } from '../../../components/ui'
import { Section, useResource } from '../../hr/components/common'
import { CONSENT_METHODS, CONSENT_PURPOSES, formatWhen } from '../services/labels'
import { Pages, Row, View } from './shared'

const LIMIT = 25
const METHODS = { ...CONSENT_METHODS, import_evidence: 'Imported with evidence', opt_out_link: 'Opt-out page', staff_request: 'Told a staff member' }
const NO_WORDING = { none_set: 'No wording was saved when this was recorded', not_applicable: 'Not needed to stop messages', unavailable: 'Not kept: recorded before CareHub stored wording' }

export function RecordedWording({ r }) {
  if (r.wording_status !== 'linked') return <span>{NO_WORDING[r.wording_status] || 'Not known'}{r.wording_status === 'unavailable' && r.wording_version && r.wording_version !== 'import' ? ` (it was filed as version ${r.wording_version})` : ''}</span>
  return (
    <details>
      <summary style={{ cursor: 'pointer' }}>Version {r.wording_version}{r.before_wording ? ', saved after the person agreed' : ''}</summary>
      <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: '6px 0 0' }}>{r.wording}</p>
      {r.before_wording && <p style={{ margin: '6px 0 0' }}>The person agreed on {r.obtained_on}, before these words were saved here. Keep the original form: it shows what they were asked.</p>}
    </details>
  )
}

export default function ConsentRecords({ businessId, repo, tz, version }) {
  const [text, setText] = useState('')
  const [search, setSearch] = useState('')
  const [offset, setOffset] = useState(0)
  const res = useResource(() => repo.consentRecords(businessId, search, LIMIT, offset), [businessId, repo, search, offset, version])
  return (
    <Section title='Permission records' description='Every permission and withdrawal, newest first. A record is never changed or removed; a new one is added instead.'>
      <form onSubmit={(e) => { e.preventDefault(); setOffset(0); setSearch(text.trim()) }}><Row style={{ marginBottom: 12 }}><Input label='Name or phone number' type='search' value={text} onChange={setText} style={{ flex: '1 1 220px', maxWidth: 340 }} /><TealBtn type='submit'>Find records</TealBtn></Row></form>
      <View resource={res} loadingText='Loading permission records…' unavailableText='The database update for permission records has not been applied to this environment yet.'>
        {(d) => (
          <>
            <DataTable pageSize={LIMIT} rows={d.rows} empty={<Empty title={search ? 'No records match' : 'No permission recorded yet'} description={search ? 'Try another name or number.' : 'Choose people above, then Record permission.'} />} columns={[
              { key: 'name', label: 'Person', render: (r) => <span>{r.name || 'Name not on file'}<br />{r.phone}</span> }, { key: 'status', label: 'Answer', render: (r) => <Pill label={r.status === 'granted' ? 'Agreed' : 'Stopped'} type={r.status === 'granted' ? 'green' : 'red'} /> }, { key: 'purpose', label: 'Messages', render: (r) => CONSENT_PURPOSES[r.purpose] || r.purpose },
              { key: 'method', label: 'How', render: (r) => <span>{METHODS[r.method] || r.method}<br />{r.source}</span> }, { key: 'obtained_on', label: 'Date given' }, { key: 'recorded_at', label: 'Recorded', render: (r) => <span>{formatWhen(r.recorded_at, tz)}<br />{r.recorded_by}</span> }, { key: 'wording', label: 'Wording in use when recorded', render: (r) => <RecordedWording r={r} /> },
            ]} />
            <Pages label='Permission record pages' offset={offset} limit={LIMIT} total={d.total} onChange={setOffset} />
          </>
        )}
      </View>
    </Section>
  )
}

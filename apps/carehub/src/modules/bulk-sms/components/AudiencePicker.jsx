// Step 1 of a new SMS: who gets it. The everyday choices are listed; reminders and narrower audiences are one click away. The choice also
// settles what kind of message it is, so nobody has to know about routes.
import { GhostBtn } from '../../../components/ui'
import { SEGMENTS } from '../services/labels'
import SegmentFields, { newSegment } from './SegmentFields'

const EVERYDAY = [['all', 'All customers'], ['selected', 'Choose customers'], ['group', 'A customer group'], ['imported', 'Uploaded contacts']]
const MORE = ['inactive', 'upcoming_appointments', 'missed_appointments', 'outstanding_balance', 'refill_due']
const list = { display: 'grid', gap: 10, fontSize: 13.5 }

export default function AudiencePicker({ segment, onChange, overview, caps, onUpload }) {
  const more = MORE.filter((t) => (t !== 'refill_due' || caps.health) && (t !== 'outstanding_balance' || caps.balances))
  const radio = (type, label) => <label key={type}><input type='radio' name='sms-audience' checked={segment.type === type} onChange={() => onChange(newSegment(type))} /> {label}</label>
  return (
    <>
      <fieldset style={{ border: 0, padding: 0, margin: 0, ...list }}>
        <legend style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>Send to</legend>
        {EVERYDAY.map(([type, label]) => radio(type, label))}
        <details open={MORE.includes(segment.type) || undefined}>
          <summary style={{ cursor: 'pointer', fontWeight: 700 }}>Reminders and other audiences</summary>
          <div style={{ ...list, margin: '10px 0 0 4px' }}>{more.map((t) => radio(t, SEGMENTS[t].label))}</div>
        </details>
      </fieldset>
      {(segment.type === 'group' || segment.type === 'imported' || SEGMENTS[segment.type]?.days) && <div style={{ marginTop: 12 }}><SegmentFields value={segment} onChange={onChange} overview={overview} /></div>}
      {caps.contacts && ['selected', 'imported'].includes(segment.type) && <p style={{ margin: '12px 0 0' }}><GhostBtn onClick={onUpload}>Upload an Excel or CSV list</GhostBtn></p>}
    </>
  )
}

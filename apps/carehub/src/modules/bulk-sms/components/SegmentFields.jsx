import { Input, Select } from '../../../components/ui'
import { Grid } from '../../hr/components/common'
import { SEGMENTS, formatWhen } from '../services/labels'

export const newSegment = (type) => ({ type, ...(SEGMENTS[type]?.days ? { days: SEGMENTS[type].defaultDays } : {}) })
// Enough to ask the database about: a group must be chosen, a number of days must be a number.
export const segmentReady = (s) => !!s?.type && (s.type !== 'group' || !!s.group_id) && (!SEGMENTS[s.type]?.days || (Number.isInteger(s.days) && s.days >= 0))

export default function SegmentFields({ types, value, onChange, overview, label = 'Who' }) {
  const meta = SEGMENTS[value?.type]
  return (
    <Grid>
      {types && <Select label={label} required value={value?.type} onChange={(t) => t && onChange(newSegment(t))} options={types.map((t) => ({ value: t, label: SEGMENTS[t].label }))} />}
      {value?.type === 'group' && <Select label='Customer group' required value={value.group_id} onChange={(group_id) => onChange({ ...value, group_id })} placeholder='Choose a group' options={(overview?.groups || []).map((g) => ({ value: g.id, label: `${g.name} (${g.members})` }))} helperText={overview?.groups.length === 0 ? 'Create groups in Contacts.' : undefined} />}
      {value?.type === 'imported' && <Select label='Upload' value={value.import_id} onChange={(import_id) => onChange({ ...value, import_id: import_id || undefined })} placeholder='Every upload' options={(overview?.imports || []).map((i) => ({ value: i.id, label: `${i.file_name}, ${formatWhen(i.created_at)}` }))} />}
      {meta?.days && <Input label={meta.days} type='number' min={0} value={value.days === 0 ? '0' : value.days} onChange={(d) => onChange({ ...value, days: /^\d{1,4}$/.test(d) ? Number(d) : '' })} />}
    </Grid>
  )
}

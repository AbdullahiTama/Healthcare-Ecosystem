// Recording that everyone in an audience already agreed, for a business that holds the proof (forms, a register). The database records it
// only for people with no answer on file, and never for anyone who ever withdrew (sms_record_consent_for).
import { useState } from 'react'
import { Input, Select } from '../../../components/ui'
import { FormDialog } from '../../hr/components/common'
import { todayIn } from '../../hr/services/hrService'
import { CONSENT_FOR, CONSENT_METHODS, CONSENT_PURPOSES } from '../services/labels'
import { Notice, WordingNotice } from './shared'

export default function PermissionDialog({ businessId, repo, segment, purpose, count, settings, tz, onClose, onDone }) {
  const [f, setF] = useState({})
  const set = (k) => (v) => setF((s) => ({ ...s, [k]: v }))
  return (
    <FormDialog show title={`Record permission for ${count.toLocaleString()} ${count === 1 ? 'person' : 'people'}`} submitLabel='Record permission' onClose={onClose} onSubmit={async () => {
      if (!f.method) throw new Error('Say how these people told you.')
      if ((f.source || '').trim().length < 10) throw new Error('Say where the records are kept (at least 10 characters).')
      if (!f.declared) throw new Error('Confirm that each of these people agreed.')
      onDone(await repo.recordConsentFor(businessId, { segment, purpose, method: f.method, source: f.source, obtainedOn: f.date || todayIn(tz) }))
    }}>
      <Notice>Only for people who really agreed to receive {CONSENT_PURPOSES[CONSENT_FOR[purpose]].toLowerCase()} by SMS. A purchase or a phone number on file is not permission. Anyone who opted out or withdrew before is left out.</Notice>
      <WordingNotice settings={settings} />
      <div style={{ display: 'grid', gap: 12 }}>
        <Select label='How they told you' required value={f.method} onChange={set('method')} options={Object.entries(CONSENT_METHODS).map(([value, label]) => ({ value, label }))} />
        <Input label='Where are the records kept?' required value={f.source} onChange={set('source')} placeholder='Registration forms, front desk file' maxLength={300} />
        <Input label='When' type='date' value={f.date} onChange={set('date')} helperText='Leave empty for today.' />
        <label style={{ display: 'flex', gap: 8, fontSize: 13, lineHeight: 1.5 }}><input type='checkbox' checked={!!f.declared} onChange={(e) => set('declared')(e.target.checked)} style={{ marginTop: 3 }} /> <span>Each of these people agreed, and my business can show the record if asked. My name is kept with it.</span></label>
      </div>
    </FormDialog>
  )
}

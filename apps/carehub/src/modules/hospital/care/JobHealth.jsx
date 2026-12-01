import { useState } from 'react'
import { theme } from '../../../styles/theme'
import { Card, GhostBtn, Pill, Loading, ErrorState } from '../../../components/ui'
import { jobHealth, COMM_STATUS_LABEL } from '../services/continuity'
import { hospitalErrorMessage } from '../services'
import { shortTime } from '../services/radiology'
import { useLoad, sectionTitle, muted } from '../nursing/shared'

// The reminders job (hospital_continuity_tick) as reception and administrators see it: whether it is scheduled and
// running, recent failures, this hospital's messages by status and overdue tasks. Administrators can run it now.

export default function JobHealth({ businessId, repository, canConfigure }) {
  const load = useLoad(() => repository.continuityHealth(businessId), businessId, { label: 'Reminders job', enabled: !!businessId })
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const h = load.data
  const v = jobHealth(h)
  async function runNow() {
    setBusy(true)
    setNote('')
    try {
      const r = await repository.runContinuity(businessId)
      setNote(r?.status === 'ok' ? 'Run finished.' : r?.status === 'skipped' ? 'A run was already in progress.' : 'Run finished with problems: see below.')
      load.reload()
    } catch (e) {
      console.error('[Reminders job] run failed', e)
      setNote(hospitalErrorMessage(e, 'Could not run the job. Try again.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card style={{ padding: '14px 16px' }} aria-label='Reminders and notifications job'>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <h2 style={{ ...sectionTitle, margin: 0 }}>Reminders and notifications</h2>
        {canConfigure && <GhostBtn onClick={runNow} disabled={busy}>{busy ? 'Running…' : 'Run now'}</GhostBtn>}
      </div>
      {load.status === 'loading' && <Loading />}
      {load.status === 'error' && <ErrorState message={load.error} onRetry={load.reload} />}
      {load.status === 'ready' && h && (
        <div style={{ display: 'grid', gap: 6, marginTop: 8, fontSize: 13, color: theme.navy }}>
          <div><Pill label={v.tone === 'green' ? 'Healthy' : v.tone === 'red' ? 'Needs attention' : 'Check'} type={v.tone} /> {v.text}</div>
          {h.last_run && <div style={muted}>Last run {shortTime(h.last_run.started_at)} ({h.last_run.status})</div>}
          {!h.sms_configured && <div style={muted}>SMS is not set up for CareHub yet: messages go by the CareFind app or email where the patient agreed.</div>}
          <div style={muted}>
            Messages in the last 7 days: {Object.entries(h.messages_7d || {}).map(([k, n]) => `${COMM_STATUS_LABEL[k] || k} ${n}`).join(' · ') || 'none'}
            {h.overdue_tasks > 0 ? ` · ${h.overdue_tasks} overdue task(s)` : ''}
          </div>
          {(h.last_errors || []).length > 0 && (
            <ul aria-label='Recent job errors' style={{ margin: 0, paddingLeft: 18, color: theme.danger }}>
              {h.last_errors.slice(0, 5).map((e, i) => <li key={i}>{shortTime(e.at)} · {e.step}: {e.error}</li>)}
            </ul>
          )}
          {note && <div role='status' style={muted}>{note}</div>}
        </div>
      )}
    </Card>
  )
}

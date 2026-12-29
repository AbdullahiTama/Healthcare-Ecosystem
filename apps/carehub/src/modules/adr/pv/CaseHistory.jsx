import { useCallback, useEffect, useState } from 'react'
import { Button, Empty, ErrorState, Loading, Modal, Pill, Select, Textarea } from '../../../components/ui'
import { FOLLOW_UP_KINDS, diffVersions, displayValue, versionLabel } from '@care-ecosystem/shared-pharmacovigilance'
import { pvRepository } from '../repositories/pharmacovigilance'
import { Panel, Problem, failure, fmtTime, hidden, linkButton, muted, strong } from './ui'

const NEEDS_REASON = ['corrected_information', 'administrative_correction']

export function FollowUpDialog({ show, onClose, onStart }) {
  const [kind, setKind] = useState('additional_information')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { if (show) { setKind('additional_information'); setReason(''); setError('') } }, [show])
  async function start() {
    if (NEEDS_REASON.includes(kind) && !reason.trim()) { setError('Say why the report is being corrected.'); return }
    setBusy(true); setError('')
    try { await onStart(kind, reason.trim()) } catch (e) { setError(failure(e, 'We could not start the follow-up. Try again.')) }
    setBusy(false)
  }
  return (
    <Modal show={show} onClose={onClose} title="Add follow-up information" footer={(
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
        <Button variant="ghost" size="md" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button variant="primary" size="md" onClick={start} loading={busy} loadingText="Starting…">Start follow-up</Button>
      </div>
    )}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <p style={muted}>The report you submitted stays as it is. A copy opens as a new version of the same case: change or add what is new, then submit it.</p>
        <Select label="What are you adding?" value={kind} onChange={(v) => { setKind(v || 'additional_information'); setError('') }} options={Object.entries(FOLLOW_UP_KINDS).map(([value, label]) => ({ value, label }))} />
        <Textarea label={NEEDS_REASON.includes(kind) ? 'Reason for the correction' : 'Note (optional)'} value={reason} onChange={setReason} rows={3} maxLength={1000} required={NEEDS_REASON.includes(kind)} />
        <Problem>{error}</Problem>
      </div>
    </Modal>
  )
}

function Differences({ before, after }) {
  const list = diffVersions(before, after)
  if (!list.length) return <p style={muted}>No difference from the version before.</p>
  return (
    <div style={{ overflowX: 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
        <caption style={hidden}>Changes from the version before</caption>
        <thead><tr>{['Where', 'Field', 'Before', 'After'].map((h) => <th key={h} scope="col" style={{ textAlign: 'left', padding: '6px 8px', color: 'var(--muted)', borderBottom: '1px solid var(--border)' }}>{h}</th>)}</tr></thead>
        <tbody>
          {list.map((d, i) => (
            <tr key={i} style={{ borderBottom: '1px solid var(--hairline)', verticalAlign: 'top' }}>
              <td style={{ padding: '6px 8px' }}>{d.section === d.title ? d.section : `${d.section}: ${d.title}`}</td>
              <td style={{ padding: '6px 8px' }}>{d.label}</td>
              <td style={{ padding: '6px 8px', color: 'var(--muted)' }}>{displayValue(d.before)}</td>
              <td style={{ padding: '6px 8px', fontWeight: 600 }}>{displayValue(d.after)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// Every version of a case, oldest first, each with what changed. Renders nothing where versions are not deployed, or
// while there is only the initial report (unless `always`).
export default function CaseHistory({ reportId, repository = pvRepository, onOpen, always = false, action = null }) {
  const [versions, setVersions] = useState(undefined)
  const [error, setError] = useState('')
  const [shown, setShown] = useState(null)
  const load = useCallback(async () => {
    setError(''); setVersions(undefined)
    try { setVersions(await repository.getCaseHistory(reportId)) } catch (e) {
      console.warn('[adr] case history unavailable', e?.message || e)
      setError('We could not load the versions of this case.'); setVersions(null)
    }
  }, [repository, reportId])
  useEffect(() => { load() }, [load])

  if (versions === null && !error) return null
  if (versions && versions.length < 2 && !always) return null
  return (
    <Panel title="Case versions" sub="Each submitted version is kept. A follow-up never changes the one before it.">
      {error ? <ErrorState message={error} onRetry={load} /> : versions === undefined ? <Loading text="Loading the versions…" /> : versions.length === 0 ? <Empty message="No submitted version yet." /> : (
        <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {versions.map((v, i) => (
            <li key={v.report_id} style={{ padding: '10px 0', borderTop: i ? '1px solid var(--border)' : 'none' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <p style={strong}>
                  {onOpen && v.report_id !== reportId ? <button type="button" style={linkButton} onClick={() => onOpen(v.report_id)}>{v.report_number || versionLabel(v.version)}</button> : v.report_number || versionLabel(v.version)}
                  {v.report_id === reportId && <span style={{ ...muted, fontWeight: 500 }}> (this one)</span>}
                </p>
                <Pill label={v.submitted_at ? 'Submitted' : v.status === 'draft' ? 'Draft' : 'Saved'} type={v.submitted_at ? 'green' : 'gray'} />
              </div>
              <p style={muted}>
                {v.is_original ? 'Initial report' : `Follow-up ${v.version ?? ''}${v.kind ? `: ${FOLLOW_UP_KINDS[v.kind].toLowerCase()}` : ''}`} · {fmtTime(v.submitted_at || v.created_at)}{v.recorded_by ? ` · ${v.recorded_by}` : ''}
              </p>
              {v.reason && <p style={muted}>Reason: {v.reason}</p>}
              {i > 0 && (
                <div style={{ marginTop: 6 }}>
                  <button type="button" style={{ ...linkButton, fontSize: 12.5 }} aria-expanded={shown === v.report_id} onClick={() => setShown(shown === v.report_id ? null : v.report_id)}>
                    {shown === v.report_id ? 'Hide what changed' : 'See what changed'}
                  </button>
                  {shown === v.report_id && <div style={{ marginTop: 8 }}><Differences before={versions[i - 1]} after={v} /></div>}
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
      {action}
    </Panel>
  )
}

import { useState } from 'react'
import { ArrowUp, ArrowDown, RefreshCw } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Card, Input, Select, TealBtn, GhostBtn, Pill, Loading, Empty, ErrorState } from '../../../components/ui'
import { hospitalErrorMessage } from '../services'
import { shortTime } from '../services/radiology'
import { CHANNELS, CHANNEL_LABEL, CONSENT_SOURCES, COMM_PURPOSE_LABEL, COMM_STATUS_LABEL, COMM_STATUS_TONE, consentRows, reachability, moveChannel,
  attemptSummary, commActions } from '../services/continuity'
import { useLoad, sectionTitle, muted, Check } from '../nursing/shared'
import PatientPicker from './PatientPicker'
import JobHealth from './JobHealth'

// Patient contact (carehub_20270219): consent per channel (opt-in, with who, when and how), the preferred order and
// "do not contact", the messages sent with each attempt (retry or stop: reception), and the messages that need
// attention. Messages never carry clinical content; SMS is not set up yet (owner decision 2026-12-01).

export default function ContactPanel({ businessId, modules, canConfigure, repository, notify }) {
  const [patient, setPatient] = useState(null)
  const reception = modules.includes('reception')
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <Card style={{ padding: 16 }}>
        <PatientPicker businessId={businessId} repository={repository} idPrefix='contact-pt' onPick={setPatient} />
      </Card>
      {patient && <PatientContact key={patient.clientId} clientId={patient.clientId} name={patient.name} reception={reception} modules={modules}
        repository={repository} notify={notify} />}
      {reception && <Issues businessId={businessId} modules={modules} repository={repository} notify={notify} />}
      {(reception || canConfigure) && <JobHealth businessId={businessId} repository={repository} canConfigure={canConfigure} />}
    </div>
  )
}

function PatientContact({ clientId, name, reception, modules, repository, notify }) {
  const profile = useLoad(() => repository.contactProfile(clientId), clientId, { label: 'Contact settings' })
  const messages = useLoad(() => repository.patientCommunications(clientId), clientId, { label: 'Patient messages' })
  const [consent, setConsent] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const p = profile.data
  async function run(fn, done) {
    setBusy(true)
    setError('')
    try {
      await fn()
      notify(done)
      setConsent(null)
      profile.reload()
      messages.reload()
    } catch (err) {
      console.error('[Patient contact] save failed', err)
      setError(hospitalErrorMessage(err, 'Could not save. Try again.'))
    } finally {
      setBusy(false)
    }
  }
  const order = p?.preferred_channels || CHANNELS.map((c) => c.key)
  const reach = reachability(p)
  return (
    <>
      <Card style={{ padding: 16 }} aria-label={`Contact settings for ${name}`}>
        <h2 style={{ ...sectionTitle, margin: '0 0 8px' }}>{name}: contact and consent</h2>
        {profile.status === 'loading' && <Loading />}
        {profile.status === 'error' && <ErrorState message={profile.error} onRetry={profile.reload} />}
        {p && (
          <div style={{ display: 'grid', gap: 10 }}>
            <div role='status' style={{ fontSize: 13, color: reach.ok ? theme.navy : theme.danger }}>{reach.text}</div>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, color: theme.navy }}>
              <caption style={{ ...muted, textAlign: 'left' }}>Consent per channel (latest answer)</caption>
              <thead><tr><th scope='col' style={{ textAlign: 'left' }}>Channel</th><th scope='col' style={{ textAlign: 'left' }}>Consent</th><th scope='col' style={{ textAlign: 'left' }}>Can be used</th>{reception && <th scope='col'><span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>Change</span></th>}</tr></thead>
              <tbody>
                {consentRows(p).map((r) => (
                  <tr key={r.channel} style={{ borderTop: `1px solid ${theme.border}` }}>
                    <td style={{ padding: '6px 0' }}>{r.label}{r.contact ? <span style={muted}> {r.contact}</span> : null}</td>
                    <td><Pill label={r.granted ? 'Agreed' : 'No'} type={r.granted ? 'green' : 'gray'} />{r.recordedAt && <div style={muted}>{r.recordedBy} · {shortTime(r.recordedAt)}</div>}</td>
                    <td>{r.usable ? 'Yes' : <span style={muted}>{r.reason}</span>}</td>
                    {reception && <td><GhostBtn onClick={() => setConsent({ channel: r.channel, granted: !r.granted, source: '', note: '' })}>{r.granted ? 'Withdraw' : 'Record consent'}</GhostBtn></td>}
                  </tr>
                ))}
              </tbody>
            </table>
            {consent && (
              <form aria-label='Record the patient’s answer' style={{ display: 'grid', gap: 8 }}
                onSubmit={(e) => { e.preventDefault(); run(() => repository.recordConsent({ clientId, ...consent }), consent.granted ? 'Consent recorded.' : 'Consent withdrawn.') }}>
                <div style={{ fontSize: 13, color: theme.navy }}>{consent.granted ? 'The patient agrees' : 'The patient withdraws'} for <strong>{CHANNEL_LABEL[consent.channel]}</strong>.</div>
                <Select id='consent-source' label='How was this given?' value={consent.source} onChange={(v) => setConsent({ ...consent, source: v })} options={CONSENT_SOURCES} required />
                <Input id='consent-note' label='Note (optional)' value={consent.note} onChange={(v) => setConsent({ ...consent, note: v })} />
                <div style={{ display: 'flex', gap: 8 }}>
                  <TealBtn type='submit' disabled={busy || !consent.source}>Save</TealBtn>
                  <GhostBtn onClick={() => setConsent(null)}>Cancel</GhostBtn>
                </div>
              </form>
            )}
            <div>
              <div style={{ fontSize: 13, fontWeight: 700, color: theme.navy }}>Preferred order</div>
              <ol style={{ margin: '4px 0', paddingLeft: 18, fontSize: 13, color: theme.navy }}>
                {order.map((k, i) => (
                  <li key={k} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {CHANNEL_LABEL[k]}
                    {reception && <GhostBtn aria-label={`Move ${CHANNEL_LABEL[k]} up`} disabled={busy || i === 0}
                      onClick={() => run(() => repository.setContactPreferences({ clientId, channels: moveChannel(order, k, -1), doNotContact: p.do_not_contact }), 'Order saved.')}><ArrowUp size={12} aria-hidden='true' /></GhostBtn>}
                    {reception && <GhostBtn aria-label={`Move ${CHANNEL_LABEL[k]} down`} disabled={busy || i === order.length - 1}
                      onClick={() => run(() => repository.setContactPreferences({ clientId, channels: moveChannel(order, k, 1), doNotContact: p.do_not_contact }), 'Order saved.')}><ArrowDown size={12} aria-hidden='true' /></GhostBtn>}
                  </li>
                ))}
              </ol>
              {reception
                ? <Check id='dnc' label='Do not contact this patient (stops every scheduled message)' checked={p.do_not_contact}
                    onChange={(on) => run(() => repository.setContactPreferences({ clientId, channels: order, doNotContact: on }), on ? 'The patient will not be contacted.' : 'Contact allowed again.')} />
                : p.do_not_contact && <div style={{ fontSize: 13, color: theme.danger }}>Do not contact.</div>}
            </div>
            {error && <div role='alert' style={{ color: theme.danger, fontSize: 13 }}>{error}</div>}
          </div>
        )}
      </Card>
      <Card style={{ padding: 16 }}>
        <h2 style={{ ...sectionTitle, margin: '0 0 8px' }}>Messages to {name}</h2>
        <MessageList load={messages} modules={modules} repository={repository} notify={notify} empty='No messages yet.' />
      </Card>
    </>
  )
}

function MessageList({ load, modules, repository, notify, empty, rows }) {
  const [stopping, setStopping] = useState(null)
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const items = rows || load.data || []
  async function act(fn, done) {
    setError('')
    try {
      await fn()
      notify(done)
      setStopping(null)
      load.reload()
    } catch (err) {
      console.error('[Patient contact] message action failed', err)
      setError(hospitalErrorMessage(err, 'That did not work. Try again.'))
    }
  }
  if (load.status === 'loading') return <Loading />
  if (load.status === 'error') return <ErrorState message={load.error} onRetry={load.reload} />
  if (!items.length) return <div style={muted}>{empty}</div>
  return (
    <>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8 }}>
        {items.map((m) => (
          <li key={m.id} style={{ borderTop: `1px solid ${theme.border}`, paddingTop: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <div style={{ fontSize: 13, color: theme.navy }}>
                <strong>{COMM_PURPOSE_LABEL[m.purpose] || m.purpose}</strong>{m.patient_name && rows ? ` · ${m.patient_name}` : ''}
                <span style={muted}> · {shortTime(m.scheduled_for)}{m.channel ? ` · ${CHANNEL_LABEL[m.channel]}` : ''} · attempt {m.attempts}/{m.max_attempts}</span>
              </div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <Pill label={COMM_STATUS_LABEL[m.status] || m.status} type={COMM_STATUS_TONE[m.status] || 'gray'} />
                {commActions(m, modules).includes('retry') && <GhostBtn onClick={() => act(() => repository.retryCommunication(m.id), 'Will be tried again within 5 minutes.')}>Try again</GhostBtn>}
                {commActions(m, modules).includes('stop') && <GhostBtn onClick={() => { setStopping(m.id); setReason('') }}>Stop</GhostBtn>}
              </div>
            </div>
            <div style={{ fontSize: 13, color: theme.navy, marginTop: 2 }}>{m.body}</div>
            {(m.status_reason || (m.tries || []).length > 0) && <div style={muted}>{[m.status_reason, attemptSummary(m)].filter(Boolean).join(' · ')}</div>}
            {stopping === m.id && (
              <form aria-label='Stop the message' style={{ display: 'flex', gap: 8, alignItems: 'flex-end', marginTop: 6, flexWrap: 'wrap' }}
                onSubmit={(e) => { e.preventDefault(); act(() => repository.stopCommunication({ communicationId: m.id, reason }), 'Message stopped.') }}>
                <Input id={`stop-${m.id}`} label='Why stop it?' value={reason} onChange={setReason} required />
                <TealBtn type='submit'>Stop</TealBtn>
                <GhostBtn onClick={() => setStopping(null)}>Back</GhostBtn>
              </form>
            )}
          </li>
        ))}
      </ul>
      {error && <div role='alert' style={{ color: theme.danger, fontSize: 13, marginTop: 6 }}>{error}</div>}
    </>
  )
}

function Issues({ businessId, modules, repository, notify }) {
  const load = useLoad(() => repository.communicationIssues(businessId), businessId, { label: 'Message issues' })
  return (
    <Card style={{ padding: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <h2 style={{ ...sectionTitle, margin: 0 }}>Messages that need attention</h2>
        <GhostBtn onClick={load.reload}><RefreshCw size={13} aria-hidden='true' /> Refresh</GhostBtn>
      </div>
      {load.status === 'ready' && (load.data?.items || []).length === 0
        ? <Empty message='Every recent message was sent, or is waiting for its time.' />
        : <MessageList load={load} rows={load.data?.items || []} modules={modules} repository={repository} notify={notify} empty='' />}
    </Card>
  )
}

import { useState } from 'react'
import { ArrowLeft, MessageSquare, RefreshCw, Info } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Card, Textarea, TealBtn, GhostBtn, Pill, Loading, Empty, ErrorState } from '../../../components/ui'
import { hospitalErrorMessage } from '../services'
import { shortTime } from '../services/radiology'
import { NOT_THE_RECORD, messageRecipients, messageProblem } from '../services/continuity'
import { useLoad, sectionTitle, muted, Check } from '../nursing/shared'
import PatientPicker from './PatientPicker'

// Secure staff messages (carehub_20270219): only the sender and the named colleagues read them; a message may name a
// patient's visit (every participant must cover that patient's department). They coordinate care and are not part of
// the clinical record, which the screen says wherever a patient is named.

function RecordNotice() {
  return (
    <div role='note' style={{ display: 'flex', gap: 8, alignItems: 'flex-start', padding: '10px 12px', borderRadius: 8, background: theme.tealMist, color: theme.navy, fontSize: 13 }}>
      <Info size={16} aria-hidden='true' style={{ flexShrink: 0, marginTop: 2 }} /> {NOT_THE_RECORD}
    </div>
  )
}

export default function MessagesPanel({ businessId, repository, notify }) {
  const [thread, setThread] = useState(null)
  const [composing, setComposing] = useState(false)
  const inbox = useLoad(() => repository.careInbox(businessId), businessId, { label: 'Care messages', enabled: !!businessId })
  if (thread) return <Thread threadId={thread} businessId={businessId} repository={repository} notify={notify} onBack={() => { setThread(null); inbox.reload() }} />
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <div style={sectionTitle}>Care messages</div>
        <div style={{ display: 'flex', gap: 8 }}>
          <GhostBtn onClick={inbox.reload}><RefreshCw size={13} aria-hidden='true' /> Refresh</GhostBtn>
          {!composing && <TealBtn onClick={() => setComposing(true)}>New message</TealBtn>}
        </div>
      </div>
      {composing && <Compose businessId={businessId} repository={repository} onCancel={() => setComposing(false)}
        onSent={(r) => { setComposing(false); notify('Message sent.'); setThread(r.thread_id) }} />}
      {inbox.status === 'loading' && <Loading />}
      {inbox.status === 'error' && <ErrorState message={inbox.error} onRetry={inbox.reload} />}
      {inbox.status === 'ready' && (inbox.data || []).length === 0 && <Empty icon={<MessageSquare size={40} />} message='No conversations yet.' />}
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8 }}>
        {(inbox.data || []).map((t) => (
          <li key={t.thread_id}>
            <button type='button' onClick={() => setThread(t.thread_id)} aria-label={`Open the conversation with ${(t.participants || []).join(', ')}`}
              style={{ width: '100%', textAlign: 'left', padding: '12px 14px', borderRadius: 12, border: `1px solid ${theme.border}`, background: 'white', cursor: 'pointer', fontFamily: theme.fontFamily }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <strong style={{ color: theme.navy }}>{(t.participants || []).join(', ')}</strong>
                <span style={{ display: 'flex', gap: 6 }}>
                  {t.patient_name && <Pill label={`${t.patient_name}${t.reg_no ? ` · ${t.reg_no}` : ''}`} type='purple' />}
                  {t.unread > 0 && <Pill label={`${t.unread} new`} type='red' />}
                </span>
              </div>
              <div style={muted}>{t.last_sender_name}: {t.last_body} · {shortTime(t.last_at)}</div>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

function Compose({ businessId, repository, onCancel, onSent }) {
  const members = useLoad(() => repository.careMembers(businessId), businessId, { label: 'Care team' })
  const [to, setTo] = useState([])
  const [body, setBody] = useState('')
  const [patient, setPatient] = useState(null)
  const [aboutPatient, setAboutPatient] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function send(e) {
    e.preventDefault()
    const problem = messageProblem({ recipients: to, body })
    if (problem) { setError(problem); return }
    if (aboutPatient && !patient?.patientId) { setError('Choose the patient, or untick "About a patient".'); return }
    setBusy(true)
    setError('')
    try {
      onSent(await repository.sendCareMessage({ businessId, recipients: to, body, patientId: aboutPatient ? patient.patientId : null }))
    } catch (err) {
      console.error('[Care messages] send failed', err)
      setError(hospitalErrorMessage(err, 'Could not send the message. Try again.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card style={{ padding: 16 }}>
      <form onSubmit={send} aria-label='New care message' style={{ display: 'grid', gap: 10 }}>
        <h2 style={{ ...sectionTitle, margin: 0 }}>New message</h2>
        {members.status === 'loading' && <Loading />}
        {members.status === 'error' && <ErrorState message={members.error} onRetry={members.reload} />}
        <fieldset style={{ border: 'none', margin: 0, padding: 0 }}>
          <legend style={{ fontSize: 13, fontWeight: 700, color: theme.navy }}>To</legend>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0 12px' }}>
            {messageRecipients(members.data).map((m) => (
              <Check key={m.user_id} id={`to-${m.user_id}`} label={`${m.name} · ${m.role}`} checked={to.includes(m.user_id)}
                onChange={(on) => setTo(on ? [...to, m.user_id] : to.filter((x) => x !== m.user_id))} />
            ))}
          </div>
        </fieldset>
        <Check id='about-patient' label='About a patient' checked={aboutPatient} onChange={setAboutPatient} />
        {aboutPatient && (
          <>
            <PatientPicker businessId={businessId} repository={repository} needVisit idPrefix='msg-pt' onPick={setPatient} />
            <RecordNotice />
          </>
        )}
        <Textarea id='msg-body' label='Message' value={body} onChange={setBody} rows={3} required />
        {error && <div role='alert' style={{ color: theme.danger, fontSize: 13 }}>{error}</div>}
        <div style={{ display: 'flex', gap: 8 }}>
          <TealBtn type='submit' disabled={busy}>{busy ? 'Sending…' : 'Send'}</TealBtn>
          <GhostBtn onClick={onCancel}>Cancel</GhostBtn>
        </div>
      </form>
    </Card>
  )
}

function Thread({ threadId, businessId, repository, notify, onBack }) {
  const load = useLoad(() => repository.careThread(threadId), threadId, { label: 'Conversation' })
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (load.status === 'loading') return <Loading />
  if (load.status === 'error') return <ErrorState message={load.error} onRetry={load.reload} />
  const msgs = load.data || []
  const last = msgs[msgs.length - 1]
  const patient = msgs.find((m) => m.patient_name)
  async function reply(e) {
    e.preventDefault()
    if (!body.trim()) { setError('Write the message.'); return }
    setBusy(true)
    setError('')
    try {
      await repository.sendCareMessage({ businessId, body, replyTo: last.id })
      setBody('')
      notify('Reply sent.')
      load.reload()
    } catch (err) {
      console.error('[Care messages] reply failed', err)
      setError(hospitalErrorMessage(err, 'Could not send the reply. Try again.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <GhostBtn onClick={onBack} style={{ justifySelf: 'start' }}><ArrowLeft size={13} aria-hidden='true' /> Messages</GhostBtn>
      {patient && <RecordNotice />}
      <ol aria-label='Conversation' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8 }}>
        {msgs.map((m) => (
          <li key={m.id}>
            <Card style={{ padding: '10px 14px', marginLeft: m.mine ? 'auto' : 0, maxWidth: 560, background: m.mine ? theme.tealMist : 'white' }}>
              <div style={muted}>{m.sender_name}{m.sender_role ? ` · ${m.sender_role}` : ''} → {(m.recipient_names || []).join(', ')} · {shortTime(m.created_at)}</div>
              {m.patient_name && <div style={{ ...muted, fontWeight: 700 }}>About {m.patient_name}</div>}
              <div style={{ fontSize: 14, color: theme.navy, whiteSpace: 'pre-wrap' }}>{m.body}</div>
            </Card>
          </li>
        ))}
      </ol>
      <form onSubmit={reply} aria-label='Reply' style={{ display: 'grid', gap: 8 }}>
        <Textarea id='reply-body' label='Reply' value={body} onChange={setBody} rows={2} />
        {error && <div role='alert' style={{ color: theme.danger, fontSize: 13 }}>{error}</div>}
        <TealBtn type='submit' disabled={busy} style={{ justifySelf: 'start' }}>{busy ? 'Sending…' : 'Send reply'}</TealBtn>
      </form>
    </div>
  )
}

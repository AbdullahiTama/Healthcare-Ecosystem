import { useState } from 'react'
import { MessageCircle } from 'lucide-react'
import { addPatientMessage, getPatientMessages } from '../../../services/supabase'
import { theme } from '../../../styles/theme'
import { Card, Inp, TealBtn } from '../../../components/ui'
import { hospitalErrorMessage } from '../services'
import { useLoad, sectionTitle, muted } from '../nursing/shared'

// The visit's message thread for the Lab and Imaging workspaces (patient_messages, as the earlier screens). Messages
// are notes between departments; results and report text are never written here.

export default function PatientThread({ patientId, businessId, senderName, senderRole, department, toast }) {
  const load = useLoad(() => getPatientMessages(patientId), patientId, { label: department, enabled: !!patientId })
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const messages = Array.isArray(load.data) ? load.data : []

  async function send() {
    if (!text.trim()) return
    setBusy(true)
    try {
      await addPatientMessage({ patient_id: patientId, business_id: businessId, sender_name: senderName, sender_role: senderRole, department, message: text.trim(), message_type: 'note' })
      setText('')
      await load.reload()
    } catch (e) {
      console.error(`[${department}] message not sent`, e)
      toast(hospitalErrorMessage(e, 'Could not send the message. Please try again.'), { type: 'error' })
    }
    setBusy(false)
  }

  return (
    <Card style={{ padding: '16px 20px' }} aria-label='Messages about this patient'>
      <div style={{ ...sectionTitle, display: 'flex', alignItems: 'center', gap: 7 }}><MessageCircle size={16} aria-hidden='true' /> Messages</div>
      <div style={{ maxHeight: 200, overflowY: 'auto', margin: '10px 0', display: 'grid', gap: 8 }} aria-live='polite'>
        {load.status === 'loading' && <div style={muted}>Loading messages…</div>}
        {load.status === 'error' && <div role='alert' style={{ ...muted, color: theme.danger }}>Could not load the messages. {load.error}</div>}
        {load.status === 'ready' && messages.length === 0 && <div style={muted}>No messages yet.</div>}
        {messages.map((m) => (
          <div key={m.id} style={{ padding: '8px 12px', borderRadius: theme.radius.md, background: m.department === department ? theme.tealMist : theme.infoBg }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 11 }}>
              <strong style={{ color: theme.navy }}>{m.sender_name}{m.sender_role ? `, ${m.sender_role}` : ''}</strong>
              <span style={{ color: theme.gray400 }}>{String(m.created_at || '').replace('T', ' ').slice(0, 16)}</span>
            </div>
            <div style={{ fontSize: 13, color: theme.navy }}>{m.message}</div>
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'end' }}>
        <div style={{ flex: 1 }}><Inp id={`thread-${department}`} label='Message to the doctor' value={text} onChange={setText} /></div>
        <TealBtn onClick={send} disabled={busy || !text.trim()}>Send</TealBtn>
      </div>
    </Card>
  )
}

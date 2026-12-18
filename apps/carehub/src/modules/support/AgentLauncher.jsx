// The agent's side of live chat: a floating chat bubble for support admins, agents and supervisors, shown across
// the admin console and the support desk page (carehub_20270404, carehub_20270405).
//
//   * "Available for live chat" lives here too, so an agent counts as online anywhere in the console, not only
//     while the desk tab is open. The switch is shared with the desk's (useSupportPresence keeps them in step).
//   * The queue: open conversations the agent may handle, customers waiting longest first, with how long they have
//     waited, who they are (visitor, business owner, affiliate…) and whether they are in the chat right now.
//   * New messages: a chime, a "(3)" tab title, a desktop notification when the tab is in the background (opt-in),
//     a badge and a pulse on the bubble. All arrive instantly through realtime, with polling as the safety net.
//   * Replying without leaving the page: optimistic sending, quick replies, the customer's typing and presence,
//     Take (agents), Resolve, and internal notes stay internal.
//   * Routing (carehub_20270406): waiting chats are handed to available agents automatically, fewest open chats
//     first. A chat handed to this agent is marked "Assigned to you" and announced with a chime and a notification.
//     Agents can send and open pictures and PDFs.
// Every action goes through the same support_* functions as the desk, which enforce who may do what.

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Headphones, X, ChevronLeft, CheckCircle2, UserCheck, Bell, Volume2, VolumeX } from 'lucide-react'
import { Loading, ErrorState, Empty } from '../../components/ui/index'
import { theme } from '../../styles/theme'
import { supportRepository } from './repositories'
import { authClient } from '../../lib/authClient'
import { subscribeChanges } from '../../lib/realtime'
import { useLiveConversation } from './hooks/useLiveConversation'
import { useSupportPresence } from './hooks/useSupportPresence'
import { playChime, notifyDesktop, useTitleBadge, useSoundPreference, useDesktopAlerts } from './hooks/useChatAlerts'
import { ChatMessages, ChatComposer, useOptimisticSend, CHAT_CSS } from './components/ChatParts'
import {
  statusMeta, readableError, REQUESTER_KIND_LABELS, QUICK_REPLIES, isWaitingOnSupport, isActiveChat, waitedFor, ROLE_LABELS, agentEventLines,
} from './services/support'

const { navy, gray500, gray600 } = theme
export const QUEUE_POLL_MS = 30000
const QUEUE_LIMIT = 200

const chip = (on) => ({ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderRadius: 999, cursor: 'pointer', fontWeight: 700, fontSize: 12,
  border: `1px solid ${on ? 'rgba(255,255,255,0.9)' : 'rgba(255,255,255,0.45)'}`, background: on ? 'rgba(255,255,255,0.18)' : 'transparent', color: 'white' })

const mineTag = { fontSize: 10, fontWeight: 800, color: '#1d4ed8', background: '#dbeafe', padding: '1px 6px', borderRadius: 999, marginLeft: 6, verticalAlign: 'middle' }

function Queue({ rows, loading, error, onRetry, onOpen, now, selfId }) {
  if (loading && !rows.length) return <div style={{ padding: 16 }}><Loading text='Loading chats…' /></div>
  if (error) return <div style={{ padding: 16 }}><ErrorState message={error} onRetry={onRetry} /></div>
  if (!rows.length) return <div style={{ padding: 16 }}><Empty title='No open chats' description='New conversations appear here the moment a customer writes.' /></div>
  return (
    <ul aria-label='Open chats' style={{ listStyle: 'none', margin: 0, padding: 12, display: 'grid', gap: 6, overflowY: 'auto', flex: 1, alignContent: 'start' }}>
      {rows.map((r) => {
        const waiting = isWaitingOnSupport(r)
        return (
          <li key={r.id}>
            <button onClick={() => onOpen(r.id)} style={{ width: '100%', textAlign: 'left', padding: '10px 12px', borderRadius: 12, cursor: 'pointer', background: waiting ? '#f0fdf4' : 'white', border: `1px solid ${waiting ? '#86efac' : theme.gray200}`, display: 'grid', gap: 2 }}>
              <span style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <strong style={{ color: navy, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {r.requester_name || r.requester_email || 'Customer'}{selfId && r.assignee_user_id === selfId && <span style={mineTag}>Assigned to you</span>}
                </strong>
                <span style={{ fontSize: 12, fontWeight: 700, color: waiting ? '#15803d' : gray500, whiteSpace: 'nowrap' }}>{waiting ? `Waiting ${waitedFor(r.last_activity_at, now)}` : statusMeta(r.status).label}</span>
              </span>
              <span style={{ fontSize: 12, color: gray600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.subject}</span>
              <span style={{ fontSize: 11, color: gray500 }}>
                {REQUESTER_KIND_LABELS[r.requester_kind] || 'Customer'}{r.business_name ? ` · ${r.business_name}` : ''} · {r.assignee_name ? `with ${r.assignee_name}` : 'Unassigned'}
              </span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

function AgentChat({ ticketId, role, selfId, notify, onChanged }) {
  const live = useLiveConversation(ticketId, supportRepository.conversation, { role: 'support' })
  const { loading, error, data, reload, peerTyping, peerPresent, sendTyping } = live
  const send = useCallback((text, files = []) => (files.length ? supportRepository.staffReply(ticketId, text, { files }) : supportRepository.staffReply(ticketId, text)), [ticketId])
  const { pending, submit, retry, discard } = useOptimisticSend(send, reload)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState('')

  const act = async (fn, done) => {
    setBusy(true); setActionError('')
    try { await fn(); notify(done); await reload({ silent: true }); onChanged() }
    catch (err) { setActionError(readableError(err)) }
    setBusy(false)
  }
  const sendAndRefresh = useCallback(async (text, files) => { const ok = await submit(text, files); if (ok) onChanged() }, [submit, onChanged])

  if (loading && !data) return <div style={{ padding: 16 }}><Loading text='Loading conversation…' /></div>
  if (error) return <div style={{ padding: 16 }}><ErrorState message={error} onRetry={() => reload()} /></div>
  const t = data.ticket
  const canAct = data.can_act
  const closed = t.status === 'closed'
  return (
    <>
      <div style={{ padding: '10px 14px', borderBottom: `1px solid ${theme.gray100}`, display: 'grid', gap: 4 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <strong style={{ color: navy, fontSize: 14, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.requester_name || t.requester_email}</strong>
          <span style={{ fontSize: 11, fontWeight: 700, color: peerPresent ? '#15803d' : gray500, display: 'flex', alignItems: 'center', gap: 4 }}>
            <span aria-hidden='true' style={{ width: 8, height: 8, borderRadius: '50%', background: peerPresent ? '#22c55e' : '#94a3b8' }} />
            {peerPresent ? 'In the chat now' : 'Not in the chat'}
          </span>
        </div>
        <div style={{ fontSize: 12, color: gray500 }}>
          {REQUESTER_KIND_LABELS[t.requester_kind] || 'Customer'}{t.business_name ? ` · ${t.business_name}` : ''}{t.requester_email ? ` · ${t.requester_email}` : ''}
        </div>
        <div style={{ fontSize: 12, color: gray600 }}>{t.reference} · {t.subject} · {statusMeta(t.status).label}{t.assignee_name ? ` · with ${t.assignee_name}` : ''}</div>
        {canAct && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 2 }}>
            {role === 'support_agent' && !t.assignee_user_id && selfId && (
              <button type='button' disabled={busy} onClick={() => act(() => supportRepository.assign(t.id, selfId), 'Chat assigned to you')} style={actionBtn}>
                <UserCheck size={13} aria-hidden='true' /> Take chat
              </button>
            )}
            {!['resolved', 'closed'].includes(t.status) && (
              <button type='button' disabled={busy} onClick={() => act(() => supportRepository.setStatus(t.id, 'resolved', null), 'Marked resolved')} style={actionBtn}>
                <CheckCircle2 size={13} aria-hidden='true' /> Resolve
              </button>
            )}
          </div>
        )}
        {actionError && <div role='alert' style={{ color: theme.danger, fontSize: 12 }}>{actionError}</div>}
      </div>
      <ChatMessages messages={data.messages} pending={pending} viewer='support' peerTyping={peerTyping} typingLabel='Customer is typing…' onRetry={retry} onDiscard={discard}
        events={agentEventLines(data.agent_events)} openFile={supportRepository.fileUrl} />
      {!canAct ? (
        <div role='status' style={{ padding: 14, fontSize: 13, color: gray600, borderTop: `1px solid ${theme.gray100}` }}>
          {role === 'support_supervisor' ? 'Supervisors can read chats but not reply.' : 'This chat is assigned to someone else.'}
        </div>
      ) : closed ? (
        <div role='status' style={{ padding: 14, fontSize: 13, color: gray600, borderTop: `1px solid ${theme.gray100}` }}>This conversation is closed. Reopen it from the support desk to reply.</div>
      ) : (
        <ChatComposer id='agent-reply' onSend={sendAndRefresh} onTyping={sendTyping} placeholder='Reply to the customer…' label='Reply to the customer' suggestions={QUICK_REPLIES} allowFiles />
      )}
    </>
  )
}
const actionBtn = { display: 'inline-flex', alignItems: 'center', gap: 4, padding: '4px 10px', borderRadius: 999, border: `1px solid ${theme.gray200}`, background: 'white', color: navy, fontSize: 12, fontWeight: 700, cursor: 'pointer' }

export default function AgentLauncher() {
  const [role, setRole] = useState(undefined)
  const [selfId, setSelfId] = useState(null)
  const [open, setOpen] = useState(false)
  const [chatId, setChatId] = useState(null)
  const [state, setState] = useState({ loading: true, error: null, rows: [] })
  const [toast, setToast] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const [sound, setSound] = useSoundPreference(true)
  const desktop = useDesktopAlerts()
  const buttonRef = useRef(null)
  const panelRef = useRef(null)
  const headingId = useId()
  const panelId = useId()
  const known = useRef(null)
  const openRef = useRef(open)
  openRef.current = open
  const chatRef = useRef(chatId)
  chatRef.current = chatId

  useEffect(() => {
    authClient.auth.getSession().then(({ data }) => setSelfId(data?.session?.user?.id || null)).catch(() => {})
    supportRepository.role().then((r) => setRole(r || null)).catch(() => setRole(null))
  }, [])
  const canChat = role === 'support_admin' || role === 'support_agent'
  const presence = useSupportPresence(canChat)

  const load = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setState((s) => ({ ...s, loading: true, error: null }))
    try {
      const rows = await supportRepository.inbox({ view: 'all', limit: QUEUE_LIMIT })
      setState({ loading: false, error: null, rows: Array.isArray(rows) ? rows : [] })
    } catch (err) {
      console.warn('[agent-chat] queue failed', err?.message)
      setState((s) => (silent && s.rows.length ? { ...s, loading: false } : { loading: false, error: readableError(err), rows: s.rows }))
    }
  }, [])
  useEffect(() => { if (role) load() }, [role, load])

  // Instant queue: any ticket change the agent may see; polling as the safety net; the "waiting" clock ticks.
  const soon = useRef(null)
  useEffect(() => {
    if (!role) return undefined
    const signal = () => { clearTimeout(soon.current); soon.current = setTimeout(() => load({ silent: true }), 150) }
    const stop = subscribeChanges({ table: 'support_tickets', event: '*' }, signal, () => {})
    const poll = setInterval(() => { if (document.visibilityState !== 'hidden') load({ silent: true }) }, QUEUE_POLL_MS)
    const clock = setInterval(() => setNow(Date.now()), 30000)
    return () => { clearTimeout(soon.current); stop(); clearInterval(poll); clearInterval(clock) }
  }, [role, load])

  // Active chats, customers waiting longest first.
  const rows = useMemo(() => state.rows.filter(isActiveChat).sort((a, b) => {
    const wa = isWaitingOnSupport(a); const wb = isWaitingOnSupport(b)
    if (wa !== wb) return wa ? -1 : 1
    return wa ? new Date(a.last_activity_at) - new Date(b.last_activity_at) : new Date(b.last_activity_at) - new Date(a.last_activity_at)
  }), [state.rows])
  const waiting = rows.filter(isWaitingOnSupport)
  useTitleBadge(waiting.length)

  // Alert on every new customer message the agent is not already looking at.
  const loaded = !state.loading || state.rows.length > 0
  useEffect(() => {
    if (!loaded) return                                   // what is already waiting when the console opens is not news
    const keys = new Set(waiting.map((r) => `${r.id}@${r.last_activity_at}`))
    const before = known.current
    known.current = keys
    if (!before) return
    const fresh = waiting.filter((r) => !before.has(`${r.id}@${r.last_activity_at}`) && !(openRef.current && chatRef.current === r.id))
    if (!fresh.length) return
    if (sound) playChime()
    const r = fresh[0]
    notifyDesktop(`${r.requester_name || 'A customer'} needs help`, r.subject)
  }, [waiting, sound, loaded])

  // A chat handed to me by routing (or a colleague) is news too, even before the customer writes again.
  const knownMine = useRef(null)
  const mine = useMemo(() => (selfId ? rows.filter((r) => r.assignee_user_id === selfId) : []), [rows, selfId])
  useEffect(() => {
    if (!loaded || !selfId) return
    const before = knownMine.current
    knownMine.current = new Set(mine.map((r) => r.id))
    if (!before) return
    const fresh = mine.filter((r) => !before.has(r.id) && !(openRef.current && chatRef.current === r.id))
    if (!fresh.length) return
    if (sound) playChime()
    notifyDesktop('New chat assigned to you', `${fresh[0].requester_name || 'A customer'}: ${fresh[0].subject}`)
  }, [mine, selfId, sound, loaded])

  const notify = useCallback((m) => { setToast(m); setTimeout(() => setToast(''), 2500) }, [])
  const close = useCallback(() => { setOpen(false); setChatId(null); requestAnimationFrame(() => buttonRef.current?.focus()) }, [])
  useEffect(() => { if (open) panelRef.current?.focus() }, [open, chatId])
  useEffect(() => {
    if (!open) return undefined
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close() } }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, close])

  if (!role) return null
  const available = canChat && presence.available && !presence.unsupported
  const label = `Live chats${waiting.length ? `, ${waiting.length} customer${waiting.length === 1 ? '' : 's'} waiting` : ''}${canChat ? (available ? ', you are available' : ', you are not taking chats') : ''}`

  return (
    <>
      <style>{CHAT_CSS}</style>
      {open && (
        <div id={panelId} ref={panelRef} tabIndex={-1} role='dialog' aria-modal='false' aria-labelledby={headingId} className='chl-panel'>
          <div style={{ padding: '12px 12px 12px 16px', background: navy, color: 'white', display: 'grid', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {chatId && (
                <button type='button' onClick={() => { setChatId(null); load({ silent: true }) }} aria-label='Back to chats' style={{ background: 'none', border: 'none', color: 'white', cursor: 'pointer', padding: 4, display: 'flex' }}>
                  <ChevronLeft size={20} aria-hidden='true' />
                </button>
              )}
              <h2 id={headingId} style={{ margin: 0, fontSize: 16, flex: 1 }}>{chatId ? 'Chat' : `Live chats${waiting.length ? ` · ${waiting.length} waiting` : ''}`}</h2>
              <button type='button' onClick={close} aria-label='Close live chats' style={{ background: 'none', border: 'none', color: 'white', cursor: 'pointer', padding: 6, display: 'flex' }}><X size={20} aria-hidden='true' /></button>
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              {canChat && !presence.unsupported && (
                <button type='button' aria-pressed={presence.available} onClick={() => presence.setAvailable(!presence.available)} style={chip(presence.available)}>
                  <span aria-hidden='true' style={{ width: 8, height: 8, borderRadius: '50%', background: presence.available ? '#22c55e' : '#94a3b8' }} />
                  {presence.available ? 'Available' : 'Away'}
                </button>
              )}
              {!canChat && <span style={{ fontSize: 12, opacity: 0.85 }}>{ROLE_LABELS[role]}</span>}
              <button type='button' aria-pressed={sound} onClick={() => setSound(!sound)} style={chip(sound)} aria-label={sound ? 'Sound on' : 'Sound off'}>
                {sound ? <Volume2 size={13} aria-hidden='true' /> : <VolumeX size={13} aria-hidden='true' />} Sound
              </button>
              {desktop.permission === 'default' && (
                <button type='button' onClick={desktop.request} style={chip(false)}><Bell size={13} aria-hidden='true' /> Desktop alerts</button>
              )}
            </div>
          </div>
          {toast && <div role='status' style={{ padding: '6px 14px', background: theme.successBg, color: theme.success, fontSize: 12 }}>{toast}</div>}
          {chatId
            ? <AgentChat key={chatId} ticketId={chatId} role={role} selfId={selfId} notify={notify} onChanged={() => load({ silent: true })} />
            : <Queue rows={rows} loading={state.loading} error={state.error} onRetry={() => load()} onOpen={setChatId} now={now} selfId={selfId} />}
        </div>
      )}
      <div className='chl-fab'>
        <button ref={buttonRef} type='button' onClick={() => (open ? close() : setOpen(true))} aria-expanded={open} aria-controls={open ? panelId : undefined}
          aria-label={label} title='Live chats' className={`chl-fab-btn${waiting.length && !open ? ' chl-attention' : ''}`} style={{ background: navy }}>
          {open ? <X size={26} aria-hidden='true' /> : <Headphones size={26} aria-hidden='true' />}
          {canChat && <span style={{ position: 'absolute', bottom: 4, right: 4, width: 12, height: 12, borderRadius: '50%', background: available ? '#22c55e' : '#94a3b8', boxShadow: '0 0 0 2px white' }} aria-hidden='true' />}
          {waiting.length > 0 && !open && (
            <span aria-hidden='true' style={{ position: 'absolute', top: -2, right: -2, minWidth: 22, height: 22, padding: '0 6px', borderRadius: 999, background: theme.danger, color: 'white', fontSize: 12, fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center', boxShadow: '0 0 0 2px white' }}>{waiting.length}</span>
          )}
        </button>
      </div>
    </>
  )
}

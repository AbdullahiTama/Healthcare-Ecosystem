// The floating chat bubble at the bottom right of CareHub (carehub_20270404, carehub_20270405), as on most websites:
//   mode 'customer'  signed-in business owners and staff, affiliates and referral agents (support_* functions);
//   mode 'guest'     visitors who are not signed in (POST /api/support-guest; the chat key stays in this browser).
// Every message is saved with a reference whether or not anyone is online.
//
// Fast: messages appear the moment they are sent, replies arrive through the conversation's live channel (with polling
// as the safety net), the other side's typing and presence are shown, and a reply that arrives while the panel is
// closed shows a preview above the bubble, a badge and (if allowed) a soft chime.
//
// Honest: "A support agent is online" only when support_public_info() reports an available agent with the desk open;
// otherwise the panel says nobody is online and when to expect a reply. It never claims round-the-clock cover.
//
// Connected (carehub_20270406): an open chat says where the customer stands: "Connecting you to an agent…" with
// their place in the queue, "Our agents are busy" after a couple of minutes, "You're chatting with Ada" once an
// agent has the chat (with "Ada joined the chat" in the conversation and a chime), or that nobody is online.
// Customers and visitors can send pictures and PDFs.
//
// `businessId`: the business a signed-in chat is about (null for affiliates and agents).
// `onShowAll`: optional; opens the full Help & Support page.

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { MessageCircle, X, ChevronLeft, MessageSquarePlus, CheckCircle2 } from 'lucide-react'
import { Loading, ErrorState, Select, Textarea, Input, TealBtn, GhostBtn } from '../../components/ui/index'
import { theme } from '../../styles/theme'
import { supportRepository } from './repositories'
import { guestRepository, guestProfile } from './repositories/guest'
import { useLiveConversation } from './hooks/useLiveConversation'
import { playChime, markSeen, unreadRows, useSoundPreference } from './hooks/useChatAlerts'
import { ChatMessages, ChatComposer, useOptimisticSend, CHAT_CSS, srOnly } from './components/ChatParts'
import { subscribeChanges, openLiveChannel } from '../../lib/realtime'
import {
  statusMeta, isAgentOnline, liveStatusText, chatSubject, formatDateTime, readableError, MESSAGE_MAX, connectionState, agentEventLines,
} from './services/support'

const { navy, gray500, gray600, tealDeep } = theme
export const REFRESH_CLOSED_MS = 60000
export const REFRESH_OPEN_MS = 20000
const RECENT_LIMIT = 5
const NAME_MAX = 80

// The same panel over two back ends.
function useAdapter(mode, businessId) {
  return useMemo(() => (mode === 'guest' ? {
    mode,
    list: () => guestRepository.list(),
    create: ({ name, email, category, message, website }) => guestRepository.start({ name, email, category, message, website }),
    conversation: (id) => guestRepository.conversation(id),
    reply: (id, text, files = []) => (files.length ? guestRepository.reply(id, text, files) : guestRepository.reply(id, text)),
    fileUrl: (id, attachment) => guestRepository.fileUrl(id, attachment),
  } : {
    mode,
    list: () => supportRepository.myConversations(businessId),
    create: ({ category, message }) => supportRepository.create({ businessId, category, subject: chatSubject(message), message }),
    conversation: (id) => supportRepository.conversation(id),
    reply: (id, text, files = []) => (files.length ? supportRepository.reply(id, text, files) : supportRepository.reply(id, text)),
    fileUrl: (_id, attachment) => supportRepository.fileUrl(attachment),
  }), [mode, businessId])
}

function StatusDot({ online, size = 10 }) {
  return <span aria-hidden='true' style={{ display: 'inline-block', width: size, height: size, borderRadius: '50%', flexShrink: 0, background: online ? '#22c55e' : '#94a3b8', boxShadow: '0 0 0 2px white' }} />
}

function LiveStatus({ info }) {
  const online = isAgentOnline(info)
  const { title, detail } = liveStatusText(info)
  return (
    <div role='status' style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '12px 14px', borderRadius: 12, background: online ? theme.successBg : theme.gray50, fontSize: 13, lineHeight: 1.45 }}>
      <span style={{ marginTop: 4 }}><StatusDot online={online} /></span>
      <span><strong style={{ display: 'block', color: navy }}>{title}</strong><span style={{ color: gray600 }}>{detail}</span></span>
    </div>
  )
}

function Home({ info, rows, unreadIds, loading, error, onRetry, onNew, onOpen, onShowAll, guest }) {
  const recent = rows.filter((r) => r.status !== 'closed').slice(0, RECENT_LIMIT)
  return (
    <div style={{ padding: 16, display: 'grid', gap: 14, alignContent: 'start', overflowY: 'auto', flex: 1 }}>
      {loading && !info ? <Loading text='Loading support…' /> : error ? <ErrorState message={error} onRetry={onRetry} /> : (
        <>
          <LiveStatus info={info} />
          <TealBtn onClick={onNew}><MessageSquarePlus size={15} aria-hidden='true' /> Start a new chat</TealBtn>
          <div>
            <h3 style={{ fontSize: 13, color: gray600, margin: '4px 0 8px' }}>Your conversations</h3>
            {recent.length === 0 ? (
              <div style={{ fontSize: 13, color: gray500 }}>{guest ? 'No conversations on this device yet. Start a chat and replies will appear here.' : 'No open conversations. Start a chat and the support team will reply here.'}</div>
            ) : (
              <ul aria-label='Your conversations' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 6 }}>
                {recent.map((r) => {
                  const unread = unreadIds.has(r.id)
                  return (
                    <li key={r.id}>
                      <button onClick={() => onOpen(r.id)} style={{ width: '100%', textAlign: 'left', padding: '10px 12px', borderRadius: 10, border: `1px solid ${unread ? tealDeep : theme.gray200}`, background: 'white', cursor: 'pointer', display: 'flex', gap: 10, alignItems: 'center' }}>
                        <span style={{ flex: 1, minWidth: 0 }}>
                          <span style={{ display: 'block', fontWeight: 700, color: navy, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.subject}</span>
                          <span style={{ display: 'block', fontSize: 12, color: unread ? tealDeep : gray500, marginTop: 2 }}>
                            {unread ? 'New reply from support' : statusMeta(r.status).customer} · {formatDateTime(r.last_activity_at)}
                          </span>
                        </span>
                        {unread && <span aria-label='unread' style={{ width: 9, height: 9, borderRadius: '50%', background: theme.danger, flexShrink: 0 }} />}
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
          {onShowAll && <GhostBtn onClick={onShowAll} style={{ justifySelf: 'start' }}>See all requests</GhostBtn>}
          {guest && <div style={{ fontSize: 11, color: gray500 }}>Your chats are remembered on this device so you can come back to them. Have an account? Sign in to see all your requests.</div>}
        </>
      )}
    </div>
  )
}

function NewChat({ info, adapter, onCreated }) {
  const guest = adapter.mode === 'guest'
  const categories = info?.categories || []
  const profile = useMemo(() => (guest ? guestProfile() : {}), [guest])
  const [form, setForm] = useState({ name: profile.name || '', email: profile.email || '', category: '', message: '', website: '' })
  const [errors, setErrors] = useState({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))

  const submit = async () => {
    if (busy) return
    const text = form.message.trim()
    const found = {}
    if (guest) {
      if (form.name.trim().length < 2) found.name = 'Enter your name.'
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(form.email.trim())) found.email = 'Enter a valid email address so we can tell you when we reply.'
    }
    if (!form.category) found.category = 'Choose what your message is about.'
    if (!text) found.message = 'Write a message.'
    else if (text.length > MESSAGE_MAX) found.message = `Use ${MESSAGE_MAX} characters or fewer.`
    setErrors(found)
    if (Object.keys(found).length) return
    setBusy(true); setError('')
    try {
      const created = await adapter.create({ name: form.name.trim(), email: form.email.trim(), category: form.category, message: text, website: form.website })
      onCreated(created)
    } catch (err) {
      console.error('[support-chat] create failed', err?.message)
      setError(readableError(err))
      setBusy(false)
    }
  }

  return (
    <form onSubmit={(e) => { e.preventDefault(); submit() }} noValidate style={{ padding: 16, display: 'grid', gap: 12, alignContent: 'start', overflowY: 'auto', flex: 1 }}>
      <LiveStatus info={info} />
      {error && <div role='alert' style={{ color: theme.danger, fontSize: 13 }}>{error}</div>}
      {guest && (
        <>
          <Input label='Your name' id='chat-name' value={form.name} onChange={set('name')} required error={errors.name} maxLength={NAME_MAX} autoComplete='name' />
          <Input label='Email' id='chat-email' type='email' value={form.email} onChange={set('email')} required error={errors.email} maxLength={254} autoComplete='email'
            helperText='Only used to tell you when we reply.' />
          {/* Honeypot: hidden from people and assistive technology; automated form-fillers tend to complete it. */}
          <div aria-hidden='true' style={srOnly}><label htmlFor='chat-website'>Website</label><input id='chat-website' tabIndex={-1} autoComplete='off' value={form.website} onChange={(e) => set('website')(e.target.value)} /></div>
        </>
      )}
      <Select label='What is it about?' id='chat-category' value={form.category} onChange={set('category')} required error={errors.category}
        options={categories.map((c) => ({ value: c.key, label: c.label }))} placeholder='Choose a category' />
      <Textarea label='Message' id='chat-message' value={form.message} onChange={set('message')} rows={4} required error={errors.message} maxLength={MESSAGE_MAX}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent?.isComposing) { e.preventDefault(); submit() } }}
        helperText='Never share passwords or card numbers. Shift+Enter for a new line.' />
      <TealBtn type='submit' disabled={busy}>{busy ? 'Starting chat…' : 'Start chat'}</TealBtn>
    </form>
  )
}

const BANNER_TONE = {
  connected: { bg: theme.successBg, dot: true },
  away: { bg: theme.gray50, dot: false },
  connecting: { bg: '#eff6ff', dot: null },
  busy: { bg: '#fff7e6', dot: null },
  offline: { bg: theme.gray50, dot: false },
}

// "Connecting you to an agent…" / "You're chatting with Ada": announced to screen readers as it changes.
function ConnectionBanner({ state }) {
  if (!state) return null
  const tone = BANNER_TONE[state.kind]
  return (
    <div role='status' aria-live='polite' data-connection={state.kind}
      style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '10px 16px', background: tone.bg, borderBottom: `1px solid ${theme.gray100}`, fontSize: 12, lineHeight: 1.45 }}>
      <span style={{ marginTop: 3 }}>{tone.dot === null ? <span className='chl-dots' aria-hidden='true' style={{ display: 'inline-flex', gap: 3, color: tealDeep }}><span /><span /><span /></span> : <StatusDot online={tone.dot} size={9} />}</span>
      <span><strong style={{ display: 'block', color: navy, fontSize: 13 }}>{state.title}</strong><span style={{ color: gray600 }}>{state.detail}</span></span>
    </div>
  )
}

const WAIT_TICK_MS = 15000

function ChatThread({ ticketId, created, adapter, info, sound }) {
  const live = useLiveConversation(ticketId, adapter.conversation, { role: 'customer', postgres: adapter.mode === 'customer' })
  const { loading, error, data, reload, peerTyping, peerPresent, sendTyping } = live
  const send = useCallback((text, files = []) => adapter.reply(ticketId, text, files), [adapter, ticketId])
  const openFile = useCallback((attachment) => adapter.fileUrl(ticketId, attachment), [adapter, ticketId])
  const { pending, submit, retry, discard } = useOptimisticSend(send, reload)
  const t = data?.ticket

  // Everything shown in an open chat counts as read.
  useEffect(() => { if (t) markSeen(ticketId, t.last_activity_at) }, [ticketId, t])

  // How long this browser has seen the chat waiting for an agent: after a while the banner says so honestly.
  const queued = !!t && !t.agent && t.queue_position != null
  const queuedSince = useRef(null)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!queued) { queuedSince.current = null; return undefined }
    if (!queuedSince.current) queuedSince.current = Date.now()
    const timer = setInterval(() => setNow(Date.now()), WAIT_TICK_MS)
    return () => clearInterval(timer)
  }, [queued])
  const waitingMs = queued && queuedSince.current ? now - queuedSince.current : 0

  // An agent picking up the chat is news: a chime (if sounds are on), and the banner and a line in the chat say so.
  const agentName = t?.agent?.name || null
  const lastAgent = useRef(undefined)
  useEffect(() => {
    if (!t) return
    if (lastAgent.current !== undefined && agentName && agentName !== lastAgent.current && sound) playChime()
    lastAgent.current = agentName
  }, [t, agentName, sound])

  if (loading && !data) return <div style={{ padding: 16 }}><Loading text='Loading conversation…' /></div>
  if (error) return <div style={{ padding: 16 }}><ErrorState message={error} onRetry={() => reload()} /></div>
  const closed = t.status === 'closed'
  const connection = connectionState(t, { waitingMs, info })
  return (
    <>
      <div style={{ padding: '10px 16px', borderBottom: `1px solid ${theme.gray100}`, fontSize: 12, color: gray500 }}>
        <strong style={{ display: 'block', color: navy, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.subject}</strong>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          {peerPresent && <StatusDot online size={8} />}{peerPresent ? 'A support agent is in this chat' : statusMeta(t.status).customer} · Ref {t.reference}
        </span>
      </div>
      <ConnectionBanner state={connection} />
      <ChatMessages messages={data.messages} pending={pending} viewer='customer' peerTyping={peerTyping} typingLabel={`${agentName || 'CareHub Support'} is typing…`}
        onRetry={retry} onDiscard={discard} events={agentEventLines(data.agent_events)} openFile={openFile}
        intro={created && (
          <div role='status' style={{ fontSize: 12, color: theme.success, background: theme.successBg, padding: '8px 10px', borderRadius: 10 }}>
            Message received. Your reference is <strong>{created.reference}</strong>. Replies appear here{adapter.mode === 'guest' ? ' and we will email you too' : ' and we will let you know by email'}.
          </div>
        )} />
      {closed ? (
        <div role='status' style={{ padding: 16, fontSize: 13, color: gray600, borderTop: `1px solid ${theme.gray100}` }}>This conversation is closed. Start a new chat and mention {t.reference} if you need more help.</div>
      ) : (
        <ChatComposer id='chat-reply' onSend={submit} onTyping={sendTyping} allowFiles
          above={t.status === 'resolved' && <div role='status' style={{ display: 'flex', gap: 6, fontSize: 12, color: theme.success }}><CheckCircle2 size={14} aria-hidden='true' /> Marked resolved. Replying reopens it.</div>} />
      )}
    </>
  )
}

export default function SupportLauncher({ mode = 'customer', businessId = null, onShowAll }) {
  const adapter = useAdapter(mode, businessId)
  const [open, setOpen] = useState(false)
  const [view, setView] = useState({ name: 'home' })   // home | new | { name: 'thread', id, created }
  const [state, setState] = useState({ loading: true, error: null, info: null, rows: [] })
  const [peek, setPeek] = useState(null)
  const [sound] = useSoundPreference(true)
  const buttonRef = useRef(null)
  const panelRef = useRef(null)
  const headingId = useId()
  const panelId = useId()
  const openRef = useRef(open)
  openRef.current = open
  const viewRef = useRef(view)
  viewRef.current = view
  const knownUnread = useRef(null)

  const load = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setState((s) => ({ ...s, loading: true, error: null }))
    try {
      const [info, rows] = await Promise.all([supportRepository.publicInfo(), adapter.list()])
      setState({ loading: false, error: null, info, rows: Array.isArray(rows) ? rows : [] })
    } catch (err) {
      console.warn('[support-chat] load failed', err?.message)
      // a failed background refresh keeps what is on screen; only a visible load shows the error
      setState((s) => (silent && s.info ? { ...s, loading: false } : { loading: false, error: readableError(err), info: s.info, rows: s.rows }))
    }
  }, [adapter])

  useEffect(() => { load({ silent: true }) }, [load])
  useEffect(() => {
    const tick = () => { if (document.visibilityState !== 'hidden') load({ silent: true }) }
    const interval = setInterval(tick, open ? REFRESH_OPEN_MS : REFRESH_CLOSED_MS)
    document.addEventListener('visibilitychange', tick)
    return () => { clearInterval(interval); document.removeEventListener('visibilitychange', tick) }
  }, [open, load])

  // Instant: a change to one of my conversations refreshes the list (and so the badge) straight away.
  const refreshSoon = useRef(null)
  const signal = useCallback(() => { clearTimeout(refreshSoon.current); refreshSoon.current = setTimeout(() => load({ silent: true }), 150) }, [load])
  useEffect(() => () => clearTimeout(refreshSoon.current), [])
  useEffect(() => {
    if (mode !== 'customer') return undefined
    return subscribeChanges({ table: 'support_tickets', event: '*' }, signal, () => {})   // RLS: only my own conversations
  }, [mode, signal])
  // Visitors: listen on the live channel of their most recent open chat; refresh it on a change.
  const guestChat = mode === 'guest' ? state.rows.find((r) => r.status !== 'closed' && r.live_key) : null
  const guestChatId = guestChat?.id
  const guestLiveKey = guestChat?.live_key
  useEffect(() => {
    if (!guestChatId || !guestLiveKey) return undefined
    const ch = openLiveChannel(`support-live:${guestLiveKey}`, {
      events: ['changed'],
      onEvent: () => { adapter.conversation(guestChatId).catch(() => {}).finally(signal) },
    })
    return () => ch.stop()
  }, [guestChatId, guestLiveKey, adapter, signal])

  // A new reply while the panel is closed (or on another conversation): preview, chime and a pulse on the bubble.
  const unread = useMemo(() => unreadRows(state.rows), [state.rows])
  const unreadIds = useMemo(() => new Set(unread.map((r) => r.id)), [unread])
  const loaded = !state.loading
  useEffect(() => {
    if (!loaded) return                                   // replies already waiting at page load are not news
    const before = knownUnread.current
    knownUnread.current = new Set(unread.map((r) => `${r.id}@${r.last_activity_at}`))
    if (!before) return                                   // the first load is not news
    const watching = (r) => openRef.current && viewRef.current.name === 'thread' && viewRef.current.id === r.id
    const news = unread.filter((r) => !before.has(`${r.id}@${r.last_activity_at}`) && !watching(r))
    if (!news.length) return
    if (sound) playChime()
    if (!openRef.current) setPeek(news[0])
  }, [unread, sound, loaded])

  // The conversation on screen is read, as far as the list knows too (the two can briefly disagree on timestamps).
  useEffect(() => {
    if (!open || view.name !== 'thread') return
    const row = state.rows.find((r) => r.id === view.id)
    if (row) markSeen(row.id, row.last_activity_at)
  }, [open, view, state.rows])

  // ?support=open (from the visitor reply e-mail) opens the chat.
  useEffect(() => {
    try { if (new URLSearchParams(window.location.search).get('support') === 'open') setOpen(true) } catch { /* no URL */ }
  }, [])

  const close = useCallback(() => {
    setOpen(false)
    setView({ name: 'home' })
    load({ silent: true })
    requestAnimationFrame(() => buttonRef.current?.focus())
  }, [load])

  const openPanel = (next = { name: 'home' }) => {
    setPeek(null)
    setOpen(true)
    setView(next)
    load({ silent: !!state.info })
  }
  const toggle = () => { if (open) close(); else openPanel(unread.length === 1 ? { name: 'thread', id: unread[0].id } : { name: 'home' }) }

  // Focus the panel when it opens or its view changes, and close on Escape.
  useEffect(() => { if (open) panelRef.current?.focus() }, [open, view.name])
  useEffect(() => {
    if (!open) return undefined
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close() } }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, close])

  const online = isAgentOnline(state.info)
  const title = view.name === 'new' ? 'New chat' : view.name === 'thread' ? 'Chat with CareHub' : 'Help & support'
  const label = `Chat with CareHub support${online ? ', an agent is online' : ''}${unread.length ? `, ${unread.length} new repl${unread.length === 1 ? 'y' : 'ies'}` : ''}`

  return (
    <>
      <style>{CHAT_CSS}</style>
      {open && (
        <div id={panelId} ref={panelRef} tabIndex={-1} role='dialog' aria-modal='false' aria-labelledby={headingId} className='chl-panel'>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '14px 12px 14px 16px', background: tealDeep, color: 'white' }}>
            {view.name !== 'home' && (
              <button type='button' onClick={() => { setView({ name: 'home' }); load({ silent: true }) }} aria-label='Back' style={{ background: 'none', border: 'none', color: 'white', cursor: 'pointer', padding: 4, display: 'flex' }}>
                <ChevronLeft size={20} aria-hidden='true' />
              </button>
            )}
            <div style={{ flex: 1, minWidth: 0 }}>
              <h2 id={headingId} style={{ margin: 0, fontSize: 16 }}>{title}</h2>
              <div style={{ fontSize: 12, opacity: 0.9, display: 'flex', alignItems: 'center', gap: 6 }}>
                <StatusDot online={online} size={8} /> {online ? 'An agent is online' : 'No agents online right now'}
              </div>
            </div>
            <button type='button' onClick={close} aria-label='Close support chat' style={{ background: 'none', border: 'none', color: 'white', cursor: 'pointer', padding: 6, display: 'flex' }}>
              <X size={20} aria-hidden='true' />
            </button>
          </div>
          {view.name === 'home' && (
            <Home info={state.info} rows={state.rows} unreadIds={unreadIds} loading={state.loading} error={state.error} onRetry={() => load()} guest={mode === 'guest'}
              onNew={() => setView({ name: 'new' })} onOpen={(id) => setView({ name: 'thread', id })} onShowAll={onShowAll ? () => { close(); onShowAll() } : null} />
          )}
          {view.name === 'new' && <NewChat info={state.info} adapter={adapter} onCreated={(c) => { setView({ name: 'thread', id: c.id, created: c }); load({ silent: true }) }} />}
          {view.name === 'thread' && <ChatThread key={view.id} ticketId={view.id} created={view.created} adapter={adapter} info={state.info} sound={sound} />}
        </div>
      )}
      {!open && peek && (
        <div className='chl-peek' role='status'>
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <strong style={{ display: 'block', fontSize: 13, color: navy }}>New reply from CareHub Support</strong>
              <span style={{ display: 'block', fontSize: 12, color: gray600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{peek.subject}</span>
            </div>
            <button type='button' onClick={() => setPeek(null)} aria-label='Dismiss' style={{ background: 'none', border: 'none', color: gray500, cursor: 'pointer', padding: 2 }}><X size={14} aria-hidden='true' /></button>
          </div>
          <button type='button' onClick={() => openPanel({ name: 'thread', id: peek.id })} style={{ marginTop: 8, background: tealDeep, color: 'white', border: 'none', borderRadius: 999, padding: '6px 14px', fontWeight: 700, fontSize: 13, cursor: 'pointer' }}>Open chat</button>
        </div>
      )}
      <div className='chl-fab'>
        <button ref={buttonRef} type='button' onClick={toggle} aria-expanded={open} aria-controls={open ? panelId : undefined} aria-label={label} title='Chat with CareHub support'
          className={`chl-fab-btn${unread.length && !open ? ' chl-attention' : ''}`} style={{ background: tealDeep }}>
          {open ? <X size={26} aria-hidden='true' /> : <MessageCircle size={28} aria-hidden='true' />}
          <span style={{ position: 'absolute', bottom: 4, right: 4 }}><StatusDot online={online} size={12} /></span>
          {unread.length > 0 && !open && (
            <span aria-hidden='true' style={{ position: 'absolute', top: -2, right: -2, minWidth: 22, height: 22, padding: '0 6px', borderRadius: 999, background: theme.danger, color: 'white', fontSize: 12, fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center', boxShadow: '0 0 0 2px white' }}>{unread.length}</span>
          )}
        </button>
      </div>
    </>
  )
}

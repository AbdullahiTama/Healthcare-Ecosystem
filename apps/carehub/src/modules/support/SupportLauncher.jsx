// Floating "Help" button and chat panel (carehub_20270404), shown on signed-in pages: the business dashboard and the
// affiliate portal. It is a quicker way into the same support conversations as Help & Support: the database decides
// who sees what, and every message is saved with a reference whether or not anyone is online.
//
// Honesty: the panel says a support agent is online only when support_public_info() reports agent_online, which is
// true only while an admin or agent has the support desk open with "available for live chat" on. Otherwise it says
// nobody is online and when to expect a reply. It never claims round-the-clock cover.
//
// `businessId`: the business the chat is about (null for affiliates).
// `onShowAll`: optional; opens the full Help & Support page.

import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { MessageCircle, X, ChevronLeft, Send, MessageSquarePlus, CheckCircle2 } from 'lucide-react'
import { Loading, ErrorState, Select, Textarea, TealBtn, GhostBtn } from '../../components/ui/index'
import { theme } from '../../styles/theme'
import { supportRepository } from './repositories'
import { useLiveConversation } from './hooks/useLiveConversation'
import {
  statusMeta, isAgentOnline, liveStatusText, chatSubject, awaitingReplyCount, formatDateTime, readableError, MESSAGE_MAX,
} from './services/support'

const { navy, gray500, gray600, tealDeep } = theme
export const REFRESH_CLOSED_MS = 120000
export const REFRESH_OPEN_MS = 30000
const RECENT_LIMIT = 5

// Panel is 380px wide on larger screens and full-screen on phones; media queries need a stylesheet, not inline styles.
const CSS = `
.chl-launcher { position: fixed; right: max(16px, env(safe-area-inset-right)); bottom: max(16px, env(safe-area-inset-bottom)); z-index: 900; }
.chl-panel { position: fixed; right: max(16px, env(safe-area-inset-right)); bottom: calc(max(16px, env(safe-area-inset-bottom)) + 68px); z-index: 901;
  width: 380px; max-width: calc(100vw - 32px); height: min(600px, calc(100dvh - 110px)); display: flex; flex-direction: column;
  background: white; border-radius: 16px; box-shadow: 0 16px 48px rgba(15, 23, 42, 0.22); overflow: hidden; }
@media (max-width: 640px) {
  .chl-panel { inset: 0; width: 100%; max-width: none; height: 100dvh; border-radius: 0; padding-bottom: env(safe-area-inset-bottom); }
}
@media (prefers-reduced-motion: no-preference) { .chl-panel { animation: chl-in 160ms ease-out; } }
@keyframes chl-in { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
`

function StatusDot({ online, size = 10 }) {
  return <span aria-hidden='true' style={{ display: 'inline-block', width: size, height: size, borderRadius: '50%', flexShrink: 0, background: online ? theme.success : gray500, boxShadow: '0 0 0 2px white' }} />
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

function Home({ info, rows, loading, error, onRetry, onNew, onOpen, onShowAll }) {
  const recent = rows.filter((r) => r.status !== 'closed').slice(0, RECENT_LIMIT)
  return (
    <div style={{ padding: 16, display: 'grid', gap: 14, alignContent: 'start', overflowY: 'auto', flex: 1 }}>
      {loading && !info ? <Loading text='Loading support…' /> : error ? <ErrorState message={error} onRetry={onRetry} /> : (
        <>
          <LiveStatus info={info} />
          <TealBtn onClick={onNew}><MessageSquarePlus size={15} aria-hidden='true' /> Start a new chat</TealBtn>
          <div>
            <h3 style={{ fontSize: 13, color: gray600, margin: '4px 0 8px' }}>Your open conversations</h3>
            {recent.length === 0 ? (
              <div style={{ fontSize: 13, color: gray500 }}>No open conversations. Start a chat and the support team will reply here.</div>
            ) : (
              <ul aria-label='Your open conversations' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 6 }}>
                {recent.map((r) => {
                  const waiting = r.status === 'awaiting_customer'
                  return (
                    <li key={r.id}>
                      <button onClick={() => onOpen(r.id)} style={{ width: '100%', textAlign: 'left', padding: '10px 12px', borderRadius: 10, border: `1px solid ${waiting ? tealDeep : theme.gray200}`, background: 'white', cursor: 'pointer' }}>
                        <span style={{ display: 'block', fontWeight: 700, color: navy, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.subject}</span>
                        <span style={{ display: 'block', fontSize: 12, color: waiting ? tealDeep : gray500, marginTop: 2 }}>
                          {waiting ? 'New reply from support' : statusMeta(r.status).customer} · {formatDateTime(r.last_activity_at)}
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
          {onShowAll && <GhostBtn onClick={onShowAll} style={{ justifySelf: 'start' }}>See all requests</GhostBtn>}
        </>
      )}
    </div>
  )
}

// Enter sends, Shift+Enter starts a new line (not while an input method is composing a character).
const sendOnEnter = (submit) => (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent?.isComposing) { e.preventDefault(); submit() }
}

function NewChat({ info, businessId, onCreated }) {
  const categories = info?.categories || []
  const [category, setCategory] = useState('')
  const [message, setMessage] = useState('')
  const [errors, setErrors] = useState({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const submit = async () => {
    if (busy) return
    const text = message.trim()
    const found = {}
    if (!category) found.category = 'Choose what your message is about.'
    if (!text) found.message = 'Write a message.'
    else if (text.length > MESSAGE_MAX) found.message = `Use ${MESSAGE_MAX} characters or fewer.`
    setErrors(found)
    if (Object.keys(found).length) return
    setBusy(true); setError('')
    try {
      const created = await supportRepository.create({ businessId, category, subject: chatSubject(text), message: text })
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
      <Select label='What is it about?' id='chat-category' value={category} onChange={setCategory} required error={errors.category}
        options={categories.map((c) => ({ value: c.key, label: c.label }))} placeholder='Choose a category' />
      <Textarea label='Message' id='chat-message' value={message} onChange={setMessage} rows={5} required error={errors.message} maxLength={MESSAGE_MAX}
        onKeyDown={sendOnEnter(submit)} helperText='Never share passwords or card numbers. Shift+Enter for a new line.' />
      <TealBtn type='submit' disabled={busy}><Send size={15} aria-hidden='true' /> {busy ? 'Sending…' : 'Send'}</TealBtn>
    </form>
  )
}

function ChatThread({ ticketId, created }) {
  const { loading, error, data, reload } = useLiveConversation(ticketId, supportRepository.conversation)
  const [reply, setReply] = useState('')
  const [busy, setBusy] = useState(false)
  const [sendError, setSendError] = useState('')
  const logRef = useRef(null)
  const count = data?.messages?.length || 0

  useEffect(() => { const el = logRef.current; if (el) el.scrollTop = el.scrollHeight }, [count])

  const send = async () => {
    const text = reply.trim()
    if (busy || !text) return
    if (text.length > MESSAGE_MAX) { setSendError(`Use ${MESSAGE_MAX} characters or fewer.`); return }
    setBusy(true); setSendError('')
    try { await supportRepository.reply(ticketId, text); setReply(''); await reload({ silent: true }) }
    catch (err) { console.error('[support-chat] reply failed', err?.message); setSendError(readableError(err)) }
    setBusy(false)
  }

  if (loading && !data) return <div style={{ padding: 16 }}><Loading text='Loading conversation…' /></div>
  if (error) return <div style={{ padding: 16 }}><ErrorState message={error} onRetry={() => reload()} /></div>
  const t = data.ticket
  const closed = t.status === 'closed'
  return (
    <>
      <div style={{ padding: '10px 16px', borderBottom: `1px solid ${theme.gray100}`, fontSize: 12, color: gray500 }}>
        <strong style={{ display: 'block', color: navy, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.subject}</strong>
        Reference {t.reference} · {statusMeta(t.status).customer}
      </div>
      <div ref={logRef} role='log' aria-live='polite' aria-label='Messages' style={{ flex: 1, overflowY: 'auto', padding: 16, display: 'grid', gap: 8, alignContent: 'start' }}>
        {created && (
          <div role='status' style={{ fontSize: 12, color: theme.success, background: theme.successBg, padding: '8px 10px', borderRadius: 10 }}>
            Message received. Your reference is <strong>{created.reference}</strong>; replies appear here and we will let you know by email.
          </div>
        )}
        {data.messages.map((m) => {
          const fromSupport = m.author_kind === 'support'
          return (
            <div key={m.id} style={{ justifySelf: fromSupport ? 'start' : 'end', maxWidth: '85%', padding: '8px 12px', borderRadius: 14, background: fromSupport ? theme.tealMist : theme.gray50, border: `1px solid ${theme.gray200}` }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: fromSupport ? tealDeep : gray600, marginBottom: 2 }}>{fromSupport ? m.author_name : m.mine ? 'You' : (m.author_name || 'Your team')} · {formatDateTime(m.created_at)}</div>
              <div style={{ fontSize: 14, color: navy, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{m.body}</div>
            </div>
          )
        })}
      </div>
      {closed ? (
        <div role='status' style={{ padding: 16, fontSize: 13, color: gray600, borderTop: `1px solid ${theme.gray100}` }}>This conversation is closed. Start a new chat and mention {t.reference} if you need more help.</div>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); send() }} noValidate style={{ padding: 12, borderTop: `1px solid ${theme.gray100}`, display: 'grid', gap: 8 }}>
          {t.status === 'resolved' && <div role='status' style={{ display: 'flex', gap: 6, fontSize: 12, color: theme.success }}><CheckCircle2 size={14} aria-hidden='true' /> Marked resolved. Replying reopens it.</div>}
          {sendError && <div role='alert' style={{ color: theme.danger, fontSize: 12 }}>{sendError}</div>}
          <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
            <div style={{ flex: 1 }}>
              <label htmlFor='chat-reply' style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>Your message</label>
              <textarea id='chat-reply' value={reply} onChange={(e) => setReply(e.target.value)} onKeyDown={sendOnEnter(send)} rows={2} maxLength={MESSAGE_MAX}
                placeholder='Write a message…' style={{ width: '100%', resize: 'none', padding: '9px 12px', borderRadius: 10, border: `1px solid ${theme.gray200}`, fontSize: 14, fontFamily: 'inherit', boxSizing: 'border-box' }} />
            </div>
            <TealBtn type='submit' disabled={busy || !reply.trim()} aria-label='Send message'><Send size={16} aria-hidden='true' /></TealBtn>
          </div>
        </form>
      )}
    </>
  )
}

export default function SupportLauncher({ businessId = null, onShowAll }) {
  const [open, setOpen] = useState(false)
  const [view, setView] = useState({ name: 'home' })   // home | new | { name: 'thread', id, created }
  const [state, setState] = useState({ loading: true, error: null, info: null, rows: [] })
  const buttonRef = useRef(null)
  const panelRef = useRef(null)
  const headingId = useId()
  const panelId = useId()

  const load = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setState((s) => ({ ...s, loading: true, error: null }))
    try {
      const [info, rows] = await Promise.all([supportRepository.publicInfo(), supportRepository.myConversations(businessId)])
      setState({ loading: false, error: null, info, rows: Array.isArray(rows) ? rows : [] })
    } catch (err) {
      console.warn('[support-chat] load failed', err?.message)
      // a failed background refresh keeps what is on screen; only a visible load shows the error
      setState((s) => (silent && s.info ? { ...s, loading: false } : { loading: false, error: readableError(err), info: s.info, rows: s.rows }))
    }
  }, [businessId])

  useEffect(() => { load({ silent: true }) }, [load])
  useEffect(() => {
    const tick = () => { if (document.visibilityState !== 'hidden') load({ silent: true }) }
    const interval = setInterval(tick, open ? REFRESH_OPEN_MS : REFRESH_CLOSED_MS)
    return () => clearInterval(interval)
  }, [open, load])

  const close = useCallback(() => {
    setOpen(false)
    setView({ name: 'home' })
    load({ silent: true })
    requestAnimationFrame(() => buttonRef.current?.focus())
  }, [load])

  const toggle = () => {
    if (open) { close(); return }
    setOpen(true)
    load({ silent: !!state.info })
  }

  // Focus the panel when it opens or its view changes, and close on Escape.
  useEffect(() => { if (open) panelRef.current?.focus() }, [open, view.name])
  useEffect(() => {
    if (!open) return undefined
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close() } }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, close])

  const online = isAgentOnline(state.info)
  const unread = awaitingReplyCount(state.rows)
  const title = view.name === 'new' ? 'New chat' : view.name === 'thread' ? 'Conversation' : 'Help & support'
  const label = `Help: chat with CareHub support${online ? ', an agent is online' : ''}${unread ? `, ${unread} conversation${unread === 1 ? '' : 's'} waiting for your reply` : ''}`

  return (
    <>
      <style>{CSS}</style>
      {open && (
        <div id={panelId} ref={panelRef} tabIndex={-1} role='dialog' aria-modal='false' aria-labelledby={headingId} className='chl-panel'>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '12px 12px 12px 16px', background: tealDeep, color: 'white' }}>
            {view.name !== 'home' && (
              <button type='button' onClick={() => { setView({ name: 'home' }); load({ silent: true }) }} aria-label='Back' style={{ background: 'none', border: 'none', color: 'white', cursor: 'pointer', padding: 4, display: 'flex' }}>
                <ChevronLeft size={20} aria-hidden='true' />
              </button>
            )}
            <h2 id={headingId} style={{ margin: 0, fontSize: 16, flex: 1, display: 'flex', alignItems: 'center', gap: 8 }}>
              {title} <StatusDot online={online} size={8} />
              <span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>{online ? 'an agent is online' : 'no agents online'}</span>
            </h2>
            <button type='button' onClick={close} aria-label='Close support chat' style={{ background: 'none', border: 'none', color: 'white', cursor: 'pointer', padding: 6, display: 'flex' }}>
              <X size={20} aria-hidden='true' />
            </button>
          </div>
          {view.name === 'home' && (
            <Home info={state.info} rows={state.rows} loading={state.loading} error={state.error} onRetry={() => load()}
              onNew={() => setView({ name: 'new' })} onOpen={(id) => setView({ name: 'thread', id })} onShowAll={onShowAll ? () => { close(); onShowAll() } : null} />
          )}
          {view.name === 'new' && <NewChat info={state.info} businessId={businessId} onCreated={(c) => { setView({ name: 'thread', id: c.id, created: c }); load({ silent: true }) }} />}
          {view.name === 'thread' && <ChatThread key={view.id} ticketId={view.id} created={view.created} />}
        </div>
      )}
      <div className='chl-launcher'>
        <button ref={buttonRef} type='button' onClick={toggle} aria-expanded={open} aria-controls={open ? panelId : undefined} aria-label={label}
          style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', gap: 8, minHeight: 52, padding: '0 18px', borderRadius: 999, border: 'none', background: tealDeep, color: 'white', fontWeight: 700, fontSize: 15, cursor: 'pointer', boxShadow: '0 8px 24px rgba(15, 23, 42, 0.25)' }}>
          {open ? <X size={20} aria-hidden='true' /> : <MessageCircle size={20} aria-hidden='true' />}
          <span aria-hidden='true'>Help</span>
          <span style={{ position: 'absolute', top: 6, left: 30 }}><StatusDot online={online} size={9} /></span>
          {unread > 0 && (
            <span aria-hidden='true' style={{ position: 'absolute', top: -4, right: -4, minWidth: 20, height: 20, padding: '0 6px', borderRadius: 999, background: theme.danger, color: 'white', fontSize: 11, fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{unread}</span>
          )}
        </button>
      </div>
    </>
  )
}

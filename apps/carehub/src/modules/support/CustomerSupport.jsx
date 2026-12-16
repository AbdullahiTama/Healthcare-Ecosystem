// Help & Support for customers: business owners and staff (Dashboard → Help & Support), affiliates (/affiliate) and any
// signed-in CareHub user. Conversations are saved immediately with a reference number, whether or not anyone from
// support is working at that moment; the copy says so plainly and never claims a live agent is online.
//
// `businessId`: the business the request is about (null for affiliates and people without a business).
// `embedded`: rendered inside another page's card, so no page title.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { LifeBuoy, MessageSquarePlus, ChevronLeft, Send, Clock, CheckCircle2 } from 'lucide-react'
import { Card, TealBtn, GhostBtn, Loading, ErrorState, Empty, Pill, Input, Select, Textarea } from '../../components/ui/index'
import { theme } from '../../styles/theme'
import { supportRepository } from './repositories'
import { statusMeta, validateNewConversation, availabilityText, formatDateTime, readableError, MESSAGE_MAX } from './services/support'

const { navy, gray600, gray500, tealDeep, fontDisplay } = theme

function Availability({ info }) {
  return (
    <div role='note' style={{ display: 'flex', gap: 8, alignItems: 'flex-start', padding: '12px 14px', borderRadius: 10, background: theme.infoBg, color: theme.info, fontSize: 13, lineHeight: 1.5 }}>
      <Clock size={16} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden='true' />
      <span>{availabilityText(info)}</span>
    </div>
  )
}

function NewConversation({ info, businessId, onCreated, onCancel }) {
  const [form, setForm] = useState({ category: '', subject: '', message: '' })
  const [errors, setErrors] = useState({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const categories = info?.categories || []
  const selected = categories.find((c) => c.key === form.category)
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))

  const submit = async (e) => {
    e.preventDefault()
    const found = validateNewConversation(form)
    setErrors(found)
    if (Object.keys(found).length) return
    setBusy(true); setError('')
    try {
      const created = await supportRepository.create({ businessId, category: form.category, subject: form.subject.trim(), message: form.message.trim() })
      onCreated(created)
    } catch (err) {
      console.error('[support] create failed', err?.message)
      setError(readableError(err))
      setBusy(false)
    }
  }

  return (
    <Card style={{ padding: 'clamp(16px, 4vw, 24px)' }}>
      <h2 style={{ fontSize: 18, color: navy, marginTop: 0 }}>New support request</h2>
      <Availability info={info} />
      {error && <div role='alert' style={{ marginTop: 12, color: theme.danger, fontSize: 13 }}>{error}</div>}
      <form onSubmit={submit} noValidate style={{ display: 'grid', gap: 12, marginTop: 14 }}>
        <Select label='What is it about?' id='sup-category' value={form.category} onChange={set('category')} required error={errors.category}
          options={categories.map((c) => ({ value: c.key, label: c.label }))} placeholder='Choose a category' />
        {selected?.description && <div style={{ fontSize: 12, color: gray500, marginTop: -6 }}>{selected.description}</div>}
        <Input label='Summary' id='sup-subject' value={form.subject} onChange={set('subject')} required error={errors.subject} maxLength={160} placeholder='e.g. My card was charged twice' />
        <Textarea label='Describe the issue' id='sup-message' value={form.message} onChange={set('message')} rows={6} required error={errors.message} maxLength={MESSAGE_MAX}
          helperText='Include what you were doing and any reference numbers. Never share passwords or card numbers.' />
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <TealBtn type='submit' disabled={busy}><Send size={15} aria-hidden='true' /> {busy ? 'Sending…' : 'Send request'}</TealBtn>
          <GhostBtn type='button' onClick={onCancel}>Cancel</GhostBtn>
        </div>
      </form>
    </Card>
  )
}

function Thread({ ticketId, onBack }) {
  const [state, setState] = useState({ loading: true, error: null, data: null })
  const [reply, setReply] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    setState((s) => ({ ...s, loading: true, error: null }))
    try { setState({ loading: false, error: null, data: await supportRepository.conversation(ticketId) }) }
    catch (err) { setState({ loading: false, error: readableError(err), data: null }) }
  }, [ticketId])
  useEffect(() => { load() }, [load])

  const send = async (e) => {
    e.preventDefault()
    const text = reply.trim()
    if (!text) { setError('Write a message.'); return }
    setBusy(true); setError('')
    try { await supportRepository.reply(ticketId, text); setReply(''); await load() }
    catch (err) { setError(readableError(err)) }
    setBusy(false)
  }

  if (state.loading && !state.data) return <Loading text='Loading conversation…' />
  if (state.error) return <ErrorState message={state.error} onRetry={load} />
  const t = state.data.ticket
  const st = statusMeta(t.status)
  return (
    <Card style={{ padding: 'clamp(14px, 4vw, 22px)' }}>
      <GhostBtn onClick={onBack}><ChevronLeft size={15} aria-hidden='true' /> All requests</GhostBtn>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', margin: '10px 0 4px' }}>
        <h2 style={{ fontSize: 18, color: navy, margin: 0 }}>{t.subject}</h2>
        <Pill label={st.customer} type={st.tone} />
      </div>
      <div style={{ fontSize: 12, color: gray500 }}>Reference <strong>{t.reference}</strong> · {t.category_label || t.category} · opened {formatDateTime(t.created_at)}</div>
      <ol aria-label='Messages' style={{ listStyle: 'none', padding: 0, margin: '16px 0', display: 'grid', gap: 10 }}>
        {state.data.messages.map((m) => {
          const fromSupport = m.author_kind === 'support'
          return (
            <li key={m.id} style={{ justifySelf: fromSupport ? 'start' : 'end', maxWidth: 'min(640px, 92%)', padding: '10px 14px', borderRadius: 12, background: fromSupport ? theme.tealMist : theme.gray50, border: `1px solid ${theme.gray200}` }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: fromSupport ? tealDeep : gray600, marginBottom: 4 }}>{fromSupport ? m.author_name : m.mine ? 'You' : (m.author_name || 'Your team')} · {formatDateTime(m.created_at)}</div>
              <div style={{ fontSize: 14, color: navy, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{m.body}</div>
            </li>
          )
        })}
      </ol>
      {t.status === 'closed' ? (
        <div role='status' style={{ fontSize: 13, color: gray600 }}>This conversation is closed. Start a new request and mention {t.reference} if you need more help.</div>
      ) : (
        <form onSubmit={send} noValidate>
          {t.status === 'resolved' && <div role='status' style={{ display: 'flex', gap: 6, fontSize: 13, color: theme.success, marginBottom: 8 }}><CheckCircle2 size={15} aria-hidden='true' /> Marked resolved. Replying reopens it.</div>}
          {error && <div role='alert' style={{ color: theme.danger, fontSize: 13, marginBottom: 8 }}>{error}</div>}
          <Textarea label='Your reply' id='sup-reply' value={reply} onChange={setReply} rows={4} maxLength={MESSAGE_MAX} />
          <TealBtn type='submit' disabled={busy} style={{ marginTop: 8 }}><Send size={15} aria-hidden='true' /> {busy ? 'Sending…' : 'Send reply'}</TealBtn>
        </form>
      )}
    </Card>
  )
}

export default function CustomerSupport({ businessId = null, embedded = false }) {
  const [searchParams, setSearchParams] = useSearchParams()
  const [state, setState] = useState({ loading: true, error: null, info: null, rows: [] })
  const [mode, setMode] = useState('list')
  const [created, setCreated] = useState(null)
  const openTicket = searchParams.get('ticket')

  const load = useCallback(async () => {
    setState((s) => ({ ...s, loading: true, error: null }))
    try {
      const [info, rows] = await Promise.all([supportRepository.publicInfo(), supportRepository.myConversations(businessId)])
      setState({ loading: false, error: null, info, rows: Array.isArray(rows) ? rows : [] })
    } catch (err) {
      console.error('[support] load failed', err?.message)
      setState({ loading: false, error: readableError(err), info: null, rows: [] })
    }
  }, [businessId])
  useEffect(() => { load() }, [load])

  const showTicket = (id) => {
    const next = new URLSearchParams(searchParams)
    if (id) next.set('ticket', id); else next.delete('ticket')
    setSearchParams(next, { replace: false })
  }

  const header = !embedded && (
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 16 }}>
      <div>
        <h1 style={{ fontFamily: fontDisplay, fontSize: 'clamp(22px, 3vw, 26px)', color: navy, margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}><LifeBuoy size={22} aria-hidden='true' /> Help & Support</h1>
        <div style={{ fontSize: 13, color: gray600, marginTop: 4 }}>Ask the CareHub team about payments, your plan, verification or anything that is not working.</div>
      </div>
      {mode === 'list' && !openTicket && <TealBtn onClick={() => { setCreated(null); setMode('new') }}><MessageSquarePlus size={15} aria-hidden='true' /> New request</TealBtn>}
    </div>
  )

  const rows = state.rows
  const list = useMemo(() => rows, [rows])

  let content
  if (openTicket) content = <Thread ticketId={openTicket} onBack={() => { showTicket(null); load() }} />
  else if (state.loading && !state.info) content = <Loading text='Loading support…' />
  else if (state.error) content = <ErrorState message={state.error} onRetry={load} />
  else if (mode === 'new') {
    content = <NewConversation info={state.info} businessId={businessId} onCancel={() => setMode('list')}
      onCreated={(c) => { setCreated(c); setMode('list'); load() }} />
  } else {
    content = (
      <>
        {created && (
          <div role='status' style={{ padding: '14px 16px', borderRadius: 12, background: theme.successBg, color: theme.success, fontSize: 14, marginBottom: 14, lineHeight: 1.5 }}>
            <strong>Request received.</strong> Your reference is <strong>{created.reference}</strong>. It is saved, and the support team will reply in this conversation. We will let you know by email and in CareHub when they do.
          </div>
        )}
        {embedded && <div style={{ marginBottom: 12 }}><TealBtn onClick={() => { setCreated(null); setMode('new') }}><MessageSquarePlus size={15} aria-hidden='true' /> New request</TealBtn></div>}
        {list.length === 0 ? (
          <Card><Empty title='No support requests yet' description='Start a request and the CareHub team will reply here.' action='New request' onAction={() => setMode('new')} /></Card>
        ) : (
          <Card style={{ padding: 0 }}>
            <ul aria-label='Your support requests' style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {list.map((r) => {
                const st = statusMeta(r.status)
                const waitingOnYou = r.status === 'awaiting_customer'
                return (
                  <li key={r.id} style={{ borderBottom: `1px solid ${theme.gray100}` }}>
                    <button onClick={() => showTicket(r.id)} style={{ width: '100%', textAlign: 'left', background: 'none', border: 'none', padding: '14px 16px', cursor: 'pointer', display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
                      <span style={{ minWidth: 0, flex: '1 1 240px' }}>
                        <span style={{ display: 'block', fontWeight: 700, color: navy, fontSize: 14 }}>{r.subject}</span>
                        <span style={{ display: 'block', fontSize: 12, color: gray500, marginTop: 2 }}>{r.reference} · {r.category_label || r.category} · updated {formatDateTime(r.last_activity_at)}{!r.is_mine && r.requester_name ? ` · from ${r.requester_name}` : ''}</span>
                      </span>
                      <Pill label={waitingOnYou ? 'Reply needed' : st.customer} type={waitingOnYou ? 'purple' : st.tone} />
                    </button>
                  </li>
                )
              })}
            </ul>
          </Card>
        )}
        <div style={{ marginTop: 14 }}><Availability info={state.info} /></div>
      </>
    )
  }

  return <section aria-label='Help and support'>{header}{content}</section>
}

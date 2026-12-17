// The support desk: inbox, conversation detail, replies, internal notes, assignment, status, analytics and team
// management. Used in two places: the admin console (Ops → Support) and /support-desk for support staff who are not
// platform admins. What each person may see and do is decided by the database (support_role(): support admin,
// agent, or read-only supervisor); the buttons here only follow it.
//
// This is customer support. Internal staff correspondence (internal_messages) is a different system and never shown.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Inbox, RefreshCw, Send, StickyNote, UserCheck, BarChart3, Users, ChevronLeft } from 'lucide-react'
import { Card, TealBtn, GhostBtn, Loading, ErrorState, Empty, Pill, Input, Select, Textarea, StatCard, Toast, useToast } from '../../components/ui/index'
import { theme } from '../../styles/theme'
import { supportRepository } from './repositories'
import { useLiveConversation } from './hooks/useLiveConversation'
import { useSupportPresence } from './hooks/useSupportPresence'
import { subscribeChanges } from '../../lib/realtime'
import { authClient } from '../../lib/authClient'
import { statusMeta, INBOX_VIEWS, ROLE_LABELS, formatDateTime, readableError, MESSAGE_MAX, SUPPORT_STATUS } from './services/support'
import { AttachmentList, AttachButton, DraftFiles, useFileDraft, useFileDrop, pasteFiles } from './components/ChatParts'

const { navy, gray600, gray500, tealDeep, fontDisplay } = theme
const INBOX_POLL_MS = 60000
const STATUS_OPTIONS = Object.entries(SUPPORT_STATUS).map(([value, m]) => ({ value, label: m.label }))
const MOVE_OPTIONS = ['in_progress', 'awaiting_customer', 'awaiting_support', 'resolved', 'closed'].map((v) => ({ value: v, label: SUPPORT_STATUS[v].label }))

function Detail({ ticketId, role, staff, selfId, onBack, onChanged, notify }) {
  // New customer messages appear without reloading (carehub_20270404), with polling as the fallback.
  const state = useLiveConversation(ticketId, supportRepository.conversation, { role: 'support' })
  const load = state.reload
  const [text, setText] = useState('')
  const [internal, setInternal] = useState(false)
  const [nextStatus, setNextStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const draft = useFileDraft()
  const drop = useFileDrop(draft, true)

  const act = async (fn, done) => {
    setBusy(true); setError('')
    try { await fn(); if (done) notify(done); await load({ silent: true }); onChanged() }
    catch (err) { setError(readableError(err)) }
    setBusy(false)
  }

  if (state.loading && !state.data) return <Loading text='Loading conversation…' />
  if (state.error) return <ErrorState message={state.error} onRetry={() => load()} />
  const { ticket: t, messages, events, can_act: canAct } = state.data
  const st = statusMeta(t.status)
  const assignable = staff.filter((s) => s.is_active && s.role !== 'support_supervisor')

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <GhostBtn onClick={onBack} style={{ justifySelf: 'start' }}><ChevronLeft size={15} aria-hidden='true' /> Inbox</GhostBtn>
      <Card style={{ padding: 'clamp(14px, 3vw, 20px)' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <h2 style={{ fontSize: 18, color: navy, margin: 0 }}>{t.subject}</h2>
          <Pill label={st.label} type={st.tone} />
          {t.reopened_count > 0 && <Pill label={`Reopened ×${t.reopened_count}`} type='amber' />}
        </div>
        <dl style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '6px 16px', fontSize: 13, margin: '12px 0 0' }}>
          {[['Reference', t.reference], ['Category', t.category_label || t.category], ['From', `${t.requester_name || '—'} (${t.requester_kind})`],
            ['Email', t.requester_email], ['Business', t.business_name || '—'], ['Assigned to', t.assignee_name || 'Unassigned'],
            ['Opened', formatDateTime(t.created_at)], ['First reply', formatDateTime(t.first_response_at)], ['Response target', formatDateTime(t.sla_due_at)]].map(([k, v]) => (
            <div key={k}><dt style={{ color: gray500, fontSize: 11, fontWeight: 700 }}>{k}</dt><dd style={{ margin: 0, color: navy, overflowWrap: 'anywhere' }}>{v || '—'}</dd></div>
          ))}
        </dl>
        {canAct && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 14, alignItems: 'flex-end' }}>
            {role === 'support_agent' && !t.assignee_user_id && selfId && (
              <GhostBtn disabled={busy} onClick={() => act(() => supportRepository.assign(t.id, selfId), 'Assigned to you')}>
                <UserCheck size={14} aria-hidden='true' /> Take it
              </GhostBtn>
            )}
            {role === 'support_admin' && (
              <Select label='Assign to' id='desk-assign' value={t.assignee_user_id || ''} placeholder='Unassigned' style={{ minWidth: 200 }}
                options={assignable.map((s) => ({ value: s.user_id, label: `${s.display_name} (${ROLE_LABELS[s.role]})` }))}
                onChange={(v) => act(() => supportRepository.assign(t.id, v || null), v ? 'Assigned' : 'Unassigned')} />
            )}
            <Select label='Change status' id='desk-status' value='' placeholder='Move to…' style={{ minWidth: 180 }}
              options={MOVE_OPTIONS.filter((o) => o.value !== t.status)}
              onChange={(v) => v && act(() => supportRepository.setStatus(t.id, v), `Status: ${SUPPORT_STATUS[v].label}`)} />
          </div>
        )}
        {!canAct && <div role='status' style={{ marginTop: 12, fontSize: 13, color: gray600 }}>{role === 'support_supervisor' ? 'Supervisors can read conversations but not change them.' : 'This conversation is assigned to someone else.'}</div>}
      </Card>

      <Card style={{ padding: 'clamp(14px, 3vw, 20px)' }}>
        <ol aria-label='Messages' style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 10 }}>
          {messages.map((m) => (
            <li key={m.id} style={{ padding: '10px 14px', borderRadius: 12, border: `1px ${m.is_internal ? 'dashed' : 'solid'} ${m.is_internal ? theme.warning : theme.gray200}`, background: m.is_internal ? theme.warningBg : m.author_kind === 'support' ? theme.tealMist : 'white' }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: m.is_internal ? theme.warning : m.author_kind === 'support' ? tealDeep : gray600, marginBottom: 4 }}>
                {m.is_internal ? 'Internal note · ' : ''}{m.author_name || (m.author_kind === 'customer' ? 'Customer' : 'Support')} · {formatDateTime(m.created_at)}
              </div>
              {m.body && <div style={{ fontSize: 14, color: navy, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{m.body}</div>}
              <AttachmentList attachments={m.attachments} openFile={supportRepository.fileUrl} />
            </li>
          ))}
        </ol>
        <div role='status' aria-live='polite' style={{ display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 12, color: gray600, marginTop: 10 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span aria-hidden='true' style={{ width: 8, height: 8, borderRadius: '50%', background: state.peerPresent ? '#22c55e' : '#94a3b8' }} />
            {state.peerPresent ? 'Customer is in the chat now' : 'Customer is not in the chat'}
          </span>
          {state.peerTyping && <span style={{ color: tealDeep, fontWeight: 700 }}>Customer is typing…</span>}
        </div>
        {canAct && (
          <form style={{ marginTop: 14, outline: drop.dragging ? `2px dashed ${tealDeep}` : 'none', outlineOffset: 4 }} noValidate {...drop.props} onSubmit={(e) => {
            e.preventDefault()
            const body = text.trim()
            if (!body && !draft.files.length) { setError('Write a message or attach a file.'); return }
            if (draft.preparing) return
            const files = draft.files
            act(async () => { await supportRepository.staffReply(t.id, body, { internal, nextStatus: nextStatus || null, files }); setText(''); setNextStatus(''); draft.clear() }, internal ? 'Note added' : 'Reply sent')
          }}>
            {(error || draft.error) && <div role='alert' style={{ color: theme.danger, fontSize: 13, marginBottom: 8 }}>{error || draft.error}</div>}
            <Textarea label={internal ? 'Internal note (never shown to the customer)' : 'Reply to the customer'} id='desk-reply' value={text} rows={4} maxLength={MESSAGE_MAX}
              onChange={(v) => { setText(v); if (!internal && v.trim()) state.sendTyping(true) }} onPaste={pasteFiles(draft)} />
            <div style={{ marginTop: 8 }}><DraftFiles draft={draft} /></div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', marginTop: 8 }}>
              <AttachButton draft={draft} disabled={busy} style={{ height: 36 }} />
              <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center', fontSize: 13 }}>
                <input type='checkbox' checked={internal} onChange={(e) => setInternal(e.target.checked)} /> <StickyNote size={14} aria-hidden='true' /> Internal note
              </label>
              <Select aria-label='Status after sending' id='desk-next' value={nextStatus} onChange={setNextStatus} placeholder={internal ? 'Keep status' : 'Then: awaiting customer'}
                options={[{ value: 'in_progress', label: 'Then: in progress' }, { value: 'resolved', label: 'Then: resolved' }, { value: 'closed', label: 'Then: closed' }]} style={{ minWidth: 190 }} />
              <TealBtn type='submit' disabled={busy}><Send size={14} aria-hidden='true' /> {busy ? 'Saving…' : internal ? 'Add note' : 'Send reply'}</TealBtn>
            </div>
          </form>
        )}
      </Card>

      {events && events.length > 0 && (
        <Card style={{ padding: 'clamp(14px, 3vw, 20px)' }}>
          <h3 style={{ fontSize: 14, color: navy, marginTop: 0 }}>History</h3>
          <ol style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: gray600, display: 'grid', gap: 4 }}>
            {events.map((e, i) => (
              <li key={i}>{formatDateTime(e.created_at)} · {e.action.replace(/_/g, ' ')}{e.from_status || e.to_status ? ` (${e.from_status || '—'} → ${e.to_status || '—'})` : ''} · {e.actor_name || e.actor_kind}</li>
            ))}
          </ol>
        </Card>
      )}
    </div>
  )
}

function Analytics() {
  const [state, setState] = useState({ loading: true, error: null, data: null })
  const load = useCallback(async () => {
    setState({ loading: true, error: null, data: null })
    try { setState({ loading: false, error: null, data: await supportRepository.analytics() }) }
    catch (err) { setState({ loading: false, error: readableError(err), data: null }) }
  }, [])
  useEffect(() => { load() }, [load])
  if (state.loading) return <Loading text='Loading analytics…' />
  if (state.error) return <ErrorState message={state.error} onRetry={load} />
  const t = state.data.totals
  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div style={{ fontSize: 12, color: gray500 }}>Last 30 days. Counts and durations only; no message content.</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}>
        <StatCard label='Requests' value={t.created} />
        <StatCard label='Open now' value={t.open_now} />
        <StatCard label='Unassigned now' value={t.unassigned_now} alert={t.unassigned_now > 0} />
        <StatCard label='Past response target' value={t.past_response_target} alert={t.past_response_target > 0} />
        <StatCard label='Resolved' value={t.resolved} />
        <StatCard label='Reopened' value={t.reopened} />
        <StatCard label='Avg first response' value={t.avg_first_response_hours == null ? '—' : `${t.avg_first_response_hours} h`} />
        <StatCard label='Avg resolution' value={t.avg_resolution_hours == null ? '—' : `${t.avg_resolution_hours} h`} />
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 12 }}>
        <Card style={{ padding: 16 }}>
          <h3 style={{ fontSize: 14, marginTop: 0, color: navy }}>By category</h3>
          {state.data.by_category.length === 0 ? <div style={{ fontSize: 13, color: gray500 }}>No requests in this period.</div> : (
            <table style={{ width: '100%', fontSize: 13, borderCollapse: 'collapse' }}>
              <thead><tr><th style={{ textAlign: 'left' }}>Category</th><th>Total</th><th>Open</th><th>Reopened</th></tr></thead>
              <tbody>{state.data.by_category.map((c) => <tr key={c.key || c.category}><td>{c.category}</td><td style={{ textAlign: 'center' }}>{c.total}</td><td style={{ textAlign: 'center' }}>{c.open}</td><td style={{ textAlign: 'center' }}>{c.reopened}</td></tr>)}</tbody>
            </table>
          )}
        </Card>
        <Card style={{ padding: 16 }}>
          <h3 style={{ fontSize: 14, marginTop: 0, color: navy }}>Workload</h3>
          {state.data.workload.length === 0 ? <div style={{ fontSize: 13, color: gray500 }}>No support staff yet.</div> : (
            <table style={{ width: '100%', fontSize: 13, borderCollapse: 'collapse' }}>
              <thead><tr><th style={{ textAlign: 'left' }}>Person</th><th>Open</th><th>Resolved</th></tr></thead>
              <tbody>{state.data.workload.map((w, i) => <tr key={i}><td>{w.agent} <span style={{ color: gray500 }}>({ROLE_LABELS[w.role]})</span></td><td style={{ textAlign: 'center' }}>{w.open}</td><td style={{ textAlign: 'center' }}>{w.resolved_in_period}</td></tr>)}</tbody>
            </table>
          )}
        </Card>
      </div>
    </div>
  )
}

// Live chat routing (carehub_20270406): waiting chats go to available agents automatically, fewest open chats first,
// up to a limit each. Everyone on the team can see who is online and how many are waiting; support admins change it.
function Routing({ canEdit, notify }) {
  const [state, setState] = useState({ loading: true, error: null, data: null })
  const [form, setForm] = useState({ auto: true, perAgent: 5 })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const load = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setState((s) => ({ ...s, loading: true, error: null }))
    try {
      const data = await supportRepository.routingInfo()
      setState({ loading: false, error: null, data })
      if (!silent) setForm({ auto: data?.auto_assign !== false, perAgent: data?.chats_per_agent ?? 5 })
    } catch (err) {
      if (silent) return
      setState({ loading: false, error: readableError(err), data: null })
    }
  }, [])
  useEffect(() => {
    load()
    const timer = setInterval(() => { if (document.visibilityState !== 'hidden') load({ silent: true }) }, 30000)
    return () => clearInterval(timer)
  }, [load])
  const save = async () => {
    const n = Number(form.perAgent)
    if (!Number.isInteger(n) || n < 1 || n > 50) { setError('Chats per agent must be a whole number from 1 to 50.'); return }
    setBusy(true); setError('')
    try { await supportRepository.setRouting(form.auto, n); notify('Routing saved'); await load() }
    catch (err) { setError(readableError(err)) }
    setBusy(false)
  }
  return (
    <Card style={{ padding: 16 }}>
      <h3 style={{ fontSize: 14, marginTop: 0, color: navy }}>Live chat routing</h3>
      {state.loading ? <Loading text='Loading routing…' /> : state.error ? <ErrorState message={state.error} onRetry={() => load()} /> : (
        <div style={{ display: 'grid', gap: 12 }}>
          <p style={{ fontSize: 12, color: gray500, margin: 0 }}>
            With automatic assignment on, a waiting chat goes to the available agent with the fewest open chats, oldest chat first. If that agent goes
            offline before replying, the chat goes back to the queue. Customers see who they are chatting with and their place in the queue.
          </p>
          <div role='status' aria-live='polite' style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 13 }}>
            <span><strong>{state.data.waiting}</strong> waiting for an agent</span>
            <span><strong>{state.data.online.length}</strong> agent{state.data.online.length === 1 ? '' : 's'} available</span>
          </div>
          {state.data.online.length === 0 ? (
            <div style={{ fontSize: 13, color: gray500 }}>Nobody is available for live chat. Customers are told no agents are online and that we will reply by email.</div>
          ) : (
            <ul aria-label='Available agents' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 4 }}>
              {state.data.online.map((a) => (
                <li key={a.user_id} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
                  <span aria-hidden='true' style={{ width: 8, height: 8, borderRadius: '50%', background: '#22c55e' }} />
                  <span style={{ flex: 1 }}>{a.name}</span>
                  <span style={{ color: gray500 }}>{a.open_chats} open chat{a.open_chats === 1 ? '' : 's'}</span>
                </li>
              ))}
            </ul>
          )}
          {canEdit ? (
            <form noValidate onSubmit={(e) => { e.preventDefault(); save() }} style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}>
              <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center', fontSize: 13, minHeight: 40 }}>
                <input type='checkbox' checked={form.auto} onChange={(e) => setForm((f) => ({ ...f, auto: e.target.checked }))} /> Assign waiting chats automatically
              </label>
              <Input label='Chats per agent at once' id='desk-per-agent' type='number' min={1} max={50} value={String(form.perAgent)} onChange={(v) => setForm((f) => ({ ...f, perAgent: v }))} />
              <TealBtn type='submit' disabled={busy}>{busy ? 'Saving…' : 'Save routing'}</TealBtn>
              {error && <div role='alert' style={{ color: theme.danger, fontSize: 13, flexBasis: '100%' }}>{error}</div>}
            </form>
          ) : (
            <div style={{ fontSize: 12, color: gray500 }}>Automatic assignment is {state.data.auto_assign ? 'on' : 'off'}, up to {state.data.chats_per_agent} chats per agent. Support admins can change this.</div>
          )}
        </div>
      )}
    </Card>
  )
}

function Team({ isPlatformAdmin, role, notify }) {
  const [state, setState] = useState({ loading: true, error: null, rows: [] })
  const [form, setForm] = useState({ email: '', role: 'support_agent', name: '' })
  const [settings, setSettings] = useState({ workingHoursText: '', responseTargetHours: '', teamEmail: '' })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const load = useCallback(async () => {
    setState((s) => ({ ...s, loading: true, error: null }))
    try {
      const [rows, info] = await Promise.all([supportRepository.staffList(), supportRepository.publicInfo()])
      setState({ loading: false, error: null, rows: Array.isArray(rows) ? rows : [] })
      setSettings((s) => ({ ...s, workingHoursText: info?.working_hours_text || '', responseTargetHours: info?.response_target_hours ?? '' }))
    } catch (err) { setState({ loading: false, error: readableError(err), rows: [] }) }
  }, [])
  useEffect(() => { load() }, [load])
  const run = async (fn, done) => {
    setBusy(true); setError('')
    try { await fn(); notify(typeof done === 'function' ? done() : done); await load() } catch (err) { setError(readableError(err)) }
    setBusy(false)
  }
  if (state.loading) return <Loading text='Loading team…' />
  if (state.error) return <ErrorState message={state.error} onRetry={load} />
  return (
    <div style={{ display: 'grid', gap: 14 }}>
      {error && <div role='alert' style={{ color: theme.danger, fontSize: 13 }}>{error}</div>}
      <Routing canEdit={role === 'support_admin'} notify={notify} />
      <Card style={{ padding: 16 }}>
        <h3 style={{ fontSize: 14, marginTop: 0, color: navy }}>Support team</h3>
        {state.rows.length === 0 ? <Empty title='No support staff yet' description='Platform administrators handle support until agents are added.' /> : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {state.rows.map((s) => (
              <li key={s.user_id} style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'space-between', alignItems: 'center', padding: '8px 0', borderBottom: `1px solid ${theme.gray100}` }}>
                <span><strong>{s.display_name}</strong> <span style={{ color: gray500, fontSize: 12 }}>{s.email}</span> <Pill label={ROLE_LABELS[s.role]} type='teal' /> {!s.is_active && <Pill label='Inactive' />}</span>
                {isPlatformAdmin && (
                  <GhostBtn disabled={busy} onClick={() => run(() => supportRepository.setStaff(s.email, s.role, !s.is_active, null), s.is_active ? 'Deactivated' : 'Reactivated')}>
                    {s.is_active ? 'Deactivate' : 'Reactivate'}
                  </GhostBtn>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
      {isPlatformAdmin && (
        <Card style={{ padding: 16 }}>
          <h3 style={{ fontSize: 14, marginTop: 0, color: navy }}>Add or change a support role</h3>
          <p style={{ fontSize: 12, color: gray500, marginTop: 0 }}>
            Anyone without a CareHub account is e-mailed a link to set a password; they then sign in at /support-desk.
            A support role gives no access to any business's data.
          </p>
          <form noValidate onSubmit={(e) => {
            e.preventDefault()
            let message = 'Support role saved'
            run(async () => {
              const result = await supportRepository.inviteStaff({ email: form.email.trim(), role: form.role, displayName: form.name })
              if (!result?.confirmed) {
                message = result?.emailSent ? 'Invitation e-mailed — the role starts once they set a password' : 'Role saved, but the setup e-mail could not be sent. Try again shortly.'
              }
              setForm({ email: '', role: 'support_agent', name: '' })
            }, () => message)
          }}
            style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10, alignItems: 'end' }}>
            <Input label='Email' id='desk-staff-email' type='email' value={form.email} onChange={(v) => setForm((f) => ({ ...f, email: v }))} />
            <Input label='Display name' id='desk-staff-name' value={form.name} onChange={(v) => setForm((f) => ({ ...f, name: v }))} />
            <Select label='Role' id='desk-staff-role' value={form.role} onChange={(v) => setForm((f) => ({ ...f, role: v }))} options={Object.entries(ROLE_LABELS).map(([value, label]) => ({ value, label }))} />
            <TealBtn type='submit' disabled={busy}>Save</TealBtn>
          </form>
        </Card>
      )}
      <Card style={{ padding: 16 }}>
        <h3 style={{ fontSize: 14, marginTop: 0, color: navy }}>Hours and response target</h3>
        <p style={{ fontSize: 12, color: gray500, marginTop: 0 }}>Shown to customers exactly as written. Describe when people actually reply; do not promise round-the-clock cover unless it is staffed.</p>
        <form noValidate onSubmit={(e) => { e.preventDefault(); run(() => supportRepository.updateSettings({ ...settings, responseTargetHours: settings.responseTargetHours === '' ? null : Number(settings.responseTargetHours) }), 'Settings saved') }}
          style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10, alignItems: 'end' }}>
          <Input label='Working hours' id='desk-hours' value={settings.workingHoursText} onChange={(v) => setSettings((s) => ({ ...s, workingHoursText: v }))} placeholder='Mon–Fri, 8am–6pm WAT' />
          <Input label='Response target (hours)' id='desk-target' type='number' min={1} value={settings.responseTargetHours} onChange={(v) => setSettings((s) => ({ ...s, responseTargetHours: v }))} />
          <Input label='Team alert email (optional)' id='desk-team-email' type='email' value={settings.teamEmail} onChange={(v) => setSettings((s) => ({ ...s, teamEmail: v }))} />
          <TealBtn type='submit' disabled={busy}>Save</TealBtn>
        </form>
      </Card>
    </div>
  )
}

export default function SupportDesk({ isPlatformAdmin = false }) {
  const [role, setRole] = useState(undefined)
  const [selfId, setSelfId] = useState(null)
  const [section, setSection] = useState('inbox')
  const [view, setView] = useState('pending')
  const [status, setStatus] = useState('')
  const [search, setSearch] = useState('')
  const [state, setState] = useState({ loading: true, error: null, rows: [] })
  const [staff, setStaff] = useState([])
  const [selected, setSelected] = useState(null)
  const toast = useToast()
  const notify = useCallback((m) => toast.show(m, { type: 'success' }), [toast])

  useEffect(() => {
    authClient.auth.getSession().then(({ data }) => setSelfId(data?.session?.user?.id || null)).catch(() => {})
    supportRepository.role().then((r) => setRole(r || null)).catch((err) => { console.error('[support-desk] role failed', err?.message); setRole(null) })
  }, [])

  const load = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setState((s) => ({ ...s, loading: true, error: null }))
    try {
      const [rows, team] = await Promise.all([supportRepository.inbox({ view, status, search }), supportRepository.staffList().catch(() => [])])
      setState({ loading: false, error: null, rows: Array.isArray(rows) ? rows : [] })
      setStaff(Array.isArray(team) ? team : [])
    } catch (err) {
      if (silent) { console.warn('[support-desk] background refresh failed', err?.message); setState((s) => ({ ...s, loading: false })); return }
      setState({ loading: false, error: readableError(err), rows: [] })
    }
  }, [view, status, search])
  useEffect(() => { if (role) load() }, [role, load])

  // Live inbox (carehub_20270404): any change to a conversation this person may see re-reads the inbox. RLS limits
  // the events to their own queue; the refresh goes through support_inbox() like every other read.
  const loadRef = useRef(load)
  loadRef.current = load
  useEffect(() => {
    if (!role) return undefined
    let timer = null
    const signal = () => { clearTimeout(timer); timer = setTimeout(() => loadRef.current({ silent: true }), 500) }
    const stop = subscribeChanges({ table: 'support_tickets', event: '*' }, signal, () => {})
    const poll = setInterval(() => { if (document.visibilityState !== 'hidden') loadRef.current({ silent: true }) }, INBOX_POLL_MS)
    return () => { clearTimeout(timer); clearInterval(poll); stop() }
  }, [role])

  // Supervisors read only, so they never count as available for live chat.
  const canChat = role === 'support_admin' || role === 'support_agent'
  const presence = useSupportPresence(canChat)

  const sections = useMemo(() => [['inbox', 'Inbox', Inbox], ['analytics', 'Analytics', BarChart3], ['team', 'Team & settings', Users]]
    .filter(([key]) => key !== 'team' || role === 'support_admin'), [role])

  if (role === undefined) return <Loading text='Loading support desk…' />
  if (!role) return <Empty title='Support staff only' description='Ask a platform administrator to give your account a support role.' />

  return (
    <section aria-label='Support desk' style={{ display: 'grid', gap: 14 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', justifyContent: 'space-between' }}>
        <h1 style={{ fontFamily: fontDisplay, fontSize: 22, color: navy, margin: 0 }}>Customer support</h1>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          {canChat && !presence.unsupported && (
            <button type='button' aria-pressed={presence.available} onClick={() => presence.setAvailable(!presence.available)}
              title='Customers see "A support agent is online" in the Help chat while at least one admin or agent is available with the desk open.'
              style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '6px 12px', borderRadius: 999, cursor: 'pointer', fontWeight: 700, fontSize: 13, border: `1px solid ${presence.available ? theme.success : theme.gray200}`, background: presence.available ? theme.successBg : 'white', color: presence.available ? theme.success : gray600 }}>
              <span aria-hidden='true' style={{ width: 8, height: 8, borderRadius: '50%', background: presence.available ? theme.success : gray500 }} />
              {presence.available ? 'Available for live chat' : 'Not taking live chats'}
            </button>
          )}
          <Pill label={ROLE_LABELS[role]} type='teal' />
        </div>
      </div>
      <div role='tablist' aria-label='Support desk sections' style={{ display: 'flex', gap: 6, overflowX: 'auto' }}>
        {sections.map(([key, label, Icon]) => (
          <button key={key} role='tab' aria-selected={section === key} onClick={() => { setSection(key); setSelected(null) }}
            style={{ display: 'inline-flex', gap: 6, alignItems: 'center', padding: '8px 14px', borderRadius: 999, whiteSpace: 'nowrap', border: `1px solid ${section === key ? tealDeep : theme.gray200}`, background: section === key ? theme.tealMist : 'white', color: section === key ? tealDeep : gray600, fontWeight: 700, cursor: 'pointer' }}>
            <Icon size={14} aria-hidden='true' /> {label}
          </button>
        ))}
      </div>

      {section === 'analytics' && <Analytics />}
      {section === 'team' && <Team isPlatformAdmin={isPlatformAdmin} role={role} notify={notify} />}
      {section === 'inbox' && (selected ? (
        <Detail ticketId={selected} role={role} staff={staff} selfId={selfId} onBack={() => setSelected(null)} onChanged={() => load({ silent: true })} notify={notify} />
      ) : (
        <>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'end' }}>
            <Select label='View' id='desk-view' value={view} onChange={(v) => setView(v || 'all')} options={INBOX_VIEWS} placeholder='All' style={{ minWidth: 180 }} />
            <Select label='Status' id='desk-filter-status' value={status} onChange={setStatus} options={STATUS_OPTIONS} placeholder='Any status' style={{ minWidth: 160 }} />
            <form role='search' onSubmit={(e) => { e.preventDefault(); load() }} style={{ flex: '1 1 220px' }}>
              <Input label='Search' id='desk-search' value={search} onChange={setSearch} placeholder='Reference, subject, email or business' />
            </form>
            <GhostBtn onClick={() => load()} aria-label='Refresh'><RefreshCw size={14} aria-hidden='true' /></GhostBtn>
          </div>
          {state.loading && state.rows.length === 0 ? <Loading text='Loading conversations…' /> : state.error ? <ErrorState message={state.error} onRetry={() => load()} /> : state.rows.length === 0 ? (
            <Card><Empty title='Nothing here' description='No conversations match this view.' /></Card>
          ) : (
            <Card style={{ padding: 0 }}>
              <ul aria-label='Conversations' style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {state.rows.map((r) => {
                  const st = statusMeta(r.status)
                  const late = r.sla_due_at && !r.first_response_at && new Date(r.sla_due_at) < new Date() && !['resolved', 'closed'].includes(r.status)
                  return (
                    <li key={r.id} style={{ borderBottom: `1px solid ${theme.gray100}` }}>
                      <button onClick={() => setSelected(r.id)} style={{ width: '100%', textAlign: 'left', background: 'none', border: 'none', padding: '12px 16px', cursor: 'pointer', display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'space-between', alignItems: 'center' }}>
                        <span style={{ minWidth: 0, flex: '1 1 260px' }}>
                          <span style={{ display: 'block', fontWeight: 700, color: navy, fontSize: 14 }}>{r.subject}</span>
                          <span style={{ display: 'block', fontSize: 12, color: gray500, marginTop: 2 }}>
                            {r.reference} · {r.category_label || r.category} · {r.requester_name || r.requester_email}{r.business_name ? ` · ${r.business_name}` : ''} · {formatDateTime(r.last_activity_at)}
                          </span>
                        </span>
                        <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          {late && <Pill label='Past target' type='red' />}
                          {r.last_author === 'customer' && !['resolved', 'closed'].includes(r.status) && <Pill label='Customer waiting' type='amber' />}
                          <Pill label={r.assignee_name || 'Unassigned'} type={r.assignee_name ? 'blue' : 'gray'} />
                          <Pill label={st.label} type={st.tone} />
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </Card>
          )}
        </>
      ))}
      <Toast msg={toast.msg} type={toast.type} />
    </section>
  )
}

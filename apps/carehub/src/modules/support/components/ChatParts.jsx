// Chat building blocks shared by the customer Help chat (SupportLauncher) and the agent console (AgentLauncher).
//
// Sending is optimistic: the message appears at once marked "Sending…", is confirmed when the conversation is re-read,
// and on failure stays on screen with "Not sent · Retry" so nothing the person typed is lost.
//
// Files (carehub_20270406): the paperclip, drag and drop, or pasting a screenshot adds pictures and PDFs to the next
// message; pictures appear in the conversation as thumbnails and open full size, PDFs as a named link. Links to files
// are signed and short-lived (`openFile(attachment)` returns one); nothing in the bucket is public.

import { useCallback, useEffect, useRef, useState } from 'react'
import { Send, Paperclip, X, FileText, ImageOff } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { formatDateTime, readableError, MESSAGE_MAX } from '../services/support'
import { checkFiles, prepareFile, formatBytes, displayName, isImageType, FILE_ACCEPT, FILE_MAX_BYTES, FILES_PER_MESSAGE } from '../services/attachments'

const { navy, gray500, gray600, tealDeep } = theme
export const srOnly = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' }

// send(text, files) must post the message; reload({ silent }) re-reads the conversation.
export function useOptimisticSend(send, reload) {
  const [pending, setPending] = useState([])
  const deliver = useCallback(async (item) => {
    setPending((list) => list.map((p) => (p.id === item.id ? { ...p, failed: false, error: '' } : p)))
    try {
      await send(item.body, item.files)
      await reload({ silent: true })
      setPending((list) => list.filter((p) => p.id !== item.id))
      return true
    } catch (err) {
      console.error('[support-chat] send failed', err?.message)
      setPending((list) => list.map((p) => (p.id === item.id ? { ...p, failed: true, error: readableError(err) } : p)))
      return false
    }
  }, [send, reload])
  const submit = useCallback((body, files = []) => {
    const item = { id: `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, body, files, created_at: new Date().toISOString(), mine: true, pending: true }
    setPending((list) => [...list, item])
    return deliver(item)
  }, [deliver])
  const retry = useCallback((id) => { const item = pending.find((p) => p.id === id); if (item) deliver(item) }, [pending, deliver])
  const discard = useCallback((id) => setPending((list) => list.filter((p) => p.id !== id)), [])
  return { pending, submit, retry, discard }
}

// A sent message is shown once: a pending copy disappears as soon as the server's copy is in the list.
function visiblePending(messages, pending) {
  return pending.filter((p) => p.failed || !messages.some((m) => m.mine && m.body === p.body && (m.attachments?.length || 0) === (p.files?.length || 0)
    && new Date(m.created_at) >= new Date(p.created_at) - 60000))
}

// A picture shows as a thumbnail that opens full size; a PDF as its name and size. The link is fetched when shown.
function AttachmentView({ attachment: a, openFile, onDark }) {
  const image = isImageType(a.type)
  const [state, setState] = useState({ url: null, failed: false, tries: 0 })
  useEffect(() => {
    if (!image || !openFile) return undefined
    let live = true
    openFile(a).then((url) => { if (live) setState((s) => ({ ...s, url, failed: false })) })
      .catch((err) => { console.warn('[support-chat] picture link failed', err?.message); if (live) setState((s) => ({ ...s, failed: true })) })
    return () => { live = false }
  }, [a, image, openFile, state.tries])
  const color = onDark ? 'white' : navy
  const openPdf = () => {
    const win = window.open('', '_blank')
    openFile(a).then((url) => { if (win) { win.opener = null; win.location.href = url } else window.location.assign(url) })
      .catch((err) => { win?.close(); console.warn('[support-chat] file link failed', err?.message); setState((s) => ({ ...s, failed: true })) })
  }
  if (image) {
    if (state.failed) {
      return (
        <button type='button' onClick={() => setState((s) => ({ ...s, failed: false, tries: s.tries + 1 }))}
          style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '8px 10px', borderRadius: 10, border: `1px dashed ${onDark ? 'rgba(255,255,255,0.6)' : theme.gray200}`, background: 'transparent', color, fontSize: 12, cursor: 'pointer' }}>
          <ImageOff size={14} aria-hidden='true' /> Picture could not be loaded · Retry
        </button>
      )
    }
    if (!state.url) return <div role='img' aria-label={`Loading picture ${a.name}`} style={{ width: 160, height: 110, borderRadius: 10, background: onDark ? 'rgba(255,255,255,0.18)' : theme.gray200 }} />
    return (
      <a href={state.url} target='_blank' rel='noopener noreferrer' title={`Open ${a.name} full size`} style={{ display: 'block', lineHeight: 0 }}>
        <img src={state.url} alt={a.name} loading='lazy' style={{ maxWidth: '100%', width: 220, maxHeight: 220, objectFit: 'cover', borderRadius: 10, display: 'block' }} />
      </a>
    )
  }
  return (
    <button type='button' onClick={openPdf} disabled={!openFile} aria-label={`Open ${a.name} (PDF, ${formatBytes(a.size)})`}
      style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderRadius: 10, border: `1px solid ${onDark ? 'rgba(255,255,255,0.5)' : theme.gray200}`, background: onDark ? 'rgba(255,255,255,0.12)' : 'white', color, fontSize: 13, cursor: 'pointer', textAlign: 'left', maxWidth: '100%' }}>
      <FileText size={18} aria-hidden='true' style={{ flexShrink: 0 }} />
      <span style={{ minWidth: 0 }}>
        <span style={{ display: 'block', fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.name}</span>
        <span style={{ fontSize: 11, opacity: 0.8 }}>{state.failed ? 'Could not open · try again' : `PDF · ${formatBytes(a.size)}`}</span>
      </span>
    </button>
  )
}

export function AttachmentList({ attachments, openFile, onDark }) {
  if (!attachments?.length) return null
  return (
    <div style={{ display: 'grid', gap: 6, marginTop: 6 }}>
      {attachments.map((a) => <AttachmentView key={a.id} attachment={a} openFile={openFile} onDark={onDark} />)}
    </div>
  )
}

// A picture chosen but not sent yet: a local preview, never uploaded until the message is sent.
function LocalPreview({ file, size = 40 }) {
  const [url, setUrl] = useState(null)
  useEffect(() => {
    if (!isImageType(file.type) || typeof URL.createObjectURL !== 'function') return undefined
    const u = URL.createObjectURL(file)
    setUrl(u)
    return () => URL.revokeObjectURL(u)
  }, [file])
  if (!url) return <FileText size={18} aria-hidden='true' />
  return <img src={url} alt='' style={{ width: size, height: size, objectFit: 'cover', borderRadius: 6 }} />
}

// System lines in the conversation: "Ada joined the chat".
function SystemLine({ text, at }) {
  return (
    <div role='note' style={{ justifySelf: 'center', fontSize: 11, color: gray500, padding: '2px 10px', borderRadius: 999, background: theme.gray50, textAlign: 'center' }}>
      {text} · {formatDateTime(at)}
    </div>
  )
}

// viewer 'customer': support on the left, the customer on the right. viewer 'support': the reverse.
// events: [{ at, text }] lines shown in time order between the messages (who joined or left the chat).
export function ChatMessages({ messages, pending = [], viewer = 'customer', peerTyping, typingLabel, onRetry, onDiscard, intro, events = [], openFile }) {
  const logRef = useRef(null)
  const shown = visiblePending(messages, pending)
  const count = messages.length + shown.length + events.length + (peerTyping ? 1 : 0)
  useEffect(() => { const el = logRef.current; if (el) el.scrollTop = el.scrollHeight }, [count])
  const isOwnSide = (m) => (viewer === 'customer' ? m.author_kind !== 'support' : m.author_kind === 'support')
  return (
    <div ref={logRef} role='log' aria-live='polite' aria-label='Messages' style={{ flex: 1, overflowY: 'auto', padding: 16, display: 'grid', gap: 8, alignContent: 'start' }}>
      {intro}
      {timeline(messages, events).map((item) => {
        if (item.event) return <SystemLine key={`e-${item.at}-${item.text}`} text={item.text} at={item.at} />
        const m = item.message
        const right = isOwnSide(m)
        const note = m.is_internal
        return (
          <div key={m.id} style={{ justifySelf: right ? 'end' : 'start', maxWidth: '85%', padding: '8px 12px', borderRadius: 14,
            borderBottomRightRadius: right ? 4 : 14, borderBottomLeftRadius: right ? 14 : 4,
            background: note ? '#fff7e6' : right ? tealDeep : theme.gray100, color: right && !note ? 'white' : navy, border: note ? '1px dashed #e0a800' : 'none' }}>
            <div style={{ fontSize: 11, fontWeight: 700, opacity: 0.85, marginBottom: 2 }}>
              {note ? 'Internal note · ' : ''}{m.author_kind === 'support' ? m.author_name : m.mine ? 'You' : (m.author_name || 'Customer')} · {formatDateTime(m.created_at)}
            </div>
            {m.body && <div style={{ fontSize: 14, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{m.body}</div>}
            <AttachmentList attachments={m.attachments} openFile={openFile} onDark={right && !note} />
          </div>
        )
      })}
      {shown.map((p) => (
        <div key={p.id} style={{ justifySelf: 'end', maxWidth: '85%', display: 'grid', justifyItems: 'end', gap: 2 }}>
          <div style={{ padding: '8px 12px', borderRadius: 14, borderBottomRightRadius: 4, background: p.failed ? '#fdecec' : tealDeep, color: p.failed ? navy : 'white', opacity: p.failed ? 1 : 0.75, fontSize: 14, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {p.body}
            {p.files?.length > 0 && (
              <ul aria-label='Files' style={{ listStyle: 'none', margin: p.body ? '6px 0 0' : 0, padding: 0, display: 'grid', gap: 4 }}>
                {p.files.map((f, i) => (
                  <li key={i} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}><LocalPreview file={f} size={32} /> {displayName(f.name)}</li>
                ))}
              </ul>
            )}
          </div>
          {p.failed ? (
            <div role='alert' style={{ fontSize: 11, color: theme.danger, display: 'flex', gap: 8 }}>
              <span>Not sent{p.error ? `: ${p.error}` : ''}</span>
              <button type='button' onClick={() => onRetry?.(p.id)} style={{ background: 'none', border: 'none', color: tealDeep, fontWeight: 700, cursor: 'pointer', padding: 0, fontSize: 11 }}>Retry</button>
              <button type='button' onClick={() => onDiscard?.(p.id)} style={{ background: 'none', border: 'none', color: gray500, cursor: 'pointer', padding: 0, fontSize: 11 }}>Discard</button>
            </div>
          ) : <div style={{ fontSize: 11, color: gray500 }}>{p.files?.length ? `Uploading ${p.files.length === 1 ? 'file' : `${p.files.length} files`}…` : 'Sending…'}</div>}
        </div>
      ))}
      {peerTyping && (
        <div role='status' style={{ justifySelf: 'start', display: 'flex', alignItems: 'center', gap: 6, padding: '8px 12px', borderRadius: 14, borderBottomLeftRadius: 4, background: theme.gray100, color: gray600, fontSize: 12 }}>
          <TypingDots /> {typingLabel}
        </div>
      )}
    </div>
  )
}

function timeline(messages, events) {
  const items = messages.map((m) => ({ at: m.created_at, message: m }))
  for (const e of events) items.push({ at: e.at, text: e.text, event: true })
  // stable: messages keep their order; a line sits after everything up to its time
  return items.map((it, i) => ({ ...it, i })).sort((a, b) => (new Date(a.at) - new Date(b.at)) || (a.i - b.i))
}

function TypingDots() {
  return (
    <span aria-hidden='true' className='chl-dots' style={{ display: 'inline-flex', gap: 3 }}>
      <span /><span /><span />
    </span>
  )
}

// Files chosen for the next message: checked, pictures re-drawn without their metadata, at most FILES_PER_MESSAGE.
export function useFileDraft({ enabled = true } = {}) {
  const [files, setFiles] = useState([])
  const [preparing, setPreparing] = useState(false)
  const [error, setError] = useState('')
  const filesRef = useRef(files)
  filesRef.current = files
  const add = useCallback(async (list) => {
    if (!enabled) return
    const { accepted, error: problem } = checkFiles(list, filesRef.current)
    setError(problem)
    if (!accepted.length) return
    setPreparing(true)
    try {
      const prepared = await Promise.all(accepted.map(prepareFile))
      const fitting = prepared.filter((f) => f.size <= FILE_MAX_BYTES)
      if (fitting.length < prepared.length) setError(`A file is larger than ${formatBytes(FILE_MAX_BYTES)} and was not added.`)
      setFiles((current) => [...current, ...fitting].slice(0, FILES_PER_MESSAGE))
    } finally { setPreparing(false) }
  }, [enabled])
  const remove = useCallback((index) => setFiles((list) => list.filter((_, j) => j !== index)), [])
  const clear = useCallback(() => { setFiles([]); setError('') }, [])
  return { files, preparing, error, setError, add, remove, clear, full: files.length >= FILES_PER_MESSAGE }
}

// The paperclip: opens the file chooser for pictures and PDFs.
export function AttachButton({ draft, disabled, style }) {
  const input = useRef(null)
  return (
    <>
      <input ref={input} type='file' multiple accept={FILE_ACCEPT} hidden tabIndex={-1} aria-hidden='true'
        onChange={(e) => { draft.add(e.target.files); e.target.value = '' }} />
      <button type='button' onClick={() => input.current?.click()} disabled={disabled || draft.full}
        aria-label='Attach a picture or PDF' title={`Attach pictures or PDFs (up to ${FILES_PER_MESSAGE}, ${formatBytes(FILE_MAX_BYTES)} each)`}
        style={{ width: 40, height: 44, borderRadius: 12, border: 'none', background: 'transparent', color: gray600, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, ...style }}>
        <Paperclip size={20} aria-hidden='true' />
      </button>
    </>
  )
}

// The files waiting to be sent, each with a preview and a remove button.
export function DraftFiles({ draft }) {
  if (!draft.files.length && !draft.preparing) return null
  return (
    <ul aria-label='Files to send' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
      {draft.files.map((f, i) => (
        <li key={`${f.name}-${i}`} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: 4, paddingRight: 2, borderRadius: 10, border: `1px solid ${theme.gray200}`, maxWidth: 200 }}>
          <LocalPreview file={f} />
          <span style={{ minWidth: 0, fontSize: 11, color: gray600 }}>
            <span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: navy, fontWeight: 700 }}>{displayName(f.name)}</span>
            {formatBytes(f.size)}
          </span>
          <button type='button' onClick={() => draft.remove(i)} aria-label={`Remove ${displayName(f.name)}`}
            style={{ background: 'none', border: 'none', color: gray500, cursor: 'pointer', padding: 4, display: 'flex', flexShrink: 0 }}><X size={14} aria-hidden='true' /></button>
        </li>
      ))}
      {draft.preparing && <li role='status' style={{ fontSize: 12, color: gray500, alignSelf: 'center' }}>Preparing…</li>}
    </ul>
  )
}

// Drag and drop onto an area adds files to the draft.
export function useFileDrop(draft, enabled) {
  const [dragging, setDragging] = useState(false)
  const props = enabled ? {
    onDragOver: (e) => { if (Array.from(e.dataTransfer?.types || []).includes('Files')) { e.preventDefault(); setDragging(true) } },
    onDragLeave: (e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDragging(false) },
    onDrop: (e) => { if (e.dataTransfer?.files?.length) { e.preventDefault(); setDragging(false); draft.add(e.dataTransfer.files) } },
  } : {}
  return { dragging, props }
}
export const pasteFiles = (draft) => (e) => { const pasted = e.clipboardData?.files; if (pasted?.length) { e.preventDefault(); draft.add(pasted) } }

// Enter sends; Shift+Enter starts a new line (not while an input method is composing a character).
// allowFiles: a paperclip, drag and drop and pasted screenshots add files; onSend(text, files) then gets them.
export function ChatComposer({ id, onSend, onTyping, disabled, placeholder = 'Write a message…', label = 'Your message', above, suggestions = [], allowFiles = false }) {
  const [text, setText] = useState('')
  const draft = useFileDraft({ enabled: allowFiles && !disabled })
  const { files, preparing } = draft
  const drop = useFileDrop(draft, allowFiles && !disabled)
  const error = draft.error
  const setError = draft.setError
  const ready = (text.trim() || files.length) && !preparing
  const submit = () => {
    const body = text.trim()
    if (!ready || disabled) return
    if (body.length > MESSAGE_MAX) { setError(`Use ${MESSAGE_MAX} characters or fewer.`); return }
    setText('')
    draft.clear()
    onTyping?.(false)
    onSend(body, files)
  }
  return (
    <form onSubmit={(e) => { e.preventDefault(); submit() }} noValidate {...drop.props}
      style={{ padding: 12, borderTop: `1px solid ${theme.gray100}`, display: 'grid', gap: 8, outline: drop.dragging ? `2px dashed ${tealDeep}` : 'none', outlineOffset: -4 }}>
      {above}
      {drop.dragging && <div role='status' style={{ fontSize: 12, color: tealDeep, fontWeight: 700 }}>Drop pictures or PDFs to add them</div>}
      {error && <div role='alert' style={{ color: theme.danger, fontSize: 12 }}>{error}</div>}
      <DraftFiles draft={draft} />
      {suggestions.length > 0 && !disabled && (
        <div role='group' aria-label='Quick replies' style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 2 }}>
          {suggestions.map((sText) => (
            <button key={sText} type='button' onClick={() => { setText(sText); document.getElementById(id)?.focus() }}
              style={{ flexShrink: 0, padding: '4px 10px', borderRadius: 999, border: `1px solid ${theme.gray200}`, background: 'white', color: gray600, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap' }}>
              {sText.length > 32 ? `${sText.slice(0, 31)}…` : sText}
            </button>
          ))}
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
        {allowFiles && <AttachButton draft={draft} disabled={disabled} />}
        <div style={{ flex: 1 }}>
          <label htmlFor={id} style={srOnly}>{label}</label>
          <textarea id={id} value={text} rows={2} maxLength={MESSAGE_MAX} placeholder={placeholder} disabled={disabled}
            onChange={(e) => { setText(e.target.value); if (e.target.value.trim()) onTyping?.(true) }}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent?.isComposing) { e.preventDefault(); submit() } }}
            onPaste={allowFiles ? pasteFiles(draft) : undefined}
            style={{ width: '100%', resize: 'none', padding: '10px 12px', borderRadius: 12, border: `1px solid ${theme.gray200}`, fontSize: 14, fontFamily: 'inherit', boxSizing: 'border-box', minHeight: 44 }} />
        </div>
        <button type='submit' aria-label='Send message' disabled={disabled || !ready}
          style={{ width: 44, height: 44, borderRadius: '50%', border: 'none', background: ready ? tealDeep : theme.gray200, color: 'white', cursor: ready ? 'pointer' : 'default', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
          <Send size={18} aria-hidden='true' />
        </button>
      </div>
    </form>
  )
}

// Shared stylesheet: the floating buttons, panels (380 px; full screen on phones) and typing dots.
export const CHAT_CSS = `
.chl-fab { position: fixed; right: max(20px, env(safe-area-inset-right)); bottom: max(20px, env(safe-area-inset-bottom)); z-index: 900; }
.chl-fab-btn { position: relative; width: 60px; height: 60px; border-radius: 50%; border: none; cursor: pointer; color: white;
  display: flex; align-items: center; justify-content: center; box-shadow: 0 10px 28px rgba(15, 23, 42, 0.30); }
.chl-fab-btn:focus-visible { outline: 3px solid #93c5fd; outline-offset: 3px; }
.chl-panel { position: fixed; right: max(20px, env(safe-area-inset-right)); bottom: calc(max(20px, env(safe-area-inset-bottom)) + 74px); z-index: 901;
  width: 380px; max-width: calc(100vw - 32px); height: min(620px, calc(100dvh - 120px)); display: flex; flex-direction: column;
  background: white; border-radius: 18px; box-shadow: 0 18px 50px rgba(15, 23, 42, 0.25); overflow: hidden; }
.chl-peek { position: fixed; right: max(20px, env(safe-area-inset-right)); bottom: calc(max(20px, env(safe-area-inset-bottom)) + 74px); z-index: 900;
  max-width: min(300px, calc(100vw - 40px)); background: white; border-radius: 14px; box-shadow: 0 10px 30px rgba(15, 23, 42, 0.2); padding: 12px 14px; }
.chl-dots span { width: 6px; height: 6px; border-radius: 50%; background: currentColor; opacity: 0.4; display: inline-block; }
@media (max-width: 640px) {
  .chl-panel { inset: 0; width: 100%; max-width: none; height: 100dvh; border-radius: 0; padding-bottom: env(safe-area-inset-bottom); }
  .chl-fab-btn { width: 56px; height: 56px; }
}
@media (prefers-reduced-motion: no-preference) {
  .chl-panel, .chl-peek { animation: chl-in 160ms ease-out; }
  .chl-dots span { animation: chl-dot 1.2s infinite ease-in-out; }
  .chl-dots span:nth-child(2) { animation-delay: 0.15s; } .chl-dots span:nth-child(3) { animation-delay: 0.3s; }
  .chl-fab-btn.chl-attention { animation: chl-pulse 1.6s ease-out 2; }
}
@keyframes chl-in { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
@keyframes chl-dot { 0%, 80%, 100% { opacity: 0.3; transform: none; } 40% { opacity: 1; transform: translateY(-3px); } }
@keyframes chl-pulse { 0% { box-shadow: 0 0 0 0 rgba(22, 163, 74, 0.55); } 100% { box-shadow: 0 0 0 18px rgba(22, 163, 74, 0); } }
`

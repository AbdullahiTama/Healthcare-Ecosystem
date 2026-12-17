// Chat building blocks shared by the customer Help chat (SupportLauncher) and the agent console (AgentLauncher).
//
// Sending is optimistic: the message appears at once marked "Sending…", is confirmed when the conversation is re-read,
// and on failure stays on screen with "Not sent · Retry" so nothing the person typed is lost.

import { useCallback, useEffect, useRef, useState } from 'react'
import { Send } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { formatDateTime, readableError, MESSAGE_MAX } from '../services/support'

const { navy, gray500, gray600, tealDeep } = theme
export const srOnly = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' }

// send(text) must post the message; reload({ silent }) re-reads the conversation.
export function useOptimisticSend(send, reload) {
  const [pending, setPending] = useState([])
  const deliver = useCallback(async (item) => {
    setPending((list) => list.map((p) => (p.id === item.id ? { ...p, failed: false, error: '' } : p)))
    try {
      await send(item.body)
      await reload({ silent: true })
      setPending((list) => list.filter((p) => p.id !== item.id))
      return true
    } catch (err) {
      console.error('[support-chat] send failed', err?.message)
      setPending((list) => list.map((p) => (p.id === item.id ? { ...p, failed: true, error: readableError(err) } : p)))
      return false
    }
  }, [send, reload])
  const submit = useCallback((body) => {
    const item = { id: `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, body, created_at: new Date().toISOString(), mine: true, pending: true }
    setPending((list) => [...list, item])
    return deliver(item)
  }, [deliver])
  const retry = useCallback((id) => { const item = pending.find((p) => p.id === id); if (item) deliver(item) }, [pending, deliver])
  const discard = useCallback((id) => setPending((list) => list.filter((p) => p.id !== id)), [])
  return { pending, submit, retry, discard }
}

// A sent message is shown once: a pending copy disappears as soon as the server's copy is in the list.
function visiblePending(messages, pending) {
  return pending.filter((p) => p.failed || !messages.some((m) => m.mine && m.body === p.body && new Date(m.created_at) >= new Date(p.created_at) - 60000))
}

// viewer 'customer': support on the left, the customer on the right. viewer 'support': the reverse.
export function ChatMessages({ messages, pending = [], viewer = 'customer', peerTyping, typingLabel, onRetry, onDiscard, intro }) {
  const logRef = useRef(null)
  const shown = visiblePending(messages, pending)
  const count = messages.length + shown.length + (peerTyping ? 1 : 0)
  useEffect(() => { const el = logRef.current; if (el) el.scrollTop = el.scrollHeight }, [count])
  const isOwnSide = (m) => (viewer === 'customer' ? m.author_kind !== 'support' : m.author_kind === 'support')
  return (
    <div ref={logRef} role='log' aria-live='polite' aria-label='Messages' style={{ flex: 1, overflowY: 'auto', padding: 16, display: 'grid', gap: 8, alignContent: 'start' }}>
      {intro}
      {messages.map((m) => {
        const right = isOwnSide(m)
        const note = m.is_internal
        return (
          <div key={m.id} style={{ justifySelf: right ? 'end' : 'start', maxWidth: '85%', padding: '8px 12px', borderRadius: 14,
            borderBottomRightRadius: right ? 4 : 14, borderBottomLeftRadius: right ? 14 : 4,
            background: note ? '#fff7e6' : right ? tealDeep : theme.gray100, color: right && !note ? 'white' : navy, border: note ? '1px dashed #e0a800' : 'none' }}>
            <div style={{ fontSize: 11, fontWeight: 700, opacity: 0.85, marginBottom: 2 }}>
              {note ? 'Internal note · ' : ''}{m.author_kind === 'support' ? m.author_name : m.mine ? 'You' : (m.author_name || 'Customer')} · {formatDateTime(m.created_at)}
            </div>
            <div style={{ fontSize: 14, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{m.body}</div>
          </div>
        )
      })}
      {shown.map((p) => (
        <div key={p.id} style={{ justifySelf: 'end', maxWidth: '85%', display: 'grid', justifyItems: 'end', gap: 2 }}>
          <div style={{ padding: '8px 12px', borderRadius: 14, borderBottomRightRadius: 4, background: p.failed ? '#fdecec' : tealDeep, color: p.failed ? navy : 'white', opacity: p.failed ? 1 : 0.75, fontSize: 14, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{p.body}</div>
          {p.failed ? (
            <div role='alert' style={{ fontSize: 11, color: theme.danger, display: 'flex', gap: 8 }}>
              <span>Not sent{p.error ? `: ${p.error}` : ''}</span>
              <button type='button' onClick={() => onRetry?.(p.id)} style={{ background: 'none', border: 'none', color: tealDeep, fontWeight: 700, cursor: 'pointer', padding: 0, fontSize: 11 }}>Retry</button>
              <button type='button' onClick={() => onDiscard?.(p.id)} style={{ background: 'none', border: 'none', color: gray500, cursor: 'pointer', padding: 0, fontSize: 11 }}>Discard</button>
            </div>
          ) : <div style={{ fontSize: 11, color: gray500 }}>Sending…</div>}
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

function TypingDots() {
  return (
    <span aria-hidden='true' className='chl-dots' style={{ display: 'inline-flex', gap: 3 }}>
      <span /><span /><span />
    </span>
  )
}

// Enter sends; Shift+Enter starts a new line (not while an input method is composing a character).
export function ChatComposer({ id, onSend, onTyping, disabled, placeholder = 'Write a message…', label = 'Your message', above, suggestions = [] }) {
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const submit = () => {
    const body = text.trim()
    if (!body || disabled) return
    if (body.length > MESSAGE_MAX) { setError(`Use ${MESSAGE_MAX} characters or fewer.`); return }
    setError('')
    setText('')
    onTyping?.(false)
    onSend(body)
  }
  return (
    <form onSubmit={(e) => { e.preventDefault(); submit() }} noValidate style={{ padding: 12, borderTop: `1px solid ${theme.gray100}`, display: 'grid', gap: 8 }}>
      {above}
      {error && <div role='alert' style={{ color: theme.danger, fontSize: 12 }}>{error}</div>}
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
        <div style={{ flex: 1 }}>
          <label htmlFor={id} style={srOnly}>{label}</label>
          <textarea id={id} value={text} rows={2} maxLength={MESSAGE_MAX} placeholder={placeholder} disabled={disabled}
            onChange={(e) => { setText(e.target.value); if (e.target.value.trim()) onTyping?.(true) }}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent?.isComposing) { e.preventDefault(); submit() } }}
            style={{ width: '100%', resize: 'none', padding: '10px 12px', borderRadius: 12, border: `1px solid ${theme.gray200}`, fontSize: 14, fontFamily: 'inherit', boxSizing: 'border-box', minHeight: 44 }} />
        </div>
        <button type='submit' aria-label='Send message' disabled={disabled || !text.trim()}
          style={{ width: 44, height: 44, borderRadius: '50%', border: 'none', background: text.trim() ? tealDeep : theme.gray200, color: 'white', cursor: text.trim() ? 'pointer' : 'default', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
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

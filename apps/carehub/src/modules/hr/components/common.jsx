// Building blocks shared by the HR, Attendance and My HR pages: loading a resource with its states, an accessible tab
// bar kept in the URL, a form dialog, an approve/decline dialog and a few layout pieces. They only shape the screen:
// every decision is made again by the database (row level security and the HR functions).
import { useCallback, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { theme } from '../../../styles/theme'
import { Card, Empty, ErrorState, Loading, Modal, Pill, Textarea, TealBtn, GhostBtn, RedBtn } from '../../../components/ui'
import { hrErrorMessage, isUnavailable } from '../services/hrService'

const { border, gray500, gray600, tealDeep, navy, danger, dangerBg } = theme

// Read by screen readers, not shown.
export const srOnly = { position: 'absolute', width: 1, height: 1, padding: 0, margin: -1, overflow: 'hidden', clip: 'rect(0,0,0,0)', whiteSpace: 'nowrap', border: 0 }

// Loads data and tracks loading, error and "not switched on" (the migration is not applied yet). A reload keeps what
// is on screen until the new data arrives; an older response never overwrites a newer one.
export function useResource(loader, deps) {
  const [state, setState] = useState({ status: 'loading', data: null, error: '', refreshing: false })
  const seq = useRef(0)
  // The caller lists what the loader depends on (like useEffect), so the loader itself is not a dependency.
  const load = useCallback(async () => {
    const n = ++seq.current
    setState((s) => (s.data == null ? { ...s, status: 'loading' } : { ...s, refreshing: true }))
    try {
      const data = await loader()
      if (n === seq.current) setState({ status: 'ready', data, error: '', refreshing: false })
    } catch (e) {
      if (n !== seq.current) return
      console.error('[hr] load failed', e)
      setState({ status: isUnavailable(e) ? 'unavailable' : 'error', data: null, error: hrErrorMessage(e), refreshing: false })
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  useEffect(() => { load() }, [load])
  return { ...state, reload: load }
}

// Renders the loading, error and unavailable states of a resource, and the children once it is ready.
export function ResourceView({ resource, loadingText = 'Loading…', children }) {
  if (resource.status === 'loading') return <Loading text={loadingText} />
  if (resource.status === 'unavailable') {
    return <Card><Empty title='Not switched on yet' description='The database update for HR and attendance has not been applied to this environment yet.' /></Card>
  }
  if (resource.status === 'error') return <ErrorState message={resource.error} onRetry={resource.reload} />
  return children(resource.data)
}

// The selected tab, kept in ?tab= so a refresh or a shared link opens the same view.
export function useTabParam(keys, name = 'tab') {
  const [params, setParams] = useSearchParams()
  const current = keys.includes(params.get(name)) ? params.get(name) : keys[0]
  const set = useCallback((k) => setParams((p) => { const n = new URLSearchParams(p); n.set(name, k); return n }, { replace: true }), [setParams, name])
  return [current, set]
}

export function TabBar({ label, tabs, value, onChange, idPrefix = 'tab' }) {
  return (
    <div role='tablist' aria-label={label} style={{ display: 'flex', gap: 4, overflowX: 'auto', borderBottom: `1px solid ${border}`, marginBottom: 16 }}>
      {tabs.map(({ key, label: text, count }) => (
        <button key={key} role='tab' type='button' id={`${idPrefix}-${key}`} aria-selected={value === key} aria-controls={`${idPrefix}-panel-${key}`}
          onClick={() => onChange(key)}
          style={{ flex: 'none', padding: '10px 14px', border: 0, background: 'none', cursor: 'pointer', fontSize: 13.5, fontWeight: value === key ? 700 : 500,
            color: value === key ? tealDeep : gray600, borderBottom: `2px solid ${value === key ? tealDeep : 'transparent'}`, minHeight: 44 }}>
          {text}
          {count > 0 && <span style={{ marginLeft: 6, padding: '1px 7px', borderRadius: 999, background: tealDeep, color: 'white', fontSize: 11 }}>{count}<span style={srOnly}> waiting</span></span>}
        </button>
      ))}
    </div>
  )
}

export function TabPanel({ id, idPrefix = 'tab', children }) {
  return <div role='tabpanel' id={`${idPrefix}-panel-${id}`} aria-labelledby={`${idPrefix}-${id}`}>{children}</div>
}

// A card with a heading, an optional line of explanation and actions on the right.
export function Section({ title, description, actions, children, style }) {
  return (
    <Card style={{ marginBottom: 16, ...style }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: children ? 12 : 0 }}>
        <div style={{ minWidth: 0 }}>
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 800, color: navy }}>{title}</h2>
          {description && <p style={{ margin: '4px 0 0', fontSize: 12.5, color: gray500, maxWidth: 640 }}>{description}</p>}
        </div>
        {actions && <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>{actions}</div>}
      </div>
      {children}
    </Card>
  )
}

// Fields side by side on wide screens and stacked on a phone, without a breakpoint.
export const Grid = ({ children, min = 220 }) => (
  <div style={{ display: 'grid', gridTemplateColumns: `repeat(auto-fit, minmax(min(${min}px, 100%), 1fr))`, gap: 12 }}>{children}</div>
)

export function Details({ items }) {
  return (
    <dl style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(200px, 100%), 1fr))', gap: '10px 16px', margin: 0 }}>
      {items.filter(Boolean).map(([label, value]) => (
        <div key={label}>
          <dt style={{ fontSize: 11, fontWeight: 700, color: gray500, textTransform: 'uppercase' }}>{label}</dt>
          <dd style={{ margin: '2px 0 0', fontSize: 13.5, color: navy }}>{value === '' || value == null ? '—' : value}</dd>
        </div>
      ))}
    </dl>
  )
}

export const StatusPill = ({ map, value }) => <Pill label={map[value]?.[0] || value || '—'} type={map[value]?.[1] || 'gray'} />

export function FormError({ message }) {
  if (!message) return null
  return <div role='alert' style={{ marginTop: 12, padding: '10px 12px', borderRadius: 8, background: dangerBg, color: danger, fontSize: 13 }}>{message}</div>
}

// A dialog around a form: runs onSubmit, shows the database's message when it refuses, closes on success.
export function FormDialog({ show, title, onClose, onSubmit, submitLabel = 'Save', danger: isDanger = false, wide = false, disabled = false, children }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { if (show) setError('') }, [show])
  async function submit(e) {
    e?.preventDefault?.()
    if (busy) return
    setBusy(true); setError('')
    try {
      const ok = await onSubmit()
      if (ok !== false) onClose()
    } catch (err) {
      console.error('[hr] action failed', err)
      setError(hrErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }
  const Primary = isDanger ? RedBtn : TealBtn
  return (
    <Modal show={show} onClose={busy ? () => {} : onClose} title={title} wide={wide}
      footer={(
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <GhostBtn type='button' onClick={onClose} disabled={busy}>Cancel</GhostBtn>
          <Primary type='button' onClick={submit} disabled={busy || disabled}>{busy ? 'Saving…' : submitLabel}</Primary>
        </div>
      )}>
      <form onSubmit={submit} noValidate>
        {children}
        <button type='submit' hidden aria-hidden='true' tabIndex={-1} />
      </form>
      <FormError message={error} />
    </Modal>
  )
}

// Approve or decline something, with a note. `requireNote`: 'decline' (default), 'both' or 'none'.
export function DecisionDialog({ show, title, children, onClose, onDecide, approveLabel = 'Approve', declineLabel = 'Decline', requireNote = 'decline', noteLabel = 'Note' }) {
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  useEffect(() => { if (show) { setNote(''); setError('') } }, [show])
  async function decide(approve) {
    const needed = requireNote === 'both' || (requireNote === 'decline' && !approve)
    if (needed && note.trim().length < 3) { setError(approve ? 'Add a note before approving' : 'Say why before declining'); return }
    setBusy(approve ? 'approve' : 'decline'); setError('')
    try {
      await onDecide(approve, note.trim())
      onClose()
    } catch (err) {
      console.error('[hr] decision failed', err)
      setError(hrErrorMessage(err))
    } finally {
      setBusy('')
    }
  }
  return (
    <Modal show={show} onClose={busy ? () => {} : onClose} title={title}
      footer={(
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <GhostBtn type='button' onClick={onClose} disabled={!!busy}>Close</GhostBtn>
          <RedBtn type='button' onClick={() => decide(false)} disabled={!!busy}>{busy === 'decline' ? 'Declining…' : declineLabel}</RedBtn>
          <TealBtn type='button' onClick={() => decide(true)} disabled={!!busy}>{busy === 'approve' ? 'Approving…' : approveLabel}</TealBtn>
        </div>
      )}>
      {children}
      <div style={{ marginTop: 12 }}>
        <Textarea label={noteLabel} value={note} onChange={setNote} rows={3}
          helperText={requireNote === 'none' ? 'Optional.' : requireNote === 'both' ? 'Required.' : 'Required when declining.'} />
      </div>
      <FormError message={error} />
    </Modal>
  )
}

export const Muted = ({ children }) => <span style={{ color: gray500, fontSize: 12.5 }}>{children}</span>
export const EmptyCard = ({ title, description, action, onAction }) => <Card><Empty title={title} description={description} action={action} onAction={onAction} /></Card>

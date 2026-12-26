import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { theme } from '../../styles/theme'
import { Card, ErrorState, Inp, Loading, Modal, GhostBtn, TealBtn } from '../../components/ui'
import { usePaymentMethods, announcePaymentMethods } from '../pos/usePaymentMethods'
import { paymentMethodRepository } from '../pos/repositories/paymentMethods'
import { METHOD_ICONS, iconFor, cleanName, nameProblem, moveMethod, methodsPayload, restoreDefault } from '../pos/paymentMethods'
import { cleanServerError } from '../pos/useAddCustomer'

const { tealDeep, tealMist, navy, gray600, gray500, border, bg, danger, dangerBg, warningBg } = theme
const BUILTIN_NOTE = { Split: 'Several methods on one sale', Credit: 'Sold now, paid later' }
const PLACES = [['main', 'Main screen'], ['more', 'Under More'], ['off', 'Switched off']]
const placeOf = (m) => (!m.active ? 'off' : m.main ? 'main' : 'more')
const same = (a, b) => JSON.stringify(methodsPayload(a)) === JSON.stringify(methodsPayload(b))
const select = { padding: '7px 9px', minHeight: 36, borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: 12.5, color: navy, background: 'white' }

// Settings → POS Settings → Payment Methods (docs/carehub/POS_PAYMENT_CONFIGURATION.md). The till works without it: this
// changes which methods are on the main screen, in what order, and adds the business's own. Nothing changes until Save.
export default function PosSettings({ businessId, showToast, repository = paymentMethodRepository }) {
  const { methods: saved, status, error, reload } = usePaymentMethods(businessId, repository)
  const [draft, setDraft] = useState(null) // null: nothing changed yet
  const [editing, setEditing] = useState(null) // { index, name, icon } | null; index -1: a new one
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState('')
  useEffect(() => { setDraft(null); setProblem('') }, [businessId])

  // Opened from the till's More menu: go straight to this card.
  const card = useRef(null)
  useEffect(() => { if (globalThis.location?.hash === '#pos-settings') card.current?.scrollIntoView?.({ block: 'start' }) }, [status])

  const list = draft || saved
  const dirty = !!draft && !same(draft, saved)
  const change = (next) => { setDraft(next); setProblem('') }
  const place = (i, where) => change(list.map((m, j) => (j === i ? { ...m, active: where !== 'off', main: where === 'main', more: true } : m)))

  async function save() {
    if (saving) return
    if (!list.some((m) => m.active && m.main)) { setProblem('Keep at least one method on the main screen.'); return }
    setSaving(true)
    setProblem('')
    try {
      const rows = await repository.save(businessId, methodsPayload(list))
      console.info('[pos] payment methods saved', { count: rows.length })
      await reload()
      setDraft(null)
      announcePaymentMethods(businessId)
      showToast('Payment methods saved', { type: 'success' })
    } catch (e) {
      console.warn('[pos] payment methods not saved', e?.message)
      setProblem(cleanServerError(e) || 'The payment methods could not be saved. Check the connection and try again.')
    } finally { setSaving(false) }
  }

  return (
    <Card style={{ padding: '24px', marginBottom: '20px' }}>
      <div id='pos-settings' ref={card} style={{ fontSize: '16px', fontWeight: '800', marginBottom: '4px', color: navy }}>POS Settings</div>
      <div style={{ fontSize: '13px', color: gray500, marginBottom: '16px' }}>Payment methods: choose what your cashiers see at the till, and add your own. Sales already recorded never change.</div>

      {status === 'loading' ? <Loading text='Loading payment methods...' />
        : status === 'error' ? <ErrorState message={'The payment methods could not be loaded. ' + (error?.message ? cleanServerError(error) : '')} onRetry={reload} />
        : status === 'not-set-up' ? (
          <div role='status' style={{ padding: '10px 12px', borderRadius: theme.radius.md, background: warningBg, color: navy, fontSize: '12.5px', lineHeight: 1.5 }}>
            Your till uses Cash, Transfer, POS, Split and Credit. Adding or arranging methods becomes available once the payment methods database update is applied.
          </div>
        ) : (
          <>
            <ul aria-label='Payment methods, in the order shown at the till' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {list.map((m, i) => {
                const Icon = iconFor(m)
                return (
                  <li key={m.id || m.builtin || m.name} style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', padding: '10px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, background: m.active ? 'white' : theme.gray50 }}>
                    <Icon size={18} aria-hidden='true' style={{ color: m.active ? tealDeep : gray500, flexShrink: 0 }} />
                    <div style={{ flex: '1 1 130px', minWidth: 0 }}>
                      <div style={{ fontSize: '13.5px', fontWeight: '700', color: navy, overflowWrap: 'anywhere' }}>{m.name}</div>
                      {BUILTIN_NOTE[m.builtin] && <div style={{ fontSize: '11.5px', color: gray500 }}>{BUILTIN_NOTE[m.builtin]}</div>}
                    </div>
                    <select aria-label={`Where ${m.name} is shown`} value={placeOf(m)} onChange={(e) => place(i, e.target.value)} style={select}>
                      {PLACES.filter(([k]) => k !== 'off' || !m.builtin).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                    </select>
                    <div style={{ display: 'flex', gap: '4px' }}>
                      <GhostBtn onClick={() => change(moveMethod(list, i, -1))} disabled={i === 0} aria-label={`Move ${m.name} up`}><ArrowUp size={14} aria-hidden='true' /></GhostBtn>
                      <GhostBtn onClick={() => change(moveMethod(list, i, 1))} disabled={i === list.length - 1} aria-label={`Move ${m.name} down`}><ArrowDown size={14} aria-hidden='true' /></GhostBtn>
                      {!m.builtin && <GhostBtn onClick={() => setEditing({ index: i, name: m.name, icon: m.icon })} aria-label={`Edit ${m.name}`}>Edit</GhostBtn>}
                    </div>
                  </li>
                )
              })}
            </ul>
            {problem && <div role='alert' style={{ marginTop: '12px', padding: '10px 12px', borderRadius: theme.radius.md, background: dangerBg, color: danger, fontSize: '12.5px', fontWeight: '600' }}>{problem}</div>}
            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', marginTop: '16px' }}>
              <TealBtn onClick={save} disabled={!dirty || saving} style={{ padding: '12px 24px' }}>{saving ? 'Saving...' : 'Save Payment Methods'}</TealBtn>
              <GhostBtn onClick={() => setEditing({ index: -1, name: '', icon: 'wallet' })} disabled={saving}>+ Add Method</GhostBtn>
              <GhostBtn onClick={() => change(restoreDefault(list))} disabled={saving}>Restore default</GhostBtn>
              {dirty && <GhostBtn onClick={() => { setDraft(null); setProblem('') }} disabled={saving}>Discard changes</GhostBtn>}
            </div>
            <div style={{ fontSize: '12px', color: gray500, marginTop: '12px', padding: '10px 12px', borderRadius: theme.radius.md, background: bg, lineHeight: 1.5 }}>
              Built-in methods can move under More but are never switched off. A method you switch off is not offered on new sales; its past sales, receipts and reports keep it.
            </div>
          </>
        )}

      {editing && (
        <MethodModal value={editing} methods={list} onClose={() => setEditing(null)} onDone={({ name, icon }) => {
          change(editing.index < 0
            ? [...list, { id: null, builtin: null, name, icon, active: true, main: false, more: true }]
            : list.map((m, i) => (i === editing.index ? { ...m, name, icon } : m)))
          setEditing(null)
        }} />
      )}
    </Card>
  )
}

function MethodModal({ value, methods, onClose, onDone }) {
  const [name, setName] = useState(value.name)
  const [icon, setIcon] = useState(value.icon)
  const [tried, setTried] = useState(false)
  const problem = nameProblem(name, methods, value.index)
  const isNew = value.index < 0
  const done = () => { setTried(true); if (!problem) onDone({ name: cleanName(name), icon }) }
  return (
    <Modal show title={isNew ? 'Add Payment Method' : 'Edit Payment Method'} onClose={onClose}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
        <Inp label='Name' value={name} onChange={setName} placeholder='e.g. USSD' maxLength={40} required error={tried ? problem : undefined}
          helperText={isNew ? undefined : 'Sales already recorded keep the old name.'} />
        <div>
          <div id='method-icon-label' style={{ fontSize: '12px', fontWeight: '700', color: gray600, marginBottom: '6px' }}>Icon</div>
          <div role='radiogroup' aria-labelledby='method-icon-label' style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(44px, 1fr))', gap: '6px' }}>
            {Object.entries(METHOD_ICONS).map(([key, Icon]) => (
              <button key={key} type='button' role='radio' aria-checked={icon === key} aria-label={key.replace(/-/g, ' ')} title={key.replace(/-/g, ' ')} onClick={() => setIcon(key)}
                style={{ height: 44, display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: theme.radius.md, cursor: 'pointer', border: `1px solid ${icon === key ? tealDeep : border}`, background: icon === key ? tealMist : 'white', color: icon === key ? tealDeep : gray600 }}>
                <Icon size={18} aria-hidden='true' />
              </button>
            ))}
          </div>
        </div>
        <div style={{ display: 'flex', gap: '10px' }}>
          <GhostBtn onClick={onClose} style={{ flex: 1, padding: '12px' }}>Cancel</GhostBtn>
          <TealBtn onClick={done} style={{ flex: 1, padding: '12px' }}>{isNew ? 'Add Method' : 'Done'}</TealBtn>
        </div>
      </div>
    </Modal>
  )
}

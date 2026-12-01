import { useEffect, useRef, useState } from 'react'
import { NOTIFICATION_CATEGORIES, CATEGORY_LABELS, CATEGORY_DESCRIPTIONS } from '../../../lib/notificationCategories'
import { theme } from '../../../styles/theme'
import { Modal, GhostBtn, TealBtn } from '../../../components/ui'

const { tealDeep, tealMist, navy, gray600, gray500, border, danger, dangerBg } = theme

// Staff › Notifications for one staff member (owner review 2026-12-01, item 3;
// docs/architecture/Staff-Notification-Permissions.md). Which categories of the business's notifications they may see,
// on top of their personal ones. The database checks the caller may make the change (set_staff_notification_access);
// its refusal is shown here as it is worded.
//   staff     the staff row ({ id, full_name })
//   current   the categories granted now
//   onSave(categories) → saved categories; throws with the database's message when refused
export default function NotificationAccessModal({ staff, current, onSave, onClose }) {
  const [picked, setPicked] = useState(() => new Set(current || []))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const allRef = useRef(null)
  const name = staff?.full_name || 'this staff member'

  useEffect(() => { setPicked(new Set(current || [])); setError('') }, [staff?.id])
  const count = picked.size
  const all = count === NOTIFICATION_CATEGORIES.length
  useEffect(() => { if (allRef.current) allRef.current.indeterminate = count > 0 && !all }, [count, all])

  const toggle = (c) => setPicked((p) => { const n = new Set(p); if (n.has(c)) n.delete(c); else n.add(c); return n })
  const toggleAll = () => setPicked(all ? new Set() : new Set(NOTIFICATION_CATEGORIES))

  async function save() {
    if (saving) return
    setSaving(true)
    setError('')
    try {
      await onSave(NOTIFICATION_CATEGORIES.filter((c) => picked.has(c)))
    } catch (e) {
      setError(e?.message || 'Could not save. Please try again.')
      setSaving(false)
    }
  }

  return (
    <Modal show={!!staff} onClose={onClose} title={'Notifications for ' + name}
      footer={<>
        <GhostBtn onClick={onClose} style={{ flex: 1, padding: '12px' }}>Cancel</GhostBtn>
        <TealBtn onClick={save} disabled={saving} style={{ flex: 1, padding: '12px' }}>{saving ? 'Saving...' : 'Save'}</TealBtn>
      </>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ padding: 12, borderRadius: theme.radius.md, background: tealMist, fontSize: 12, color: tealDeep, lineHeight: 1.6 }}>
          Notifications sent to {name} personally always reach them. Choose which of the business&apos;s notifications they may also see.
          A change applies the next time their notifications are read.
        </div>
        <fieldset style={{ border: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <legend style={{ fontSize: 12, fontWeight: 800, color: navy, marginBottom: 6, padding: 0 }}>Business notifications</legend>
          <label style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, cursor: 'pointer', fontSize: 13, fontWeight: 800, color: navy }}>
            <input ref={allRef} type='checkbox' checked={all} onChange={toggleAll} style={{ width: 18, height: 18, accentColor: tealDeep }} />
            All business notifications
          </label>
          {NOTIFICATION_CATEGORIES.map((c) => (
            <label key={c} style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '10px 12px', borderRadius: theme.radius.md, border: `1px solid ${picked.has(c) ? tealDeep : border}`, background: picked.has(c) ? tealMist : 'white', cursor: 'pointer' }}>
              <input type='checkbox' checked={picked.has(c)} onChange={() => toggle(c)} aria-describedby={'notif-cat-' + c}
                style={{ width: 18, height: 18, marginTop: 1, accentColor: tealDeep, flexShrink: 0 }} />
              <span>
                <span style={{ display: 'block', fontSize: 13, fontWeight: 700, color: navy }}>{CATEGORY_LABELS[c]}</span>
                <span id={'notif-cat-' + c} style={{ display: 'block', fontSize: 12, color: gray500, marginTop: 2, lineHeight: 1.45 }}>{CATEGORY_DESCRIPTIONS[c]}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <div aria-live='polite' style={{ fontSize: 12, color: gray600 }}>
          {count === 0 ? 'No business notifications: personal ones only.' : count + ' of ' + NOTIFICATION_CATEGORIES.length + ' categories.'}
        </div>
        {error && <div role='alert' style={{ padding: 10, borderRadius: theme.radius.md, background: dangerBg, color: danger, fontSize: 12, fontWeight: 600 }}>{error}</div>}
      </div>
    </Modal>
  )
}

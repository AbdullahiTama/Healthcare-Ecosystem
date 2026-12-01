import { useState, useEffect, useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { Bell } from 'lucide-react'
import { notificationRepository } from '../../modules/notifications/repositories'
import { watchTable } from '../../lib/realtime'
import { categoryForKind, notificationTarget, NOTIFICATION_CATEGORIES, CATEGORY_LABELS } from '../../lib/notificationCategories'
import { theme } from '../../styles/theme'
import { useToast, Toast } from '../ui'

const { tealDeep, tealMist, navy, gray600, gray500, gray400, gray100, border, danger, dangerBg, bg } = theme

function timeAgo(d) {
  if (!d) return ''
  const diff = Math.floor((Date.now() - new Date(d)) / 1000)
  if (diff < 60) return 'just now'
  if (diff < 3600) return Math.floor(diff / 60) + 'm ago'
  if (diff < 86400) return Math.floor(diff / 3600) + 'h ago'
  return Math.floor(diff / 86400) + 'd ago'
}

function readAuth() {
  try { return JSON.parse(localStorage.getItem('carehub_auth') || '{}') } catch (e) { return {} }
}

export default function NotificationBell({ brand }) {
  const navigate = useNavigate()
  const authData = readAuth()
  const meStaffId = (authData && authData.staff && authData.staff.id) ? authData.staff.id : null

  const [items, setItems] = useState([])
  // 'loading' until the first read, 'error' when it failed (shown in the panel with a retry), else 'ready'.
  const [status, setStatus] = useState('loading')
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState('all')
  const { msg, type, actionLabel, onAction, show: showToast } = useToast()

  useEffect(function () { load() }, [brand?.id])

  // New notifications land without a refresh.
  useEffect(function () {
    if (!brand || !brand.id) return
    const stop = watchTable('staff_notifications', brand.id, function (row) {
      // A business row reaching a staff member: whether they may see it, and their read state, is the database's
      // decision (Staff › Notifications), so the list is read again rather than the row trusted.
      if (meStaffId && row.is_owner === true) { load(); return }
      const mine = meStaffId ? row.staff_id === meStaffId : row.is_owner === true
      if (!mine) return
      setItems(function (prev) {
        if (prev.some(function (n) { return n.id === row.id })) return prev
        return [row].concat(prev)
      })
    })
    return function () { stop() }
  }, [brand?.id])

  // Realtime only delivers what happens while the socket is connected. A tab
  // that slept (laptop lid closed, tablet locked) misses those inserts, so
  // catch up whenever the staff member comes back to it.
  useEffect(function () {
    function onVisible() { if (document.visibilityState === 'visible') load() }
    document.addEventListener('visibilitychange', onVisible)
    return function () { document.removeEventListener('visibilitychange', onVisible) }
  }, [brand?.id])

  async function load() {
    if (!brand || !brand.id) return
    try {
      const rows = await notificationRepository.getMine(brand.id, meStaffId)
      setItems(rows || [])
      setStatus('ready')
    } catch (e) {
      // Never breaks the dashboard: the panel says so and offers a retry; the badge keeps what it had.
      console.error('[notifications] load failed:', e?.message || e)
      setStatus(function (s) { return s === 'ready' ? 'ready' : 'error' })
    }
  }

  const unread = items.filter(function (n) { return !n.read_at })

  // Per-tab counts. 'all' plus one tab per category; unknown kinds count
  // under General (categoryForKind's fallback), never into a wrong tab.
  const tabCounts = useMemo(function () {
    const counts = { all: unread.length }
    for (const c of NOTIFICATION_CATEGORIES) counts[c] = 0
    for (const n of unread) counts[categoryForKind(n.kind)]++
    return counts
  }, [items])

  const visibleItems = useMemo(function () {
    if (tab === 'all') return items
    return items.filter(function (n) { return categoryForKind(n.kind) === tab })
  }, [items, tab])

  async function openItem(n) {
    if (!n.read_at) {
      // Optimistic update, but reverted if the PATCH fails — silently
      // swallowing the error left rows marked read in the UI that were still
      // unread on the server, so the badge "came back" on next load.
      setItems(function (prev) {
        return prev.map(function (x) {
          if (x.id !== n.id) return x
          return { ...x, read_at: new Date().toISOString() }
        })
      })
      try {
        await notificationRepository.markRead(n.id, brand.id)
      } catch (e) {
        console.error('Mark-as-read failed:', e)
        setItems(function (prev) {
          return prev.map(function (x) { return x.id === n.id ? { ...x, read_at: n.read_at } : x })
        })
        showToast('Could not mark as read. Please try again.', { type: 'error' })
      }
    }
    setOpen(false)
    const path = notificationTarget(n)
    if (path) navigate(path)
  }

  async function clearAll() {
    try {
      await notificationRepository.markAllRead(brand.id, meStaffId)
      setItems(function (prev) {
        const stamp = new Date().toISOString()
        return prev.map(function (x) {
          return x.read_at ? x : { ...x, read_at: stamp }
        })
      })
    } catch (e) {
      // Nothing was optimistically changed here, so only the error surfaces.
      showToast('Could not mark all as read: ' + e.message, { type: 'error' })
    }
  }

  return (
    <div style={{ position: 'relative' }}>
      <button onClick={function () { setOpen(!open) }}
        style={{ position: 'relative', width: '100%', display: 'flex', alignItems: 'center', gap: '8px', padding: '9px 10px', borderRadius: theme.radius.md, border: 'none', cursor: 'pointer', fontWeight: '600', fontSize: '12px', textAlign: 'left',
          background: unread.length > 0 ? dangerBg : gray100,
          color: unread.length > 0 ? danger : gray600 }}>
        <Bell size={15} />
        Notifications
        {unread.length > 0 && (
          <span style={{ marginLeft: 'auto', background: danger, color: 'white', fontSize: '10px', fontWeight: '900', minWidth: '18px', height: '18px', borderRadius: '9px', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 5px' }}>
            {unread.length > 99 ? '99+' : unread.length}
          </span>
        )}
      </button>

      {open && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 100 }}>
          <button onClick={function () { setOpen(false) }} aria-label="Close notifications" style={{ position: 'absolute', inset: 0, background: 'none', border: 'none', cursor: 'pointer', width: '100%' }} />
          <div onClick={function (e) { e.stopPropagation() }}
            style={{ position: 'absolute', top: '0', left: '0', bottom: '0', width: '340px', maxWidth: '90vw', background: 'white', boxShadow: '4px 0 24px rgba(0,0,0,0.2)', display: 'flex', flexDirection: 'column' }}>

            <div style={{ padding: '18px 18px 14px', borderBottom: `1px solid ${border}`, display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px' }}>
              <div>
                <div style={{ fontSize: '16px', fontWeight: '900', color: navy }}>Notifications</div>
                <div style={{ fontSize: '11.5px', color: gray400, marginTop: '2px' }}>
                  {unread.length > 0 ? unread.length + ' unread' : 'All caught up'}
                </div>
              </div>
              <button onClick={function () { setOpen(false) }}
                style={{ flexShrink: 0, background: gray100, border: 'none', borderRadius: '8px', padding: '6px 11px', fontSize: '12px', fontWeight: '700', color: gray600, cursor: 'pointer' }}>
                Close
              </button>
            </div>

            {unread.length > 0 && (
              <button onClick={clearAll}
                style={{ padding: '10px 18px', background: bg, border: 'none', borderBottom: `1px solid ${border}`, textAlign: 'left', fontSize: '12px', fontWeight: '700', color: tealDeep, cursor: 'pointer' }}>
                Mark all as read
              </button>
            )}

            {/* Category tabs — per-tab unread counts so a pile-up in one area
                (e.g. expiry alerts) cannot bury the others. */}
            <div role='tablist' aria-label='Notification categories' style={{ display: 'flex', gap: '6px', padding: '10px 18px', borderBottom: `1px solid ${border}`, overflowX: 'auto', flexShrink: 0 }}>
              {[['all', 'All']].concat(NOTIFICATION_CATEGORIES.map(function (c) {
                return [c, CATEGORY_LABELS[c]]
              })).map(function (t) {
                const on = tab === t[0]
                const count = tabCounts[t[0]] || 0
                return (
                  <button key={t[0]} role='tab' aria-selected={on} onClick={function () { setTab(t[0]) }}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', whiteSpace: 'nowrap', fontSize: '11.5px', fontWeight: '700', padding: '6px 11px', borderRadius: '20px', cursor: 'pointer',
                      border: `1px solid ${on ? tealDeep : border}`,
                      background: on ? tealDeep : 'white',
                      color: on ? 'white' : gray600 }}>
                    {t[1]}
                    {count > 0 && (
                      <span style={{ background: on ? 'white' : danger, color: on ? tealDeep : 'white', fontSize: '9.5px', fontWeight: '900', minWidth: '16px', height: '16px', borderRadius: '8px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: '0 4px' }}>
                        {count > 99 ? '99+' : count}
                      </span>
                    )}
                  </button>
                )
              })}
            </div>

            <div style={{ flex: 1, overflowY: 'auto' }}>
              {status === 'loading' && items.length === 0 && (
                <div role='status' style={{ padding: '40px 20px', textAlign: 'center', fontSize: '13px', fontWeight: '700', color: gray500 }}>Loading notifications…</div>
              )}
              {status === 'error' && items.length === 0 && (
                <div role='alert' style={{ padding: '40px 20px', textAlign: 'center' }}>
                  <div style={{ fontSize: '13px', fontWeight: '700', color: navy }}>We couldn&apos;t load your notifications.</div>
                  <button type='button' onClick={function () { setStatus('loading'); load() }}
                    style={{ marginTop: '10px', padding: '8px 14px', borderRadius: theme.radius.md, border: `1px solid ${border}`, background: 'white', color: tealDeep, fontWeight: '700', fontSize: '12px', cursor: 'pointer' }}>
                    Try again
                  </button>
                </div>
              )}
              {status === 'ready' && visibleItems.length === 0 && (
                <div style={{ padding: '40px 20px', textAlign: 'center' }}>
                  <div style={{ fontSize: '13px', fontWeight: '700', color: navy }}>{tab === 'all' ? 'Nothing yet' : 'Nothing here yet'}</div>
                  <div style={{ fontSize: '12px', color: gray400, marginTop: '4px' }}>
                    You will be told here when an order needs you, or someone sends you correspondence.
                  </div>
                </div>
              )}

              {visibleItems.map(function (n) {
                const isNew = !n.read_at
                return (
                  <button key={n.id} onClick={function () { openItem(n) }}
                    style={{ width: '100%', textAlign: 'left', padding: '14px 18px', border: 'none', borderBottom: `1px solid ${gray100}`, cursor: 'pointer',
                      background: isNew ? tealMist : 'white',
                      borderLeft: isNew ? `3px solid ${tealDeep}` : '3px solid transparent' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: '10px' }}>
                      <span style={{ fontSize: '13px', fontWeight: isNew ? '800' : '600', color: navy }}>
                        {n.title}
                        {/* Shown to staff on a business notification the owner shared with them. */}
                        {n.scope === 'business' && (
                          <span style={{ marginLeft: '6px', padding: '1px 6px', borderRadius: '8px', background: gray100, color: gray600, fontSize: '9.5px', fontWeight: '800', textTransform: 'uppercase', letterSpacing: '0.04em', verticalAlign: '1px' }}>Business</span>
                        )}
                      </span>
                      <span style={{ fontSize: '10px', color: gray400, flexShrink: 0, whiteSpace: 'nowrap' }}>
                        {timeAgo(n.created_at)}
                      </span>
                    </div>
                    {n.body && (
                      <div style={{ fontSize: '12px', color: gray500, marginTop: '3px', lineHeight: '1.45' }}>
                        {n.body}
                      </div>
                    )}
                  </button>
                )
              })}
            </div>
          </div>
        </div>
      )}
      <Toast msg={msg} type={type} actionLabel={actionLabel} onAction={onAction} />
    </div>
  )
}

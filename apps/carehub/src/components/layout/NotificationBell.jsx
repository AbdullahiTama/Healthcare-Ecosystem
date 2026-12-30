import { useState, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { Bell } from 'lucide-react'
import { notificationRepository } from '../../modules/notifications/repositories'
import { watchTable } from '../../lib/realtime'
import { categoryForKind, notificationTarget, NOTIFICATION_CATEGORIES, CATEGORY_LABELS } from '../../lib/notificationCategories'
import { theme } from '../../styles/theme'
import { useToast, Toast } from '../ui'

const { tealDeep, tealMist, navy, gray600, gray500, gray400, gray100, border, danger, dangerBg, bg } = theme

const EMPTY = {
  inventory: 'Low stock, out-of-stock and stock movement alerts appear here.',
  expiry: 'Products close to their expiry date, or already expired, appear here.',
}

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
  const [counts, setCounts] = useState({})
  const [more, setMore] = useState(false)
  // 'loading' until the first read, 'error' when it failed (shown in the panel with a retry), else 'ready'.
  const [status, setStatus] = useState('loading')
  const [open, setOpen] = useState(false)
  // 'all' or one category. The database picks the category's notifications and counts the unread of each.
  const [tab, setTab] = useState('all')
  const request = useRef(0)
  const current = useRef({})
  const { msg, type, actionLabel, onAction, show: showToast } = useToast()

  // `older`: the next page under what is shown. Otherwise the tab is read again from the top, keeping older ones already shown.
  async function load(older) {
    if (!brand || !brand.id) return
    const id = ++request.current
    try {
      const r = await notificationRepository.getFeed(brand.id, meStaffId, tab === 'all' ? null : tab, older ? items.length : 0)
      if (id !== request.current) return // a later read (another tab) replaced this one
      setCounts(r.counts)
      setItems(function (prev) {
        const kept = older ? prev : r.rows
        const seen = new Set(kept.map(function (n) { return n.id }))
        return kept.concat((older ? r.rows : prev).filter(function (n) { return !seen.has(n.id) }))
      })
      if (older || items.length <= r.rows.length) setMore(r.more)
      setStatus('ready')
    } catch (e) {
      if (id !== request.current) return
      // Never breaks the dashboard: the panel says so and offers a retry; the badge keeps what it had.
      console.error('[notifications] load failed:', e?.message || e)
      if (older) showToast('Could not load older notifications. Please try again.', { type: 'error' })
      setStatus(function (s) { return s === 'ready' ? 'ready' : 'error' })
    }
  }
  current.current.load = load

  useEffect(function () { setItems([]); setMore(false); setStatus('loading'); load() }, [brand?.id, tab]) // eslint-disable-line react-hooks/exhaustive-deps

  // New notifications land without a refresh. Which list a row belongs to, and whether a staff member may see it, is the
  // database's decision, so the list is read again rather than the row trusted.
  useEffect(function () {
    if (!brand || !brand.id) return
    const stop = watchTable('staff_notifications', brand.id, function (row) {
      if (row.is_owner === true || (meStaffId && row.staff_id === meStaffId)) current.current.load()
    })
    // Realtime only delivers what happens while the socket is connected. A tab that slept (laptop lid closed, tablet
    // locked) misses those inserts, so catch up whenever the staff member comes back to it.
    function onVisible() { if (document.visibilityState === 'visible') current.current.load() }
    document.addEventListener('visibilitychange', onVisible)
    return function () { stop(); document.removeEventListener('visibilitychange', onVisible) }
  }, [brand?.id, meStaffId])

  const unreadTotal = Object.values(counts).reduce(function (n, c) { return n + c }, 0)
  const unreadHere = tab === 'all' ? unreadTotal : (counts[tab] || 0)

  // Shown read at once; put back if the server did not record it, or the badge would "come back" on the next load.
  function setRead(n, readAt) {
    const category = n.category || categoryForKind(n.kind)
    setItems(function (prev) { return prev.map(function (x) { return x.id === n.id ? { ...x, read_at: readAt } : x }) })
    setCounts(function (prev) { return { ...prev, [category]: Math.max(0, (prev[category] || 0) + (readAt ? -1 : 1)) } })
  }

  async function openItem(n) {
    if (!n.read_at) {
      setRead(n, new Date().toISOString())
      try {
        await notificationRepository.markRead(n.id, brand.id)
      } catch (e) {
        console.error('Mark-as-read failed:', e)
        setRead(n, null)
        showToast('Could not mark as read. Please try again.', { type: 'error' })
      }
    }
    setOpen(false)
    const path = notificationTarget(n)
    if (path) navigate(path)
  }

  // The tab in view only: reading Inventory leaves Expiring Products unread.
  async function clearAll() {
    try {
      if (tab === 'all') await notificationRepository.markAllRead(brand.id, meStaffId)
      else await notificationRepository.markCategoryRead(brand.id, meStaffId, tab)
      const stamp = new Date().toISOString()
      setItems(function (prev) { return prev.map(function (x) { return x.read_at ? x : { ...x, read_at: stamp } }) })
      setCounts(function (prev) { return tab === 'all' ? {} : { ...prev, [tab]: 0 } })
      load()
    } catch (e) {
      // Nothing was changed here first, so only the error surfaces.
      showToast('Could not mark these as read: ' + e.message, { type: 'error' })
    }
  }

  return (
    <div style={{ position: 'relative' }}>
      <button onClick={function () { setOpen(!open) }}
        style={{ position: 'relative', width: '100%', display: 'flex', alignItems: 'center', gap: '8px', padding: '9px 10px', borderRadius: theme.radius.md, border: 'none', cursor: 'pointer', fontWeight: '600', fontSize: '12px', textAlign: 'left',
          background: unreadTotal > 0 ? dangerBg : gray100,
          color: unreadTotal > 0 ? danger : gray600 }}>
        <Bell size={15} />
        Notifications
        {unreadTotal > 0 && (
          <span style={{ marginLeft: 'auto', background: danger, color: 'white', fontSize: '10px', fontWeight: '900', minWidth: '18px', height: '18px', borderRadius: '9px', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 5px' }}>
            {unreadTotal > 99 ? '99+' : unreadTotal}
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
                  {unreadTotal > 0 ? unreadTotal + ' unread' : 'All caught up'}
                </div>
              </div>
              <button onClick={function () { setOpen(false) }}
                style={{ flexShrink: 0, background: gray100, border: 'none', borderRadius: '8px', padding: '6px 11px', fontSize: '12px', fontWeight: '700', color: gray600, cursor: 'pointer' }}>
                Close
              </button>
            </div>

            {unreadHere > 0 && (
              <button onClick={clearAll}
                style={{ padding: '10px 18px', background: bg, border: 'none', borderBottom: `1px solid ${border}`, textAlign: 'left', fontSize: '12px', fontWeight: '700', color: tealDeep, cursor: 'pointer' }}>
                {tab === 'all' ? 'Mark all as read' : `Mark ${CATEGORY_LABELS[tab]} as read`}
              </button>
            )}

            {/* Category tabs — per-tab unread counts so a pile-up in one area
                (e.g. expiry alerts) cannot bury the others. */}
            <div role='tablist' aria-label='Notification categories' style={{ display: 'flex', gap: '6px', padding: '10px 18px', borderBottom: `1px solid ${border}`, overflowX: 'auto', flexShrink: 0 }}>
              {[['all', 'All']].concat(NOTIFICATION_CATEGORIES.map(function (c) {
                return [c, CATEGORY_LABELS[c]]
              })).map(function (t) {
                const on = tab === t[0]
                const count = t[0] === 'all' ? unreadTotal : (counts[t[0]] || 0)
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
              {status === 'ready' && items.length === 0 && (
                <div style={{ padding: '40px 20px', textAlign: 'center' }}>
                  <div style={{ fontSize: '13px', fontWeight: '700', color: navy }}>{tab === 'all' ? 'Nothing yet' : 'Nothing here yet'}</div>
                  <div style={{ fontSize: '12px', color: gray400, marginTop: '4px' }}>
                    {EMPTY[tab] || 'You will be told here when an order needs you, or someone sends you correspondence.'}
                  </div>
                </div>
              )}

              {items.map(function (n) {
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
                      <time dateTime={n.created_at || undefined} title={n.created_at ? new Date(n.created_at).toLocaleString('en-NG', { timeZone: 'Africa/Lagos' }) : undefined} style={{ fontSize: '10px', color: gray500, flexShrink: 0, whiteSpace: 'nowrap' }}>
                        {timeAgo(n.created_at)}
                      </time>
                    </div>
                    {n.body && (
                      <div style={{ fontSize: '12px', color: gray500, marginTop: '3px', lineHeight: '1.45' }}>
                        {n.body}
                      </div>
                    )}
                  </button>
                )
              })}
              {more && (
                <button type='button' onClick={function () { load(true) }}
                  style={{ width: '100%', minHeight: 44, border: 'none', background: bg, color: tealDeep, fontWeight: '700', fontSize: '12px', cursor: 'pointer' }}>
                  Show older
                </button>
              )}
            </div>
          </div>
        </div>
      )}
      <Toast msg={msg} type={type} actionLabel={actionLabel} onAction={onAction} />
    </div>
  )
}
